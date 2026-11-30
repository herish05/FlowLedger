# FlowLedger — Database design

PostgreSQL 16.

- **Schema source:** [`packages/database/src/schema.ts`](../../packages/database/src/schema.ts) (Drizzle).
- **Migrations:** [`packages/database/migrations/`](../../packages/database/migrations/).
  - `0000_init.sql` is generated from the schema.
  - `0001_security_and_integrity.sql` is hand-written: RLS, immutability triggers, deferred integrity checks and SECURITY DEFINER lookups.

## Conventions

| Concern | Rule |
|---|---|
| Keys | `uuid` primary keys (`gen_random_uuid()`); every tenant row carries `org_id` (FK → organizations) |
| Money | `BIGINT` paise. `CHECK > 0` on amounts. No floats anywhere. |
| Dates | Business-local dates are `DATE` (`transaction_date`, `due_date`, `promised_date`, `payment_date`). Event times are `TIMESTAMPTZ` (UTC). The pg driver is configured to return `DATE` as a string, so a JS `Date` never shifts it. |
| Immutability | `credit_transactions`, `payments`, `payment_allocations`, `journal_*`, `audit_logs`, `credit_transaction_items` and `dispute_messages` cannot be deleted. Their financial columns cannot be updated (triggers). Allocations can only be *voided*, and only once. |
| Soft delete | `customers.archived_at`, only allowed when balance = 0 and no advance is held |
| References | `reference_counters(org_id, prefix, period)` gives per-month sequences: `UDH-2611-00042`, `PAY-…`, `REV-…`, `OPN-…` |
| Retention | Financial records are kept indefinitely (statutory bookkeeping). `idempotency_records` expire after 7 days. `sessions` expire after 30 days. A purge job is on the roadmap. |

## Entity-relationship diagram (implemented tables)

```mermaid
erDiagram
  organizations ||--o{ memberships : has
  users ||--o{ memberships : "belongs via"
  users ||--o{ sessions : "refresh tokens"
  organizations ||--o{ branches : has
  organizations ||--o{ customers : owns
  organizations ||--o{ financial_accounts : "chart of accounts"

  customers ||--o{ credit_transactions : "udhaar / opening / reversal"
  credit_transactions ||--o| credit_transactions : "reverses (1:1)"
  credit_transactions ||--o{ credit_transaction_items : items
  credit_transactions ||--o{ credit_acknowledgements : "links / OTP / staff"
  credit_transactions ||--o{ customer_disputes : disputed
  customer_disputes ||--o{ dispute_messages : thread

  customers ||--o{ payments : pays
  payments ||--o{ payment_allocations : "allocated to"
  credit_transactions ||--o{ payment_allocations : "settled by"

  customers ||--o{ payment_promises : promises
  payment_promises ||--o| payment_promises : "rescheduled to"

  journal_entries ||--|{ journal_lines : "balanced lines (>=2)"
  financial_accounts ||--o{ journal_lines : posts
  customers ||--o{ journal_lines : "AR sub-account"
  credit_transactions |o--|| journal_entries : posted_as
  payments |o--|| journal_entries : posted_as

  organizations ||--o{ suppliers : owns
  suppliers ||--o{ purchases : "bills / reversals"
  purchases ||--o| purchases : "reverses (1:1)"
  purchases ||--o{ purchase_items : items
  suppliers ||--o{ supplier_payments : "paid"
  supplier_payments ||--o{ supplier_payment_allocations : "allocated to"
  purchases ||--o{ supplier_payment_allocations : "settled by"
  suppliers ||--o{ journal_lines : "AP sub-account"
  organizations ||--o{ expenses : records
  expenses ||--o| expenses : "reverses (1:1)"
  recurring_expenses ||--o{ expenses : "recorded occurrences"
  organizations ||--o{ cash_opening_balances : "opening cash (one current)"

  customers ||--o{ notification_logs : reminders
  organizations ||--o{ audit_logs : audit
  organizations ||--o{ idempotency_records : idempotency
  organizations ||--o{ domain_events : outbox
```

### Cardinality notes

- **Payment ↔ entry is many-to-many** through `payment_allocations`. One payment can settle several entries, and one entry can be settled by several payments.
- **Invariant:** for each payment, Σ active allocations + `unapplied_paise` = `amount_paise`. This is enforced by a deferred constraint trigger.
- **Invariant:** for each entry, Σ active allocations ≤ `amount_paise`. Allocations may only target *posted* `udhaar`/`opening_balance` entries of the same customer. Also enforced by a deferred constraint trigger.
- A reversal references exactly one original (`reverses_id`, unique). It must have the same amount and customer, and the original must be `reversed` with no active allocations (deferred trigger).
- `customer_disputes` allows at most one open dispute per entry (partial unique index).
- The payable side mirrors this: `supplier_payment_allocations` only target posted bills of the same supplier and never over-allocate, and supplier payments reconcile. Both are enforced by deferred triggers (migrations 0004/0005).
- A recurring expense schedule never posts by itself. Recording an occurrence creates an `expenses` row with `(recurring_expense_id, recurring_period)`, which is unique among posted expenses, so each period can be recorded only once.
- Every `journal_entries` row has ≥ 2 lines and Σ debit = Σ credit (deferred trigger). Each line has exactly one non-zero side (CHECK).

## Chart of accounts (per organization)

| Code | Account | Used by |
|---|---|---|
| 1000 | Cash in hand | Cash payments |
| 1010 | Bank & UPI | UPI, bank transfer, card, cheque, other |
| 1100 | Accounts receivable (udhaar) | Every udhaar, reversal and payment, with `customer_id` on the line |
| 2000 | Accounts payable (suppliers) | Every bill, bill reversal and supplier payment, with `supplier_id` on the line |
| 2100 | GST output payable | GST on invoices (credit) and credit notes (debit) |
| 3000 | Opening balance equity | Opening customer balances and opening cash/bank balances |
| 4000 | Sales | Udhaar given, and invoices (excluding GST) for cash and credit sales, net of credit notes |
| 5000 | Operating expenses | Expenses and expense reversals |
| 5100 | Purchases | Supplier bills |

Cash and bank movement (accounts 1000 and 1010) is the only source for actual cash flow. Forecasts are computed separately and never written to the ledger.

A customer's balance is computed from the sub-ledger. `scripts/ledger-integrity.sql` checks that it equals Σ(debit − credit) on account 1100 for that customer, and the integration tests assert the same after every scenario.

## TrustScore (migration 0016)

- **Score tables:** `trust_score_methodology_versions` (seeded `v1`, read-only for the app role) and `trust_score_snapshots` (org RLS, append-only, written when the outcome changes).
- **Sharing tables:** `trust_profile_shares` (consent record, immutable except revocation; CHECK requires exactly one of business or link) and `trust_profile_access_logs` (append-only).
- **New columns:** `organizations.trust_grace_days` (0–15) and `trust_share_code` (unique).
- **Disputes:** `customer_disputes` accepts `wrong_customer` without an entry. `org_by_trust_code(code)` is a SECURITY DEFINER function returning name and city only.
- **No history tables:** repayment history is derived from the ledger, not copied. The reasoning is in `docs/product/TRUSTSCORE.md` §6.

## Attachments (migration 0015)

`attachments` is RLS-protected and has no DELETE. Its guard trigger allows only scan results and a single removal; everything else is immutable. It stores the entity type and id, the safe file name, the detected content type, size (CHECK ≤ 5 MB), SHA-256, storage key, scan status and detail, and the uploader.

## Platform administration (migration 0014)

- **Global tables:** `platform_admins` (app role: SELECT only), `platform_audit_logs` (append-only), `feature_flags`, `platform_settings`, `abuse_reports` and `plans` (seeded; kept out of test truncation).
- **Org-scoped tables with RLS:** `support_access_grants` and `org_subscriptions`.
- **SECURITY DEFINER functions:** `admin_org_overview()` and `admin_usage(days)` return counts only. Alongside them: `admin_user_memberships(user)`, `admin_set_org_status`, `admin_set_org_plan`, `admin_request_support` and `admin_support_grants(admin)`.
- **`audit_logs.actor_type`:** now also `support`.

## Customer portal (migrations 0012–0013)

`portal_users` (verified phone), `portal_otps` (HMAC of the code, attempts, expiry) and `portal_sessions` (hashed token) are global identity tables, so they have no RLS. `portal_accounts(phone)` is a SECURITY DEFINER lookup that returns (org_id, customer_id) pairs only. New org columns: `portal_enabled` and `upi_vpa` (CHECK format; 0013 fixes a repetition count above PostgreSQL's 255 limit).

## Account security (migration 0011)

`password_reset_tokens`, `mfa_recovery_codes`, `mfa_challenges` and `user_security_events` are global identity tables like `users` and `sessions`. They hold no business data, so they have no RLS. Tokens and codes are stored only as SHA-256 hashes. `user_security_events` is append-only (triggers forbid update and delete). The new `users` columns are `mfa_enabled_at`, `mfa_last_step` (replay protection) and `password_changed_at`; `mfa_secret_encrypted` holds AES-256-GCM ciphertext.

## Sales and invoices (migrations 0009–0010)

- **`products`:** the catalogue. Its price, GST rate (CHECK: 0/0.25/3/5/12/18/28 %) and optional cost price are copied onto each sale line. The name is unique among active products, and the SKU is unique.
- **`document_sequences`:** gap-free counters per (org, series `invoice` | `credit_note`, financial year). The row is locked by the issuing transaction, so a rollback frees the number.
- **`sales`:** the invoice header, holding number, financial year, sequence, document type (`tax_invoice` | `bill_of_supply`), supply type, payment mode, taxable / CGST / SGST / IGST / round-off / total in paise, and `cost_paise` (null unless every line has a cost). A credit sale links its `credit_transaction_id` (CHECK: credit ⇔ customer + udhaar entry). Further CHECKs require CGST = SGST, the totals to add up, and a round-off within ±50 paise.
- **`sale_items`:** quantity in thousandths, price as entered, the tax-inclusive flag, discount, rate, computed amounts and the cost copied at sale time.
- **`credit_notes`** and **`credit_note_items`:** returns against one invoice. Settlement is `adjust_balance` (with a `payments` row of method `credit_note`) or a refund method. `round_off_paise` is non-zero only on the note that completes a full return.
- **`payments.method = 'credit_note'`:** a non-cash settlement that reuses allocation and reconciliation. It is excluded from payment lists, collections, dashboard "collected", promise fulfilment and behaviour indicators, and shown on statements as an adjustment.
- **Triggers:**
  - Sales and credit notes are immutable. The only permitted update attaches the journal entry once.
  - Items cannot be updated, and nothing can be deleted.
  - Deferred checks: header totals equal their lines; returned quantity never exceeds the quantity sold; credit-note lines belong to the credited invoice.
- **Org columns:** `state_code`, `invoice_prefix`, `credit_note_prefix` (CHECK: 1–4 alphanumeric characters, and the two prefixes must differ), and `round_invoice_totals`.

## Shopkeeper feature pack (migrations 0006–0008)

- **`customer_statements`:** a stored, immutable snapshot of one customer's period statement. It holds the number (`STM/…`), period, opening/udhaar/payments/adjustments/closing in paise, rows as JSON, and a `content_hash`. Monthly statements are unique per (customer, period), so generation is idempotent.
- **`statement_access_tokens`:** customer links. Only the SHA-256 hash of the token is stored, with expiry and `revoked_at`. Public access resolves through the `SECURITY DEFINER` function `statement_token_lookup(hash)`.
- **`voice_entry_sessions`:** a parsed draft (transcript, language, structured result, status `draft/confirmed/cancelled/expired`, the confirmed entry id). No audio column exists.
- **`organizations`:** new columns `address`, `phone`, `gstin`, `credit_warn_pct`, `credit_near_pct` (CHECK 1–99, warn < near), `reminder_offsets int[]` (CHECK range), `reminder_min_gap_days`, `reminder_channel`, `monthly_statements_enabled`.
- **`customers`:** new columns `email`, `reminder_offsets`, `reminder_channel`, `reminders_opted_out_at`, `credit_enabled`, `allow_limit_override`.
- **`customer_disputes`:** a new `statement_id` column, and `credit_transaction_id` is now nullable, so a query can be about a whole statement. A CHECK (`disputes_has_subject`) requires one of the two.
- **`notification_logs`:** new statuses `delivered` and `cancelled`, plus `rule_key` and `delivered_at`. The SECURITY DEFINER function `notification_lookup_by_provider_message` resolves delivery webhooks.
- **`journal_lines.supplier_id`:** the AP sub-ledger link (from 4A).

Statements, tokens and voice sessions have RLS like every tenant table. Generated statements cannot be updated or deleted. Token and voice-session updates are limited by guard triggers to revocation and status changes.

## Row-level security

Every tenant table has `ENABLE` + `FORCE ROW LEVEL SECURITY` with the policy `org_id = app_current_org()`. `app_current_org()` reads the transaction-local `app.org_id` setting, which `db.tenant()` sets on every transaction. The API connects as `flowledger_app`, which is NOSUPERUSER and NOBYPASSRLS and has no DELETE on financial tables.

- `memberships` and `organizations` are also readable for the current `app.user_id` (to list "my businesses").
- `users` and `sessions` are global identity tables without RLS. They hold no financial data.
- Cross-tenant lookups go through two narrow `SECURITY DEFINER` functions:
  - `ack_token_lookup(hash)` resolves a public acknowledgement token to its org.
  - `worker_active_orgs()` lists orgs for background jobs.
  - `statement_token_lookup(hash)` and `notification_lookup_by_provider_message(...)` resolve public statement links and delivery webhooks.

## Planned tables (not yet created)

These belong to Phases 4–6. They will be added as migrations together with the code that uses them. No unused tables are created ahead of time.

`stock_movements` (inventory), `attachments` (invoice and receipt upload), `collection_tasks`, `subscriptions`, `plans`, `customer_contacts` (multiple contacts per customer), `roles`/`permissions` tables (custom roles; today the role → permission matrix lives in code, `packages/contracts/src/permissions.ts`).
