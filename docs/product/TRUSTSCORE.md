# FlowLedger TrustScore — customer repayment reputation

> TrustScore is an **independent, informational repayment profile** built only from records kept in FlowLedger.
> It is **not** a CIBIL score, not a credit bureau score and not RBI-approved. It does not affect anyone's CIBIL score, and it never approves credit or guarantees repayment. Every screen and API response that carries the score carries this disclaimer.

## 1. What a profile contains

| Item | Where it comes from |
|---|---|
| Acknowledged and completed entries, total credit, total repaid | Ledger entries and verified payment allocations |
| Outstanding and overdue | Open amounts. Overdue on **unconfirmed** entries is shown separately and never scored |
| On-time % and average delay | Settlement date versus due date + the shop's grace period |
| Promises kept / missed | Payment promises (shown; small, transparent weight) |
| Monthly trend (12 months), length of history, disputes | Ledger |
| Last calculated, methodology version | Immutable `trust_score_snapshots` |

Every entry is listed with its **evidence level** and whether and why it counted.

## 2. Evidence levels and fairness rules

| Evidence | Counted in the score? |
|---|---|
| Recorded by business (not confirmed, not paid) | **Never.** Shown as "recorded by the shop" |
| Customer acknowledged | Yes |
| Payment verified (paid by the customer) | Yes. Paying is evidence the entry was real |
| Disputed (open) | **No**, until resolved. It feeds no scoring input at all |
| Corrected or reversed | No |

- **Late** means settled after the **agreed due date + grace days** (each shop sets 0–15; default 3). Entries without a due date are never judged for punctuality.
- **Recency:** events in the last 182 days count fully, 183–365 days count half, and older events don't count. There is no permanent punishment.
- **Returns:** an entry settled only by a return (credit note) is neutral.
- **Promises:** a missed promise is never treated as proof of debt. It only adjusts a 5% factor, with smoothing.
- **Insufficient data:** fewer than 3 qualifying events or less than 60 days of history means **no score**, with the reason stated.

## 3. Methodology v1 (deterministic, versioned; no AI)

Score = 100 × Σ weight × factor, where each factor is between 0 and 1:

| Factor | Weight | Definition |
|---|---:|---|
| Paying on time | 40% | Recency-weighted share of counted dues settled on time (open overdue counts as late) |
| Regular repayments | 20% | Of the last 6 months that began with money owed, the share in which a repayment was made |
| Overdue amount now | 20% | 1 − min(1, 2 × confirmed overdue ÷ credit in the last 12 months) |
| Keeping promises | 5% | (kept + 1) ÷ (kept + missed + 2) |
| Length of history | 15% | 0.6 × min(1, days ÷ 365) + 0.4 × min(1, counted events ÷ 12) |

Bands: **Excellent** ≥ 80, **Good** 65–79, **Fair** 50–64, **Needs attention** < 50. The range is deliberately 0–100, unlike bureau scores.

Each factor is explained in English, Hindi and Punjabi, with "how to improve". The code is in `packages/domain/src/trust.ts`, and the parameters are stored in `trust_score_methodology_versions` (`v1`). A methodology change means a new version. Old snapshots keep their version.

## 4. Customer-controlled sharing

1. The customer opens **My Trust Profile** in the portal (signed in with an OTP to their own phone).
2. They choose **Share**: either a business's 8-character share code, which the business shows in Settings, or a time-limited link (1–30 days).
3. A preview shows the business name and **the exact list of what is shared and what is not**.
4. The customer must explicitly agree (`consent: true`). The exact consent text is stored with the share, and the share is immutable.
5. The recipient sees a **summary only**: score, band, factors and totals. No shop names, transactions, phone number or address.
6. The customer can revoke at any time. Recipients immediately lose access, and links return 410.
7. Every view is logged in `trust_profile_access_logs` and shown to the customer as access history.

There is no public list, no search by phone or name, and no business-to-business exchange. A business can only see profiles a customer shared with it. A business's view of its own customer uses only that business's own records.

## 5. Disputes and corrections

From the profile, the customer can challenge any of these:
- an incorrect amount;
- a transaction they don't recognise;
- a duplicate;
- a payment that wasn't recorded;
- an incorrect due date;
- an incorrect overdue status;
- the whole account ("not my account").

Each challenge can carry a message and an evidence reference (for example a UPI/UTR number).
- A disputed entry **stops counting immediately**. The shop answers in its normal disputes inbox.
- Corrections are made by reversal, so nothing is erased. The customer sees their full dispute and correction history, with the shop's replies. All actions are audited.

## 6. Data model (evaluation of the proposed entities)

| Proposed entity | Decision |
|---|---|
| customer_trust_profiles, trust_score_factors | The latest `trust_score_snapshots` row per customer *is* the profile, with factors as JSON. A snapshot is written only when the result changes, and is immutable (no update/delete) |
| repayment_history, repayment_evidence | **Derived from the ledger** on every read (entries, verified allocations, disputes, acknowledgements). Copying them would allow drift or fabricated history |
| trust_profile_consents + trust_profile_shares | One immutable table, `trust_profile_shares`: consent text, consent time, target, expiry and revocation |
| trust_profile_access_logs | `trust_profile_access_logs` (append-only) |
| trust_profile_disputes, trust_profile_corrections | The existing `customer_disputes` / `dispute_messages` and reversal entries, with two new reasons (`incorrect_overdue`, `wrong_customer`) |
| trust_score_methodology_versions | `trust_score_methodology_versions` (seeded `v1`; read-only for the app role) |

Snapshots are org-scoped with RLS. Shares and access logs are global but reachable only through the customer's own session or the recipient's org context.

## 7. Official credit bureau reporting — future only

`apps/api/src/modules/trust/bureau.ts` defines the `CreditBureauReporter` boundary, and only a **disabled** implementation exists. Before any reporting:
- Obtain specialist Indian regulatory legal advice, including whether the activity is reportable credit.
- Establish a regulated reporting partner or legal eligibility, with the applicable membership and contracts.
- Implement consent, accuracy, correction and grievance processes that meet the requirements.
- Validate formats and data quality.
- Complete contractual and security reviews.

FlowLedger does not claim, advertise or imply any effect on CIBIL.
