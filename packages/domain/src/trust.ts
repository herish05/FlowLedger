/**
 * FlowLedger TrustScore — a transparent, deterministic, versioned repayment profile.
 *
 * It is NOT a CIBIL score, a credit bureau score or an RBI-approved credit score, and it does not
 * affect any of them. It summarises repayment behaviour on records kept in FlowLedger, weighting
 * evidence by how reliable it is.
 */
import { addDays, diffDays, type LocalDate } from './dates';
import type { Paise } from './money';

export const TRUST_METHODOLOGY_VERSION = 'v1';

export const TRUST_DISCLAIMER =
  'FlowLedger TrustScore is an informational repayment profile based only on records kept in FlowLedger. ' +
  'It is not a CIBIL score or any credit bureau score, it does not affect your CIBIL score, and it does not guarantee future repayment or credit approval.';

export const TRUST_WEIGHTS = { punctuality: 0.4, consistency: 0.2, overdueBurden: 0.2, commitments: 0.05, history: 0.15 } as const;
export type TrustFactorKey = keyof typeof TRUST_WEIGHTS;

export const TRUST_PARAMS = {
  /** Events in the last 182 days count fully, 183–365 days half, older ones not at all. */
  fullWeightDays: 182,
  halfWeightDays: 365,
  minQualifyingEvents: 3,
  minHistoryDays: 60,
  defaultGraceDays: 3,
} as const;

export type EvidenceLevel = 'recorded_by_business' | 'customer_acknowledged' | 'payment_verified' | 'disputed' | 'corrected_or_reversed';

export interface TrustSettlement {
  date: LocalDate;
  amount: Paise;
  /** Credit notes (returns) settle debt but say nothing about repayment behaviour. */
  kind: 'payment' | 'credit_note';
}

export interface TrustEntry {
  id: string;
  amount: Paise;
  date: LocalDate;
  dueDate: LocalDate | null;
  ackStatus: string;
  status: 'posted' | 'reversed';
  /** open = a query is pending; upheld = resolved in the shop's favour; corrected = the entry was changed. */
  dispute: 'none' | 'open' | 'upheld' | 'corrected';
  settlements: TrustSettlement[];
  /** Grace days of the shop that recorded it (a combined profile spans shops with different settings). */
  graceDays?: number;
}

export interface TrustInput {
  entries: TrustEntry[];
  promises: { fulfilled: number; missed: number };
  today: LocalDate;
  graceDays: number;
}

export interface EntryAssessment {
  id: string;
  evidence: EvidenceLevel;
  /** Counted in the score (confirmed, not disputed, due and recent enough). */
  counted: boolean;
  outcome: 'on_time' | 'late' | 'open_not_due' | 'open_overdue' | 'not_applicable';
  delayDays: number | null;
  weight: number;
  settledOn: LocalDate | null;
  note: string;
}

export interface TrustFactor {
  key: TrustFactorKey;
  weightPct: number;
  /** 0..1 */
  value: number;
  direction: 'positive' | 'neutral' | 'needs_improvement';
}

export interface TrustMetrics {
  acknowledgedEntries: number;
  completedEntries: number;
  totalCreditPaise: Paise;
  totalRepaidPaise: Paise;
  outstandingPaise: Paise;
  overduePaise: Paise;
  /** Overdue on entries the customer has not confirmed: shown, never scored. */
  unconfirmedOverduePaise: Paise;
  onTimePct: number | null;
  averageDelayDays: number | null;
  promisesFulfilled: number;
  promisesMissed: number;
  historyDays: number;
  disputedEntries: number;
  qualifyingEvents: number;
  monthly: { month: string; creditPaise: Paise; repaidPaise: Paise; onTime: number; late: number }[];
}

export interface TrustProfile {
  methodologyVersion: string;
  computedFor: LocalDate;
  score: number | null;
  band: 'excellent' | 'good' | 'fair' | 'needs_attention' | null;
  insufficientReason: string | null;
  factors: TrustFactor[];
  metrics: TrustMetrics;
  entries: EntryAssessment[];
}

function settleDate(e: TrustEntry): { date: LocalDate | null; byPayment: Paise } {
  let total = 0;
  let byPayment = 0;
  for (const s of [...e.settlements].sort((a, b) => a.date.localeCompare(b.date))) {
    total += s.amount;
    if (s.kind === 'payment') byPayment += s.amount;
    if (total >= e.amount) return { date: s.date, byPayment };
  }
  return { date: null, byPayment };
}

function recencyWeight(eventDate: LocalDate, today: LocalDate): number {
  const age = diffDays(eventDate, today);
  if (age <= TRUST_PARAMS.fullWeightDays) return 1;
  if (age <= TRUST_PARAMS.halfWeightDays) return 0.5;
  return 0;
}

const clamp01 = (x: number) => Math.max(0, Math.min(1, x));

export function assessEntry(e: TrustEntry, today: LocalDate, graceDays: number): EntryAssessment {
  const { date: settledOn, byPayment } = settleDate(e);
  if (e.status === 'reversed' || e.dispute === 'corrected') {
    return { id: e.id, evidence: 'corrected_or_reversed', counted: false, outcome: 'not_applicable', delayDays: null, weight: 0, settledOn, note: 'Corrected or reversed by the shop: not counted.' };
  }
  if (e.dispute === 'open') {
    return { id: e.id, evidence: 'disputed', counted: false, outcome: 'not_applicable', delayDays: null, weight: 0, settledOn, note: 'Under dispute: not counted until the dispute is resolved.' };
  }
  const paidByCustomer = settledOn !== null && byPayment > 0;
  const evidence: EvidenceLevel =
    e.ackStatus === 'acknowledged' ? 'customer_acknowledged' : paidByCustomer ? 'payment_verified' : 'recorded_by_business';
  const confirmed = evidence !== 'recorded_by_business';
  const deadline = e.dueDate ? addDays(e.dueDate, graceDays) : null;

  let outcome: EntryAssessment['outcome'];
  let delayDays: number | null = null;
  let eventDate: LocalDate | null = null;
  if (!e.dueDate) {
    outcome = 'not_applicable';
  } else if (settledOn) {
    delayDays = Math.max(0, diffDays(e.dueDate, settledOn));
    outcome = settledOn <= deadline! ? 'on_time' : 'late';
    eventDate = settledOn;
  } else if (today > deadline!) {
    outcome = 'open_overdue';
    delayDays = diffDays(e.dueDate, today);
    eventDate = today;
  } else {
    outcome = 'open_not_due';
  }
  // A settlement made only by returns or discounts says nothing about repayment behaviour.
  const settledOnlyByReturns = settledOn !== null && byPayment === 0;
  const weight = eventDate && confirmed && !settledOnlyByReturns ? recencyWeight(eventDate, today) : 0;
  const counted = weight > 0 && (outcome === 'on_time' || outcome === 'late' || outcome === 'open_overdue');
  const note = !confirmed
    ? 'Recorded by the shop but not confirmed by the customer: shown, never counted against anyone.'
    : !e.dueDate
      ? 'No agreed due date: punctuality cannot be judged.'
      : settledOnlyByReturns
        ? 'Settled by a return or a discount: neutral.'
        : weight === 0 && eventDate
          ? 'Older than 12 months: no longer counted.'
          : weight === 0.5
            ? 'Between 6 and 12 months old: counted at half weight.'
            : '';
  return { id: e.id, evidence, counted, outcome, delayDays, weight, settledOn, note };
}

export function computeTrustProfile(input: TrustInput): TrustProfile {
  const { today, graceDays } = input;
  const assessed = input.entries.map((e) => ({ e, a: assessEntry(e, today, e.graceDays ?? graceDays) }));
  const live = assessed.filter(({ a }) => a.evidence !== 'corrected_or_reversed');
  // Disputed entries are shown and counted as disputed, but feed no scoring input until resolved.
  const scored = live.filter(({ a }) => a.evidence !== 'disputed');

  // ---- metrics (everything shown is factual and traceable to entries)
  let outstanding = 0;
  let overdue = 0;
  let unconfirmedOverdue = 0;
  let repaid = 0;
  for (const { e, a } of live) {
    const settled = e.settlements.reduce((s, x) => s + x.amount, 0);
    repaid += e.settlements.filter((s) => s.kind === 'payment').reduce((s, x) => s + x.amount, 0);
    const open = Math.max(0, e.amount - settled);
    outstanding += open;
    if (a.outcome === 'open_overdue' && a.evidence !== 'disputed') {
      if (a.evidence === 'recorded_by_business') unconfirmedOverdue += open;
      else overdue += open;
    }
  }
  const counted = live.filter(({ a }) => a.counted);
  const wSum = counted.reduce((s, { a }) => s + a.weight, 0);
  const wOnTime = counted.filter(({ a }) => a.outcome === 'on_time').reduce((s, { a }) => s + a.weight, 0);
  const settledCounted = counted.filter(({ a }) => a.outcome === 'on_time' || a.outcome === 'late');
  const firstDate = input.entries.map((e) => e.date).sort()[0] ?? today;
  const historyDays = diffDays(firstDate, today);

  const monthly: TrustMetrics['monthly'] = [];
  for (let i = 11; i >= 0; i--) {
    const d = new Date(`${today.slice(0, 7)}-01T00:00:00Z`);
    d.setUTCMonth(d.getUTCMonth() - i);
    const m = d.toISOString().slice(0, 7);
    monthly.push({
      month: m,
      creditPaise: scored.filter(({ e }) => e.date.startsWith(m)).reduce((s, { e }) => s + e.amount, 0),
      repaidPaise: scored.flatMap(({ e }) => e.settlements).filter((s) => s.kind === 'payment' && s.date.startsWith(m)).reduce((s, x) => s + x.amount, 0),
      onTime: live.filter(({ a }) => a.outcome === 'on_time' && a.settledOn?.startsWith(m)).length,
      late: live.filter(({ a }) => a.outcome === 'late' && a.settledOn?.startsWith(m)).length,
    });
  }

  const metrics: TrustMetrics = {
    acknowledgedEntries: live.filter(({ a }) => a.evidence === 'customer_acknowledged').length,
    completedEntries: live.filter(({ a }) => a.settledOn !== null).length,
    totalCreditPaise: live.reduce((s, { e }) => s + e.amount, 0),
    totalRepaidPaise: repaid,
    outstandingPaise: outstanding,
    overduePaise: overdue,
    unconfirmedOverduePaise: unconfirmedOverdue,
    onTimePct: wSum > 0 ? Math.round((wOnTime / wSum) * 1000) / 10 : null,
    averageDelayDays: settledCounted.length ? Math.round((settledCounted.reduce((s, { a }) => s + (a.delayDays ?? 0), 0) / settledCounted.length) * 10) / 10 : null,
    promisesFulfilled: input.promises.fulfilled,
    promisesMissed: input.promises.missed,
    historyDays,
    disputedEntries: assessed.filter(({ a }) => a.evidence === 'disputed').length,
    qualifyingEvents: counted.length,
    monthly,
  };

  // ---- factors (0..1 each), all visible
  const punctuality = wSum > 0 ? wOnTime / wSum : 0;
  // Consistency: of the last 6 months in which something was owed, how many saw a repayment.
  const recentMonths = monthly.slice(-6);
  let owedMonths = 0;
  let paidMonths = 0;
  for (const m of recentMonths) {
    const start = `${m.month}-01`;
    // Something was owed at the start of the month: an entry from before it, not fully settled before it.
    const owed = scored.some(({ e }) => e.date < start && e.settlements.filter((x) => x.date < start).reduce((t, x) => t + x.amount, 0) < e.amount);
    if (owed) {
      owedMonths++;
      if (m.repaidPaise > 0) paidMonths++;
    }
  }
  const consistency = owedMonths ? paidMonths / owedMonths : 1;
  const credit12 = monthly.reduce((s, m) => s + m.creditPaise, 0);
  const overdueBurden = 1 - clamp01((overdue / Math.max(credit12, 1)) * 2);
  const commitments = (input.promises.fulfilled + 1) / (input.promises.fulfilled + input.promises.missed + 2);
  const history = clamp01(historyDays / 365) * 0.6 + clamp01(counted.length / 12) * 0.4;
  const values: Record<TrustFactorKey, number> = { punctuality, consistency, overdueBurden, commitments, history };
  const factors: TrustFactor[] = (Object.keys(TRUST_WEIGHTS) as TrustFactorKey[]).map((key) => ({
    key,
    weightPct: TRUST_WEIGHTS[key] * 100,
    value: Math.round(values[key] * 1000) / 1000,
    direction: values[key] >= 0.7 ? 'positive' : values[key] < 0.5 ? 'needs_improvement' : 'neutral',
  }));

  let insufficientReason: string | null = null;
  if (counted.length < TRUST_PARAMS.minQualifyingEvents) {
    insufficientReason = `Not enough confirmed repayment history yet (${counted.length} of ${TRUST_PARAMS.minQualifyingEvents} needed). Confirmed entries with a due date that have been paid or fallen due are counted.`;
  } else if (historyDays < TRUST_PARAMS.minHistoryDays) {
    insufficientReason = `History is shorter than ${TRUST_PARAMS.minHistoryDays} days.`;
  }
  const score = insufficientReason ? null : Math.round(100 * factors.reduce((s, f) => s + (f.weightPct / 100) * values[f.key], 0));
  const band = score === null ? null : score >= 80 ? 'excellent' : score >= 65 ? 'good' : score >= 50 ? 'fair' : 'needs_attention';
  return {
    methodologyVersion: TRUST_METHODOLOGY_VERSION,
    computedFor: today,
    score,
    band,
    insufficientReason,
    factors,
    metrics,
    entries: assessed.map(({ a }) => a),
  };
}

// ------------------------------------------------------------------ plain-language explanations (en / hi / pa)

type Lang = 'en' | 'hi' | 'pa';
const T: Record<TrustFactorKey, Record<Lang, { name: string; good: string; improve: string; how: string }>> = {
  punctuality: {
    en: { name: 'Paying on time', good: 'Most dues were paid by the agreed date.', improve: 'Several dues were paid after the agreed date.', how: 'Pay by the due date. Recent months matter most; delays older than a year stop counting.' },
    hi: { name: 'समय पर भुगतान', good: 'ज़्यादातर बकाया तय तारीख तक चुकाया गया।', improve: 'कई बार भुगतान तय तारीख के बाद हुआ।', how: 'तय तारीख तक भुगतान करें। हाल के महीने सबसे ज़्यादा मायने रखते हैं; एक साल से पुरानी देरी गिनी नहीं जाती।' },
    pa: { name: 'ਸਮੇਂ ਸਿਰ ਭੁਗਤਾਨ', good: 'ਜ਼ਿਆਦਾਤਰ ਬਕਾਇਆ ਤੈਅ ਤਾਰੀਖ ਤੱਕ ਚੁਕਾਇਆ ਗਿਆ।', improve: 'ਕਈ ਵਾਰ ਭੁਗਤਾਨ ਤੈਅ ਤਾਰੀਖ ਤੋਂ ਬਾਅਦ ਹੋਇਆ।', how: 'ਤੈਅ ਤਾਰੀਖ ਤੱਕ ਭੁਗਤਾਨ ਕਰੋ। ਹਾਲੀਆ ਮਹੀਨੇ ਸਭ ਤੋਂ ਵੱਧ ਮਾਇਨੇ ਰੱਖਦੇ ਹਨ; ਇੱਕ ਸਾਲ ਤੋਂ ਪੁਰਾਣੀ ਦੇਰੀ ਨਹੀਂ ਗਿਣੀ ਜਾਂਦੀ।' },
  },
  consistency: {
    en: { name: 'Regular repayments', good: 'You paid something in most months when you owed money.', improve: 'Some months passed without any repayment while money was owed.', how: 'Even a small payment each month while you owe money helps.' },
    hi: { name: 'नियमित भुगतान', good: 'बकाया रहने पर आपने ज़्यादातर महीनों में कुछ भुगतान किया।', improve: 'बकाया रहते हुए कुछ महीनों में कोई भुगतान नहीं हुआ।', how: 'बकाया रहने पर हर महीने थोड़ा भुगतान भी मदद करता है।' },
    pa: { name: 'ਨਿਯਮਤ ਭੁਗਤਾਨ', good: 'ਬਕਾਇਆ ਰਹਿਣ ਦੌਰਾਨ ਤੁਸੀਂ ਜ਼ਿਆਦਾਤਰ ਮਹੀਨਿਆਂ ਵਿੱਚ ਕੁਝ ਭੁਗਤਾਨ ਕੀਤਾ।', improve: 'ਬਕਾਇਆ ਰਹਿੰਦਿਆਂ ਕੁਝ ਮਹੀਨਿਆਂ ਵਿੱਚ ਕੋਈ ਭੁਗਤਾਨ ਨਹੀਂ ਹੋਇਆ।', how: 'ਬਕਾਇਆ ਹੋਣ ਤੇ ਹਰ ਮਹੀਨੇ ਥੋੜ੍ਹਾ ਭੁਗਤਾਨ ਵੀ ਮਦਦ ਕਰਦਾ ਹੈ।' },
  },
  overdueBurden: {
    en: { name: 'Overdue amount now', good: 'Little or nothing is overdue right now.', improve: 'A large part of recent credit is overdue right now.', how: 'Clearing overdue amounts improves this straight away.' },
    hi: { name: 'अभी का बकाया (देय तिथि पार)', good: 'अभी बहुत कम या कुछ भी देय तिथि पार नहीं है।', improve: 'हाल के उधार का बड़ा हिस्सा अभी देय तिथि पार है।', how: 'देय तिथि पार राशि चुकाने से यह तुरंत सुधरता है।' },
    pa: { name: 'ਹੁਣ ਦਾ ਲੇਟ ਬਕਾਇਆ', good: 'ਹੁਣ ਬਹੁਤ ਘੱਟ ਜਾਂ ਕੁਝ ਵੀ ਲੇਟ ਨਹੀਂ।', improve: 'ਹਾਲੀਆ ਉਧਾਰ ਦਾ ਵੱਡਾ ਹਿੱਸਾ ਹੁਣ ਲੇਟ ਹੈ।', how: 'ਲੇਟ ਰਕਮ ਚੁਕਾਉਣ ਨਾਲ ਇਹ ਤੁਰੰਤ ਸੁਧਰਦਾ ਹੈ।' },
  },
  commitments: {
    en: { name: 'Keeping payment promises', good: 'Payment promises were usually kept.', improve: 'Several payment promises were not kept.', how: 'Promise only what you can pay, and pay on the promised day. (A missed promise is never treated as proof of debt.)' },
    hi: { name: 'भुगतान के वादे निभाना', good: 'भुगतान के वादे आम तौर पर निभाए गए।', improve: 'कई भुगतान वादे पूरे नहीं हुए।', how: 'उतना ही वादा करें जितना चुका सकें। (छूटा वादा कभी कर्ज़ का सबूत नहीं माना जाता।)' },
    pa: { name: 'ਭੁਗਤਾਨ ਦੇ ਵਾਅਦੇ ਨਿਭਾਉਣਾ', good: 'ਭੁਗਤਾਨ ਦੇ ਵਾਅਦੇ ਆਮ ਤੌਰ ਤੇ ਨਿਭਾਏ ਗਏ।', improve: 'ਕਈ ਭੁਗਤਾਨ ਵਾਅਦੇ ਪੂਰੇ ਨਹੀਂ ਹੋਏ।', how: 'ਉਨਾ ਹੀ ਵਾਅਦਾ ਕਰੋ ਜਿੰਨਾ ਚੁਕਾ ਸਕੋ। (ਛੁੱਟਿਆ ਵਾਅਦਾ ਕਦੇ ਕਰਜ਼ੇ ਦਾ ਸਬੂਤ ਨਹੀਂ ਮੰਨਿਆ ਜਾਂਦਾ।)' },
  },
  history: {
    en: { name: 'Length of history', good: 'There is a long, confirmed repayment history.', improve: 'The confirmed history is still short.', how: 'Confirm your entries (acknowledge them) and keep paying; this grows over time.' },
    hi: { name: 'इतिहास की लंबाई', good: 'पुष्टि किया हुआ भुगतान इतिहास लंबा है।', improve: 'पुष्टि किया हुआ इतिहास अभी छोटा है।', how: 'अपनी एंट्री की पुष्टि करें और भुगतान करते रहें; यह समय के साथ बढ़ता है।' },
    pa: { name: 'ਇਤਿਹਾਸ ਦੀ ਲੰਬਾਈ', good: 'ਪੁਸ਼ਟੀ ਕੀਤਾ ਭੁਗਤਾਨ ਇਤਿਹਾਸ ਲੰਬਾ ਹੈ।', improve: 'ਪੁਸ਼ਟੀ ਕੀਤਾ ਇਤਿਹਾਸ ਅਜੇ ਛੋਟਾ ਹੈ।', how: 'ਆਪਣੀਆਂ ਐਂਟਰੀਆਂ ਦੀ ਪੁਸ਼ਟੀ ਕਰੋ ਅਤੇ ਭੁਗਤਾਨ ਕਰਦੇ ਰਹੋ; ਇਹ ਸਮੇਂ ਨਾਲ ਵਧਦਾ ਹੈ।' },
  },
};

export const TRUST_BAND_LABELS: Record<NonNullable<TrustProfile['band']>, Record<Lang, string>> = {
  excellent: { en: 'Excellent', hi: 'बहुत अच्छा', pa: 'ਬਹੁਤ ਵਧੀਆ' },
  good: { en: 'Good', hi: 'अच्छा', pa: 'ਵਧੀਆ' },
  fair: { en: 'Fair', hi: 'ठीक-ठाक', pa: 'ਠੀਕ-ਠਾਕ' },
  needs_attention: { en: 'Needs attention', hi: 'ध्यान देने की ज़रूरत', pa: 'ਧਿਆਨ ਦੀ ਲੋੜ' },
};

const PARTLY: Record<Lang, string> = { en: 'Partly: ', hi: 'आंशिक रूप से: ', pa: 'ਕੁਝ ਹੱਦ ਤੱਕ: ' };

export function explainFactors(factors: TrustFactor[], lang: Lang = 'en') {
  return factors.map((f) => {
    const t = T[f.key][lang];
    return {
      key: f.key,
      name: t.name,
      weightPct: f.weightPct,
      value: f.value,
      direction: f.direction,
      explanation: f.direction === 'needs_improvement' ? t.improve : f.direction === 'positive' ? t.good : `${PARTLY[lang]}${t.good}`,
      howToImprove: t.how,
    };
  });
}
