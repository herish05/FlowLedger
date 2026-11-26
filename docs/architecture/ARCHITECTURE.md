# FlowLedger — Architecture

## 1. System context

```mermaid
flowchart LR
  Owner[Owner / Staff<br/>browser, mobile web] -->|HTTPS, cookies| Web[apps/web<br/>Next.js 15]
  Customer[Customer<br/>ack link] -->|HTTPS| Web
  Web -->|REST /api/v1| API[apps/api<br/>NestJS 11]
  API --> PG[(PostgreSQL 16<br/>RLS)]
  API --> Redis[(Redis 7)]
  Worker[apps/worker<br/>BullMQ] --> PG
  Worker --> Redis
  Worker --> Msg[Messaging provider<br/>mock / SMS / WhatsApp]
  API -. future .-> AI[apps/ai-service<br/>FastAPI]
  Admin[apps/admin<br/>future] -. separate auth .-> API
```

## 2. Repository layout

```
flowledger/
  apps/
    api/          NestJS REST API (auth, tenancy, udhaar engine)
    web/          Next.js app: business app + public acknowledgement pages
    worker/       BullMQ workers: reminders, promise evaluation
  packages/
    domain/       Pure TS financial logic: money, ledger, allocation, credit policy, promises, reminders, dates
    contracts/    Zod request/response schemas, permissions, roles, error codes (shared by api + web)
    database/     Drizzle schema, SQL migrations (incl. RLS + triggers), db client, seed
  infrastructure/ docker, monitoring (future), deployment (future)
  docs/           product, architecture, database, api, security, testing
```

`admin/` and `ai-service/` are not created yet: an empty scaffold would be a placeholder, which the coding rules forbid. They are scheduled in the roadmap.

## 3. Layering inside the API

```
Controller (HTTP, zod validation, @RequirePermission)  →  thin
Service    (use case: orchestration, transactions, audit) →  apps/api/src/modules/*
Domain     (pure functions, no I/O)                       →  packages/domain
Repository (Drizzle queries inside a tenant transaction)  →  packages/database
```

Business rules live in `packages/domain` (unit-tested without a database). Services call domain functions and persist the results atomically.

## 4. Request lifecycle and tenancy

1. `AuthGuard` verifies the access JWT (HS256, 15 min) from the `fl_at` httpOnly cookie or a Bearer header.
2. `TenantGuard` reads the org from the route `/orgs/:orgId/...`, loads the **membership** (`user_id`, `org_id`, `status=active`) and its role.
3. `PermissionGuard` checks `@RequirePermission('udhaar.create')` against the role's permission set (`packages/contracts/src/permissions.ts`).
4. The service runs work through `db.tenant(orgId, userId, fn)`. This opens a transaction as the non-superuser `flowledger_app` role and executes `set_config('app.org_id', orgId, true)`. RLS policies on every tenant table restrict rows to `org_id = current_setting('app.org_id')::uuid`.
5. Every query also filters by `org_id` explicitly, so isolation holds twice (defence in depth).

Public acknowledgement endpoints have no session. They resolve the org from the hashed token through a `SECURITY DEFINER` lookup function, then continue inside a tenant transaction for that org.

## 5. Financial model

### 5.1 Two views, one transaction

- **Sub-ledger (operational):** `credit_transactions` (udhaar entries, reversals, adjustments), `payments`, `payment_allocations`. This answers "which entries are open, how much of each has been paid".
- **General ledger (double entry):** `journal_entries` + `journal_lines` over `financial_accounts` (Accounts Receivable, Sales/Credit Sales, Cash, Bank/UPI, Customer Advances). Every posting writes both views in **the same DB transaction**.

A deferred constraint trigger rejects any journal entry where Σdebit ≠ Σcredit.

| Event | Journal |
|---|---|
| Udhaar given ₹850 | Dr Accounts Receivable (customer) 850 / Cr Credit Sales 850 |
| Payment ₹500 cash | Dr Cash 500 / Cr Accounts Receivable (customer) 500 |
| Reversal of ₹850 entry | Dr Credit Sales 850 / Cr Accounts Receivable (customer) 850 |
| Supplier bill ₹42,500 | Dr Purchases / Cr Accounts Payable (supplier) |
| Supplier payment by NEFT | Dr Accounts Payable (supplier) / Cr Bank & UPI |
| Expense ₹2,450 by UPI | Dr Operating Expenses / Cr Bank & UPI |
| Opening cash ₹25,000 + bank ₹85,000 | Dr Cash, Dr Bank / Cr Opening Balance Equity |

Customer balance = opening balance + Σ udhaar − Σ payments − Σ reversals. This is computed from the sub-ledger and cross-checked against AR journal lines in tests.

### 5.2 Allocation

- Payments are auto-allocated FIFO by `(due_date NULLS LAST, transaction_date, created_at)` unless the user specifies allocations.
- Allocations never exceed an entry's open amount or the payment's remaining amount (enforced in the domain and re-checked under lock).
- Any remainder stays as **unapplied** (a customer advance) and is auto-applied to future entries.
- Concurrency: every mutation for a customer takes `SELECT … FOR UPDATE` on the customer row first, so concurrent payments serialize.

### 5.3 Corrections

Posted entries are never updated in their financial fields and never deleted. A correction:

1. creates a `reversal` credit transaction linked to the original (`reverses_id`) and marks the original `status = reversed`;
2. voids the original's allocations (`voided_at`, reason), so that payment money becomes unapplied again;
3. optionally creates the corrected replacement entry;
4. re-runs auto-allocation;
5. writes an audit log entry.

### 5.4 Idempotency

- `POST /payments` requires an `Idempotency-Key` header. `idempotency_records(org_id, key)` is unique and stores the request hash and response. A replay with the same body returns the stored response; the same key with a different body returns `409`.
- Optional `external_reference` (UPI UTR / bank ref) is unique per org and method, which prevents duplicate imports.
- Notification sends: `notification_logs(org_id, dedupe_key)` is unique, e.g. `reminder:{customerId}:{ruleKey}:{localDate}`.

## 6. Acknowledgement security

- Token: 32 random bytes, base64url. Only `sha256(token)` is stored.
- Default expiry is 14 days. One terminal action (confirm/dispute) per token; later attempts get `410 Gone`.
- Viewing shows only the data for that transaction plus the customer's current balance at that shop.
- Rate limited per IP. Every view and action is audited (with IP hash and user agent).
- OTP flow: a 6-digit code, stored hashed, 5 attempts, 10-minute expiry, sent through the messaging provider (mock in dev).

## 7. Background jobs (apps/worker)

| Queue / job | Schedule | Idempotency |
|---|---|---|
| `promises.evaluate` | hourly | Pure status transition computed from payments; re-running gives the same result |
| `reminders.scan` | every 30 min | Enqueues `reminders.send` with jobId = dedupe key |
| `reminders.send` | on demand | Re-checks the live balance; `notification_logs` unique dedupe key; respects quiet hours |

Provider failures are recorded as `failed` with an error. BullMQ retries with exponential backoff, and a send is only marked `sent` after the provider accepts it.

## 8. Key decisions (ADR summary)

| # | Decision | Rationale |
|---|---|---|
| 001 | pnpm monorepo; packages compiled to CommonJS with `tsc` | Simple and fast; Nest runtime compatible; no extra build orchestrator needed yet |
| 002 | **Drizzle ORM** over Prisma | Explicit SQL control for RLS `set_config` per transaction, `FOR UPDATE`, window functions; hand-written SQL migrations for policies and triggers |
| 003 | Integer paise (`BIGINT` in DB, JS `number` guarded by `Number.isSafeInteger`) | Exact arithmetic without bigint JSON friction; the guard throws on overflow; SQL sums are cast and re-validated |
| 004 | Zod 4 contracts shared by API and web; OpenAPI generated from them with `z.toJSONSchema` | Single source of truth for validation and docs |
| 005 | JWT access (15 min) + opaque rotating refresh tokens (30 days, hashed, family-based reuse detection) in httpOnly cookies | Session revocation, theft detection, no tokens in JS |
| 006 | Pinned previous stable majors (TS 5.9, Nest 11, Next 15.5, Vitest 3.2) | Newer majors (TS 7, Nest 12, Next 16) are too recent to verify here |
| 007 | RLS as defence in depth with a dedicated non-owner DB role | Even a missed `WHERE org_id` cannot leak data |
| 008 | Mock messaging provider by default | No credentials available; real providers plug into the `MessagingProvider` interface |
