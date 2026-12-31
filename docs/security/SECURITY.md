# FlowLedger — Security model

## Threats considered

| Threat | Control | Verified by |
|---|---|---|
| Business A reads or changes business B's data | Org-scoped routes, membership check per request, explicit `org_id` filters, **Postgres RLS** with a non-bypass app role. Non-members get `404`, not `403`. | `apps/api/test/security.test.ts` (scenario 12) |
| Staff exceeds their role | Permission per route (`@RequirePermission`), extra in-service checks (opening balance, dispute correction, credit override) | security test (scenario 13) |
| Silent tampering with financial history | DB triggers forbid UPDATE of financial columns and DELETE of financial rows. Corrections are reversals. Audit log is append-only. | `udhaar-ledger.test.ts` (scenario 11) |
| Double-posting a payment | `Idempotency-Key` required; unique `(org, method, external_reference)`; customer row lock | scenario 8, 17 |
| Stolen refresh token | Hashed opaque tokens, rotation, reuse detection revokes the whole family, server-side revocation checked on every request | refresh rotation test |
| CSRF | SameSite=Lax httpOnly cookies + mandatory `X-Requested-With: flowledger` on state-changing requests + CORS allow-list | security test |
| Brute force | Throttling (global 300/min; login 10/min; register 5/min; public link 10–30/min); argon2id (19 MiB, t=2) | — |
| Ack link guessing or forwarding | 256-bit random token, only SHA-256 stored, 14-day expiry, one terminal action, older links revoked on re-issue, shows only that entry + balance at that shop, every view and action audited | ack tests |
| OTP abuse | 6 digits, HMAC-hashed with server secret, 10-min expiry, 5 attempts then locked, 3 sends per entry per hour, code never stored in logs | OTP tests |
| Leaking tokens in logs | pino redacts `authorization`, `cookie`, `set-cookie`; `/public/ack/:token` URLs are masked; web sets `Referrer-Policy: no-referrer` | — |
| Enumeration via login | Same message for unknown email and wrong password; dummy argon2 verify equalises timing | security test |
| Over-claiming legal weight | UI and API never label phone OTP as identity verification; unacknowledged entries are always shown as pending | contracts + UI copy |

## Authentication

- Access token: JWT HS256, 15 min, cookie `fl_at` (httpOnly, SameSite=Lax, Secure in production) or `Authorization: Bearer`. Claims: `sub`, `sid` (session family), `iss`, `aud`.
- Refresh token: 256-bit opaque, cookie `fl_rt` scoped to `/api/v1/auth`, 30 days, stored hashed. Each refresh rotates it. Presenting an already-rotated token more than 15 s after rotation revokes the family. The grace window exists so two open tabs refreshing at once don't log each other out.
- Every authenticated request checks that the session family is still live and the user is still active. Logout, "sign out everywhere" and member disablement therefore take effect immediately.
- **Two-step verification (TOTP, RFC 6238):** works with any authenticator app.
  - **Setup:** the secret is stored encrypted with AES-256-GCM, bound to the user id. The key comes from `MFA_ENCRYPTION_KEY`, which is required in production. MFA turns on only after a code from the app is confirmed.
  - **Codes:** one step of clock drift is allowed. Each accepted time step is recorded, so a code can never be replayed.
  - **Login:** with MFA on, the password step returns an opaque challenge (5 minutes, at most 5 attempts, single use) and no session. Ten one-time recovery codes are shown once and stored as SHA-256 hashes.
  - **Turning it off:** needs the password and a fresh code. A password reset does not turn MFA off.
- **Email verification:**
  - **Link:** sign-up sends a link with a 256-bit token, stored hashed, valid 24 hours and single-use. Resends are limited to 3 per hour.
  - **Status:** the session reports `emailVerified`.
  - **Export:** business data export requires a verified email, so a mistyped address can never receive it.
- **Password reset:** the request endpoint answers identically whether or not the account exists, and sends at most 3 links per account per hour. The link is a 256-bit token stored hashed, valid 30 minutes and single-use (claimed atomically). Completing a reset invalidates the other links and signs out every session. The email states that FlowLedger never asks for a password, OTP or UPI PIN.
- **Password change:** needs the current password, refuses an unchanged password, and signs out other devices while keeping the current one.
- **Security history:** account events (resets, MFA changes, failed second steps) are kept in the append-only `user_security_events` table, with IPs stored only as keyed hashes.

## Authorization matrix (summary)

| Permission | owner | admin | accountant | manager | cashier | collection exec | viewer |
|---|:-:|:-:|:-:|:-:|:-:|:-:|:-:|
| read customers / udhaar / payments | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| dashboard | ✓ | ✓ | ✓ | ✓ | | | ✓ |
| create customer / udhaar | ✓ | ✓ | | ✓ | ✓ | | |
| record payment | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | |
| override credit limit | ✓ | ✓ | | ✓ | | | |
| correct entry | ✓ | ✓ | ✓ | ✓ | | | |
| resolve dispute | ✓ | ✓ | ✓ | ✓ | | | |
| credit limits | ✓ | ✓ | | ✓ | | | |
| suppliers / payables / cash flow (read) | ✓ | ✓ | ✓ | ✓ | | | ✓ |
| record bill, pay supplier | ✓ | ✓ | ✓ | ✓ | | | |
| record expense | ✓ | ✓ | ✓ | ✓ | ✓ | | |
| reverse bill or expense, manage schedules | ✓ | ✓ | ✓ | ✓ | | | |
| set opening cash balance | ✓ | ✓ | | | | | |
| products (edit) | ✓ | ✓ | ✓ | ✓ | | | |
| sell / issue invoice | ✓ | ✓ | | ✓ | ✓ | | |
| issue credit note (return) | ✓ | ✓ | ✓ | ✓ | | | |
| sales, invoices, reports, analytics (read) | ✓ | ✓ | ✓ | ✓ | sales only | | ✓ |
| audit log | ✓ | ✓ | ✓ | | | | |
| team / settings | ✓ | ✓ | | | | | |

Source of truth: `packages/contracts/src/permissions.ts`.

## Data protection

- **Phone numbers:** stored for messaging only, masked in logs (`+91******3210`). Reminders require explicit `contact_consent`.
- **No cross-business sharing:** payment behaviour indicators are computed per org from that org's own records only. There is no score, no shared list and no export to other businesses.
- **Secrets:** env vars only, validated at boot (`JWT_ACCESS_SECRET` ≥ 32 chars; `COOKIE_SECURE` must be true in production). `.env` is git-ignored.

## Shopkeeper feature pack controls

- **Customer-facing links (ack QR, statements):** a 256-bit random token is sent to the customer, and only its SHA-256 hash is stored. Links have an expiry and can be revoked. Unknown tokens return 404 and expired or revoked ones return 410. A statement link exposes only that statement, never other customers or entries. Public endpoints are rate limited.
- **Acknowledgement honesty:** only the customer's own action on the link records an acknowledgement. "Request clarification" and statement queries are recorded as such and never count as acknowledgement. A statement PDF states that it is not an acknowledgement.
- **Voice:** the parser only produces a draft. The ledger is written solely by an explicit confirm from an authorised user, idempotent and under the same permission and credit-limit checks as manual entry. Drafts expire, and a user cannot confirm another user's draft. Audio is held in memory only (max 2 MB, `audio/*`) and is never written to disk or the database. No LLM writes to the ledger.
- **Delivery webhooks:** the only route exempt from the CSRF header. They require an HMAC-SHA256 signature over a timestamp and the raw body with `MESSAGING_WEBHOOK_SECRET` (≥ 32 chars; the endpoint is disabled when unset). Stale timestamps are rejected, and processing is idempotent.
- **Reminders:** sent only with contact consent. Opt-out is honoured immediately (queued messages are cancelled). The live balance is re-checked before every send, so a settled customer is never reminded.
- **Credit overrides:** need the override permission and are refused outright when the customer is marked "no override". Every override is audited.

## Sales, invoices and reports controls

- Issued invoices and credit notes are immutable in the database. Corrections happen only through credit notes, and the udhaar entry behind an invoice refuses direct correction.
- A business without a GSTIN cannot charge GST (`GST_NOT_REGISTERED`). Its documents are labelled "Bill of supply".
- Invoice and credit-note numbers are gap-free per financial year, so numbers cannot be silently skipped or reused.
- CSV exports prefix cells that start with `= + - @` (and tab or CR) with a quote, preventing formula injection when opened in a spreadsheet.
- PDFs and CSVs are sent with `Cache-Control: private, no-store`.
- Reports run inside the tenant transaction (RLS). Analytics never shows profit without complete cost data, and "Gross profit" is never derived from revenue alone.

## Online payments

- **Starting a payment:** this only creates a `payment_intent` (status `created`), and the balance doesn't change. The customer pays inside the provider's or UPI app's own screens. FlowLedger never sees or collects a UPI PIN, card number or bank password.
- **Recording a payment:** happens only on the provider's server-to-server webhook.
  - **Authenticity:** HMAC-SHA256 over the timestamp and raw body, compared in constant time; stale (more than 5 minutes) or unsigned webhooks get 401. The order resolves to its business through the `payment_intent_lookup` SECURITY DEFINER function (ids only).
  - **Single settlement:** the intent row is locked, a settled intent never changes again (DB trigger), and replays are no-ops.
  - **Amount check:** a reported amount different from the intent is refused, audited and never partially trusted.
  - **Who records it:** a disabled system account (`system@flowledger.internal`, no usable password) records the payment, with method `upi` and the provider's payment id as the reference.
- **Mock provider:** the development mock checkout is unavailable unless `PAYMENT_PROVIDER=mock` and `NODE_ENV` is not production.

## Data rights, staff MFA and metrics

- **Export:** `settings.manage` only. Every export is audited, and CSV cells are formula-escaped.
- **Erasure:** `settings.manage` and the exact customer name. Erasure is refused while a balance or advance exists or a dispute is open.
  - **How it runs:** redaction goes through one SECURITY DEFINER function (`erase_customer_pii`), because ledgers, messages and audit rows are otherwise immutable. The function is narrow: it only blanks personal fields and the customer's name text.
  - **What's left:** the erasure itself is audited with no personal data in the record. Accounting records are kept, anonymised.
- **Require MFA:** when an owner turns it on, every org-scoped request from a member without MFA is refused with `MFA_REQUIRED`. Account and security routes stay reachable so members can turn MFA on. The person enabling the setting must already have MFA.
- **Metrics:** the endpoint answers 404 unless `METRICS_TOKEN` is set and presented, compared in constant time. Labels use route patterns and a catch-all for unknown paths, so no ids or user input ever become labels.
- **Attachments in production:** stored on a dedicated volume (`uploads`) that must be included in backups.

## TrustScore controls

- **Scoring and claims:** scoring is deterministic and versioned (no AI). Every response carries the "not a CIBIL score" disclaimer. A shop's view uses only its own records, and other shops' data appears only through a share the customer made.
- **Sharing:** shares need explicit consent (`consent: true`), and the exact consent text is stored. Share rows are immutable apart from a single revocation, and access logs are append-only. Link tokens are 256-bit and stored hashed. Expired or revoked links return 410, and the public endpoint is rate limited.
- **Who sees shared profiles:** only roles with `customers.manage_credit` in the recipient business. Other businesses get 404. Business share codes resolve only to a name, through a SECURITY DEFINER function, so the customer can confirm whom they are sharing with.
- **Disputes:** customers can dispute from the profile; the entry stops counting at once and nothing is erased.
- **Bureaus:** reporting is disabled by design (see `docs/product/TRUSTSCORE.md` §7).

## Attachments controls

- **Accepted files:** the type is detected from the file's own bytes (PDF/JPEG/PNG/WebP). The client's Content-Type and extension are ignored, and the stored name gets the real extension with any path stripped. The limit is 5 MB, enforced by the body parser (413) and checked again by the service.
- **Permissions:** each record type uses its own read and write permissions (for example `payables.create` to attach to a supplier bill).
- **Malware scanning:** with `MALWARE_SCANNER=clamav`, every file is scanned through clamd INSTREAM before storage. Infected files are rejected, never stored, and the attempt is audited. Files that fail scanning can never be downloaded. Without a scanner, files are marked "not scanned".
- **Serving:** files are always sent as `attachment` downloads with `Content-Security-Policy: sandbox`, `nosniff` and `no-store`, and never rendered inside the app's origin.
- **Storage and integrity:** files live outside the database under `org_id/uuid` keys (mode 0600) and are never overwritten. The rows are RLS-protected and immutable (SHA-256 recorded). Removal hides a file but keeps it and audits the removal.

## Deployment controls

- Images run as the non-root `node` user with tini, health checks, and only production dependencies. Migrations run as a separate one-shot job using the owner role. The API connects as the restricted `flowledger_app` role (NOBYPASSRLS).
- In the Compose deployment, Postgres and Redis are not published (Redis needs a password). Caddy terminates TLS with automatic certificates and serves the API and web on one origin, so auth cookies stay first-party.
- Secrets come only from `.env.production`, which is git-ignored; `.env.production.example` documents how to generate each one. The web app sends `robots.txt: Disallow: /` because link URLs carry tokens.

## Platform administration controls

- **Admin accounts:** granted only with `pnpm --filter @flowledger/api admin:grant <email> <support|superadmin|remove>` using the owner database URL. The app role has no INSERT or UPDATE on `platform_admins`.
- **Access checks:** every `/admin` route requires a platform-admin row and two-step verification on the account. Non-admins get 404, so the surface is not discoverable. Suspending businesses, changing plans, disabling users and changing flags or settings are superadmin-only. Support staff can read metadata and handle reports.
- **No casual access to financial data:** cross-business reads go through SECURITY DEFINER functions (`admin_org_overview`, `admin_usage`, `admin_user_memberships`) that return metadata and counts only, with no amounts and no customer names.
- **Support grants:** reading one business's records needs a support grant.
  - **Request:** support asks with a written reason and requested hours (1–72).
  - **Decision:** the owner or admin approves, denies or revokes it in their own app.
  - **Use:** an approved grant is read-only (`.read` permissions only) and expires automatically.
  - **Visibility:** each request, decision and view is written to the platform audit log and to the business's own audit log (actor `support`).
- **Platform audit log:** append-only, with triggers forbidding update and delete. Health output lists provider names and whether keys are configured, never their values. Admins cannot disable other platform admins or themselves through the API.

## Customer portal controls

- **Identity:** customers sign in with a 6-digit OTP sent to the phone number a shop has on its customer record. No passwords are used.
  - Codes are stored as keyed HMACs, valid for 10 minutes, and limited to 5 attempts per code and 5 codes per number per hour.
  - The request endpoint answers identically for unknown numbers and sends nothing to them.
- **Session:** an opaque 256-bit token, stored hashed, in an httpOnly cookie scoped to `/api/v1/portal`, valid for 7 days and revocable. It is separate from staff sessions: neither works on the other's routes. The CSRF header is still required.
- **Scope:** the SECURITY DEFINER function `portal_accounts(phone)` returns only active shops with the portal enabled and non-archived customer records for that exact number. Every portal call re-checks that the requested account belongs to the verified phone, then runs inside that shop's RLS context. Anything else returns 404.
- **Actions:**
  - Acknowledgement is recorded with method `portal` and supersedes open links.
  - Disputes and correction requests go through the normal dispute flow and never count as acknowledgement.
  - Contact updates cover email and address only; the phone number is the identity and only the shop changes it. Every action is audited with actor `customer`.
- **Payments:** the portal shows a UPI pay link and QR only when the shop has set a UPI ID. Nothing is marked paid until the shop records the payment, and the page says so. Receipts are issued only for verified payments recorded by the shop.

## Financial assistant controls

- **Read-only tools:** the assistant has 10 tools and no write tools. Each tool runs inside the caller's RLS transaction and checks the caller's own permission. An AI model is offered only the tools that role may use.
- **Deterministic by default:** answers are computed and worded by FlowLedger (`ASSISTANT_PROVIDER=none`). With `ASSISTANT_PROVIDER=anthropic`, Claude words the answer from the same tool results. Credentials come only from the environment (`ANTHROPIC_API_KEY` or an `ant` profile).
- **Amount guard:** every ₹ amount in an AI answer must equal a figure a tool returned (exactly, or rounded to the rupee). Otherwise the AI answer is discarded and the calculated answer is shown, with a notice. Provider errors also fall back to the calculated answer.
- **Data handling:** tool results are passed to the model as data. The system prompt tells it to ignore instructions inside them, never to call revenue profit, and never to suggest threats or shaming.
- **Collection drafts:** templates in English, Hindi and Punjabi, filled only with ledger facts. They are never sent from the assistant, and the draft says whether sending is allowed (phone, consent, opt-out). A firm draft is refused while a dispute is open.
- **Audit:** every question is logged with its intent, mode and the tools used, never the answer text.
- **Before enabling a real provider:** review the provider's data-processing terms. Customer names and balances are sent to it when the AI mode is on.

## Browser, availability and backup controls

- **Content Security Policy:** every page gets a fresh nonce (`apps/web/src/middleware.ts`). Only scripts that Next.js put in the page can run; no framing, no third-party connections. Fonts are part of the app.
- **Duplicate protection:** every request that records money needs an `Idempotency-Key`, kept for 30 days. The apps keep the same key until the server confirms (`apps/web/src/lib/submit-key.ts`).
- **Database limits:** 5 s to get a connection, 20 s per statement, 10 s for a lock, 30 s idle in a transaction (`packages/database/src/client.ts`).
- **Honest messaging:** `MESSAGING_PROVIDER=mock` stops the API and worker from starting in production. A channel that is not connected is never offered, queued or logged as sent.
- **Backups:** the `backup` service makes a checked dump of the database and uploads every night and keeps 14 days. It is on the same server: copy it elsewhere too.

## Dependency policy

- Versions are pinned exactly. `pnpm audit --prod` should be clean before a release.
- `overrides` in `pnpm-workspace.yaml` raise packages we do not use directly (postcss, sharp, semver) to a patched version. Remove an override once the parent package needs that version itself.
- Accepted for now: `cron-parser` 4.9.0 inside BullMQ (GHSA-r9w7-75q6-r884, moderate). The fix exists only in version 5, whose API BullMQ 5 does not use. It needs a hostile cron pattern, and our jobs use fixed intervals only. Never pass user input as a cron pattern; recheck when upgrading BullMQ.

## Not yet in place (must be done before production)

- A real mail account for `SMTP_URL`. SMS needs DLT registration and templates; automatic WhatsApp needs approved templates.
- Encryption at rest depends on the server's disk or the managed database. Whether to encrypt phone numbers separately is still to be decided.
- Off-site copy of backups, central logs, alerts and an independent penetration test.
- Privacy notice, terms and a written breach procedure (DPDP Rules, from about 13 May 2027).
- `erase_customer_pii` uses `session_replication_role`, which needs a superuser as owner. It works in the Compose deployment; most managed databases will refuse it.
- Legal advice on sharing TrustScore between shops (see `docs/product/STRATEGY.md`). Speech-to-text providers need a data-processing review.
