/** API response shapes. All money fields are integer paise; all *Date fields are business-local YYYY-MM-DD. */
import type { LedgerEntryKind } from '@flowledger/domain';
import type { Permission, Role } from './permissions';

export interface Paginated<T> {
  items: T[];
  page: number;
  pageSize: number;
  total: number;
}

export interface SessionUser {
  id: string;
  name: string;
  email: string;
  /** Two-step verification (authenticator app) is on for this account. */
  mfaEnabled: boolean;
  emailVerified: boolean;
}

export interface MembershipSummary {
  orgId: string;
  orgName: string;
  role: Role;
  permissions: Permission[];
}

/** Returned by login instead of a session when the account has two-step verification on. */
export interface MfaChallengeResponse {
  mfaRequired: true;
  challengeToken: string;
  expiresAt: string;
}

export type LoginResponse = SessionResponse | MfaChallengeResponse;

export interface MfaSetupResponse {
  /** For typing into an app manually; shown once. */
  secret: string;
  otpauthUrl: string;
  qrSvgDataUrl: string;
}

export interface MfaStatusDto {
  enabled: boolean;
  enabledAt: string | null;
  recoveryCodesRemaining: number;
}

export interface SecurityEventDto {
  event: string;
  createdAt: string;
  userAgent: string | null;
}

export interface SessionResponse {
  user: SessionUser;
  memberships: MembershipSummary[];
}

export interface OrgSettings {
  id: string;
  name: string;
  city: string | null;
  timezone: string;
  creditPolicyMode: 'warn' | 'require_override' | 'block';
  remindersEnabled: boolean;
  quietHoursStart: number;
  quietHoursEnd: number;
  defaultPaymentTermsDays: number | null;
  today: string;
  address: string | null;
  phone: string | null;
  creditWarnPct: number;
  creditNearPct: number;
  reminderOffsets: number[];
  reminderMinGapDays: number;
  reminderChannel: 'sms' | 'whatsapp' | 'email';
  monthlyStatementsEnabled: boolean;
  portalEnabled: boolean;
  upiVpa: string | null;
  trustGraceDays: number;
  requireMfa: boolean;
  /** Customers enter this code in their portal to share their TrustScore with this shop. */
  trustShareCode: string | null;
  /** What FlowLedger can really send by itself. The shop sends everything else from its own phone. */
  messageChannels: ('sms' | 'whatsapp' | 'email')[];
}

export interface InvoiceSettingsDto {
  gstin: string | null;
  stateCode: string | null;
  invoicePrefix: string;
  creditNotePrefix: string;
  roundInvoiceTotals: boolean;
  /** "tax_invoice" when a GSTIN is set; otherwise sales are issued as a "bill_of_supply" without GST. */
  documentType: 'tax_invoice' | 'bill_of_supply';
}

export type VerificationLevel = 'unverified' | 'contact_verified' | 'portal_registered' | 'identity_verified';

export interface CustomerSummary {
  id: string;
  name: string;
  phone: string | null;
  customerType: 'individual' | 'business';
  verificationLevel: VerificationLevel;
  balancePaise: number;
  overduePaise: number;
  lastActivityAt: string | null;
  createdAt: string;
}

export interface CustomerDetail extends CustomerSummary {
  address: string | null;
  notes: string | null;
  preferredLanguage: 'en' | 'hi' | 'pa';
  customerReference: string | null;
  contactConsent: boolean;
  remindersEnabled: boolean;
  remindersPausedUntil: string | null;
  creditLimitPaise: number | null;
  maxOverdueDays: number | null;
  maxOpenEntries: number | null;
  paymentTermsDays: number | null;
  availableCreditPaise: number | null;
  creditEnabled: boolean;
  allowLimitOverride: boolean;
  utilization: CreditUtilizationDto;
  email: string | null;
  reminderOffsets: number[] | null;
  reminderChannel: 'sms' | 'whatsapp' | 'email' | null;
  remindersOptedOut: boolean;
  totals: {
    openingBalancePaise: number;
    totalUdhaarPaise: number;
    totalPaymentsPaise: number;
    totalReversalsPaise: number;
    unappliedPaise: number;
    openEntries: number;
    oldestOverdueDays: number;
  };
  lastPaymentDate: string | null;
  nextPromise: { id: string; promisedDate: string; promisedAmountPaise: number } | null;
  pendingAcknowledgements: number;
  openDisputes: number;
  behaviour: {
    averageDelayDays: number | null;
    onTimeSettlements: number;
    lateSettlements: number;
    sampleSize: number;
    acknowledgedCount: number;
    disputedCount: number;
    promisesFulfilled: number;
    promisesMissed: number;
    promisesPartial: number;
    explanations: string[];
  };
}

export interface StatementRowDto {
  id: string;
  kind: LedgerEntryKind;
  date: string;
  createdAt: string;
  reference: string;
  description: string;
  debitPaise: number;
  creditPaise: number;
  balancePaise: number;
  reversed: boolean;
  ackStatus: string | null;
  /** `payment` lines open with the payments API; `entry` lines are udhaar, corrections and money given back. */
  source: 'entry' | 'payment';
  method: string | null;
}

export interface StatementResponse {
  customerId: string;
  rows: StatementRowDto[];
  totals: {
    openingBalancePaise: number;
    totalUdhaarPaise: number;
    totalPaymentsPaise: number;
    totalReversalsPaise: number;
    closingBalancePaise: number;
  };
}

export interface CreditViolationDto {
  code: 'credit_disabled' | 'credit_limit' | 'overdue_days' | 'open_entries';
  message: string;
}

export interface CreditCheckResponse {
  decision: 'allow' | 'warn' | 'override_required' | 'block';
  violations: CreditViolationDto[];
  availableCreditPaise: number | null;
  projectedBalancePaise: number;
  canOverride: boolean;
  utilization: CreditUtilizationDto;
  projectedUtilization: CreditUtilizationDto;
}

export interface CreditUtilizationDto {
  level: 'no_limit' | 'normal' | 'approaching' | 'near' | 'reached';
  percent: number | null;
  availableCreditPaise: number | null;
  label: string;
}

export interface CreditOverviewDto {
  customerId: string;
  creditEnabled: boolean;
  allowLimitOverride: boolean;
  creditLimitPaise: number | null;
  outstandingPaise: number;
  overduePaise: number;
  maxOverdueDays: number | null;
  maxOpenEntries: number | null;
  openEntries: number;
  paymentTermsDays: number | null;
  utilization: CreditUtilizationDto;
  thresholds: { warnPct: number; nearPct: number };
  oldestOutstanding: { creditTransactionId: string; reference: string; transactionDate: string; dueDate: string | null; openPaise: number; daysOutstanding: number } | null;
  recentOverrides: { creditTransactionId: string; reference: string; amountPaise: number; mode: string; reason: string; byUserName: string | null; createdAt: string }[];
}

export interface UdhaarItemDto {
  name: string;
  quantity: string;
  unit: string | null;
  amountPaise: number;
}

export interface UdhaarDto {
  id: string;
  reference: string;
  kind: 'opening_balance' | 'udhaar' | 'reversal' | 'payment_reversal' | 'refund';
  customerId: string;
  customerName: string;
  amountPaise: number;
  allocatedPaise: number;
  openPaise: number;
  transactionDate: string;
  dueDate: string | null;
  description: string;
  invoiceNumber: string | null;
  notes: string | null;
  status: 'posted' | 'reversed';
  ackStatus: 'pending' | 'acknowledged' | 'disputed' | 'clarification_requested' | 'partially_acknowledged' | 'cancelled' | 'corrected';
  ackMethod: string | null;
  acknowledgedAt: string | null;
  reversesId: string | null;
  reversedById: string | null;
  creditOverride: { reason: string; byUserId: string; violations: CreditViolationDto[] } | null;
  items: UdhaarItemDto[];
  createdBy: string;
  createdAt: string;
}

export interface CreateUdhaarResponse {
  entry: UdhaarDto;
  creditCheck: CreditCheckResponse;
  balanceAfterPaise: number;
}

export interface PaymentAllocationDto {
  id: string;
  creditTransactionId: string;
  creditReference: string;
  amountPaise: number;
  voidedAt: string | null;
  voidReason: string | null;
  createdAt: string;
}

export interface PaymentDto {
  id: string;
  reference: string;
  customerId: string;
  customerName: string;
  amountPaise: number;
  unappliedPaise: number;
  method: string;
  paymentDate: string;
  externalReference: string | null;
  notes: string | null;
  allocations: PaymentAllocationDto[];
  recordedBy: string;
  createdAt: string;
  /** Set when the payment (or discount) was undone. It stays visible, but counts for nothing. */
  reversal: { reference: string; reason: string; at: string } | null;
}

export interface CreatePaymentResponse {
  payment: PaymentDto;
  /** The discount given together with this payment, if any. */
  discount: PaymentDto | null;
  balanceAfterPaise: number;
}

export interface CorrectionResponse {
  reference: string;
  /** The new ledger entry. */
  entryId: string;
  customerId: string;
  balanceAfterPaise: number;
}

export interface AckLinkResponse {
  url: string;
  expiresAt: string;
  shareText: string;
  /** QR code of `url` as an SVG data URL, for the customer to scan at the counter. */
  qrSvgDataUrl: string;
}

export interface PublicAckView {
  shopName: string;
  customerName: string;
  reference: string;
  transactionDate: string;
  dueDate: string | null;
  description: string;
  items: UdhaarItemDto[];
  amountPaise: number;
  previousBalancePaise: number;
  currentBalancePaise: number;
  ackStatus: UdhaarDto['ackStatus'];
  entryStatus: 'posted' | 'reversed';
  actionAvailable: boolean;
  expiresAt: string;
  /** When the shop recorded the entry (ISO timestamp). */
  recordedAt: string;
  paymentTermsDays: number | null;
  shopPhone: string | null;
}

export interface DisputeMessageDto {
  id: string;
  authorType: 'customer' | 'staff' | 'system';
  authorName: string | null;
  message: string;
  createdAt: string;
}

export interface DisputeDto {
  id: string;
  customerId: string;
  customerName: string;
  /** Null when the query is about a whole statement rather than one entry. */
  creditTransactionId: string | null;
  creditReference: string | null;
  amountPaise: number | null;
  statementId: string | null;
  statementNumber: string | null;
  reason: string;
  status: 'open' | 'under_review' | 'resolved_upheld' | 'resolved_corrected' | 'withdrawn';
  raisedBy: 'customer' | 'staff';
  resolutionNote: string | null;
  resolvedAt: string | null;
  messages: DisputeMessageDto[];
  createdAt: string;
}

export interface PromiseDto {
  id: string;
  customerId: string;
  customerName: string;
  promisedAmountPaise: number;
  promisedDate: string;
  paymentMethod: string | null;
  notes: string | null;
  status: 'upcoming' | 'fulfilled' | 'partially_fulfilled' | 'missed' | 'rescheduled' | 'cancelled';
  paidTowardsPaise: number;
  rescheduledToId: string | null;
  recordedBy: string;
  createdAt: string;
}

export interface DashboardResponse {
  today: string;
  totalOutstandingPaise: number;
  overduePaise: number;
  overdueCustomers: number;
  customersWithBalance: number;
  advancesPaise: number;
  udhaarGivenTodayPaise: number;
  collectedTodayPaise: number;
  collectedThisMonthPaise: number;
  pendingAcknowledgements: number;
  openDisputes: number;
  promisesDueToday: PromiseDto[];
  missedPromises: number;
  aging: Record<'current' | 'd1_30' | 'd31_60' | 'd61_90' | 'd90_plus', number>;
  topOutstanding: { customerId: string; name: string; balancePaise: number; overduePaise: number }[];
  recentActivity: {
    id: string;
    type: 'udhaar' | 'payment' | 'reversal' | 'payment_reversal' | 'refund' | 'discount';
    reference: string;
    customerId: string;
    customerName: string;
    amountPaise: number;
    date: string;
    createdAt: string;
  }[];
  alerts: { severity: 'info' | 'warning' | 'critical'; message: string; href: string | null }[];
  /** Present only when the member can read payables / cash flow. */
  payables: { totalPayablePaise: number; overduePaise: number; dueNext7DaysPaise: number } | null;
  cash: { cashPaise: number; bankPaise: number; openingBalanceSet: boolean } | null;
  expensesThisMonthPaise: number | null;
}

export interface AuditLogDto {
  id: string;
  action: string;
  entityType: string;
  entityId: string | null;
  actorType: 'user' | 'customer' | 'system' | 'support';
  actorName: string | null;
  summary: string;
  metadata: unknown;
  createdAt: string;
}

export interface NotificationLogDto {
  id: string;
  channel: string;
  templateKey: string;
  status: 'queued' | 'sent' | 'delivered' | 'failed' | 'cancelled' | 'skipped';
  ruleKey: string | null;
  customerId: string | null;
  customerName: string | null;
  recipientMasked: string | null;
  /** The shopkeeper opened it in their own WhatsApp. FlowLedger cannot know whether they pressed send. */
  sentByShop: boolean;
  attempts: number;
  deliveredAt: string | null;
  body: string;
  error: string | null;
  createdAt: string;
  sentAt: string | null;
}

export interface MemberDto {
  userId: string;
  name: string;
  email: string;
  role: Role;
  status: 'active' | 'disabled';
  createdAt: string;
}

// ---------- Phase 4A ----------

export type ExpenseCategory =
  | 'rent'
  | 'salaries'
  | 'utilities'
  | 'transport'
  | 'supplies'
  | 'maintenance'
  | 'marketing'
  | 'taxes_fees'
  | 'bank_charges'
  | 'other';

export interface SupplierSummary {
  id: string;
  name: string;
  phone: string | null;
  gstin: string | null;
  /** What the business owes this supplier (negative = advance paid to supplier). */
  payablePaise: number;
  overduePaise: number;
  createdAt: string;
}

export interface SupplierDetail extends SupplierSummary {
  address: string | null;
  notes: string | null;
  paymentTermsDays: number | null;
  totals: {
    totalBilledPaise: number;
    totalPaidPaise: number;
    totalReversedPaise: number;
    unappliedPaise: number;
    openBills: number;
  };
  nextDue: { purchaseId: string; dueDate: string; openPaise: number } | null;
}

export interface SupplierStatementRow {
  id: string;
  kind: 'bill' | 'reversal' | 'payment' | 'payment_reversal';
  date: string;
  createdAt: string;
  reference: string;
  description: string;
  /** Increases what you owe. */
  billedPaise: number;
  /** Decreases what you owe. */
  paidPaise: number;
  balancePaise: number;
  reversed: boolean;
}

export interface BillDto {
  id: string;
  reference: string;
  kind: 'bill' | 'reversal';
  supplierId: string;
  supplierName: string;
  billNumber: string | null;
  billDate: string;
  dueDate: string | null;
  amountPaise: number;
  paidPaise: number;
  openPaise: number;
  description: string;
  notes: string | null;
  status: 'posted' | 'reversed';
  reversesId: string | null;
  reversedById: string | null;
  items: UdhaarItemDto[];
  createdBy: string;
  createdAt: string;
}

export interface SupplierPaymentDto {
  id: string;
  reference: string;
  supplierId: string;
  supplierName: string;
  amountPaise: number;
  unappliedPaise: number;
  method: string;
  paymentDate: string;
  externalReference: string | null;
  notes: string | null;
  allocations: {
    id: string;
    purchaseId: string;
    billReference: string;
    amountPaise: number;
    voidedAt: string | null;
    voidReason: string | null;
  }[];
  recordedBy: string;
  createdAt: string;
  reversal: { reference: string; reason: string; at: string } | null;
}

export interface PayablesSummary {
  today: string;
  totalPayablePaise: number;
  overduePaise: number;
  dueNext7DaysPaise: number;
  suppliersWithBalance: number;
  aging: Record<'current' | 'd1_30' | 'd31_60' | 'd61_90' | 'd90_plus', number>;
  upcoming: { purchaseId: string; reference: string; supplierId: string; supplierName: string; dueDate: string; openPaise: number }[];
}

export interface ExpenseDto {
  id: string;
  reference: string;
  kind: 'expense' | 'reversal';
  expenseDate: string;
  category: ExpenseCategory;
  amountPaise: number;
  method: string;
  payee: string | null;
  description: string;
  notes: string | null;
  status: 'posted' | 'reversed';
  reversesId: string | null;
  reversedById: string | null;
  recurringExpenseId: string | null;
  createdBy: string;
  createdAt: string;
}

export interface ExpenseListResponse extends Paginated<ExpenseDto> {
  /** Net total (expenses minus reversals) of everything matching the filters, not just this page. */
  netTotalPaise: number;
  byCategory: { category: ExpenseCategory; netPaise: number }[];
}

export interface RecurringExpenseDto {
  id: string;
  description: string;
  category: ExpenseCategory;
  amountPaise: number;
  method: string;
  payee: string | null;
  frequency: 'weekly' | 'monthly';
  startDate: string;
  endDate: string | null;
  active: boolean;
  /** Occurrences up to today that have not been recorded as an actual expense. */
  dueOccurrences: string[];
  nextOccurrence: string | null;
  lastRecorded: { expenseId: string; period: string; expenseDate: string } | null;
}

export interface OpeningCashDto {
  asOfDate: string;
  cashPaise: number;
  bankPaise: number;
  setAt: string;
}

export interface CashActualDay {
  date: string;
  inflowPaise: number;
  outflowPaise: number;
  closingPaise: number;
}

/** Actual money movement through cash and bank accounts. Never contains projections. */
export interface CashActualResponse {
  kind: 'actual';
  from: string;
  to: string;
  openingPaise: number;
  closingPaise: number;
  totalInflowPaise: number;
  totalOutflowPaise: number;
  byAccount: { cashPaise: number; bankPaise: number };
  bySource: { source: string; label: string; inflowPaise: number; outflowPaise: number }[];
  days: CashActualDay[];
  openingBalanceSet: boolean;
}

export interface CashForecastResponse {
  kind: 'forecast';
  startDate: string;
  endDate: string;
  startingBalancePaise: number;
  endingBalancePaise: number;
  totalExpectedInPaise: number;
  totalExpectedOutPaise: number;
  lowestBalance: { date: string; balancePaise: number };
  days: { date: string; expectedInPaise: number; expectedOutPaise: number; projectedBalancePaise: number }[];
  bySource: { source: string; label: string; inPaise: number; outPaise: number }[];
  excluded: { overdueReceivablesPaise: number; overduePayablesPaise: number };
  upcoming: { date: string; direction: 'in' | 'out'; source: string; label: string; amountPaise: number; href: string | null }[];
  assumptions: string[];
  openingBalanceSet: boolean;
}


// ---------- Shopkeeper feature pack ----------

/** A reminder the shop sends itself, because its channel is not connected for automatic sending. */
export interface ReminderToSendDto {
  customerId: string;
  customerName: string;
  phone: string;
  dueAmountPaise: number;
  /** The day the reminder became due (it stays listed for a week). */
  since: string;
  message: string;
}

export interface UpcomingReminderDto {
  customerId: string;
  customerName: string;
  date: string;
  ruleKey: string;
  channel: 'sms' | 'whatsapp' | 'email';
  /** What the reminder would ask for if nothing is paid before then. */
  dueAmountPaise: number;
}

export interface StatementRowSnapshot {
  id: string;
  kind: LedgerEntryKind;
  date: string;
  reference: string;
  description: string;
  debitPaise: number;
  creditPaise: number;
  balancePaise: number;
}

export interface StatementDto {
  id: string;
  statementNumber: string;
  customerId: string;
  customerName: string;
  periodStart: string;
  periodEnd: string;
  generationType: 'monthly' | 'manual';
  openingPaise: number;
  udhaarPaise: number;
  paymentsPaise: number;
  adjustmentsPaise: number;
  closingPaise: number;
  rows: StatementRowSnapshot[];
  contentHash: string;
  generatedAt: string;
  generatedByName: string | null;
  /** Re-computed from today's ledger: false if something was later back-dated into this period. */
  matchesCurrentLedger: boolean;
  business: { name: string; address: string | null; phone: string | null; gstin: string | null };
}

export interface StatementSummaryDto {
  id: string;
  statementNumber: string;
  customerId: string;
  customerName: string;
  periodStart: string;
  periodEnd: string;
  generationType: 'monthly' | 'manual';
  openingPaise: number;
  closingPaise: number;
  generatedAt: string;
}

export interface StatementShareResponse {
  url: string;
  expiresAt: string;
  sent: { channel: string; status: 'sent' | 'failed'; error: string | null } | null;
}

export interface AckAttemptDto {
  id: string;
  method: 'link' | 'otp' | 'staff_assisted' | 'portal' | 'qr';
  /** "expired" is reported for active links past their expiry. */
  status: 'active' | 'used' | 'expired' | 'revoked';
  action: 'confirm' | 'dispute' | 'clarify' | null;
  expiresAt: string | null;
  actedAt: string | null;
  note: string | null;
  createdBy: string | null;
  createdAt: string;
}

export interface PublicStatementView {
  /** Entries on this statement that already have an open query (cannot be queried again until answered). */
  openQueryEntryIds: string[];
  /** A general question about this statement is already open. */
  generalQueryOpen: boolean;
  shopName: string;
  shopPhone: string | null;
  shopAddress: string | null;
  customerName: string;
  statementNumber: string;
  periodStart: string;
  periodEnd: string;
  generatedAt: string;
  openingPaise: number;
  udhaarPaise: number;
  paymentsPaise: number;
  adjustmentsPaise: number;
  closingPaise: number;
  rows: StatementRowSnapshot[];
  expiresAt: string;
}

export interface VoiceSessionDto {
  id: string;
  language: 'pa-IN' | 'hi-IN' | 'en-IN';
  transcript: string;
  status: 'draft' | 'confirmed' | 'cancelled';
  expiresAt: string;
  draft: {
    customerQuery: string | null;
    customerMatches: { id: string; name: string; score: number; balancePaise: number }[];
    selectedCustomerId: string | null;
    requiresCustomerSelection: boolean;
    amountPaise: number | null;
    amountCandidates: number[];
    transactionType: 'credit' | 'payment' | 'unknown';
    description: string;
    dueDate: string | null;
    items: { name: string; quantity: string; unit: string }[];
    confidence: 'high' | 'medium' | 'low';
    issues: string[];
    /** Plain-language prompts for what the shopkeeper must check before saving. */
    prompts: string[];
  };
  creditTransactionId: string | null;
}

// ---------- Phase 4B: products, sales, credit notes ----------

export interface ProductDto {
  id: string;
  name: string;
  sku: string | null;
  hsnCode: string | null;
  unit: string;
  salePricePaise: number;
  priceIncludesTax: boolean;
  gstRateBp: number;
  costPricePaise: number | null;
  archived: boolean;
}

export type SalePaymentMode = 'cash' | 'upi' | 'bank_transfer' | 'card' | 'credit';
export type SalePaymentStatus = 'paid' | 'partially_paid' | 'unpaid' | 'overdue' | 'returned';

export interface SaleItemDto {
  id: string;
  lineNo: number;
  productId: string | null;
  name: string;
  hsnCode: string | null;
  unit: string | null;
  quantityMilli: number;
  unitPricePaise: number;
  priceIncludesTax: boolean;
  discountPaise: number;
  gstRateBp: number;
  taxablePaise: number;
  cgstPaise: number;
  sgstPaise: number;
  igstPaise: number;
  totalPaise: number;
  returnedQuantityMilli: number;
}

export interface CreditNoteSummaryDto {
  id: string;
  noteNumber: string;
  noteDate: string;
  totalPaise: number;
  settlement: 'adjust_balance' | 'cash' | 'upi' | 'bank_transfer' | 'card';
}

export interface SaleDto {
  id: string;
  invoiceNumber: string;
  documentType: 'tax_invoice' | 'bill_of_supply';
  saleDate: string;
  dueDate: string | null;
  customerId: string | null;
  customerName: string | null;
  buyerName: string | null;
  buyerGstin: string | null;
  supplyType: 'intra_state' | 'inter_state';
  paymentMode: SalePaymentMode;
  taxablePaise: number;
  cgstPaise: number;
  sgstPaise: number;
  igstPaise: number;
  discountPaise: number;
  roundOffPaise: number;
  totalPaise: number;
  returnedPaise: number;
  /** For credit sales: what is still owed on this invoice. Zero for paid/returned sales. */
  outstandingPaise: number;
  paymentStatus: SalePaymentStatus;
  creditTransactionId: string | null;
  creditReference: string | null;
  notes: string | null;
  items: SaleItemDto[];
  creditNotes: CreditNoteSummaryDto[];
  createdBy: string;
  createdAt: string;
}

export interface CreateSaleResponse {
  sale: SaleDto;
  /** Present for credit sales: the credit-limit check that applied. */
  creditCheck: unknown | null;
  balanceAfterPaise: number | null;
}

export interface CreditNoteDto extends CreditNoteSummaryDto {
  saleId: string;
  invoiceNumber: string;
  customerId: string | null;
  customerName: string | null;
  reason: string;
  taxablePaise: number;
  cgstPaise: number;
  sgstPaise: number;
  igstPaise: number;
  items: { saleItemId: string; name: string; quantityMilli: number; taxablePaise: number; taxPaise: number; totalPaise: number }[];
  createdAt: string;
}

// ---------- Reports and analytics ----------

export interface SalesReportRow {
  key: string;
  label: string;
  invoices: number;
  grossPaise: number;
  returnsPaise: number;
  netPaise: number;
  taxPaise: number;
  cashPaise: number;
  creditPaise: number;
}

export interface SalesReportDto {
  from: string;
  to: string;
  groupBy: 'day' | 'month' | 'product' | 'customer' | 'payment_mode';
  rows: SalesReportRow[];
  totals: Omit<SalesReportRow, 'key' | 'label'>;
}

export interface GstSummaryRow {
  gstRateBp: number;
  taxablePaise: number;
  cgstPaise: number;
  sgstPaise: number;
  igstPaise: number;
}

export interface GstSummaryDto {
  from: string;
  to: string;
  /** Outward supplies by rate, net of credit notes. A summary for review, not a GST return. */
  sales: GstSummaryRow[];
  creditNotes: GstSummaryRow[];
  net: GstSummaryRow[];
  totals: { taxablePaise: number; taxPaise: number };
  b2bInvoices: number;
  b2cInvoices: number;
}

export interface AgingBuckets {
  currentPaise: number;
  d1to30Paise: number;
  d31to60Paise: number;
  d61to90Paise: number;
  over90Paise: number;
  totalPaise: number;
}

export interface ReceivablesAgingDto {
  asOf: string;
  totals: AgingBuckets & { advancesPaise: number; customersWithBalance: number };
  customers: (AgingBuckets & {
    customerId: string;
    customerName: string;
    phone: string | null;
    oldestDueDate: string | null;
    lastPaymentDate: string | null;
    /** Higher = collect first. Explained by `priorityReasons`. */
    priorityScore: number;
    priorityReasons: string[];
  })[];
}

export interface CollectionsReportDto {
  from: string;
  to: string;
  totalPaise: number;
  byMethod: { method: string; amountPaise: number; count: number }[];
  byDay: { date: string; amountPaise: number; count: number }[];
  recent: { id: string; reference: string; customerName: string; amountPaise: number; method: string; paymentDate: string }[];
}

export interface BusinessAnalyticsDto {
  from: string;
  to: string;
  sales: { netPaise: number; invoices: number; averageInvoicePaise: number; cashPaise: number; creditPaise: number };
  dailySales: { date: string; netPaise: number }[];
  monthlySales: { month: string; netPaise: number }[];
  receivables: { outstandingPaise: number; overduePaise: number };
  /** Collected in the period ÷ (opening receivables + credit given in the period). Null when nothing was due. */
  collectionRatePct: number | null;
  /** Days sales outstanding over the period (credit sales/udhaar basis). Null without credit activity. */
  dsoDays: number | null;
  /** Share of total receivables held by the top 5 customers. */
  concentration: { top5SharePct: number | null; top: { customerId: string; customerName: string; balancePaise: number; sharePct: number }[] };
  supplierObligations: { outstandingPaise: number; dueNext30DaysPaise: number };
  expensesPaise: number;
  /**
   * Gross profit = net sales (ex-GST) − cost of goods sold, only when every sold line in the period has
   * a cost. Otherwise `available` is false and `reason` says why. Revenue is never labelled as profit.
   */
  grossProfit: { available: boolean; netSalesExTaxPaise: number; costPaise: number | null; grossProfitPaise: number | null; marginPct: number | null; reason: string | null };
  notes: string[];
}

// ---------- Financial assistant ----------

export interface AssistantFact {
  label: string;
  /** Display value, e.g. "₹12,450.00" or "3 customers". */
  value: string;
  /** Where it came from (tool name), so every number is traceable. */
  source: string;
}

export interface AssistantAnswerDto {
  question: string;
  answer: string;
  /** "deterministic" = computed and worded by FlowLedger; "llm" = worded by an AI model from the same tool results. */
  mode: 'deterministic' | 'llm';
  intent: string;
  facts: AssistantFact[];
  toolsUsed: { name: string; input: Record<string, unknown> }[];
  /** Set when an AI answer was discarded (e.g. it contained an amount no tool returned). */
  notice: string | null;
  suggestions: string[];
}

export interface CollectionDraftDto {
  customerId: string;
  customerName: string;
  language: 'en' | 'hi' | 'pa';
  tone: 'friendly' | 'firm';
  message: string;
  facts: AssistantFact[];
  /** Drafts are never sent automatically. */
  requiresReview: true;
  canSend: boolean;
  cannotSendReason: string | null;
}

export interface BusinessSummaryDto {
  from: string;
  to: string;
  headline: string;
  points: string[];
  facts: AssistantFact[];
}

// ---------- Customer portal ----------

export interface PortalAccountSummary {
  customerId: string;
  shopName: string;
  shopPhone: string | null;
  customerName: string;
  balancePaise: number;
  overduePaise: number;
  nextDueDate: string | null;
  pendingAcknowledgements: number;
}

export interface PortalSessionDto {
  phone: string;
  accounts: PortalAccountSummary[];
}

export interface PortalEntryDto {
  id: string;
  reference: string;
  date: string;
  dueDate: string | null;
  description: string;
  invoiceNumber: string | null;
  amountPaise: number;
  openPaise: number;
  status: 'posted' | 'reversed';
  ackStatus: string;
  canAcknowledge: boolean;
  /** False while a query about it is already open with the shop. */
  canQuery: boolean;
}

export interface PortalLedgerDto {
  account: PortalAccountSummary;
  rows: StatementRowDto[];
  entries: PortalEntryDto[];
  payments: { id: string; reference: string; date: string; method: string; amountPaise: number; reversed: boolean }[];
  contact: { email: string | null; address: string | null };
  /** Pay with any UPI app. The shop confirms receipt; nothing is marked paid automatically. */
  payOptions: { upiLink: string; qrSvgDataUrl: string; amountPaise: number; note: string } | null;
}

// ---------- Platform administration ----------

export interface AdminOrgDto {
  orgId: string;
  name: string;
  city: string | null;
  status: string;
  createdAt: string;
  members: number;
  customers: number;
  entriesLast30Days: number;
  lastActivityAt: string | null;
  planCode: string | null;
  subscriptionStatus: string | null;
  portalEnabled: boolean;
}

export interface AdminUserDto {
  userId: string;
  name: string;
  email: string;
  status: 'active' | 'disabled';
  mfaEnabled: boolean;
  lastLoginAt: string | null;
  createdAt: string;
  memberships: { orgId: string; orgName: string; role: string; status: string }[];
  platformRole: 'support' | 'superadmin' | null;
}

export interface AdminHealthDto {
  status: 'ok' | 'degraded';
  database: { ok: boolean; latencyMs: number };
  migrations: { applied: number; latest: string | null };
  integrations: { messaging: string; speech: string; assistant: string; mfaKeyConfigured: boolean; webhookSecretConfigured: boolean };
  uptimeSeconds: number;
  nodeVersion: string;
}

export interface SupportGrantDto {
  id: string;
  orgId: string;
  orgName: string | null;
  adminUserId: string;
  adminName: string | null;
  reason: string;
  requestedHours: number;
  status: 'requested' | 'approved' | 'denied' | 'revoked' | 'expired';
  decidedAt: string | null;
  expiresAt: string | null;
  createdAt: string;
}

export interface AbuseReportDto {
  id: string;
  orgId: string | null;
  orgName: string | null;
  reporterType: 'customer' | 'user';
  category: string;
  description: string;
  status: 'open' | 'reviewing' | 'resolved' | 'dismissed';
  resolutionNote: string | null;
  createdAt: string;
}

export interface FeatureFlagDto {
  key: string;
  description: string;
  enabledGlobally: boolean;
  enabledOrgIds: string[];
  updatedAt: string;
}

export interface PlanDto {
  code: string;
  name: string;
  monthlyPricePaise: number;
  maxCustomers: number | null;
  maxStaff: number | null;
  features: string[];
}

export interface SubscriptionDto {
  plan: PlanDto;
  status: 'trial' | 'active' | 'past_due' | 'cancelled';
  trialEndsAt: string | null;
  currentPeriodEnd: string | null;
  usage: { customers: number; staff: number };
  /** Billing is not connected yet: plan changes are made by FlowLedger support. */
  billingConnected: false;
}

// ---------- TrustScore ----------

export interface TrustFactorDto {
  key: string;
  name: string;
  weightPct: number;
  value: number;
  direction: 'positive' | 'neutral' | 'needs_improvement';
  explanation: string;
  howToImprove: string;
}

export interface TrustMetricsDto {
  acknowledgedEntries: number;
  completedEntries: number;
  totalCreditPaise: number;
  totalRepaidPaise: number;
  outstandingPaise: number;
  overduePaise: number;
  unconfirmedOverduePaise: number;
  onTimePct: number | null;
  averageDelayDays: number | null;
  promisesFulfilled: number;
  promisesMissed: number;
  historyDays: number;
  disputedEntries: number;
  qualifyingEvents: number;
  monthly: { month: string; creditPaise: number; repaidPaise: number; onTime: number; late: number }[];
}

export interface TrustProfileDto {
  methodologyVersion: string;
  methodology: string;
  score: number | null;
  band: 'excellent' | 'good' | 'fair' | 'needs_attention' | null;
  bandLabel: string | null;
  insufficientReason: string | null;
  factors: TrustFactorDto[];
  metrics: TrustMetricsDto;
  /** When this result was first calculated (it is recalculated whenever the records change). */
  calculatedAt: string;
  disclaimer: string;
}

export interface TrustEntryEvidenceDto {
  id: string;
  shopName?: string;
  reference: string;
  date: string;
  dueDate: string | null;
  amountPaise: number;
  evidence: 'recorded_by_business' | 'customer_acknowledged' | 'payment_verified' | 'disputed' | 'corrected_or_reversed';
  outcome: 'on_time' | 'late' | 'open_not_due' | 'open_overdue' | 'not_applicable';
  delayDays: number | null;
  counted: boolean;
  weight: number;
  note: string;
}

export interface TrustShareDto {
  id: string;
  target: 'business' | 'link';
  recipientName: string | null;
  url: string | null;
  scope: 'summary';
  consentText: string;
  consentedAt: string;
  expiresAt: string;
  revokedAt: string | null;
  status: 'active' | 'expired' | 'revoked';
  accessCount: number;
}

/** What a recipient sees: totals and factors only — no shop names, no transactions, no contact details. */
export interface SharedTrustSummaryDto {
  shareId: string;
  sharedAt: string;
  expiresAt: string;
  customerName: string;
  profile: TrustProfileDto;
  shopsCounted: number;
}
