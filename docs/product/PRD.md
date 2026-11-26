# FlowLedger — Product Requirements Document

**Tagline:** Trust people. Protect your money. Grow your business.
**Market:** Indian small businesses (kirana, medical, clothing, electronics, wholesale, small manufacturing, B2B suppliers).
**Status:** v0.1 (MVP definition). Prices and segments are assumptions that still need customer research.

---

## 1. Problem

Indian shopkeepers extend credit (udhaar) on personal trust and record it in notebooks. As a result:

- amounts are forgotten or disputed,
- partial payments are hard to track,
- there is no acknowledgement from the customer,
- nobody can see total exposure, and
- shopkeepers keep extending credit to customers who already owe money.

FlowLedger replaces the notebook with a fast digital ledger. It adds **optional** customer acknowledgement, payment tracking, promises, polite reminders and clear exposure numbers, without adding friction to the trust relationship.

## 2. Product principles

1. **Seconds, not minutes.** An udhaar entry needs only a customer, an amount and a description. Every other field is optional.
2. **Honest records.** Unacknowledged entries are always labelled as unacknowledged. FlowLedger never presents a record as customer-confirmed debt, legal proof, or guaranteed recovery.
3. **Nothing disappears.** Posted financial records are immutable. Corrections are reversals or adjustments and are fully audited.
4. **Private to the shop.** A customer's payment history belongs to that business only. There are no public defaulter lists, no cross-shop sharing, no credit bureau and no opaque scores.
5. **Polite by default.** Reminders are factual and respectful, respect quiet hours, and stop as soon as a balance is cleared.
6. **Deterministic money.** All amounts are integer paise. AI can explain numbers but never computes or posts them.

## 3. Personas

| Persona | Context | Primary need |
|---|---|---|
| **Ramesh, kirana owner** (45, Ludhiana) | Android phone, Hindi/Punjabi, 30–60 credit customers | Record udhaar in 5 seconds and know who owes what |
| **Priya, medical store manager** | Counter staff of 3 | Staff can record credit, but only she can override limits or correct entries |
| **Arjun, wholesale distributor** | 200 retailer accounts, 30-day terms, laptop + phone | Aging, collection priorities, promise tracking |
| **Sunita, cashier / collection executive** | Uses the shop's phone | Record payments and see assigned customer balances, nothing more |
| **Rahul, customer** | Buys groceries on credit | See what he owes, confirm or dispute entries, pay later without registering |

## 4. Key user journeys (MVP)

1. **Onboard:** Owner registers → creates business (name, city, timezone defaults to Asia/Kolkata) → lands on Overview.
2. **Quick udhaar:** Tap "Add Udhaar" → pick or create a customer (name only) → amount → optional due date → Record. Optionally share an acknowledgement link (WhatsApp/SMS/copy).
3. **Acknowledge:** Customer opens a secure link → sees shop, reference, amount, previous and current balance, due date → Confirm / Dispute / Ask for clarification.
4. **Payment:** Customer pays ₹1,000 of ₹2,500 → cashier records the payment (cash/UPI/bank/card + reference) → it is auto-allocated to the oldest open entries (or allocated manually) → the balance drops to ₹1,500.
5. **Promise:** Customer promises ₹1,000 by 25 Nov → if payments don't cover it by then, the promise becomes *missed* and the owner is alerted.
6. **Dispute:** Customer disputes an entry → owner reviews the thread → resolves by *upholding* it (no change) or *correcting* it (reversal + optional replacement entry). The original stays auditable.
7. **Credit limit:** A new entry would take Rahul over ₹5,000 → a warning explains why → depending on policy: warn only, require an override (permission + reason, audited), or block.
8. **Reminders:** A daily job finds due/overdue balances → re-checks the live balance → sends a polite template through a provider (mock in dev) → logs it, idempotently.

## 5. Functional scope

### 5.1 MVP (this build: Phases 2–3 plus a minimal UI and worker)

- Auth: email/password, access + rotating refresh tokens, session revocation, organization membership, granular RBAC (7 roles).
- Customers: quick create (name only), optional phone/address/notes/language/reference/type; verification tier; credit policy fields; search and pagination.
- Udhaar ledger: credit entries with unique reference (`UDH-YYMM-NNNNN` per org); optional due date, items and invoice number; acknowledgement status; reversal/correction.
- Customer statement: opening balance, chronological entries with running balance, totals, overdue amount, last payment, next promise.
- Payments: multi-method, unique reference, idempotency key, FIFO auto-allocation or manual allocation across entries, unapplied (advance) amounts.
- Acknowledgements: secure single-purpose link (hashed token, expiry, replay-safe), staff-assisted, OTP-verified (mock SMS).
- Disputes: raised by customer (via link) or staff; message thread; resolution as upheld or corrected.
- Payment promises: create, auto-evaluate (fulfilled / partially fulfilled / missed), reschedule, cancel.
- Credit limits: amount, max overdue days, max open entries; org policy warn / require_override / block; audited overrides.
- Reminders: rule-based worker with quiet hours, live-balance re-check, idempotent notification log, provider abstraction with a mock provider.
- Audit log for every financial mutation and sensitive action.
- Overview dashboard: total outstanding, overdue, collected today, pending acknowledgements, promises due, recent activity.
- Explainable payment-behaviour indicators (counts and averages, no scores).

### 5.2 Post-MVP (roadmap, not built yet)

Sales and POS, invoices with PDF and GST, receivables aging report, payables/suppliers, expenses, cash-flow forecast, analytics, AI assistant (tool-calling over tenant-scoped deterministic APIs), invoice OCR, payment-gateway collection, the customer portal with login, the super-admin app, subscriptions and billing, Hindi/Punjabi translations, MFA (TOTP), WhatsApp/SMS production providers.
See `docs/ROADMAP.md`.

## 6. Non-functional requirements (targets, to be verified)

| Area | Target |
|---|---|
| Latency | p95 < 500 ms for dashboard/ledger APIs on pilot workloads |
| Integrity | Every multi-step financial mutation runs in one DB transaction; journal entries must balance (enforced by a DB trigger) |
| Idempotency | Payment creation and background jobs are idempotent (unique keys) |
| Isolation | No cross-tenant access: enforced in the app layer **and** by Postgres RLS |
| Concurrency | Concurrent payments against one customer serialize on a customer row lock |
| Availability | Provider outages degrade gracefully (logged failures, retries, no false "sent") |
| Accessibility | WCAG 2.1 AA contrast; labelled inputs; keyboard reachable; status never conveyed by colour alone |
| Localization | Copy keyed for i18n; INR formatting with Indian digit grouping; DD MMM YYYY dates; business-local dates separate from UTC timestamps |

## 7. Assumptions

- A1. Amounts are stored as integer paise (`BIGINT`). The largest single entry is ₹10 crore; balances fit easily in JS safe integers (±₹90 trillion).
- A2. Balances are measured from the business's perspective: *debit* = customer owes more (udhaar given); *credit* = customer owes less (payment, reversal). A positive balance means "customer owes you"; a negative balance is an advance.
- A3. Business-local dates (`transaction_date`, `due_date`, `promised_date`) are stored as `DATE` in the org's timezone. Event times are `timestamptz` in UTC.
- A4. Phone-OTP verification proves control of a number only. It is never shown as identity verification.
- A5. In the MVP the customer acknowledges through a link without an account. Portal accounts come later.
- A6. One branch per organization in the MVP. The schema supports many.

## 8. Risks

| Risk | Mitigation |
|---|---|
| Messaging regulation (TRAI DLT, WhatsApp template approval, consent) | Provider abstraction; templates are stored and versioned; consent flag per customer; nothing is sent from dev |
| Being perceived as a credit bureau or harassment tool | No sharing across orgs, no scores, polite templates only, quiet hours, opt-out |
| Shopkeepers won't adopt if entry is slow | Quick-entry screen with 3 required fields; measure time-to-record |
| Floating-point or rounding bugs | Integer paise end to end; domain functions are property-tested |
| Tenant data leak | App-layer org scoping + RLS + automated cross-tenant tests |
| Acknowledgement link forwarded or replayed | Hashed random token, expiry, single action, rate limit, audit |
| Legal over-claiming | UI copy reviewed: "acknowledged by customer via link", never "legally verified" |
