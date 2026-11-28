/**
 * Deterministic core of the financial assistant: which question was asked, for which period, and a
 * guard that every rupee amount in an answer comes from a tool result. No LLM is needed for any of this.
 */
import { addDays, type LocalDate } from './dates';

export type AssistantIntent =
  | 'cash_trend'
  | 'supplier_dues'
  | 'promises_today'
  | 'expected_collections'
  | 'collected'
  | 'top_outstanding'
  | 'overdue'
  | 'sales'
  | 'receivables'
  | 'unknown';

const norm = (s: string) => s.normalize('NFC').toLowerCase();

/** Ordered: the first rule that matches wins (more specific questions first). */
const RULES: { intent: AssistantIntent; any: RegExp[]; all?: RegExp[] }[] = [
  {
    intent: 'cash_trend',
    any: [/\bwhy\b.*\bcash\b/, /\bcash\b.*\b(decreas|drop|fall|down|low|kam)/, /(कैश|नकद|पैसा).*(कम|घट)/, /(ਕੈਸ਼|ਨਕਦ).*(ਘੱਟ|ਘਟ)/],
  },
  {
    intent: 'supplier_dues',
    any: [/\bsuppliers?\b/, /\bvendors?\b/, /\bpayables?\b/, /\bbills? (due|to pay)\b/, /सप्लायर/, /ਸਪਲਾਇਰ/, /\bwholesaler\b/],
  },
  {
    intent: 'promises_today',
    any: [/\bpromis/, /\bcommitment/, /\bvaad[ae]\b/, /\bwaad[ae]\b/, /वादा|वादे/, /ਵਾਅਦ/],
  },
  {
    intent: 'expected_collections',
    any: [/\bnext (week|month|\d+ days)\b/, /\bexpect/, /\bmay i (receive|get|collect)\b/, /\bwill i (receive|get|collect)\b/, /\bcoming in\b/, /aane wal/, /आने वाल/, /ਆਉਣ ਵਾਲ/],
  },
  {
    intent: 'collected',
    any: [/\bcollected\b/, /\bdid i (collect|receive|get)\b/, /\breceived\b/, /\bcollections?\b/, /\bvasool/, /\bwasool/, /वसूल/, /ਵਸੂਲ/, /\bmile\b/, /मिले/],
  },
  {
    intent: 'top_outstanding',
    any: [/\bhighest\b/, /\btop\b/, /\bmost\b/, /\bbiggest\b/, /\blargest\b/, /sabse (zyada|jyada|jada)/, /सबसे (ज़्यादा|ज्यादा)/, /ਸਭ ਤੋਂ (ਵੱਧ|ਜ਼ਿਆਦਾ)/],
  },
  {
    intent: 'overdue',
    any: [/\boverdue\b/, /\blate\b/, /\bpast due\b/, /\bnot paid on time\b/, /\bder se\b/, /देरी|लेट/, /ਲੇਟ|ਦੇਰੀ/],
  },
  { intent: 'sales', any: [/\bsales?\b/, /\bsold\b/, /\brevenue\b/, /\bbikri\b/, /\bbikri\b/, /बिक्री/, /ਵਿਕਰੀ/] },
  {
    intent: 'receivables',
    any: [/\bowe\b/, /\bowed\b/, /\boutstanding\b/, /\breceivables?\b/, /\budh(a)?ar\b/, /\bbaaki\b/, /\bbaki\b/, /\bdena\b/, /उधार|बाकी|बकाया/, /ਉਧਾਰ|ਬਾਕੀ/],
  },
];

export function detectIntent(question: string): AssistantIntent {
  const q = norm(question);
  for (const rule of RULES) if (rule.any.some((r) => r.test(q))) return rule.intent;
  return 'unknown';
}

export interface Period {
  from: LocalDate;
  to: LocalDate;
  label: string;
}

/** Past period named in the question (default: this month to date). */
export function detectPastPeriod(question: string, today: LocalDate): Period {
  const q = norm(question);
  const monthStart = `${today.slice(0, 7)}-01`;
  if (/\btoday\b|\baaj\b|आज|ਅੱਜ/.test(q)) return { from: today, to: today, label: 'today' };
  if (/\byesterday\b/.test(q)) return { from: addDays(today, -1), to: addDays(today, -1), label: 'yesterday' };
  if (/\blast month\b|\bpichhle mahine\b|पिछले महीने|ਪਿਛਲੇ ਮਹੀਨੇ/.test(q)) {
    const end = addDays(monthStart, -1);
    return { from: `${end.slice(0, 7)}-01`, to: end, label: 'last month' };
  }
  if (/\bthis week\b|\blast 7 days\b|\bis hafte\b|इस हफ्ते/.test(q)) return { from: addDays(today, -6), to: today, label: 'the last 7 days' };
  const days = /\blast (\d{1,3}) days\b/.exec(q);
  if (days) return { from: addDays(today, -(Number(days[1]) - 1)), to: today, label: `the last ${days[1]} days` };
  return { from: monthStart, to: today, label: 'this month' };
}

/** Forward-looking horizon in days (default 7, i.e. "next week"). */
export function detectHorizonDays(question: string): number {
  const q = norm(question);
  const n = /\bnext (\d{1,3}) days\b/.exec(q);
  if (n) return Math.min(90, Math.max(1, Number(n[1])));
  if (/\bnext month\b|\b30 days\b|अगले महीने|ਅਗਲੇ ਮਹੀਨੇ/.test(q)) return 30;
  if (/\btomorrow\b|\bkal\b|कल|ਭਲਕੇ/.test(q)) return 1;
  return 7;
}

// ------------------------------------------------------------------ amount guard

/** Rupee amounts written in a text ("₹1,250.50", "Rs 500", "INR 3,00,000") as paise. */
export function extractRupeeAmounts(text: string): number[] {
  const out: number[] = [];
  const re = /(?:₹|\brs\.?|\binr)\s?(\d[\d,]*(?:\.\d{1,2})?)/gi;
  for (const m of text.matchAll(re)) {
    const [whole, frac = ''] = m[1]!.replace(/,/g, '').split('.');
    out.push(Number(whole) * 100 + Number(frac.padEnd(2, '0')));
  }
  return out;
}

/** Every integer under a key ending in "Paise", anywhere in the tool results. */
export function collectPaise(value: unknown, into: Set<number> = new Set()): Set<number> {
  if (Array.isArray(value)) for (const v of value) collectPaise(v, into);
  else if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      if (/paise$/i.test(k) && typeof v === 'number' && Number.isSafeInteger(v)) into.add(Math.abs(v));
      else collectPaise(v, into);
    }
  }
  return into;
}

/**
 * Amounts in `answer` that do not match any figure the tools returned (exactly, or rounded to the
 * rupee). A non-empty result means the answer contains a number nobody computed — reject it.
 */
export function unverifiedAmounts(answer: string, facts: Set<number>): number[] {
  const rupees = new Set([...facts].flatMap((p) => [Math.round(p / 100), Math.floor(p / 100)]));
  return extractRupeeAmounts(answer).filter((p) => !facts.has(p) && !(p % 100 === 0 && rupees.has(p / 100)));
}
