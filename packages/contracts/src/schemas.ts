import { z } from 'zod';
import { GST_RATES_BP, isLocalDate, MAX_ENTRY_PAISE } from '@flowledger/domain';

// ---------- Primitives ----------

export const uuid = z.uuid();

/** Integer paise, strictly positive, capped at ₹10 crore per entry. */
export const paiseAmount = z
  .number()
  .int('Amount must be in whole paise')
  .positive('Amount must be greater than zero')
  .max(MAX_ENTRY_PAISE, 'Amount is too large for a single entry');

export const nonNegativePaise = z.number().int().min(0).max(MAX_ENTRY_PAISE);

export const localDate = z.string().refine(isLocalDate, 'Use a valid date (YYYY-MM-DD)');

/** Indian mobile number, normalised to +91XXXXXXXXXX. */
export const indianMobile = z
  .string()
  .trim()
  .transform((v) => v.replace(/[\s-]/g, ''))
  .refine((v) => /^(\+91|91|0)?[6-9]\d{9}$/.test(v), 'Enter a valid 10-digit Indian mobile number')
  .transform((v) => `+91${v.slice(-10)}`);

const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .optional()
    .transform((v) => (v === '' ? undefined : v));

export const LANGUAGES = ['en', 'hi', 'pa'] as const;
export const PAYMENT_METHODS = ['cash', 'upi', 'bank_transfer', 'card', 'cheque', 'other'] as const;
export const CUSTOMER_TYPES = ['individual', 'business'] as const;
/** pending = PENDING_ACKNOWLEDGEMENT in the product spec. */
export const ACK_STATUSES = ['pending', 'acknowledged', 'disputed', 'clarification_requested', 'partially_acknowledged', 'cancelled', 'corrected'] as const;
export const ACK_METHODS = ['link', 'otp', 'staff_assisted', 'portal', 'qr'] as const;
export const DISPUTE_REASONS = [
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
] as const;
export const DISPUTE_STATUSES = ['open', 'under_review', 'resolved_upheld', 'resolved_corrected', 'withdrawn'] as const;
export const PROMISE_STATUSES = ['upcoming', 'fulfilled', 'partially_fulfilled', 'missed', 'rescheduled', 'cancelled'] as const;
export const VERIFICATION_LEVELS = ['unverified', 'contact_verified', 'portal_registered', 'identity_verified'] as const;
export const CREDIT_POLICY_MODES = ['warn', 'require_override', 'block'] as const;

export const paginationQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});

// ---------- Auth ----------

export const registerSchema = z.object({
  name: z.string().trim().min(2).max(120),
  email: z.email().trim().toLowerCase(),
  password: z.string().min(10, 'Use at least 10 characters').max(200),
  businessName: z.string().trim().min(2).max(160),
  city: optionalText(80),
});
export type RegisterInput = z.infer<typeof registerSchema>;

export const loginSchema = z.object({
  email: z.email().trim().toLowerCase(),
  password: z.string().min(1).max(200),
});
export type LoginInput = z.infer<typeof loginSchema>;

const newPassword = z.string().min(10, 'Use at least 10 characters').max(200);

export const passwordResetRequestSchema = z.object({ email: z.email().trim().toLowerCase() });
export const passwordResetConfirmSchema = z.object({
  token: z.string().regex(/^[A-Za-z0-9_-]{40,64}$/, 'This reset link is not valid'),
  password: newPassword,
});
export const verifyEmailSchema = z.object({ token: z.string().regex(/^[A-Za-z0-9_-]{40,64}$/, 'This verification link is not valid') });
export const changePasswordSchema = z.object({ currentPassword: z.string().min(1).max(200), newPassword });

const totpCode = z.string().trim().regex(/^\d{6}$/, 'Enter the 6-digit code from your authenticator app');
export const mfaEnableSchema = z.object({ code: totpCode });
export const mfaDisableSchema = z.object({ password: z.string().min(1).max(200), code: totpCode });
export const mfaLoginSchema = z
  .object({
    challengeToken: z.string().regex(/^[A-Za-z0-9_-]{40,64}$/),
    code: totpCode.optional(),
    recoveryCode: z.string().trim().min(8).max(20).optional(),
  })
  .refine((v) => Boolean(v.code) !== Boolean(v.recoveryCode), { message: 'Enter either an authenticator code or a recovery code', path: ['code'] });

// ---------- Team ----------

export const addMemberSchema = z.object({
  email: z.email().trim().toLowerCase(),
  name: z.string().trim().min(2).max(120),
  role: z.enum(['admin', 'accountant', 'manager', 'cashier', 'collection_executive', 'viewer']),
  temporaryPassword: z.string().min(10).max(200),
});
export type AddMemberInput = z.infer<typeof addMemberSchema>;

// ---------- Organization settings ----------

export const REMINDER_CHANNELS = ['sms', 'whatsapp', 'email'] as const;

/** Days relative to the due date: -3 = three days before, 0 = on the due date, 7 = a week overdue. */
export const reminderOffsets = z
  .array(z.number().int().min(-30).max(90))
  .min(1, 'Add at least one reminder day')
  .max(10, 'At most 10 reminder days')
  .transform((xs) => [...new Set(xs)].sort((a, b) => a - b));

export const orgSettingsSchema = z.object({
  name: z.string().trim().min(2).max(160).optional(),
  address: z.string().trim().max(300).nullable().optional(),
  phone: indianMobile.nullable().optional(),
  creditPolicyMode: z.enum(CREDIT_POLICY_MODES).optional(),
  creditWarnPct: z.number().int().min(1).max(98).optional(),
  creditNearPct: z.number().int().min(2).max(99).optional(),
  reminderOffsets: reminderOffsets.optional(),
  reminderMinGapDays: z.number().int().min(1).max(30).optional(),
  reminderChannel: z.enum(REMINDER_CHANNELS).optional(),
  monthlyStatementsEnabled: z.boolean().optional(),
  remindersEnabled: z.boolean().optional(),
  quietHoursStart: z.number().int().min(0).max(1439).optional(),
  quietHoursEnd: z.number().int().min(0).max(1439).optional(),
  defaultPaymentTermsDays: z.number().int().min(0).max(365).nullable().optional(),
  /** Require two-step verification for every member (the person enabling it must have it on). */
  requireMfa: z.boolean().optional(),
  /** Days after the due date before a payment counts as late in TrustScore (0–15). */
  trustGraceDays: z.number().int().min(0).max(15).optional(),
  /** Customers can sign in with their phone and see this shop's records. */
  portalEnabled: z.boolean().optional(),
  /** UPI ID (e.g. guptastore@okhdfcbank) for pay links in the customer portal. */
  upiVpa: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9._-]{2,200}@[A-Za-z][A-Za-z0-9]{1,63}$/, 'Enter a valid UPI ID, like name@bank')
    .nullable()
    .optional()
    .or(z.literal('').transform(() => null)),
});
export type OrgSettingsInput = z.infer<typeof orgSettingsSchema>;

// ---------- Customers ----------

export const createCustomerSchema = z.object({
  name: z.string().trim().min(1, 'Name is required').max(120),
  phone: indianMobile.optional().or(z.literal('').transform(() => undefined)),
  customerType: z.enum(CUSTOMER_TYPES).default('individual'),
  address: optionalText(300),
  notes: optionalText(1000),
  preferredLanguage: z.enum(LANGUAGES).default('en'),
  customerReference: optionalText(60),
  contactConsent: z.boolean().default(false),
  openingBalancePaise: nonNegativePaise.default(0),
  openingBalanceDate: localDate.optional(),
  /** When the old balance should be paid. Without it (or payment terms) it is never overdue. */
  openingBalanceDueDate: localDate.optional(),
});
export type CreateCustomerInput = z.input<typeof createCustomerSchema>;

export const updateCustomerSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  phone: indianMobile.nullable().optional().or(z.literal('').transform(() => null)),
  customerType: z.enum(CUSTOMER_TYPES).optional(),
  address: optionalText(300).nullable(),
  notes: optionalText(1000).nullable(),
  preferredLanguage: z.enum(LANGUAGES).optional(),
  customerReference: optionalText(60).nullable(),
  contactConsent: z.boolean().optional(),
  remindersEnabled: z.boolean().optional(),
  remindersPausedUntil: localDate.nullable().optional(),
});
export type UpdateCustomerInput = z.input<typeof updateCustomerSchema>;

export const creditLimitsSchema = z.object({
  creditLimitPaise: nonNegativePaise.nullable(),
  maxOverdueDays: z.number().int().min(0).max(3650).nullable(),
  maxOpenEntries: z.number().int().min(1).max(10000).nullable(),
  paymentTermsDays: z.number().int().min(0).max(365).nullable().optional(),
  /** False = cash only for this customer. */
  creditEnabled: z.boolean().optional(),
  /** False = nobody may override this customer's limits. */
  allowLimitOverride: z.boolean().optional(),
});
export type CreditLimitsInput = z.infer<typeof creditLimitsSchema>;

export const listCustomersQuery = paginationQuery.extend({
  search: z.string().trim().max(100).optional(),
  filter: z.enum(['all', 'outstanding', 'overdue', 'advance']).default('all'),
  sort: z.enum(['name', 'balance_desc', 'recent']).default('recent'),
});

// ---------- Udhaar (credit transactions) ----------

export const udhaarItemSchema = z.object({
  name: z.string().trim().min(1).max(120),
  quantity: z
    .string()
    .trim()
    .regex(/^\d{1,7}(\.\d{1,3})?$/, 'Quantity must be a number with up to 3 decimals')
    .default('1'),
  unit: optionalText(20),
  /** Line total in paise. Supplied explicitly so no fractional multiplication happens on money. */
  amountPaise: paiseAmount,
});

export const createUdhaarSchema = z
  .object({
    customerId: uuid,
    amountPaise: paiseAmount,
    transactionDate: localDate.optional(),
    dueDate: localDate.optional(),
    description: z.string().trim().min(1, 'Add a short description').max(200),
    invoiceNumber: optionalText(60),
    notes: optionalText(1000),
    items: z.array(udhaarItemSchema).max(100).optional(),
    /** Required when the credit policy demands an override. */
    overrideReason: optionalText(300),
  })
  .refine((v) => !v.items?.length || v.items.reduce((s, i) => s + i.amountPaise, 0) === v.amountPaise, {
    message: 'Item totals must add up to the entry amount',
    path: ['items'],
  })
  .refine((v) => !v.dueDate || !v.transactionDate || v.dueDate >= v.transactionDate, {
    message: 'Expected payment date cannot be before the transaction date',
    path: ['dueDate'],
  });
export type CreateUdhaarInput = z.input<typeof createUdhaarSchema>;

export const correctUdhaarSchema = z.object({
  reason: z.string().trim().min(3, 'Explain the correction').max(500),
  replacement: z
    .object({
      amountPaise: paiseAmount,
      description: z.string().trim().min(1).max(200),
      dueDate: localDate.optional(),
    })
    .optional(),
});
export type CorrectUdhaarInput = z.infer<typeof correctUdhaarSchema>;

export const listUdhaarQuery = paginationQuery.extend({
  customerId: uuid.optional(),
  ackStatus: z.enum(ACK_STATUSES).optional(),
  status: z.enum(['open', 'settled', 'reversed', 'overdue']).optional(),
  search: z.string().trim().max(100).optional(),
});

// ---------- Payments ----------

export const createPaymentSchema = z.object({
  customerId: uuid,
  amountPaise: paiseAmount,
  method: z.enum(PAYMENT_METHODS),
  paymentDate: localDate.optional(),
  externalReference: optionalText(80),
  notes: optionalText(500),
  allocations: z
    .array(z.object({ creditTransactionId: uuid, amountPaise: paiseAmount }))
    .max(200)
    .optional(),
  /** Settle for less: this much of the balance is given up together with the payment. Needs `payments.waive`. */
  discountPaise: paiseAmount.optional(),
});
export type CreatePaymentInput = z.input<typeof createPaymentSchema>;

/** Undo a wrong payment, a refund or a discount. The reason is kept in the history. */
export const undoPaymentSchema = z.object({
  reason: z.string().trim().min(3, 'Give a reason').max(500),
  /**
   * `mistake`: it never happened, so it is taken back on its own date and every month stays true.
   * `returned`: the money really came and went back (bounced cheque), so it goes back today.
   */
  cause: z.enum(['mistake', 'returned']).default('mistake'),
});
export type UndoPaymentInput = z.input<typeof undoPaymentSchema>;

/** Give back advance money the shop holds for a customer. */
export const refundAdvanceSchema = z.object({
  customerId: uuid,
  amountPaise: paiseAmount,
  method: z.enum(PAYMENT_METHODS),
  refundDate: localDate.optional(),
  externalReference: optionalText(80),
  notes: optionalText(500),
});
export type RefundAdvanceInput = z.input<typeof refundAdvanceSchema>;

/** Give up part of what a customer owes (settlement discount, bad debt). */
export const discountSchema = z.object({
  customerId: uuid,
  amountPaise: paiseAmount,
  /** Settle this entry; oldest first when omitted. */
  creditTransactionId: uuid.optional(),
  discountDate: localDate.optional(),
  reason: z.string().trim().min(3, 'Give a reason').max(300),
});
export type DiscountInput = z.input<typeof discountSchema>;

export const listPaymentsQuery = paginationQuery.extend({
  customerId: uuid.optional(),
  /** The list is money received. `true` adds discounts and returned goods, which also settle udhaar. */
  includeAdjustments: z.enum(['true', 'false']).default('false').transform((v) => v === 'true'),
  method: z.enum(PAYMENT_METHODS).optional(),
});

// ---------- Acknowledgements ----------

export const staffAckSchema = z.object({
  note: z.string().trim().min(3, 'Describe how the customer confirmed').max(500),
});

export const verifyOtpSchema = z.object({
  code: z.string().regex(/^\d{6}$/, 'Enter the 6-digit code'),
});

export const publicAckActionSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('confirm') }),
  z.object({
    action: z.literal('dispute'),
    reason: z.enum(DISPUTE_REASONS),
    message: z.string().trim().min(3).max(1000),
  }),
  z.object({ action: z.literal('clarify'), message: z.string().trim().min(3).max(1000) }),
]);
export type PublicAckActionInput = z.infer<typeof publicAckActionSchema>;

// ---------- Disputes ----------

export const createDisputeSchema = z.object({
  creditTransactionId: uuid,
  reason: z.enum(DISPUTE_REASONS),
  message: z.string().trim().min(3).max(1000),
});

export const disputeCommentSchema = z.object({
  message: z.string().trim().min(1).max(1000),
});

export const resolveDisputeSchema = z
  .object({
    resolution: z.enum(['upheld', 'corrected']),
    note: z.string().trim().min(3, 'Explain the resolution').max(1000),
    replacement: correctUdhaarSchema.shape.replacement,
  })
  .refine((v) => v.resolution === 'corrected' || !v.replacement, {
    message: 'A replacement entry only applies to corrections',
    path: ['replacement'],
  });
export type ResolveDisputeInput = z.infer<typeof resolveDisputeSchema>;

export const listDisputesQuery = paginationQuery.extend({
  status: z.enum(DISPUTE_STATUSES).optional(),
  customerId: uuid.optional(),
});

// ---------- Payment promises ----------

export const createPromiseSchema = z.object({
  customerId: uuid,
  promisedAmountPaise: paiseAmount,
  promisedDate: localDate,
  paymentMethod: z.enum(PAYMENT_METHODS).optional(),
  notes: optionalText(500),
});
export type CreatePromiseInput = z.input<typeof createPromiseSchema>;

export const reschedulePromiseSchema = z.object({
  promisedDate: localDate,
  promisedAmountPaise: paiseAmount.optional(),
  notes: optionalText(500),
});

export const listPromisesQuery = paginationQuery.extend({
  status: z.enum(PROMISE_STATUSES).optional(),
  customerId: uuid.optional(),
  dueOnOrBefore: localDate.optional(),
});

export const auditQuery = paginationQuery.extend({
  entityType: z.string().max(60).optional(),
  entityId: uuid.optional(),
});

// ---------- Phase 4A: suppliers, payables, expenses, cash flow ----------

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

/** GSTIN: 2-digit state code, PAN, entity number, 'Z', checksum. Format check only (no checksum verification). */
export const gstin = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/, 'Enter a valid 15-character GSTIN');

const reasonSchema = z.string().trim().min(3, 'Explain the reason').max(500);
export const reverseSchema = z.object({ reason: reasonSchema });

export const createSupplierSchema = z.object({
  name: z.string().trim().min(1, 'Name is required').max(160),
  phone: indianMobile.optional().or(z.literal('').transform(() => undefined)),
  gstin: gstin.optional().or(z.literal('').transform(() => undefined)),
  address: optionalText(300),
  notes: optionalText(1000),
  paymentTermsDays: z.number().int().min(0).max(365).nullable().optional(),
});
export type CreateSupplierInput = z.input<typeof createSupplierSchema>;

export const updateSupplierSchema = z.object({
  name: z.string().trim().min(1).max(160).optional(),
  phone: indianMobile.nullable().optional().or(z.literal('').transform(() => null)),
  gstin: gstin.nullable().optional().or(z.literal('').transform(() => null)),
  address: optionalText(300).nullable(),
  notes: optionalText(1000).nullable(),
  paymentTermsDays: z.number().int().min(0).max(365).nullable().optional(),
});

export const listSuppliersQuery = paginationQuery.extend({
  search: z.string().trim().max(100).optional(),
  filter: z.enum(['all', 'payable', 'overdue']).default('all'),
});

const lineItems = z.array(udhaarItemSchema).max(200).optional();

export const createBillSchema = z
  .object({
    supplierId: uuid,
    amountPaise: paiseAmount,
    billDate: localDate.optional(),
    dueDate: localDate.optional(),
    billNumber: optionalText(60),
    description: z.string().trim().min(1, 'Add a short description').max(200),
    notes: optionalText(1000),
    items: lineItems,
  })
  .refine((v) => !v.items?.length || v.items.reduce((s, i) => s + i.amountPaise, 0) === v.amountPaise, {
    message: 'Item totals must add up to the bill amount',
    path: ['items'],
  })
  .refine((v) => !v.dueDate || !v.billDate || v.dueDate >= v.billDate, {
    message: 'Due date cannot be before the bill date',
    path: ['dueDate'],
  });
export type CreateBillInput = z.input<typeof createBillSchema>;

export const listBillsQuery = paginationQuery.extend({
  supplierId: uuid.optional(),
  status: z.enum(['open', 'paid', 'overdue', 'reversed']).optional(),
  search: z.string().trim().max(100).optional(),
});

export const createSupplierPaymentSchema = z.object({
  supplierId: uuid,
  amountPaise: paiseAmount,
  method: z.enum(PAYMENT_METHODS),
  paymentDate: localDate.optional(),
  externalReference: optionalText(80),
  notes: optionalText(500),
  allocations: z
    .array(z.object({ purchaseId: uuid, amountPaise: paiseAmount }))
    .max(200)
    .optional(),
});
export type CreateSupplierPaymentInput = z.input<typeof createSupplierPaymentSchema>;

export const listSupplierPaymentsQuery = paginationQuery.extend({ supplierId: uuid.optional() });

export const createExpenseSchema = z.object({
  amountPaise: paiseAmount,
  category: z.enum(EXPENSE_CATEGORIES),
  method: z.enum(PAYMENT_METHODS),
  expenseDate: localDate.optional(),
  payee: optionalText(120),
  description: z.string().trim().min(1, 'Add a short description').max(200),
  notes: optionalText(1000),
});
export type CreateExpenseInput = z.input<typeof createExpenseSchema>;

export const listExpensesQuery = paginationQuery
  .extend({
    category: z.enum(EXPENSE_CATEGORIES).optional(),
    from: localDate.optional(),
    to: localDate.optional(),
    search: z.string().trim().max(100).optional(),
    includeReversed: z
      .enum(['true', 'false'])
      .default('false')
      .transform((v) => v === 'true'),
  })
  .refine((v) => !v.from || !v.to || v.from <= v.to, { message: '"From" must be before "to"', path: ['to'] });

export const createRecurringExpenseSchema = z
  .object({
    description: z.string().trim().min(1).max(200),
    category: z.enum(EXPENSE_CATEGORIES),
    amountPaise: paiseAmount,
    method: z.enum(PAYMENT_METHODS),
    payee: optionalText(120),
    frequency: z.enum(['weekly', 'monthly']),
    startDate: localDate,
    endDate: localDate.optional(),
  })
  .refine((v) => v.frequency !== 'monthly' || Number(v.startDate.slice(8, 10)) <= 28, {
    message: 'Monthly schedules must start on day 1–28',
    path: ['startDate'],
  })
  .refine((v) => !v.endDate || v.endDate >= v.startDate, { message: 'End date is before start date', path: ['endDate'] });
export type CreateRecurringExpenseInput = z.input<typeof createRecurringExpenseSchema>;

export const updateRecurringExpenseSchema = z.object({
  active: z.boolean().optional(),
  amountPaise: paiseAmount.optional(),
  description: z.string().trim().min(1).max(200).optional(),
  endDate: localDate.nullable().optional(),
});

/** Record one scheduled occurrence as an actual expense (amount may differ from the schedule). */
export const recordRecurringSchema = z.object({
  occurrenceDate: localDate,
  amountPaise: paiseAmount.optional(),
  method: z.enum(PAYMENT_METHODS).optional(),
  expenseDate: localDate.optional(),
  notes: optionalText(500),
});

export const openingCashSchema = z.object({
  asOfDate: localDate,
  cashPaise: nonNegativePaise,
  bankPaise: nonNegativePaise,
});

export const cashActualQuery = z
  .object({ from: localDate, to: localDate })
  .refine((v) => v.from <= v.to, { message: '"From" must be before "to"', path: ['to'] })
  .refine((v) => (Date.parse(v.to) - Date.parse(v.from)) / 86_400_000 <= 366, { message: 'Choose at most one year', path: ['to'] });

export const cashForecastQuery = z.object({
  horizon: z.coerce.number().int().refine((v) => [7, 30, 90].includes(v), 'Horizon must be 7, 30 or 90 days').default(30),
});


// ---------- Shopkeeper feature pack ----------

export const customerReminderSettingsSchema = z.object({
  remindersEnabled: z.boolean().optional(),
  remindersPausedUntil: localDate.nullable().optional(),
  /** null = use the business default schedule. */
  reminderOffsets: reminderOffsets.nullable().optional(),
  reminderChannel: z.enum(REMINDER_CHANNELS).nullable().optional(),
  /** The customer asked not to be contacted. */
  optedOut: z.boolean().optional(),
  email: z.email().trim().toLowerCase().nullable().optional().or(z.literal('').transform(() => null)),
  contactConsent: z.boolean().optional(),
});
export type CustomerReminderSettingsInput = z.input<typeof customerReminderSettingsSchema>;

export const listRemindersQuery = paginationQuery.extend({
  status: z.enum(['queued', 'sent', 'delivered', 'failed', 'cancelled', 'skipped']).optional(),
  customerId: uuid.optional(),
});

export const upcomingRemindersQuery = z.object({
  days: z.coerce.number().int().min(1).max(31).default(14),
});

/** Generic signed delivery webhook (adapters for real providers normalise into this shape). */
export const messagingWebhookSchema = z.object({
  providerMessageId: z.string().min(1).max(200),
  status: z.enum(['delivered', 'failed']),
  error: z.string().max(500).optional(),
});

export const createStatementSchema = z
  .object({ periodStart: localDate, periodEnd: localDate })
  .refine((v) => v.periodStart <= v.periodEnd, { message: 'Start must be on or before end', path: ['periodEnd'] })
  .refine((v) => (Date.parse(v.periodEnd) - Date.parse(v.periodStart)) / 86_400_000 <= 366, { message: 'Choose at most one year', path: ['periodEnd'] });

export const listStatementsQuery = paginationQuery.extend({ customerId: uuid.optional() });

export const shareStatementSchema = z.object({
  /** "link" = just create the secure link; other channels also send it through the messaging provider. */
  channel: z.enum(['link', 'sms', 'whatsapp', 'email']).default('link'),
  expiresInDays: z.number().int().min(1).max(90).default(30),
});

export const publicStatementQuerySchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('dispute'),
    creditTransactionId: uuid,
    reason: z.enum(DISPUTE_REASONS),
    message: z.string().trim().min(3).max(1000),
  }),
  z.object({ kind: z.literal('clarify'), message: z.string().trim().min(3).max(1000) }),
]);

export const VOICE_LANGUAGES = ['pa-IN', 'hi-IN', 'en-IN'] as const;

export const voiceParseSchema = z.object({
  transcript: z.string().trim().min(1, 'Nothing was heard').max(500),
  language: z.enum(VOICE_LANGUAGES),
  source: z.enum(['server_stt', 'device_stt', 'typed']).default('device_stt'),
});

export const voiceConfirmSchema = z.object({
  customerId: uuid,
  amountPaise: paiseAmount,
  description: z.string().trim().min(1).max(200),
  dueDate: localDate.optional(),
  overrideReason: optionalText(300),
});

// ---------- Products, sales and invoices (Phase 4B) ----------

export { GST_RATES_BP };
export const SALE_PAYMENT_MODES = ['cash', 'upi', 'bank_transfer', 'card', 'credit'] as const;
export const CREDIT_NOTE_SETTLEMENTS = ['adjust_balance', 'cash', 'upi', 'bank_transfer', 'card'] as const;

const gstRateBp = z
  .number()
  .int()
  .refine((v) => (GST_RATES_BP as readonly number[]).includes(v), 'GST rate must be 0, 0.25, 3, 5, 12, 18, 28 or 40%');
const hsnCode = z
  .string()
  .trim()
  .regex(/^\d{4,8}$/, 'HSN/SAC code is 4 to 8 digits')
  .optional()
  .or(z.literal('').transform(() => undefined));
/** Quantity in thousandths (1.5 kg = 1500). */
export const quantityMilli = z.number().int().positive('Quantity must be greater than zero').max(1_000_000_000);

export const createProductSchema = z.object({
  name: z.string().trim().min(1, 'Name is required').max(120),
  sku: optionalText(40),
  hsnCode,
  unit: z.string().trim().min(1).max(20).default('pcs'),
  salePricePaise: nonNegativePaise,
  priceIncludesTax: z.boolean().default(true),
  gstRateBp: gstRateBp.default(0),
  costPricePaise: nonNegativePaise.nullable().optional(),
});
export const updateProductSchema = createProductSchema.partial().extend({
  archived: z.boolean().optional(),
  /** null (or "") clears the SKU / HSN code. */
  sku: z.string().trim().max(40).nullable().optional().transform((v) => (v === '' ? null : v)),
  hsnCode: z.string().trim().regex(/^\d{4,8}$/, 'HSN/SAC code is 4 to 8 digits').nullable().optional().or(z.literal('').transform(() => null)),
});
export const listProductsQuery = paginationQuery.extend({
  search: z.string().trim().max(80).optional(),
  includeArchived: z.enum(['true', 'false']).default('false').transform((v) => v === 'true'),
});

export const saleLineSchema = z.object({
  productId: uuid.optional(),
  /** Required when no product is chosen; otherwise defaults to the product name. */
  name: z.string().trim().min(1).max(160).optional(),
  hsnCode,
  unit: z.string().trim().max(20).optional(),
  quantityMilli,
  /** Defaults to the product price. */
  unitPricePaise: nonNegativePaise.optional(),
  priceIncludesTax: z.boolean().optional(),
  discountPaise: nonNegativePaise.default(0),
  gstRateBp: gstRateBp.optional(),
});

export const createSaleSchema = z
  .object({
    customerId: uuid.optional(),
    /** Walk-in buyer name for a cash sale without a customer record. */
    buyerName: optionalText(120),
    /** For B2B tax invoices; also decides intra/inter-state supply. */
    buyerGstin: z.string().trim().toUpperCase().regex(/^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/, 'Enter a valid 15-character GSTIN').optional().or(z.literal('').transform(() => undefined)),
    /** Place of supply when the buyer has no GSTIN (2-digit state code). */
    buyerStateCode: z.string().regex(/^\d{2}$/).optional(),
    saleDate: localDate.optional(),
    dueDate: localDate.optional(),
    paymentMode: z.enum(SALE_PAYMENT_MODES),
    lines: z.array(saleLineSchema).min(1, 'Add at least one item').max(200),
    notes: optionalText(500),
    /** Required when a credit sale needs a credit-limit override. */
    overrideReason: optionalText(300),
  })
  .refine((v) => v.paymentMode !== 'credit' || v.customerId, { message: 'A credit sale needs a customer', path: ['customerId'] })
  .refine((v) => v.lines.every((l) => l.productId || l.name), { message: 'Each line needs a product or a name', path: ['lines'] })
  .refine((v) => !v.dueDate || v.paymentMode === 'credit', { message: 'Only credit sales have a due date', path: ['dueDate'] })
  .refine((v) => !v.dueDate || !v.saleDate || v.dueDate >= v.saleDate, { message: 'Due date cannot be before the sale date', path: ['dueDate'] });
export type CreateSaleInput = z.input<typeof createSaleSchema>;

export const listSalesQuery = paginationQuery.extend({
  customerId: uuid.optional(),
  paymentMode: z.enum(SALE_PAYMENT_MODES).optional(),
  paymentStatus: z.enum(['paid', 'partially_paid', 'unpaid', 'overdue', 'returned']).optional(),
  from: localDate.optional(),
  to: localDate.optional(),
  search: z.string().trim().max(80).optional(),
});

export const createCreditNoteSchema = z.object({
  reason: z.string().trim().min(3, 'Give a reason for the return').max(300),
  noteDate: localDate.optional(),
  /** For a credit sale the default is to reduce the customer's balance; a cash sale is refunded. */
  settlement: z.enum(CREDIT_NOTE_SETTLEMENTS).optional(),
  lines: z
    .array(z.object({ saleItemId: uuid, quantityMilli }))
    .min(1, 'Choose at least one item to return')
    .max(200)
    .refine((ls) => new Set(ls.map((l) => l.saleItemId)).size === ls.length, 'Each item can appear once'),
});
export type CreateCreditNoteInput = z.input<typeof createCreditNoteSchema>;

export const invoiceSettingsSchema = z.object({
  gstin: z.string().trim().toUpperCase().regex(/^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/, 'Enter a valid 15-character GSTIN').nullable().optional().or(z.literal('').transform(() => null)),
  /** State code when the business has no GSTIN (decides intra/inter-state supply). */
  stateCode: z.string().regex(/^\d{2}$/).nullable().optional(),
  invoicePrefix: z.string().trim().toUpperCase().regex(/^[A-Z0-9]{1,4}$/, '1 to 4 letters or digits').optional(),
  creditNotePrefix: z.string().trim().toUpperCase().regex(/^[A-Z0-9]{1,4}$/, '1 to 4 letters or digits').optional(),
  roundInvoiceTotals: z.boolean().optional(),
});

// ---------- Reports and analytics ----------

export const dateRangeQuery = z
  .object({ from: localDate.optional(), to: localDate.optional() })
  .refine((v) => !v.from || !v.to || v.from <= v.to, { message: '"from" must be on or before "to"', path: ['from'] });

export const salesReportQuery = z.object({
  from: localDate.optional(),
  to: localDate.optional(),
  groupBy: z.enum(['day', 'month', 'product', 'customer', 'payment_mode']).default('day'),
  format: z.enum(['json', 'csv']).default('json'),
});
export const reportFormatQuery = z.object({
  from: localDate.optional(),
  to: localDate.optional(),
  format: z.enum(['json', 'csv']).default('json'),
});

// ---------- Financial assistant ----------

export const assistantAskSchema = z.object({
  question: z.string().trim().min(3, 'Ask a question').max(500),
});
export const collectionDraftSchema = z.object({
  customerId: uuid,
  language: z.enum(LANGUAGES).optional(),
  tone: z.enum(['friendly', 'firm']).default('friendly'),
});

// ---------- Customer portal ----------

export const portalOtpRequestSchema = z.object({ phone: indianMobile });
export const portalOtpVerifySchema = z.object({ phone: indianMobile, code: z.string().trim().regex(/^\d{6}$/, 'Enter the 6-digit code') });
export const portalDisputeSchema = z.object({ reason: z.enum(DISPUTE_REASONS), message: z.string().trim().min(3).max(1000) });
export const portalCorrectionSchema = z.object({ message: z.string().trim().min(3, 'Tell the shop what is wrong').max(1000) });
export const portalContactSchema = z.object({
  email: z.email().trim().toLowerCase().nullable().optional().or(z.literal('').transform(() => null)),
  address: z.string().trim().max(300).nullable().optional(),
});

// ---------- Platform administration ----------

const adminReason = z.string().trim().min(5, 'Give a reason (it is recorded in the audit log)').max(500);
export const adminOrgStatusSchema = z.object({ status: z.enum(['active', 'suspended']), reason: adminReason });
export const adminUserStatusSchema = z.object({ status: z.enum(['active', 'disabled']), reason: adminReason });
export const adminPlanSchema = z.object({
  planCode: z.string().trim().min(2).max(30),
  status: z.enum(['trial', 'active', 'past_due', 'cancelled']),
  currentPeriodEnd: localDate.nullable().optional(),
  reason: adminReason,
});
export const adminSupportRequestSchema = z.object({
  orgId: uuid,
  reason: z.string().trim().min(10, 'Explain why support needs access').max(500),
  hours: z.number().int().min(1).max(72).default(4),
});
export const supportDecisionSchema = z.object({ hours: z.number().int().min(1).max(72).optional() });
export const featureFlagSchema = z.object({
  description: z.string().trim().min(3).max(300),
  enabledGlobally: z.boolean(),
  enabledOrgIds: z.array(uuid).max(500).default([]),
});
export const featureFlagKey = z.string().regex(/^[a-z][a-z0-9_.-]{2,60}$/, 'Use lowercase letters, digits, dot, dash or underscore');
export const platformSettingSchema = z.object({ value: z.json() });
export const ABUSE_CATEGORIES = ['harassment', 'threats', 'wrong_records', 'privacy', 'fraud', 'spam', 'other'] as const;
export const abuseReportSchema = z.object({
  customerId: uuid.optional(),
  category: z.enum(ABUSE_CATEGORIES),
  description: z.string().trim().min(10, 'Describe what happened').max(2000),
});
export const abuseResolveSchema = z.object({ status: z.enum(['reviewing', 'resolved', 'dismissed']), note: z.string().trim().min(3).max(1000) });
export const adminSearchQuery = paginationQuery.extend({ search: z.string().trim().max(120).optional() });

// ---------- TrustScore ----------

export const TRUST_LANGS = ['en', 'hi', 'pa'] as const;
export const trustLangQuery = z.object({ lang: z.enum(TRUST_LANGS).default('en') });
export const trustShareCreateSchema = z.object({
  target: z.discriminatedUnion('type', [
    z.object({ type: z.literal('business'), code: z.string().trim().toUpperCase().regex(/^[A-Z0-9]{8}$/, 'Enter the 8-character code the shop gave you') }),
    z.object({ type: z.literal('link') }),
  ]),
  expiresInDays: z.number().int().min(1).max(30).default(7),
  /** The customer must tick "I agree" to the exact list of what is shared. */
  consent: z.literal(true, { error: 'Please confirm that you agree to share' }),
});
export const trustSharePreviewQuery = z.object({ code: z.string().trim().toUpperCase().regex(/^[A-Z0-9]{8}$/) });
export const trustDisputeSchema = z.object({
  reason: z.enum(DISPUTE_REASONS),
  /** Omit only for "wrong_customer" (this whole account is not mine). */
  entryId: uuid.optional(),
  message: z.string().trim().min(3).max(1000),
  /** e.g. UPI/UTR number or receipt reference supporting the claim. */
  evidenceReference: z.string().trim().max(120).optional(),
});
