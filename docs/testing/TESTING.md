# FlowLedger — Testing

```bash
pnpm db:up              # Postgres :55432 + Redis :56379 (docker compose)
pnpm test               # builds packages, runs every workspace test suite
scripts/backup-restore-check.sh      # backup/restore drill against the dev database
```

| Suite | Location | Runs against | Count |
|---|---|---|---|
| Domain (money, dates, statement, allocation property test, credit policy, promises, reminders, behaviour, recurrence, cash-flow projection) | `packages/domain/src/*.test.ts` | pure functions | 37 |
| Contracts (validation, role matrix) | `packages/contracts/src/contracts.test.ts` | pure | 4 |
| API integration (real HTTP pipeline, real Postgres, **restricted app role so RLS is live**) | `apps/api/test/*.test.ts` | `flowledger_test` DB | 54 |
| Messaging mock provider | `packages/messaging/src/messaging.test.ts` | pure | 3 |
| Worker jobs (reminders, promises) | `apps/worker/test/jobs.test.ts` | `flowledger_worker_test` DB | 7 |
| Backup / restore drill | `scripts/backup-restore-check.sh` | dev DB → scratch DB | 1 |

Integration tests never mock the database. Messaging uses the in-process `MockMessagingProvider`. It can simulate an outage and exposes its outbox, which is how tests read OTP codes.

## Required scenarios → tests

| # | Scenario | Test |
|---|---|---|
| 1 | Customer without phone | `udhaar-ledger.test.ts` › Scenario 1 |
| 2 | Unacknowledged credit entry stays pending | › Scenario 2 + statement |
| 3 | Customer acknowledges (link, OTP, staff-assisted) | `ack-disputes-promises.test.ts` › Scenario 3 |
| 4 | Customer disputes; resolution by correction / upheld / clarification | › Scenario 4 |
| 5 | Partial payment (₹2,500 − ₹1,000 = ₹1,500) | `udhaar-ledger.test.ts` › Scenarios 5, 6, 7 |
| 6 | Full settlement | › Scenarios 5, 6, 7 |
| 7 | One payment across multiple entries (FIFO by due date) | › Scenarios 5, 6, 7 |
| 8 | Duplicate payment (same key → replay; different body → 409; same UPI UTR → 409) | › Scenario 8 |
| 9 | Credit limit warn / require_override / block | › Scenario 9 |
| 10 | Missed payment promise | `ack-disputes-promises.test.ts` › Scenario 10; `worker/jobs.test.ts` › promise evaluation |
| 11 | Correction (reversal + replacement, payments released and re-applied; DB refuses edits/deletes; unbalanced journal rejected) | `udhaar-ledger.test.ts` › Scenario 11 |
| 12 | Cross-tenant access (HTTP 404 + RLS read/write isolation) | `security.test.ts` › Scenario 12 |
| 13 | Unauthorized staff action | › Scenario 13 |
| 14 | Reminder after customer already paid | `worker/jobs.test.ts` › Scenario 14 |
| 15 | Messaging provider down | `worker/jobs.test.ts` › Scenario 15; `ack-disputes-promises.test.ts` › Scenario 15 (OTP) |
| 16 | Background job executed twice | `worker/jobs.test.ts` › Scenario 16, promise evaluation |
| 17 | Concurrent payments on one balance (and concurrent same-key duplicates) | `udhaar-ledger.test.ts` › Scenario 17 |
| 18 | Backup restored successfully | `scripts/backup-restore-check.sh` |

Every ledger scenario ends with `assertLedgersAgree`. It checks that the AR control account (double entry) equals the sub-ledger balance and that no journal entry is unbalanced.

## Phase 4A coverage (`apps/api/test/payables-expenses-cash.test.ts`)

- **Suppliers:** GSTIN format and uniqueness.
- **Bills:** due date defaults from payment terms; duplicate bill number rejected; immutable in the DB.
- **Supplier payments:** FIFO by due date and partial payment; the statement and the AP control account agree; idempotent replay; duplicate UTR/NEFT rejected; an advance settles the next bill; reversing a bill frees its payment.
- **Expenses:** category totals net out reversals; recurring schedules never auto-post and each period can be recorded only once; paused schedules are refused.
- **Roles:** a cashier can record petty expenses but cannot reverse them, and cannot see payables or cash flow.
- **Cash flow, actual:** reconciles the opening balance, collections, supplier payments and expenses, with a cash/bank split. Replacing the opening balance keeps history.
- **Cash flow, forecast:** exact projected balances and low point; overdue amounts are excluded and stated in the assumptions.
- **Isolation:** cross-tenant access to suppliers and bills returns 404.
- **Global invariant:** `scripts/ledger-integrity.sql` returns zero violations over the entire test database. It covers both AR and AP control accounts, payment reconciliation on both sides, expenses and journal balance.

## Shopkeeper feature pack coverage

API: `apps/api/test/feature-pack.test.ts`. Worker: `apps/worker/test/jobs.test.ts`. Domain: `packages/domain/src/features.test.ts`. Numbers in test names follow the brief's scenario list.

| Area | What is proven |
|---|---|
| QR acknowledgement | The QR encodes the secure link. Scan → view → confirm works. Expired links and concurrent replays are rejected (exactly one confirm). Revocation kills a QR. Clarification is never acknowledgement, and the customer can still confirm later. |
| Credit limits | Utilisation shown before saving (₹4,200 of ₹5,000 = 84 %, approaching). An override is refused when the customer disallows it, even for a manager. Concurrent entries cannot pass a blocking limit. Voice confirmation also goes through the limit. |
| Reminders | The upcoming projection follows the live balance. Full payment cancels queued reminders. Opt-out cancels pending reminders and removes them from the schedule. The customer schedule overrides the business default, and the minimum gap is respected. Pause, cancel and retry work. Webhooks are signature-verified, time-boxed and idempotent. The worker sends email and uses the Punjabi template for Punjabi customers. |
| Statements | Opening, credit, payments, adjustments and closing match the ledger. The PDF renders. The worker creates last month's statement once per customer even if it runs twice. A link opens only its own statement. Customers can query an entry or the whole statement. Links expire and can be revoked. |
| Voice | A Punjabi command produces a reviewable draft with the customer selected (including the nukta surname ਸ਼ਰਮਾ), and nothing is posted before confirm. A name shared by two customers requires a manual choice. Ambiguous amounts are not guessed. A double or concurrent confirm records one entry. Cancelled, expired, payment-type and other users' drafts never post. Audio is accepted in memory and odd formats are rejected. Domain tests cover number words, scripts and transliteration. |
| Isolation | Another business cannot see statements, voice drafts, credit or reminders. |

## Sales, invoices and reports coverage

API: `apps/api/test/sales-invoices.test.ts` (19 tests) and `apps/api/test/reports-analytics.test.ts` (9 tests). Domain: `packages/domain/src/gst.test.ts` and `analytics.test.ts`.

| Area | What is proven |
|---|---|
| GST registration | Without a GSTIN: bill of supply, GST refused, and no number consumed by the failed attempt. GSTIN, state code and prefix validation. |
| GST maths | MRP-inclusive lines give exact totals with CGST = SGST. Fractional quantities. Rupee round-off. IGST for inter-state B2B. Journals are balanced (cash or bank / 4000 / 2100). |
| Numbering | Gap-free and unique under 6 concurrent sales. Idempotent replays return the same invoice, and a reused key with a different body is refused. |
| Credit sales | An udhaar entry is created (ack pending, balance, GST-split journal). Status moves unpaid → partially paid → paid, and overdue is reported. Credit limits block, with a full rollback. The entry cannot be corrected around the invoice. |
| Credit notes | A partial then full return reverses GST exactly and gives back the round-off. Over-returning is refused. A return after payment leaves an advance that settles the next sale. Notes are idempotent. Cash refunds are journalled. A walk-in sale cannot be adjusted against a balance. The statement shows a credit note as an adjustment, never a payment. |
| Documents | Invoice and credit-note PDFs render, including Devanagari. CSV export neutralises formulas. |
| Safety | Roles (cashier sells but cannot return; viewer cannot sell). The database refuses edits and deletes. Cross-tenant access returns 404. The integrity script now also checks GST output, invoice journals and credit-sale amounts. |
| Reports | All five sales groupings add up to the same net. Exact GST by rate net of credit notes, with B2B/B2C counts. Aging buckets with priority reasons, and a dispute lowers priority. Collections exclude credit notes. Analytics checks collection rate inputs, concentration, exact gross profit (₹210 at a 15 % margin), and a refusal to show profit when costs are missing. Role and tenant isolation. |

## Account security coverage

`apps/api/test/auth-security.test.ts` and `apps/api/test/totp.test.ts`:
- TOTP matches the RFC 6238 test vectors; secrets are encrypted at rest.
- **Password reset:** no account enumeration, single use, every session revoked, 3-per-hour limit.
- **Password change:** other devices are signed out.
- **MFA lifecycle:** setup, enable and disable. Login yields a challenge with no cookies. A code cannot be replayed. Recovery codes are one-time and tolerate formatting differences. Five wrong codes kill the challenge. A password reset keeps MFA on, and every step is recorded in the security history.

## Online payments coverage

`apps/api/test/online-payments.test.ts` (3):
- **Before confirmation:** starting a payment changes nothing; overpaying is refused; forged signatures and stale timestamps are rejected.
- **Confirmation:** a signed confirmation records exactly one UPI payment, and replays are idempotent. Amount mismatches and provider failures are never recorded and are audited.
- **Scope:** a customer can pay only on their own accounts, and the ledger invariants hold.

The test-side changes for email verification are in `auth-security.test.ts` and `data.test.ts`.

## Data rights, staff MFA and metrics coverage

- **Data rights** (`apps/api/test/data.test.ts`):
  - **Export:** the manifest lists all 12 datasets. CSVs have amounts in rupees, a BOM and formula escaping. Exports are audited, refused for cashiers, and tenant-isolated.
  - **Erasure:** refused while money is owed, with the wrong name, or while a dispute is open. When it succeeds, personal details are gone (also from audit summaries and exports), the financial entry remains, and the ledger invariants still hold.
- **Staff MFA** (`auth-security.test.ts`): turning on "require MFA" needs the owner's own MFA. Staff are blocked until they enable it, and their account settings stay reachable.
- **Metrics** (`metrics.test.ts`): 404 without the token, route-pattern labels, no ids in the output, and unknown paths collapsed into one label.

## TrustScore coverage

Domain (`packages/domain/src/trust.test.ts`):
- Evidence levels; grace periods; recency decay; returns are neutral.
- No score without enough data. An open dispute never changes the score. Unconfirmed overdue is never scored.
- Results are deterministic, with explanations in en/hi/pa.

API (`apps/api/test/trust.test.ts`, 9):
- **Shop view:** per-entry evidence, unconfirmed overdue shown separately, the disclaimer and the decision notice.
- **Insufficient data:** no score is given.
- **Snapshots:** immutable, and written only on change.
- **Languages:** Hindi and Punjabi factors.
- **Customer's profile:** combined across shops. Disputes make an entry stop counting at once; whole-account disputes work; correction history is kept.
- **Business share:** preview and consent are required. The recipient sees only the summary (no shop names, phone or references). Other businesses get 404 and cashiers 403. Access history is shown, and revocation works.
- **Link share:** works until revoked (410 after). Consent records are immutable in the database.
- **Grace period:** within grace counts as on time; with zero grace it's late; out-of-range values are rejected.

## Attachments coverage

`apps/api/test/attachments.test.ts` (6):
- **Downloads:** a real PDF round-trips byte-for-byte with sandboxed download headers, and a Devanagari file name is kept while path traversal is stripped.
- **File checks:** a spoofed type is refused (415). A PNG sent as octet-stream is detected. Empty bodies are refused (400) and oversized ones too (413).
- **Malware:** an infected file is refused (422), never stored, and audited.
- **Permissions and isolation:** each record type's own permissions apply (a cashier can attach to an expense but not to a supplier bill). Tenant isolation holds, the record must exist, rows are immutable in the database, and removal hides a file but keeps it.
- **ClamAV client:** the INSTREAM protocol is tested against a fake clamd (clean, infected, unreachable).

Docker images were built and smoke-tested locally:
- **API:** health and login work, with fonts present, running as non-root.
- **Migrate:** the job applies migrations.
- **Worker:** starts.
- **Web:** pages and static assets are served, along with `robots.txt`.

## Platform administration coverage

`apps/api/test/admin.test.ts` (11):
- **Access:** the admin surface is invisible to normal users, MFA is required, and the API cannot create admins.
- **Business listing:** no amounts or customer names. Suspension locks staff out and appears in the owner's audit log.
- **Plans:** a new business starts on a Starter trial, and only superadmins change plans.
- **Users:** disabling signs the user out everywhere; admins are protected from changes through the API.
- **Usage and health:** health output contains no secrets.
- **Flags and settings:** a flag can be piloted for one business; platform settings save.
- **Abuse reports:** filed by shops, reviewed by admins.
- **Support access:** the full grant lifecycle (request → approve → read-only view → revoke/deny). The owner sees each step, and an admin cannot use another admin's grant.
- **Platform audit log:** append-only.

## Customer portal coverage

`apps/api/test/portal.test.ts` (12):
- **OTP:** no enumeration, attempt limit, single use, 5 codes per hour.
- **Session isolation:** staff and portal sessions don't work on each other's routes.
- **Accounts:** across shops, with the per-shop portal switch. Ledger and balances. The UPI link uses the exact amount and is never treated as payment.
- **Actions:** acknowledgement supersedes links; dispute and correction requests reach the shop; contact updates never change the phone number.
- **Receipts:** only for the customer's own payments, also from the staff side.
- **Isolation:** other people's accounts, archived records, logout. The ledger invariants still hold afterwards.

## Financial assistant coverage

`apps/api/test/assistant.test.ts` (19) and `packages/domain/src/assistant.test.ts`:
- All eight master-prompt questions are answered with exact amounts. Expected money is labelled "expected" and overdue amounts are excluded.
- Customer lookup by name, including Devanagari. Out-of-scope questions get suggestions.
- A stub AI answer is accepted when its amounts verify, discarded when it invents one, and replaced by the calculated answer when the provider fails. The AI is offered only permitted, read-only tools.
- Collection drafts: correct language and facts, no threats, never sent, sendability reported, refused when nothing is owed, firm drafts refused while a dispute is open.
- Business summary. Role restrictions. Audit entries without answers. Tenant isolation.
- Domain: intent detection in en/hi/pa and Hinglish, period parsing, rupee extraction and the amount guard.

## Browser end-to-end tests

`e2e/` uses Playwright with the system Google Chrome, on a phone viewport (Pixel 7) and desktop. Run it against a running stack with `pnpm e2e`. Set `E2E_API_LOG` to the dev API log so the portal test can read the mock OTP SMS. One shop is created per run (sign-up is rate limited).
- **Core flow (through the UI):** sign up, add udhaar for a new customer, then record a part payment, which updates the balance.
- **Language:** switching to Hindi and Punjabi persists across a reload.
- **Acknowledgement link:** a customer confirms an entry on their own device with no account, and the shop sees it as acknowledged by link.
- **Customer portal:** OTP sign-in, then confirming an entry.
- **Access:** signed-out users are redirected, and the admin panel is invisible to shop owners.

- **Corrections:** settle with a discount, undo it and the payment, and return an advance.
- **Lost reply:** the server saves an udhaar but the phone never hears back; trying again does not save it twice.

18 tests pass locally (9 per viewport), plus the sign-up step. CI has an `e2e` job, which has not run on GitHub yet.

## Not covered yet

- Browser end-to-end coverage of sales, reports, TrustScore sharing and the admin panel (the e2e suite covers the core flows only).
- Email is tested against a small local SMTP server, not a real mail account. SMS, WhatsApp and speech have no real provider.
- Load testing (k6) against the 500 ms p95 target.
- Restore drill against a production-like volume.

## Checking translations

From `apps/web`:

- `node scripts/i18n-check.mjs`: phrases missing in Hindi or Punjabi (must be 0).
- `node scripts/i18n-hardcoded.mjs`: English written straight into a screen. What it still lists is intended: tax words (GST, HSN), units, sample values and language names.

Texts the API sends in English are translated through `src/lib/server-text.ts`. The assistant's answers and the audit log are still English.
