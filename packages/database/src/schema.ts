/**
 * FlowLedger database schema (Drizzle). Money columns are BIGINT paise.
 * Business-local dates are DATE; instants are TIMESTAMPTZ (UTC).
 * RLS policies, immutability triggers and integrity triggers live in
 * migrations/0001_security_and_integrity.sql.
 */
import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  check,
  date,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core';

const id = () => uuid('id').primaryKey().default(sql`gen_random_uuid()`);
const orgId = () => uuid('org_id').notNull().references(() => organizations.id, { onDelete: 'restrict' });
// clock_timestamp(), not now(): rows written in one transaction (e.g. reversal + replacement) keep their real order.
const createdAt = () => timestamp('created_at', { withTimezone: true }).notNull().default(sql`clock_timestamp()`);
const paise = (name: string) => bigint(name, { mode: 'number' });

// ---------------------------------------------------------------- Identity & tenancy

export const organizations = pgTable(
  'organizations',
  {
    id: id(),
    name: text('name').notNull(),
    city: text('city'),
    timezone: text('timezone').notNull().default('Asia/Kolkata'),
    currency: text('currency').notNull().default('INR'),
    creditPolicyMode: text('credit_policy_mode', { enum: ['warn', 'require_override', 'block'] }).notNull().default('warn'),
    remindersEnabled: boolean('reminders_enabled').notNull().default(true),
    /** Minutes from local midnight. Default quiet hours 21:00–09:00. */
    quietHoursStart: integer('quiet_hours_start').notNull().default(1260),
    quietHoursEnd: integer('quiet_hours_end').notNull().default(540),
    defaultPaymentTermsDays: integer('default_payment_terms_days'),
    // Business details printed on statements (and invoices later).
    address: text('address'),
    phone: text('phone'),
    gstin: text('gstin'),
    // Credit utilisation warning thresholds (percent of limit).
    creditWarnPct: integer('credit_warn_pct').notNull().default(70),
    creditNearPct: integer('credit_near_pct').notNull().default(90),
    /** Reminder offsets in days relative to the due date (negative = before). Business default. */
    reminderOffsets: integer('reminder_offsets').array().notNull().default(sql`'{-3,0,3,7}'::integer[]`),
    /** Never send two reminders to one customer within this many days. */
    reminderMinGapDays: integer('reminder_min_gap_days').notNull().default(2),
    reminderChannel: text('reminder_channel', { enum: ['sms', 'whatsapp', 'email'] }).notNull().default('sms'),
    monthlyStatementsEnabled: boolean('monthly_statements_enabled').notNull().default(true),
    // Invoicing (Phase 4B). The seller's state comes from the GSTIN when there is one.
    stateCode: text('state_code'),
    invoicePrefix: text('invoice_prefix').notNull().default('INV'),
    creditNotePrefix: text('credit_note_prefix').notNull().default('CN'),
    roundInvoiceTotals: boolean('round_invoice_totals').notNull().default(true),
    // Customer portal (Phase 6): customers sign in with an OTP to their phone and see this shop's ledger.
    portalEnabled: boolean('portal_enabled').notNull().default(true),
    /** The shop's UPI ID (VPA) for pay links in the portal. Payments are never auto-confirmed. */
    upiVpa: text('upi_vpa'),
    // TrustScore: grace days before a payment counts as late, and the code customers use to share their profile.
    trustGraceDays: integer('trust_grace_days').notNull().default(3),
    /** Every member must have two-step verification on to use this business. */
    requireMfa: boolean('require_mfa').notNull().default(false),
    trustShareCode: text('trust_share_code'),
    status: text('status', { enum: ['active', 'suspended', 'closed'] }).notNull().default('active'),
    createdAt: createdAt(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('organizations_trust_share_code_uq').on(t.trustShareCode),
    check(
      'organizations_credit_thresholds_valid',
      sql`${t.creditWarnPct} between 1 and 99 and ${t.creditNearPct} between 1 and 99 and ${t.creditWarnPct} < ${t.creditNearPct}`,
    ),
    check(
      'organizations_reminder_offsets_valid',
      sql`cardinality(${t.reminderOffsets}) between 1 and 10 and -30 <= all (${t.reminderOffsets}) and 90 >= all (${t.reminderOffsets})`,
    ),
    check('organizations_state_code_valid', sql`${t.stateCode} is null or ${t.stateCode} ~ '^[0-9]{2}$'`),
    check(
      'organizations_invoice_prefixes_valid',
      sql`${t.invoicePrefix} ~ '^[A-Z0-9]{1,4}$' and ${t.creditNotePrefix} ~ '^[A-Z0-9]{1,4}$' and ${t.invoicePrefix} <> ${t.creditNotePrefix}`,
    ),
    check('organizations_upi_vpa_valid', sql`${t.upiVpa} is null or ${t.upiVpa} ~ '^[A-Za-z0-9._-]{2,200}@[A-Za-z][A-Za-z0-9]{1,63}$'`),
    check('organizations_trust_grace_valid', sql`${t.trustGraceDays} between 0 and 15`),
  ],
);

export const branches = pgTable(
  'branches',
  {
    id: id(),
    orgId: orgId(),
    name: text('name').notNull(),
    isDefault: boolean('is_default').notNull().default(false),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('branches_one_default').on(t.orgId).where(sql`${t.isDefault}`)],
);

export const users = pgTable(
  'users',
  {
    id: id(),
    email: text('email').notNull(),
    name: text('name').notNull(),
    passwordHash: text('password_hash').notNull(),
    status: text('status', { enum: ['active', 'disabled'] }).notNull().default('active'),
    /** AES-256-GCM encrypted TOTP secret. Set during setup; MFA is on only once `mfaEnabledAt` is set. */
    mfaSecretEncrypted: text('mfa_secret_encrypted'),
    mfaEnabledAt: timestamp('mfa_enabled_at', { withTimezone: true }),
    /** Last accepted TOTP time step: the same code can never be used twice. */
    mfaLastStep: bigint('mfa_last_step', { mode: 'number' }),
    passwordChangedAt: timestamp('password_changed_at', { withTimezone: true }),
    emailVerifiedAt: timestamp('email_verified_at', { withTimezone: true }),
    lastLoginAt: timestamp('last_login_at', { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('users_email_lower_uq').on(sql`lower(${t.email})`)],
);

export const memberships = pgTable(
  'memberships',
  {
    id: id(),
    orgId: orgId(),
    userId: uuid('user_id').notNull().references(() => users.id),
    role: text('role', {
      enum: ['owner', 'admin', 'accountant', 'manager', 'cashier', 'collection_executive', 'viewer'],
    }).notNull(),
    status: text('status', { enum: ['active', 'disabled'] }).notNull().default('active'),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('memberships_org_user_uq').on(t.orgId, t.userId), index('memberships_user_idx').on(t.userId)],
);

/** Opaque refresh tokens (hashed). Rotation within a family; reuse of a rotated token revokes the family. */
export const sessions = pgTable(
  'sessions',
  {
    id: id(),
    userId: uuid('user_id').notNull().references(() => users.id),
    familyId: uuid('family_id').notNull(),
    tokenHash: text('token_hash').notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    rotatedAt: timestamp('rotated_at', { withTimezone: true }),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    revokeReason: text('revoke_reason'),
    userAgent: text('user_agent'),
    ipHash: text('ip_hash'),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('sessions_token_hash_uq').on(t.tokenHash), index('sessions_family_idx').on(t.familyId)],
);

// ---------------------------------------------------------------- Customers

export const customers = pgTable(
  'customers',
  {
    id: id(),
    orgId: orgId(),
    name: text('name').notNull(),
    phone: text('phone'),
    email: text('email'),
    customerType: text('customer_type', { enum: ['individual', 'business'] }).notNull().default('individual'),
    address: text('address'),
    notes: text('notes'),
    preferredLanguage: text('preferred_language', { enum: ['en', 'hi', 'pa'] }).notNull().default('en'),
    customerReference: text('customer_reference'),
    contactConsent: boolean('contact_consent').notNull().default(false),
    verificationLevel: text('verification_level', {
      enum: ['unverified', 'contact_verified', 'portal_registered', 'identity_verified'],
    })
      .notNull()
      .default('unverified'),
    phoneVerifiedAt: timestamp('phone_verified_at', { withTimezone: true }),
    remindersEnabled: boolean('reminders_enabled').notNull().default(true),
    remindersPausedUntil: date('reminders_paused_until', { mode: 'string' }),
    /** Customer-level reminder schedule; null = use the business default. */
    reminderOffsets: integer('reminder_offsets').array(),
    reminderChannel: text('reminder_channel', { enum: ['sms', 'whatsapp', 'email'] }),
    /** The customer asked not to be contacted. Stronger than a pause; only staff can undo. */
    remindersOptedOutAt: timestamp('reminders_opted_out_at', { withTimezone: true }),
    /** When false, new udhaar for this customer is refused (cash only). */
    creditEnabled: boolean('credit_enabled').notNull().default(true),
    /** When false, nobody may override this customer's limits, whatever their role. */
    allowLimitOverride: boolean('allow_limit_override').notNull().default(true),
    creditLimitPaise: paise('credit_limit_paise'),
    maxOverdueDays: integer('max_overdue_days'),
    maxOpenEntries: integer('max_open_entries'),
    paymentTermsDays: integer('payment_terms_days'),
    lastActivityAt: timestamp('last_activity_at', { withTimezone: true }),
    createdBy: uuid('created_by').references(() => users.id),
    createdAt: createdAt(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    archivedAt: timestamp('archived_at', { withTimezone: true }),
  },
  (t) => [
    index('customers_org_name_idx').on(t.orgId, sql`lower(${t.name})`),
    index('customers_org_phone_idx').on(t.orgId, t.phone),
    /** The portal finds a person's accounts by phone across shops. */
    index('customers_phone_portal_idx').on(t.phone).where(sql`${t.archivedAt} is null and ${t.phone} is not null`),
    uniqueIndex('customers_org_ref_uq').on(t.orgId, t.customerReference).where(sql`${t.customerReference} is not null`),
    check(
      'customers_reminder_offsets_valid',
      sql`${t.reminderOffsets} is null or (cardinality(${t.reminderOffsets}) between 1 and 10 and -30 <= all (${t.reminderOffsets}) and 90 >= all (${t.reminderOffsets}))`,
    ),
    check('customers_credit_limit_nonneg', sql`${t.creditLimitPaise} is null or ${t.creditLimitPaise} >= 0`),
  ],
);

// ---------------------------------------------------------------- Udhaar ledger

export const creditTransactions = pgTable(
  'credit_transactions',
  {
    id: id(),
    orgId: orgId(),
    branchId: uuid('branch_id').references(() => branches.id),
    customerId: uuid('customer_id').notNull().references(() => customers.id),
    reference: text('reference').notNull(),
    /**
     * Debits: opening_balance, udhaar, payment_reversal (a payment undone, so the money is owed again) and
     * refund (an advance handed back). Credit: reversal (an entry undone).
     */
    kind: text('kind', { enum: ['opening_balance', 'udhaar', 'reversal', 'payment_reversal', 'refund'] }).notNull(),
    amountPaise: paise('amount_paise').notNull(),
    transactionDate: date('transaction_date', { mode: 'string' }).notNull(),
    dueDate: date('due_date', { mode: 'string' }),
    description: text('description').notNull(),
    invoiceNumber: text('invoice_number'),
    notes: text('notes'),
    status: text('status', { enum: ['posted', 'reversed'] }).notNull().default('posted'),
    ackStatus: text('ack_status', {
      enum: ['pending', 'acknowledged', 'disputed', 'clarification_requested', 'partially_acknowledged', 'cancelled', 'corrected'],
    })
      .notNull()
      .default('pending'),
    ackMethod: text('ack_method', { enum: ['link', 'otp', 'staff_assisted', 'portal', 'qr'] }),
    acknowledgedAt: timestamp('acknowledged_at', { withTimezone: true }),
    reversesId: uuid('reverses_id').references((): AnyPgColumn => creditTransactions.id),
    /** The payment undone by a 'payment_reversal' entry. */
    reversesPaymentId: uuid('reverses_payment_id').references((): AnyPgColumn => payments.id),
    /** How a 'refund' was handed back (cash, upi, ...). */
    settlementMethod: text('settlement_method', { enum: ['cash', 'upi', 'bank_transfer', 'card', 'cheque', 'other'] }),
    creditOverride: jsonb('credit_override'),
    journalEntryId: uuid('journal_entry_id').references(() => journalEntries.id),
    createdBy: uuid('created_by').notNull().references(() => users.id),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('credit_tx_org_ref_uq').on(t.orgId, t.reference),
    uniqueIndex('credit_tx_reverses_uq').on(t.reversesId).where(sql`${t.reversesId} is not null`),
    index('credit_tx_customer_idx').on(t.orgId, t.customerId, t.transactionDate),
    index('credit_tx_due_idx').on(t.orgId, t.dueDate).where(sql`${t.status} = 'posted'`),
    index('credit_tx_ack_idx').on(t.orgId, t.ackStatus),
    uniqueIndex('credit_tx_reverses_payment_uq').on(t.reversesPaymentId).where(sql`${t.reversesPaymentId} is not null`),
    index('credit_tx_money_back_idx').on(t.orgId, t.transactionDate).where(sql`${t.kind} in ('payment_reversal', 'refund')`),
    check('credit_tx_kind', sql`${t.kind} in ('opening_balance', 'udhaar', 'reversal', 'payment_reversal', 'refund')`),
    check('credit_tx_payment_reversal_link', sql`(${t.kind} = 'payment_reversal') = (${t.reversesPaymentId} is not null)`),
    check('credit_tx_refund_method', sql`(${t.kind} = 'refund') = (${t.settlementMethod} is not null)`),
    check('credit_tx_amount_positive', sql`${t.amountPaise} > 0`),
    check('credit_tx_reversal_link', sql`(${t.kind} = 'reversal') = (${t.reversesId} is not null)`),
    check('credit_tx_due_after_tx', sql`${t.dueDate} is null or ${t.dueDate} >= ${t.transactionDate}`),
  ],
);

export const creditTransactionItems = pgTable(
  'credit_transaction_items',
  {
    id: id(),
    orgId: orgId(),
    creditTransactionId: uuid('credit_transaction_id').notNull().references(() => creditTransactions.id),
    lineNo: integer('line_no').notNull(),
    name: text('name').notNull(),
    quantity: numeric('quantity', { precision: 12, scale: 3 }).notNull(),
    unit: text('unit'),
    amountPaise: paise('amount_paise').notNull(),
  },
  (t) => [
    uniqueIndex('credit_tx_items_line_uq').on(t.creditTransactionId, t.lineNo),
    check('credit_tx_items_amount_positive', sql`${t.amountPaise} > 0`),
  ],
);

export const creditAcknowledgements = pgTable(
  'credit_acknowledgements',
  {
    id: id(),
    orgId: orgId(),
    creditTransactionId: uuid('credit_transaction_id').notNull().references(() => creditTransactions.id),
    method: text('method', { enum: ['link', 'otp', 'staff_assisted', 'portal', 'qr'] }).notNull(),
    tokenHash: text('token_hash'),
    status: text('status', { enum: ['active', 'used', 'expired', 'revoked'] }).notNull().default('active'),
    expiresAt: timestamp('expires_at', { withTimezone: true }),
    otpHash: text('otp_hash'),
    otpAttempts: integer('otp_attempts').notNull().default(0),
    otpExpiresAt: timestamp('otp_expires_at', { withTimezone: true }),
    action: text('action', { enum: ['confirm', 'dispute', 'clarify'] }),
    actedAt: timestamp('acted_at', { withTimezone: true }),
    ipHash: text('ip_hash'),
    userAgent: text('user_agent'),
    note: text('note'),
    createdBy: uuid('created_by').references(() => users.id),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('credit_ack_token_uq').on(t.tokenHash).where(sql`${t.tokenHash} is not null`),
    index('credit_ack_tx_idx').on(t.orgId, t.creditTransactionId),
  ],
);

export const customerDisputes = pgTable(
  'customer_disputes',
  {
    id: id(),
    orgId: orgId(),
    customerId: uuid('customer_id').notNull().references(() => customers.id),
    /** The disputed entry. Null when the query is about a statement as a whole. */
    creditTransactionId: uuid('credit_transaction_id').references(() => creditTransactions.id),
    statementId: uuid('statement_id').references((): AnyPgColumn => customerStatements.id),
    reason: text('reason', {
      enum: [
        'incorrect_amount',
        'wrong_transaction',
        'duplicate',
        'goods_returned',
        'already_paid',
        'incorrect_date',
        'clarification_requested',
        'incorrect_overdue',
        'wrong_customer',
        'other',
      ],
    }).notNull(),
    status: text('status', { enum: ['open', 'under_review', 'resolved_upheld', 'resolved_corrected', 'withdrawn'] })
      .notNull()
      .default('open'),
    raisedBy: text('raised_by', { enum: ['customer', 'staff'] }).notNull(),
    resolutionNote: text('resolution_note'),
    resolvedBy: uuid('resolved_by').references(() => users.id),
    resolvedAt: timestamp('resolved_at', { withTimezone: true }),
    correctionTransactionId: uuid('correction_transaction_id').references(() => creditTransactions.id),
    createdAt: createdAt(),
  },
  (t) => [
    index('disputes_org_status_idx').on(t.orgId, t.status),
    // At most one unresolved dispute per entry.
    uniqueIndex('disputes_one_open_per_tx')
      .on(t.creditTransactionId)
      .where(sql`${t.status} in ('open', 'under_review') and ${t.creditTransactionId} is not null`),
    check(
      'disputes_has_subject',
      sql`${t.creditTransactionId} is not null or ${t.statementId} is not null or ${t.reason} = 'wrong_customer'`,
    ),
  ],
);

export const disputeMessages = pgTable(
  'dispute_messages',
  {
    id: id(),
    orgId: orgId(),
    disputeId: uuid('dispute_id').notNull().references(() => customerDisputes.id),
    authorType: text('author_type', { enum: ['customer', 'staff', 'system'] }).notNull(),
    authorUserId: uuid('author_user_id').references(() => users.id),
    message: text('message').notNull(),
    createdAt: createdAt(),
  },
  (t) => [index('dispute_messages_dispute_idx').on(t.disputeId, t.createdAt)],
);

export const paymentPromises = pgTable(
  'payment_promises',
  {
    id: id(),
    orgId: orgId(),
    customerId: uuid('customer_id').notNull().references(() => customers.id),
    promisedAmountPaise: paise('promised_amount_paise').notNull(),
    promisedDate: date('promised_date', { mode: 'string' }).notNull(),
    /** Business-local date the promise was made; payments from this date count towards it. */
    madeOnDate: date('made_on_date', { mode: 'string' }).notNull(),
    paymentMethod: text('payment_method'),
    notes: text('notes'),
    status: text('status', {
      enum: ['upcoming', 'fulfilled', 'partially_fulfilled', 'missed', 'rescheduled', 'cancelled'],
    })
      .notNull()
      .default('upcoming'),
    paidTowardsPaise: paise('paid_towards_paise').notNull().default(0),
    rescheduledToId: uuid('rescheduled_to_id').references((): AnyPgColumn => paymentPromises.id),
    recordedBy: uuid('recorded_by').references(() => users.id),
    recordedByType: text('recorded_by_type', { enum: ['staff', 'customer'] }).notNull().default('staff'),
    missedNotifiedAt: timestamp('missed_notified_at', { withTimezone: true }),
    evaluatedAt: timestamp('evaluated_at', { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('promises_org_status_date_idx').on(t.orgId, t.status, t.promisedDate),
    index('promises_customer_idx').on(t.orgId, t.customerId),
    check('promises_amount_positive', sql`${t.promisedAmountPaise} > 0`),
  ],
);

// ---------------------------------------------------------------- Payments

export const payments = pgTable(
  'payments',
  {
    id: id(),
    orgId: orgId(),
    branchId: uuid('branch_id').references(() => branches.id),
    customerId: uuid('customer_id').notNull().references(() => customers.id),
    reference: text('reference').notNull(),
    amountPaise: paise('amount_paise').notNull(),
    unappliedPaise: paise('unapplied_paise').notNull(),
    /**
     * 'credit_note' rows are non-cash settlements created only by a sales credit note: they reuse the
     * allocation machinery to reduce what the customer owes, and are never counted as collections.
     * 'waiver' rows are the same idea for a discount or bad debt the shop gives up; they never leave an advance.
     */
    method: text('method', { enum: ['cash', 'upi', 'bank_transfer', 'card', 'cheque', 'other', 'credit_note', 'waiver'] }).notNull(),
    paymentDate: date('payment_date', { mode: 'string' }).notNull(),
    externalReference: text('external_reference'),
    notes: text('notes'),
    /** Only 'verified' payments exist in the MVP (recorded by staff). Gateway payments start as 'pending'. */
    verificationStatus: text('verification_status', { enum: ['verified', 'pending', 'failed'] }).notNull().default('verified'),
    journalEntryId: uuid('journal_entry_id').references(() => journalEntries.id),
    recordedBy: uuid('recorded_by').notNull().references(() => users.id),
    /** Set once when the payment is undone. The row stays; a 'payment_reversal' entry carries the money back. */
    reversedAt: timestamp('reversed_at', { withTimezone: true }),
    reversedBy: uuid('reversed_by').references(() => users.id),
    reversalReason: text('reversal_reason'),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('payments_org_ref_uq').on(t.orgId, t.reference),
    uniqueIndex('payments_external_ref_uq')
      .on(t.orgId, t.method, t.externalReference)
      .where(sql`${t.externalReference} is not null and ${t.reversedAt} is null`),
    index('payments_customer_idx').on(t.orgId, t.customerId, t.paymentDate),
    index('payments_org_date_idx').on(t.orgId, t.paymentDate),
    check('payments_amount_positive', sql`${t.amountPaise} > 0`),
    check('payments_unapplied_range', sql`${t.unappliedPaise} >= 0 and ${t.unappliedPaise} <= ${t.amountPaise}`),
    check('payments_waiver_applied', sql`${t.method} <> 'waiver' or ${t.unappliedPaise} = 0`),
    check(
      'payments_reversal_complete',
      sql`(${t.reversedAt} is null) = (${t.reversalReason} is null) and (${t.reversedAt} is null) = (${t.reversedBy} is null)`,
    ),
  ],
);

export const paymentAllocations = pgTable(
  'payment_allocations',
  {
    id: id(),
    orgId: orgId(),
    paymentId: uuid('payment_id').notNull().references(() => payments.id),
    creditTransactionId: uuid('credit_transaction_id').notNull().references(() => creditTransactions.id),
    amountPaise: paise('amount_paise').notNull(),
    voidedAt: timestamp('voided_at', { withTimezone: true }),
    voidReason: text('void_reason'),
    createdBy: uuid('created_by').references(() => users.id),
    createdAt: createdAt(),
  },
  (t) => [
    index('allocations_payment_idx').on(t.paymentId),
    index('allocations_credit_tx_idx').on(t.creditTransactionId),
    check('allocations_amount_positive', sql`${t.amountPaise} > 0`),
  ],
);

// ---------------------------------------------------------------- Double-entry general ledger

export const financialAccounts = pgTable(
  'financial_accounts',
  {
    id: id(),
    orgId: orgId(),
    code: text('code').notNull(),
    name: text('name').notNull(),
    type: text('type', { enum: ['asset', 'liability', 'equity', 'income', 'expense'] }).notNull(),
    isSystem: boolean('is_system').notNull().default(true),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('accounts_org_code_uq').on(t.orgId, t.code)],
);

export const journalEntries = pgTable(
  'journal_entries',
  {
    id: id(),
    orgId: orgId(),
    entryDate: date('entry_date', { mode: 'string' }).notNull(),
    description: text('description').notNull(),
    sourceType: text('source_type').notNull(),
    sourceId: uuid('source_id').notNull(),
    createdBy: uuid('created_by').references(() => users.id),
    createdAt: createdAt(),
  },
  (t) => [index('journal_entries_org_date_idx').on(t.orgId, t.entryDate), index('journal_entries_source_idx').on(t.sourceType, t.sourceId)],
);

export const journalLines = pgTable(
  'journal_lines',
  {
    id: id(),
    orgId: orgId(),
    journalEntryId: uuid('journal_entry_id').notNull().references(() => journalEntries.id),
    accountId: uuid('account_id').notNull().references(() => financialAccounts.id),
    customerId: uuid('customer_id').references(() => customers.id),
    supplierId: uuid('supplier_id').references((): AnyPgColumn => suppliers.id),
    debitPaise: paise('debit_paise').notNull().default(0),
    creditPaise: paise('credit_paise').notNull().default(0),
  },
  (t) => [
    index('journal_lines_entry_idx').on(t.journalEntryId),
    index('journal_lines_account_customer_idx').on(t.orgId, t.accountId, t.customerId),
    check(
      'journal_lines_one_side',
      sql`${t.debitPaise} >= 0 and ${t.creditPaise} >= 0 and (${t.debitPaise} = 0) <> (${t.creditPaise} = 0)`,
    ),
  ],
);

// ---------------------------------------------------------------- Infrastructure tables

export const referenceCounters = pgTable(
  'reference_counters',
  {
    orgId: orgId(),
    prefix: text('prefix').notNull(),
    period: text('period').notNull(),
    lastValue: integer('last_value').notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.orgId, t.prefix, t.period] })],
);

export const notificationTemplates = pgTable(
  'notification_templates',
  {
    id: id(),
    orgId: uuid('org_id').references(() => organizations.id),
    key: text('key').notNull(),
    channel: text('channel', { enum: ['sms', 'whatsapp', 'email', 'in_app'] }).notNull(),
    language: text('language', { enum: ['en', 'hi', 'pa'] }).notNull(),
    body: text('body').notNull(),
    active: boolean('active').notNull().default(true),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('notification_templates_uq').on(sql`coalesce(${t.orgId}, '00000000-0000-0000-0000-000000000000'::uuid)`, t.key, t.channel, t.language)],
);

export const notificationLogs = pgTable(
  'notification_logs',
  {
    id: id(),
    orgId: orgId(),
    customerId: uuid('customer_id').references(() => customers.id),
    channel: text('channel', { enum: ['sms', 'whatsapp', 'email', 'in_app'] }).notNull(),
    templateKey: text('template_key').notNull(),
    dedupeKey: text('dedupe_key').notNull(),
    recipientMasked: text('recipient_masked'),
    body: text('body').notNull(),
    /**
     * queued → sent → delivered (provider webhook), or failed.
     * cancelled: suppressed before sending (paid, opted out, paused). skipped: legacy/not eligible.
     */
    status: text('status', { enum: ['queued', 'sent', 'delivered', 'failed', 'cancelled', 'skipped'] })
      .notNull()
      .default('queued'),
    ruleKey: text('rule_key'),
    deliveredAt: timestamp('delivered_at', { withTimezone: true }),
    provider: text('provider'),
    providerMessageId: text('provider_message_id'),
    error: text('error'),
    attempts: integer('attempts').notNull().default(0),
    createdAt: createdAt(),
    sentAt: timestamp('sent_at', { withTimezone: true }),
  },
  (t) => [
    uniqueIndex('notification_logs_dedupe_uq').on(t.orgId, t.dedupeKey),
    index('notification_logs_customer_idx').on(t.orgId, t.customerId, t.createdAt),
    /** Delivery webhooks find their row by the provider's message id. */
    index('notification_logs_provider_msg_idx').on(t.provider, t.providerMessageId).where(sql`${t.providerMessageId} is not null`),
  ],
);

export const auditLogs = pgTable(
  'audit_logs',
  {
    id: id(),
    orgId: uuid('org_id').references(() => organizations.id),
    actorType: text('actor_type', { enum: ['user', 'customer', 'system', 'support'] }).notNull(),
    actorUserId: uuid('actor_user_id').references(() => users.id),
    action: text('action').notNull(),
    entityType: text('entity_type').notNull(),
    entityId: uuid('entity_id'),
    summary: text('summary').notNull(),
    metadata: jsonb('metadata'),
    ipHash: text('ip_hash'),
    createdAt: createdAt(),
  },
  (t) => [
    index('audit_org_created_idx').on(t.orgId, t.createdAt),
    index('audit_entity_idx').on(t.orgId, t.entityType, t.entityId),
  ],
);

export const idempotencyRecords = pgTable(
  'idempotency_records',
  {
    id: id(),
    orgId: orgId(),
    key: text('key').notNull(),
    scope: text('scope').notNull(),
    requestHash: text('request_hash').notNull(),
    responseStatus: integer('response_status').notNull(),
    responseBody: jsonb('response_body').notNull(),
    createdAt: createdAt(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  },
  (t) => [uniqueIndex('idempotency_org_scope_key_uq').on(t.orgId, t.scope, t.key)],
);

/** Transactional outbox for integrations and analytics. */
export const domainEvents = pgTable(
  'domain_events',
  {
    id: id(),
    orgId: orgId(),
    type: text('type').notNull(),
    aggregateType: text('aggregate_type').notNull(),
    aggregateId: uuid('aggregate_id').notNull(),
    payload: jsonb('payload').notNull(),
    createdAt: createdAt(),
    processedAt: timestamp('processed_at', { withTimezone: true }),
  },
  (t) => [index('domain_events_unprocessed_idx').on(t.createdAt).where(sql`${t.processedAt} is null`)],
);

// ---------------------------------------------------------------- Phase 4A: suppliers, payables, expenses, cash

export const EXPENSE_CATEGORIES = [
  'rent',
  'salaries',
  'utilities',
  'transport',
  'supplies',
  'maintenance',
  'marketing',
  'taxes_fees',
  'bank_charges',
  'other',
] as const;

const methodEnum = ['cash', 'upi', 'bank_transfer', 'card', 'cheque', 'other'] as const;

export const suppliers = pgTable(
  'suppliers',
  {
    id: id(),
    orgId: orgId(),
    name: text('name').notNull(),
    phone: text('phone'),
    gstin: text('gstin'),
    address: text('address'),
    notes: text('notes'),
    paymentTermsDays: integer('payment_terms_days'),
    createdBy: uuid('created_by').references(() => users.id),
    createdAt: createdAt(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    archivedAt: timestamp('archived_at', { withTimezone: true }),
  },
  (t) => [
    index('suppliers_org_name_idx').on(t.orgId, sql`lower(${t.name})`),
    uniqueIndex('suppliers_org_gstin_uq').on(t.orgId, t.gstin).where(sql`${t.gstin} is not null`),
  ],
);

/** Supplier bills (purchases on credit) and their reversals. Mirrors credit_transactions on the payable side. */
export const purchases = pgTable(
  'purchases',
  {
    id: id(),
    orgId: orgId(),
    supplierId: uuid('supplier_id').notNull().references(() => suppliers.id),
    reference: text('reference').notNull(),
    kind: text('kind', { enum: ['bill', 'reversal', 'payment_reversal'] }).notNull(),
    billNumber: text('bill_number'),
    billDate: date('bill_date', { mode: 'string' }).notNull(),
    dueDate: date('due_date', { mode: 'string' }),
    amountPaise: paise('amount_paise').notNull(),
    description: text('description').notNull(),
    notes: text('notes'),
    status: text('status', { enum: ['posted', 'reversed'] }).notNull().default('posted'),
    reversesId: uuid('reverses_id').references((): AnyPgColumn => purchases.id),
    /** The supplier payment undone by a 'payment_reversal' entry. */
    reversesPaymentId: uuid('reverses_payment_id').references((): AnyPgColumn => supplierPayments.id),
    journalEntryId: uuid('journal_entry_id').references(() => journalEntries.id),
    createdBy: uuid('created_by').notNull().references(() => users.id),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('purchases_org_ref_uq').on(t.orgId, t.reference),
    uniqueIndex('purchases_reverses_uq').on(t.reversesId).where(sql`${t.reversesId} is not null`),
    // A supplier's bill number is recorded once (prevents duplicate entry of the same paper bill). A reversed
    // bill frees its number, so the shop can enter the bill again correctly.
    uniqueIndex('purchases_supplier_bill_no_uq')
      .on(t.orgId, t.supplierId, t.billNumber)
      .where(sql`${t.billNumber} is not null and ${t.kind} = 'bill' and ${t.status} = 'posted'`),
    uniqueIndex('purchases_reverses_payment_uq').on(t.reversesPaymentId).where(sql`${t.reversesPaymentId} is not null`),
    index('purchases_supplier_idx').on(t.orgId, t.supplierId, t.billDate),
    index('purchases_due_idx').on(t.orgId, t.dueDate).where(sql`${t.status} = 'posted'`),
    check('purchases_amount_positive', sql`${t.amountPaise} > 0`),
    check('purchases_kind', sql`${t.kind} in ('bill', 'reversal', 'payment_reversal')`),
    check('purchases_reversal_link', sql`(${t.kind} = 'reversal') = (${t.reversesId} is not null)`),
    check('purchases_payment_reversal_link', sql`(${t.kind} = 'payment_reversal') = (${t.reversesPaymentId} is not null)`),
    check('purchases_due_after_bill', sql`${t.dueDate} is null or ${t.dueDate} >= ${t.billDate}`),
  ],
);

export const purchaseItems = pgTable(
  'purchase_items',
  {
    id: id(),
    orgId: orgId(),
    purchaseId: uuid('purchase_id').notNull().references(() => purchases.id),
    lineNo: integer('line_no').notNull(),
    name: text('name').notNull(),
    quantity: numeric('quantity', { precision: 12, scale: 3 }).notNull(),
    unit: text('unit'),
    amountPaise: paise('amount_paise').notNull(),
  },
  (t) => [uniqueIndex('purchase_items_line_uq').on(t.purchaseId, t.lineNo), check('purchase_items_amount_positive', sql`${t.amountPaise} > 0`)],
);

export const supplierPayments = pgTable(
  'supplier_payments',
  {
    id: id(),
    orgId: orgId(),
    supplierId: uuid('supplier_id').notNull().references(() => suppliers.id),
    reference: text('reference').notNull(),
    amountPaise: paise('amount_paise').notNull(),
    unappliedPaise: paise('unapplied_paise').notNull(),
    method: text('method', { enum: methodEnum }).notNull(),
    paymentDate: date('payment_date', { mode: 'string' }).notNull(),
    externalReference: text('external_reference'),
    notes: text('notes'),
    journalEntryId: uuid('journal_entry_id').references(() => journalEntries.id),
    recordedBy: uuid('recorded_by').notNull().references(() => users.id),
    reversedAt: timestamp('reversed_at', { withTimezone: true }),
    reversedBy: uuid('reversed_by').references(() => users.id),
    reversalReason: text('reversal_reason'),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('supplier_payments_org_ref_uq').on(t.orgId, t.reference),
    uniqueIndex('supplier_payments_external_ref_uq')
      .on(t.orgId, t.method, t.externalReference)
      .where(sql`${t.externalReference} is not null and ${t.reversedAt} is null`),
    index('supplier_payments_supplier_idx').on(t.orgId, t.supplierId, t.paymentDate),
    check('supplier_payments_amount_positive', sql`${t.amountPaise} > 0`),
    check('supplier_payments_unapplied_range', sql`${t.unappliedPaise} >= 0 and ${t.unappliedPaise} <= ${t.amountPaise}`),
    check(
      'supplier_payments_reversal_complete',
      sql`(${t.reversedAt} is null) = (${t.reversalReason} is null) and (${t.reversedAt} is null) = (${t.reversedBy} is null)`,
    ),
  ],
);

export const supplierPaymentAllocations = pgTable(
  'supplier_payment_allocations',
  {
    id: id(),
    orgId: orgId(),
    paymentId: uuid('payment_id').notNull().references(() => supplierPayments.id),
    purchaseId: uuid('purchase_id').notNull().references(() => purchases.id),
    amountPaise: paise('amount_paise').notNull(),
    voidedAt: timestamp('voided_at', { withTimezone: true }),
    voidReason: text('void_reason'),
    createdBy: uuid('created_by').references(() => users.id),
    createdAt: createdAt(),
  },
  (t) => [
    index('supplier_alloc_payment_idx').on(t.paymentId),
    index('supplier_alloc_purchase_idx').on(t.purchaseId),
    check('supplier_alloc_amount_positive', sql`${t.amountPaise} > 0`),
  ],
);

/** Recurring expense schedules. They never post by themselves: they feed the forecast and a "due" list. */
export const recurringExpenses = pgTable(
  'recurring_expenses',
  {
    id: id(),
    orgId: orgId(),
    description: text('description').notNull(),
    category: text('category', { enum: EXPENSE_CATEGORIES }).notNull(),
    amountPaise: paise('amount_paise').notNull(),
    method: text('method', { enum: methodEnum }).notNull(),
    payee: text('payee'),
    frequency: text('frequency', { enum: ['weekly', 'monthly'] }).notNull(),
    startDate: date('start_date', { mode: 'string' }).notNull(),
    endDate: date('end_date', { mode: 'string' }),
    active: boolean('active').notNull().default(true),
    createdBy: uuid('created_by').notNull().references(() => users.id),
    createdAt: createdAt(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('recurring_expenses_org_idx').on(t.orgId, t.active), check('recurring_amount_positive', sql`${t.amountPaise} > 0`)],
);

export const expenses = pgTable(
  'expenses',
  {
    id: id(),
    orgId: orgId(),
    reference: text('reference').notNull(),
    kind: text('kind', { enum: ['expense', 'reversal'] }).notNull(),
    expenseDate: date('expense_date', { mode: 'string' }).notNull(),
    category: text('category', { enum: EXPENSE_CATEGORIES }).notNull(),
    amountPaise: paise('amount_paise').notNull(),
    method: text('method', { enum: methodEnum }).notNull(),
    payee: text('payee'),
    description: text('description').notNull(),
    notes: text('notes'),
    status: text('status', { enum: ['posted', 'reversed'] }).notNull().default('posted'),
    reversesId: uuid('reverses_id').references((): AnyPgColumn => expenses.id),
    recurringExpenseId: uuid('recurring_expense_id').references(() => recurringExpenses.id),
    recurringPeriod: text('recurring_period'),
    journalEntryId: uuid('journal_entry_id').references(() => journalEntries.id),
    createdBy: uuid('created_by').notNull().references(() => users.id),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('expenses_org_ref_uq').on(t.orgId, t.reference),
    uniqueIndex('expenses_reverses_uq').on(t.reversesId).where(sql`${t.reversesId} is not null`),
    // One posted expense per recurring schedule per period (reversed ones free the slot).
    uniqueIndex('expenses_recurring_period_uq')
      .on(t.recurringExpenseId, t.recurringPeriod)
      .where(sql`${t.recurringExpenseId} is not null and ${t.kind} = 'expense' and ${t.status} = 'posted'`),
    index('expenses_org_date_idx').on(t.orgId, t.expenseDate),
    check('expenses_amount_positive', sql`${t.amountPaise} > 0`),
    check('expenses_reversal_link', sql`(${t.kind} = 'reversal') = (${t.reversesId} is not null)`),
  ],
);

/** Opening cash and bank balances when a business starts using FlowLedger. One current row per org. */
export const cashOpeningBalances = pgTable(
  'cash_opening_balances',
  {
    id: id(),
    orgId: orgId(),
    asOfDate: date('as_of_date', { mode: 'string' }).notNull(),
    cashPaise: paise('cash_paise').notNull(),
    bankPaise: paise('bank_paise').notNull(),
    journalEntryId: uuid('journal_entry_id').references(() => journalEntries.id),
    supersededAt: timestamp('superseded_at', { withTimezone: true }),
    createdBy: uuid('created_by').notNull().references(() => users.id),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('cash_opening_current_uq').on(t.orgId).where(sql`${t.supersededAt} is null`),
    check('cash_opening_nonneg', sql`${t.cashPaise} >= 0 and ${t.bankPaise} >= 0`),
  ],
);


// ---------------------------------------------------------------- Feature pack: statements and voice entry

/**
 * A generated customer statement. The rows are snapshotted at generation time and hashed, so the
 * document a customer received can always be reproduced and compared with a fresh ledger calculation.
 * A statement is NOT a customer acknowledgement.
 */
export const customerStatements = pgTable(
  'customer_statements',
  {
    id: id(),
    orgId: orgId(),
    customerId: uuid('customer_id').notNull().references(() => customers.id),
    statementNumber: text('statement_number').notNull(),
    periodStart: date('period_start', { mode: 'string' }).notNull(),
    periodEnd: date('period_end', { mode: 'string' }).notNull(),
    generationType: text('generation_type', { enum: ['monthly', 'manual'] }).notNull(),
    openingPaise: paise('opening_paise').notNull(),
    udhaarPaise: paise('udhaar_paise').notNull(),
    paymentsPaise: paise('payments_paise').notNull(),
    adjustmentsPaise: paise('adjustments_paise').notNull(),
    closingPaise: paise('closing_paise').notNull(),
    rows: jsonb('rows').notNull(),
    contentHash: text('content_hash').notNull(),
    generatedBy: uuid('generated_by').references(() => users.id),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('statements_org_number_uq').on(t.orgId, t.statementNumber),
    // The automatic monthly statement is generated once per customer per month.
    uniqueIndex('statements_monthly_uq')
      .on(t.orgId, t.customerId, t.periodStart)
      .where(sql`${t.generationType} = 'monthly'`),
    index('statements_customer_idx').on(t.orgId, t.customerId, t.periodEnd),
    check('statements_period_order', sql`${t.periodStart} <= ${t.periodEnd}`),
    check(
      'statements_balanced',
      sql`${t.openingPaise} + ${t.udhaarPaise} - ${t.paymentsPaise} - ${t.adjustmentsPaise} = ${t.closingPaise}`,
    ),
  ],
);

/** Expiring, revocable customer access to one statement. Only the SHA-256 of the token is stored. */
export const statementAccessTokens = pgTable(
  'statement_access_tokens',
  {
    id: id(),
    orgId: orgId(),
    statementId: uuid('statement_id').notNull().references(() => customerStatements.id),
    tokenHash: text('token_hash').notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    viewCount: integer('view_count').notNull().default(0),
    lastViewedAt: timestamp('last_viewed_at', { withTimezone: true }),
    createdBy: uuid('created_by').references(() => users.id),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('statement_tokens_hash_uq').on(t.tokenHash), index('statement_tokens_statement_idx').on(t.statementId)],
);

/**
 * A voice-entry draft. Speech only ever produces a draft; a financial entry is created solely by an
 * explicit confirm, and at most once per session (unique credit_transaction_id).
 * Raw audio is never stored.
 */
export const voiceEntrySessions = pgTable(
  'voice_entry_sessions',
  {
    id: id(),
    orgId: orgId(),
    userId: uuid('user_id').notNull().references(() => users.id),
    language: text('language', { enum: ['pa-IN', 'hi-IN', 'en-IN'] }).notNull(),
    source: text('source', { enum: ['server_stt', 'device_stt', 'typed'] }).notNull(),
    transcript: text('transcript').notNull(),
    draft: jsonb('draft').notNull(),
    status: text('status', { enum: ['draft', 'confirmed', 'cancelled'] }).notNull().default('draft'),
    creditTransactionId: uuid('credit_transaction_id').references(() => creditTransactions.id),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    createdAt: createdAt(),
    confirmedAt: timestamp('confirmed_at', { withTimezone: true }),
  },
  (t) => [
    uniqueIndex('voice_sessions_credit_tx_uq').on(t.creditTransactionId).where(sql`${t.creditTransactionId} is not null`),
    index('voice_sessions_org_user_idx').on(t.orgId, t.userId, t.createdAt),
    check('voice_confirmed_has_tx', sql`(${t.status} = 'confirmed') = (${t.creditTransactionId} is not null)`),
  ],
);

// ============================================================ Phase 4B: products, sales, invoices, credit notes

export const products = pgTable(
  'products',
  {
    id: id(),
    orgId: orgId(),
    name: text('name').notNull(),
    sku: text('sku'),
    hsnCode: text('hsn_code'),
    unit: text('unit').notNull().default('pcs'),
    /** Default selling price per unit, in paise. */
    salePricePaise: paise('sale_price_paise').notNull(),
    /** True when the price already includes GST (MRP-style). */
    priceIncludesTax: boolean('price_includes_tax').notNull().default(true),
    gstRateBp: integer('gst_rate_bp').notNull().default(0),
    /** Optional purchase cost per unit. Profit is only estimated when every sold line has a cost. */
    costPricePaise: paise('cost_price_paise'),
    archivedAt: timestamp('archived_at', { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('products_org_name_uq').on(t.orgId, sql`lower(${t.name})`).where(sql`${t.archivedAt} is null`),
    uniqueIndex('products_org_sku_uq').on(t.orgId, t.sku).where(sql`${t.sku} is not null`),
    check('products_price_nonneg', sql`${t.salePricePaise} >= 0`),
    check('products_cost_nonneg', sql`${t.costPricePaise} is null or ${t.costPricePaise} >= 0`),
    check('products_gst_rate', sql`${t.gstRateBp} in (0, 25, 300, 500, 1200, 1800, 2800, 4000)`),
  ],
);

/** Gap-free document numbers per org, series and financial year. */
export const documentSequences = pgTable(
  'document_sequences',
  {
    orgId: orgId(),
    series: text('series', { enum: ['invoice', 'credit_note'] }).notNull(),
    financialYear: text('financial_year').notNull(),
    lastValue: integer('last_value').notNull(),
  },
  (t) => [primaryKey({ columns: [t.orgId, t.series, t.financialYear] })],
);

export const SALE_PAYMENT_MODES = ['cash', 'upi', 'bank_transfer', 'card', 'credit'] as const;

export const sales = pgTable(
  'sales',
  {
    id: id(),
    orgId: orgId(),
    invoiceNumber: text('invoice_number').notNull(),
    financialYear: text('financial_year').notNull(),
    sequence: integer('sequence').notNull(),
    documentType: text('document_type', { enum: ['tax_invoice', 'bill_of_supply'] }).notNull(),
    saleDate: date('sale_date', { mode: 'string' }).notNull(),
    dueDate: date('due_date', { mode: 'string' }),
    /** Null for a walk-in cash sale. Required for a credit sale. */
    customerId: uuid('customer_id').references(() => customers.id),
    buyerName: text('buyer_name'),
    buyerGstin: text('buyer_gstin'),
    buyerStateCode: text('buyer_state_code'),
    supplyType: text('supply_type', { enum: ['intra_state', 'inter_state'] }).notNull(),
    paymentMode: text('payment_mode', { enum: SALE_PAYMENT_MODES }).notNull(),
    taxablePaise: paise('taxable_paise').notNull(),
    cgstPaise: paise('cgst_paise').notNull(),
    sgstPaise: paise('sgst_paise').notNull(),
    igstPaise: paise('igst_paise').notNull(),
    discountPaise: paise('discount_paise').notNull(),
    roundOffPaise: paise('round_off_paise').notNull(),
    totalPaise: paise('total_paise').notNull(),
    /** Sum of line costs when every line has one; otherwise null (profit not estimable). */
    costPaise: paise('cost_paise'),
    /** The udhaar entry a credit sale created. */
    creditTransactionId: uuid('credit_transaction_id').references(() => creditTransactions.id),
    journalEntryId: uuid('journal_entry_id').references(() => journalEntries.id),
    notes: text('notes'),
    createdBy: uuid('created_by').notNull().references(() => users.id),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('sales_org_invoice_uq').on(t.orgId, t.invoiceNumber),
    uniqueIndex('sales_org_seq_uq').on(t.orgId, t.financialYear, t.sequence),
    uniqueIndex('sales_credit_tx_uq').on(t.creditTransactionId).where(sql`${t.creditTransactionId} is not null`),
    index('sales_org_date_idx').on(t.orgId, t.saleDate),
    index('sales_customer_idx').on(t.orgId, t.customerId, t.saleDate),
    check('sales_total_positive', sql`${t.totalPaise} > 0`),
    check('sales_credit_has_customer', sql`${t.paymentMode} <> 'credit' or (${t.customerId} is not null and ${t.creditTransactionId} is not null)`),
    check('sales_cash_no_udhaar', sql`${t.paymentMode} = 'credit' or ${t.creditTransactionId} is null`),
    check('sales_cgst_eq_sgst', sql`${t.cgstPaise} = ${t.sgstPaise}`),
    check(
      'sales_totals_add_up',
      sql`${t.taxablePaise} + ${t.cgstPaise} + ${t.sgstPaise} + ${t.igstPaise} + ${t.roundOffPaise} = ${t.totalPaise}`,
    ),
    check('sales_round_off_range', sql`${t.roundOffPaise} between -50 and 50`),
  ],
);

export const saleItems = pgTable(
  'sale_items',
  {
    id: id(),
    orgId: orgId(),
    saleId: uuid('sale_id').notNull().references(() => sales.id),
    lineNo: integer('line_no').notNull(),
    productId: uuid('product_id').references(() => products.id),
    name: text('name').notNull(),
    hsnCode: text('hsn_code'),
    unit: text('unit'),
    quantityMilli: bigint('quantity_milli', { mode: 'number' }).notNull(),
    unitPricePaise: paise('unit_price_paise').notNull(),
    priceIncludesTax: boolean('price_includes_tax').notNull(),
    discountPaise: paise('discount_paise').notNull(),
    gstRateBp: integer('gst_rate_bp').notNull(),
    taxablePaise: paise('taxable_paise').notNull(),
    cgstPaise: paise('cgst_paise').notNull(),
    sgstPaise: paise('sgst_paise').notNull(),
    igstPaise: paise('igst_paise').notNull(),
    totalPaise: paise('total_paise').notNull(),
    /** Unit cost copied from the product at sale time (null if unknown). */
    costPricePaise: paise('cost_price_paise'),
  },
  (t) => [
    uniqueIndex('sale_items_line_uq').on(t.saleId, t.lineNo),
    index('sale_items_product_idx').on(t.orgId, t.productId),
    check('sale_items_qty_positive', sql`${t.quantityMilli} > 0`),
    check('sale_items_totals', sql`${t.taxablePaise} + ${t.cgstPaise} + ${t.sgstPaise} + ${t.igstPaise} = ${t.totalPaise}`),
  ],
);

export const creditNotes = pgTable(
  'credit_notes',
  {
    id: id(),
    orgId: orgId(),
    noteNumber: text('note_number').notNull(),
    financialYear: text('financial_year').notNull(),
    sequence: integer('sequence').notNull(),
    saleId: uuid('sale_id').notNull().references(() => sales.id),
    noteDate: date('note_date', { mode: 'string' }).notNull(),
    reason: text('reason').notNull(),
    /** How the value goes back: reduce the customer's udhaar balance, or refund money. */
    settlement: text('settlement', { enum: ['adjust_balance', 'cash', 'upi', 'bank_transfer', 'card'] }).notNull(),
    taxablePaise: paise('taxable_paise').notNull(),
    cgstPaise: paise('cgst_paise').notNull(),
    sgstPaise: paise('sgst_paise').notNull(),
    igstPaise: paise('igst_paise').notNull(),
    /** The invoice's round-off, given back by the note that completes a full return (else 0). */
    roundOffPaise: paise('round_off_paise').notNull().default(0),
    totalPaise: paise('total_paise').notNull(),
    /** Cost of the returned goods, when known (reverses cost for profit estimates). */
    costPaise: paise('cost_paise'),
    /** The non-cash settlement row (payments.method = 'credit_note') for 'adjust_balance'. */
    paymentId: uuid('payment_id').references(() => payments.id),
    journalEntryId: uuid('journal_entry_id').references(() => journalEntries.id),
    createdBy: uuid('created_by').notNull().references(() => users.id),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('credit_notes_org_number_uq').on(t.orgId, t.noteNumber),
    uniqueIndex('credit_notes_org_seq_uq').on(t.orgId, t.financialYear, t.sequence),
    index('credit_notes_sale_idx').on(t.orgId, t.saleId),
    index('credit_notes_org_date_idx').on(t.orgId, t.noteDate),
    check('credit_notes_total_positive', sql`${t.totalPaise} > 0`),
    check('credit_notes_cgst_eq_sgst', sql`${t.cgstPaise} = ${t.sgstPaise}`),
    check(
      'credit_notes_totals',
      sql`${t.taxablePaise} + ${t.cgstPaise} + ${t.sgstPaise} + ${t.igstPaise} + ${t.roundOffPaise} = ${t.totalPaise}`,
    ),
    check('credit_notes_adjust_has_payment', sql`(${t.settlement} = 'adjust_balance') = (${t.paymentId} is not null)`),
  ],
);

export const creditNoteItems = pgTable(
  'credit_note_items',
  {
    id: id(),
    orgId: orgId(),
    creditNoteId: uuid('credit_note_id').notNull().references(() => creditNotes.id),
    saleItemId: uuid('sale_item_id').notNull().references(() => saleItems.id),
    quantityMilli: bigint('quantity_milli', { mode: 'number' }).notNull(),
    taxablePaise: paise('taxable_paise').notNull(),
    cgstPaise: paise('cgst_paise').notNull(),
    sgstPaise: paise('sgst_paise').notNull(),
    igstPaise: paise('igst_paise').notNull(),
    totalPaise: paise('total_paise').notNull(),
  },
  (t) => [
    uniqueIndex('credit_note_items_uq').on(t.creditNoteId, t.saleItemId),
    index('credit_note_items_sale_item_idx').on(t.saleItemId),
    check('credit_note_items_qty_positive', sql`${t.quantityMilli} > 0`),
    check('credit_note_items_totals', sql`${t.taxablePaise} + ${t.cgstPaise} + ${t.sgstPaise} + ${t.igstPaise} = ${t.totalPaise}`),
  ],
);

// ============================================================ Account security (password reset, MFA)
// Global identity tables like `users` and `sessions`: no org data, so no RLS.

export const passwordResetTokens = pgTable(
  'password_reset_tokens',
  {
    id: id(),
    userId: uuid('user_id').notNull().references(() => users.id),
    tokenHash: text('token_hash').notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    usedAt: timestamp('used_at', { withTimezone: true }),
    ipHash: text('ip_hash'),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('password_reset_token_uq').on(t.tokenHash), index('password_reset_user_idx').on(t.userId, t.createdAt)],
);

export const mfaRecoveryCodes = pgTable(
  'mfa_recovery_codes',
  {
    id: id(),
    userId: uuid('user_id').notNull().references(() => users.id),
    codeHash: text('code_hash').notNull(),
    usedAt: timestamp('used_at', { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('mfa_recovery_code_uq').on(t.userId, t.codeHash)],
);

/** Second step of a login with MFA: issued after the password is checked, limited attempts. */
export const mfaChallenges = pgTable(
  'mfa_challenges',
  {
    id: id(),
    userId: uuid('user_id').notNull().references(() => users.id),
    tokenHash: text('token_hash').notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    attempts: integer('attempts').notNull().default(0),
    usedAt: timestamp('used_at', { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('mfa_challenge_token_uq').on(t.tokenHash)],
);

/** Account-level security history (not tied to one business). */
export const userSecurityEvents = pgTable(
  'user_security_events',
  {
    id: id(),
    userId: uuid('user_id').notNull().references(() => users.id),
    event: text('event').notNull(),
    ipHash: text('ip_hash'),
    userAgent: text('user_agent'),
    createdAt: createdAt(),
  },
  (t) => [index('user_security_events_user_idx').on(t.userId, t.createdAt)],
);

// ============================================================ Customer portal (global identity, no org data)

export const portalUsers = pgTable(
  'portal_users',
  {
    id: id(),
    /** Verified phone (+91XXXXXXXXXX). The only identity: no passwords. */
    phone: text('phone').notNull(),
    status: text('status', { enum: ['active', 'blocked'] }).notNull().default('active'),
    lastLoginAt: timestamp('last_login_at', { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('portal_users_phone_uq').on(t.phone)],
);

export const portalOtps = pgTable(
  'portal_otps',
  {
    id: id(),
    phone: text('phone').notNull(),
    codeHash: text('code_hash').notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    attempts: integer('attempts').notNull().default(0),
    usedAt: timestamp('used_at', { withTimezone: true }),
    ipHash: text('ip_hash'),
    createdAt: createdAt(),
  },
  (t) => [index('portal_otps_phone_idx').on(t.phone, t.createdAt)],
);

export const portalSessions = pgTable(
  'portal_sessions',
  {
    id: id(),
    portalUserId: uuid('portal_user_id').notNull().references(() => portalUsers.id),
    tokenHash: text('token_hash').notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    userAgent: text('user_agent'),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('portal_sessions_token_uq').on(t.tokenHash)],
);

// ============================================================ Platform administration (Phase 6)

/** Internal FlowLedger staff. Granted only from the command line; MFA is required to use admin APIs. */
export const platformAdmins = pgTable('platform_admins', {
  userId: uuid('user_id').primaryKey().references(() => users.id),
  role: text('role', { enum: ['support', 'superadmin'] }).notNull(),
  createdAt: createdAt(),
});

export const platformAuditLogs = pgTable(
  'platform_audit_logs',
  {
    id: id(),
    adminUserId: uuid('admin_user_id').notNull().references(() => users.id),
    action: text('action').notNull(),
    targetType: text('target_type').notNull(),
    targetId: text('target_id'),
    reason: text('reason'),
    metadata: jsonb('metadata'),
    ipHash: text('ip_hash'),
    createdAt: createdAt(),
  },
  (t) => [index('platform_audit_created_idx').on(t.createdAt)],
);

export const featureFlags = pgTable('feature_flags', {
  key: text('key').primaryKey(),
  description: text('description').notNull(),
  enabledGlobally: boolean('enabled_globally').notNull().default(false),
  /** Businesses that have the flag even when it is off globally (pilots). */
  enabledOrgIds: uuid('enabled_org_ids').array().notNull().default(sql`'{}'::uuid[]`),
  updatedBy: uuid('updated_by').references(() => users.id),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const platformSettings = pgTable('platform_settings', {
  key: text('key').primaryKey(),
  value: jsonb('value').notNull(),
  updatedBy: uuid('updated_by').references(() => users.id),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const abuseReports = pgTable(
  'abuse_reports',
  {
    id: id(),
    orgId: uuid('org_id').references(() => organizations.id),
    reporterType: text('reporter_type', { enum: ['customer', 'user'] }).notNull(),
    reporterRef: uuid('reporter_ref'),
    category: text('category', { enum: ['harassment', 'threats', 'wrong_records', 'privacy', 'fraud', 'spam', 'other'] }).notNull(),
    description: text('description').notNull(),
    status: text('status', { enum: ['open', 'reviewing', 'resolved', 'dismissed'] }).notNull().default('open'),
    resolutionNote: text('resolution_note'),
    resolvedBy: uuid('resolved_by').references(() => users.id),
    resolvedAt: timestamp('resolved_at', { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [index('abuse_reports_status_idx').on(t.status, t.createdAt)],
);

/**
 * Time-boxed, owner-approved access for platform support to read one business's records.
 * Org-scoped (RLS): owners see and decide on requests; admins reach them only through narrow functions.
 */
export const supportAccessGrants = pgTable(
  'support_access_grants',
  {
    id: id(),
    orgId: orgId(),
    adminUserId: uuid('admin_user_id').notNull().references(() => users.id),
    reason: text('reason').notNull(),
    requestedHours: integer('requested_hours').notNull(),
    status: text('status', { enum: ['requested', 'approved', 'denied', 'revoked'] }).notNull().default('requested'),
    decidedBy: uuid('decided_by').references(() => users.id),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    expiresAt: timestamp('expires_at', { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [index('support_grants_org_idx').on(t.orgId, t.createdAt), check('support_grants_hours', sql`${t.requestedHours} between 1 and 72`)],
);

export const plans = pgTable('plans', {
  code: text('code').primaryKey(),
  name: text('name').notNull(),
  /** Monthly price in paise. Launch prices are unvalidated assumptions. */
  monthlyPricePaise: paise('monthly_price_paise').notNull(),
  maxCustomers: integer('max_customers'),
  maxStaff: integer('max_staff'),
  features: text('features').array().notNull().default(sql`'{}'::text[]`),
  active: boolean('active').notNull().default(true),
});

export const orgSubscriptions = pgTable('org_subscriptions', {
  orgId: uuid('org_id').primaryKey().references(() => organizations.id),
  planCode: text('plan_code').notNull().references(() => plans.code),
  status: text('status', { enum: ['trial', 'active', 'past_due', 'cancelled'] }).notNull(),
  trialEndsAt: date('trial_ends_at', { mode: 'string' }),
  currentPeriodEnd: date('current_period_end', { mode: 'string' }),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

// ============================================================ Attachments (bills, invoices, receipts)

export const ATTACHMENT_ENTITY_TYPES = ['sale', 'purchase', 'expense', 'credit_transaction', 'payment'] as const;

export const attachments = pgTable(
  'attachments',
  {
    id: id(),
    orgId: orgId(),
    entityType: text('entity_type', { enum: ATTACHMENT_ENTITY_TYPES }).notNull(),
    entityId: uuid('entity_id').notNull(),
    fileName: text('file_name').notNull(),
    /** Detected from the file's own bytes, not the client's claim. */
    contentType: text('content_type', { enum: ['application/pdf', 'image/jpeg', 'image/png', 'image/webp'] }).notNull(),
    sizeBytes: integer('size_bytes').notNull(),
    sha256: text('sha256').notNull(),
    storageKey: text('storage_key').notNull(),
    scanStatus: text('scan_status', { enum: ['not_scanned', 'clean', 'infected', 'error'] }).notNull(),
    scanDetail: text('scan_detail'),
    uploadedBy: uuid('uploaded_by').notNull().references(() => users.id),
    removedAt: timestamp('removed_at', { withTimezone: true }),
    removedBy: uuid('removed_by').references(() => users.id),
    createdAt: createdAt(),
  },
  (t) => [
    index('attachments_entity_idx').on(t.orgId, t.entityType, t.entityId),
    check('attachments_size', sql`${t.sizeBytes} > 0 and ${t.sizeBytes} <= 5242880`),
  ],
);

// ============================================================ TrustScore (repayment reputation)

export const trustMethodologyVersions = pgTable('trust_score_methodology_versions', {
  version: text('version').primaryKey(),
  description: text('description').notNull(),
  params: jsonb('params').notNull(),
  effectiveFrom: date('effective_from', { mode: 'string' }).notNull(),
  createdAt: createdAt(),
});

/** Immutable record of each calculation (only stored when the result changes). Org-scoped. */
export const trustScoreSnapshots = pgTable(
  'trust_score_snapshots',
  {
    id: id(),
    orgId: orgId(),
    customerId: uuid('customer_id').notNull().references(() => customers.id),
    methodologyVersion: text('methodology_version').notNull().references(() => trustMethodologyVersions.version),
    score: integer('score'),
    band: text('band'),
    insufficientReason: text('insufficient_reason'),
    metrics: jsonb('metrics').notNull(),
    factors: jsonb('factors').notNull(),
    inputHash: text('input_hash').notNull(),
    computedAt: createdAt(),
  },
  (t) => [index('trust_snapshots_customer_idx').on(t.orgId, t.customerId, t.computedAt), check('trust_score_range', sql`${t.score} is null or ${t.score} between 0 and 100`)],
);

/** A customer's explicit, revocable consent to share their profile with one business or via a time-limited link. */
export const trustProfileShares = pgTable(
  'trust_profile_shares',
  {
    id: id(),
    portalUserId: uuid('portal_user_id').notNull().references(() => portalUsers.id),
    recipientOrgId: uuid('recipient_org_id').references(() => organizations.id),
    tokenHash: text('token_hash'),
    scope: text('scope', { enum: ['summary'] }).notNull().default('summary'),
    /** The exact wording the customer agreed to. */
    consentText: text('consent_text').notNull(),
    consentedAt: timestamp('consented_at', { withTimezone: true }).notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('trust_shares_token_uq').on(t.tokenHash).where(sql`${t.tokenHash} is not null`),
    index('trust_shares_recipient_idx').on(t.recipientOrgId),
    check('trust_shares_target', sql`(${t.recipientOrgId} is not null) <> (${t.tokenHash} is not null)`),
  ],
);

export const trustProfileAccessLogs = pgTable(
  'trust_profile_access_logs',
  {
    id: id(),
    shareId: uuid('share_id').notNull().references(() => trustProfileShares.id),
    via: text('via', { enum: ['business', 'link'] }).notNull(),
    accessorOrgId: uuid('accessor_org_id').references(() => organizations.id),
    accessorUserId: uuid('accessor_user_id').references(() => users.id),
    ipHash: text('ip_hash'),
    accessedAt: createdAt(),
  },
  (t) => [index('trust_access_share_idx').on(t.shareId, t.accessedAt)],
);

export const emailVerificationTokens = pgTable(
  'email_verification_tokens',
  {
    id: id(),
    userId: uuid('user_id').notNull().references(() => users.id),
    tokenHash: text('token_hash').notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    usedAt: timestamp('used_at', { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('email_verification_token_uq').on(t.tokenHash), index('email_verification_user_idx').on(t.userId, t.createdAt)],
);

// ============================================================ Online payments (gateway)

/** Account that records gateway-confirmed payments. It can never sign in (disabled, no usable password). */
export const SYSTEM_USER_ID = '00000000-0000-0000-0000-000000000001';

/** A customer's attempt to pay online. Becomes a verified payment ONLY after the provider's signed confirmation. */
export const paymentIntents = pgTable(
  'payment_intents',
  {
    id: id(),
    orgId: orgId(),
    customerId: uuid('customer_id').notNull().references(() => customers.id),
    amountPaise: paise('amount_paise').notNull(),
    provider: text('provider').notNull(),
    providerOrderId: text('provider_order_id').notNull(),
    status: text('status', { enum: ['created', 'paid', 'failed', 'expired'] }).notNull().default('created'),
    providerPaymentId: text('provider_payment_id'),
    paymentId: uuid('payment_id').references(() => payments.id),
    failureReason: text('failure_reason'),
    portalUserId: uuid('portal_user_id').references(() => portalUsers.id),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    paidAt: timestamp('paid_at', { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('payment_intents_provider_order_uq').on(t.provider, t.providerOrderId),
    index('payment_intents_customer_idx').on(t.orgId, t.customerId, t.createdAt),
    check('payment_intents_status_valid', sql`${t.status} in ('created', 'paid', 'failed', 'expired')`),
    check('payment_intents_amount_positive', sql`${t.amountPaise} > 0`),
    check('payment_intents_paid_has_payment', sql`(${t.status} = 'paid') = (${t.paymentId} is not null)`),
  ],
);
