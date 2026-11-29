#!/usr/bin/env bash
# Backup/restore drill (test scenario 18).
#  1. pg_dump the database in custom format.
#  2. Restore it into a scratch database.
#  3. Verify: identical row counts and money totals, ledger integrity holds, RLS and integrity triggers survived.
#  4. Drop the scratch database.
# Usage: scripts/backup-restore-check.sh [source_db]   (default: flowledger)
set -euo pipefail
cd "$(dirname "$0")/.."

SRC_DB="${1:-flowledger}"
CHECK_DB="flowledger_restore_check"
PSQL=(docker compose exec -T postgres psql -U flowledger_owner -v ON_ERROR_STOP=1 -tA)
DUMP="/tmp/${SRC_DB}-$(date +%Y%m%d%H%M%S).dump"

echo "==> Dumping ${SRC_DB}"
docker compose exec -T postgres pg_dump -U flowledger_owner -Fc -f "$DUMP" "$SRC_DB"

echo "==> Restoring into ${CHECK_DB}"
"${PSQL[@]}" -d postgres -c "drop database if exists ${CHECK_DB}" >/dev/null
"${PSQL[@]}" -d postgres -c "create database ${CHECK_DB}" >/dev/null
docker compose exec -T postgres pg_restore -U flowledger_owner -d "$CHECK_DB" --exit-on-error "$DUMP"

FINGERPRINT="
select string_agg(t || '=' || n, ' ' order by t) from (
  select 'customers' t, count(*)::text n from customers union all
  select 'credit_transactions', count(*) || '/' || coalesce(sum(amount_paise),0) from credit_transactions union all
  select 'payments', count(*) || '/' || coalesce(sum(amount_paise),0) from payments union all
  select 'payment_allocations', count(*) || '/' || coalesce(sum(amount_paise),0) from payment_allocations union all
  select 'journal_lines', count(*) || '/' || coalesce(sum(debit_paise),0) || '/' || coalesce(sum(credit_paise),0) from journal_lines union all
  select 'audit_logs', count(*)::text from audit_logs
) x;"

SRC_FP=$("${PSQL[@]}" -d "$SRC_DB" -c "$FINGERPRINT")
DST_FP=$("${PSQL[@]}" -d "$CHECK_DB" -c "$FINGERPRINT")
echo "source:   $SRC_FP"
echo "restored: $DST_FP"
[[ "$SRC_FP" == "$DST_FP" ]] || { echo "FAIL: restored data differs from source"; exit 1; }

VIOLATIONS=$(docker compose exec -T postgres psql -U flowledger_owner -v ON_ERROR_STOP=1 -tA -d "$CHECK_DB" < scripts/ledger-integrity.sql | grep -c . || true)
[[ "$VIOLATIONS" == "0" ]] || { echo "FAIL: ${VIOLATIONS} ledger integrity violations after restore"; exit 1; }

RLS_OFF=$("${PSQL[@]}" -d "$CHECK_DB" -c "select count(*) from pg_tables where schemaname='public' and tablename not in ('users','sessions') and not rowsecurity")
TRIGGERS=$("${PSQL[@]}" -d "$CHECK_DB" -c "select count(*) from pg_trigger where tgname in ('journal_entry_balanced','credit_tx_guard_update','allocation_targets_valid','payment_reconciles')")
[[ "$RLS_OFF" == "0" ]] || { echo "FAIL: ${RLS_OFF} tenant tables lost row-level security"; exit 1; }
[[ "$TRIGGERS" == "4" ]] || { echo "FAIL: integrity triggers missing after restore (found ${TRIGGERS})"; exit 1; }

"${PSQL[@]}" -d postgres -c "drop database ${CHECK_DB}" >/dev/null
docker compose exec -T postgres rm -f "$DUMP"
echo "PASS: backup restored with identical data, ledger integrity intact, RLS and integrity triggers present."
