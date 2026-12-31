import { describe, expect, it } from 'vitest';
import {
  buildPeriodStatement,
  creditUtilization,
  decideReminder,
  evaluateCreditLimit,
  matchCustomers,
  nameKey,
  parseVoiceCommand,
  previousMonth,
  projectUpcomingReminders,
  rulesFromOffsets,
  transliterate,
  type LedgerEntry,
  type OpenItem,
} from './index';

describe('voice: commands from the product brief', () => {
  it('Punjabi (romanised)', () => {
    const r = parseVoiceCommand('Rahul de account vich 850 rupaye da udhaar pa de.', 'pa-IN');
    expect(r).toMatchObject({ customerQuery: 'rahul', amountPaise: 85000, transactionType: 'credit', confidence: 'high', issues: [], requiresConfirmation: true });
  });
  it('Punjabi (Gurmukhi script)', () => {
    const r = parseVoiceCommand('ਰਾਹੁਲ ਦੇ ਖਾਤੇ ਵਿੱਚ 850 ਰੁਪਏ ਦਾ ਉਧਾਰ ਪਾ ਦੇ', 'pa-IN');
    expect(r).toMatchObject({ customerQuery: 'ਰਾਹੁਲ', amountPaise: 85000, transactionType: 'credit', issues: [] });
  });
  it('Hindi (Devanagari)', () => {
    const r = parseVoiceCommand('राहुल के खाते में 850 रुपये का उधार जोड़ दो।', 'hi-IN');
    expect(r).toMatchObject({ customerQuery: 'राहुल', amountPaise: 85000, transactionType: 'credit', confidence: 'high', issues: [] });
  });
  it('English', () => {
    const r = parseVoiceCommand("Add 850 rupees credit to Rahul's account.", 'en-IN');
    expect(r).toMatchObject({ customerQuery: 'rahul', amountPaise: 85000, transactionType: 'credit', issues: [] });
  });
});

describe('voice: amounts', () => {
  const amt = (t: string) => parseVoiceCommand(`Rahul de khate ${t} udhaar`, 'pa-IN').amountPaise;
  it('reads number words with fractions', () => {
    expect(amt('saadhe aath sau rupaye')).toBe(85000);
    expect(amt('dedh hazaar rupaye')).toBe(150000);
    expect(amt('dhai sau rupaye')).toBe(25000);
    expect(amt('sava do sau rupaye')).toBe(22500);
    expect(amt('paune do sau rupaye')).toBe(17500);
    expect(amt('do hazaar paanch sau rupaye')).toBe(250000);
    expect(amt('ek lakh rupaye')).toBe(10000000);
    expect(parseVoiceCommand('राहुल के खाते में साढ़े तीन हज़ार रुपये उधार', 'hi-IN').amountPaise).toBe(350000);
    expect(parseVoiceCommand('ਰਾਹੁਲ ਦੇ ਖਾਤੇ ਡੇਢ ਹਜ਼ਾਰ ਰੁਪਏ ਉਧਾਰ', 'pa-IN').amountPaise).toBe(150000);
  });
  it('reads native numerals, grouping, decimals and rupee-plus-paise', () => {
    expect(parseVoiceCommand('राहुल के खाते में ८५० रुपये उधार', 'hi-IN').amountPaise).toBe(85000);
    expect(parseVoiceCommand('ਰਾਹੁਲ ਦੇ ਖਾਤੇ ੮੫੦ ਰੁਪਏ ਉਧਾਰ', 'pa-IN').amountPaise).toBe(85000);
    expect(amt('₹1,250')).toBe(125000);
    expect(amt('850.50 rupaye')).toBe(85050);
    expect(amt('850 rupaye 50 paise')).toBe(85050);
  });
  it('treats durations as due dates and quantities as items, never as amounts', () => {
    const r = parseVoiceCommand('Rahul de khate 2 kilo atta 850 rupaye udhaar, 15 din baad', 'pa-IN');
    expect(r.amountPaise).toBe(85000);
    expect(r.dueInDays).toBe(15);
    expect(r.items).toEqual([{ name: 'atta', quantity: '2', unit: 'kilo' }]);
    expect(parseVoiceCommand('राहुल के खाते में 500 रुपये उधार, अगले हफ्ते', 'hi-IN').dueInDays).toBe(7);
  });
  it('flags ambiguous amounts instead of guessing (scenario 18)', () => {
    const r = parseVoiceCommand('Rahul de khate 850 300 udhaar', 'pa-IN');
    expect(r.amountPaise).toBeNull();
    expect(r.amountCandidates).toEqual([85000, 30000]);
    expect(r.issues).toContain('amount_ambiguous');
    expect(r.confidence).toBe('low');
    const u = parseVoiceCommand('Rahul de khate saadhe aath udhaar', 'pa-IN');
    expect(u.amountPaise).toBeNull();
    expect(u.issues).toContain('amount_unclear');
    expect(parseVoiceCommand('Rahul de khate udhaar', 'pa-IN').issues).toContain('amount_missing');
  });
  it('detects payments and unclear types', () => {
    expect(parseVoiceCommand('Rahul ne 500 rupaye jama kiye', 'hi-IN')).toMatchObject({ transactionType: 'payment', customerQuery: 'rahul', amountPaise: 50000 });
    expect(parseVoiceCommand('Rahul 500 rupaye', 'hi-IN')).toMatchObject({ transactionType: 'unknown' });
    expect(parseVoiceCommand('Rahul 500 rupaye', 'hi-IN').issues).toContain('type_unclear');
  });
  it('keeps leftover product words as the description', () => {
    const r = parseVoiceCommand('Rahul ji de khate vich 400 rupaye udhaar, doodh te bread', 'pa-IN');
    expect(r.customerQuery).toBe('rahul');
    expect(r.description).toBe('doodh, bread');
  });
});

describe('voice: matching customers across scripts (scenario 17)', () => {
  const customers = [
    { id: '1', name: 'Rahul Sharma' },
    { id: '2', name: 'Rahul Verma' },
    { id: '3', name: 'Priya Medical Hall' },
    { id: '4', name: 'Harpreet Singh' },
  ];
  it('transliterates Devanagari and Gurmukhi', () => {
    expect(transliterate('राहुल')).toBe('raahul');
    expect(transliterate('ਰਾਹੁਲ')).toBe('raahul');
    expect(transliterate('शर्मा')).toBe('sharmaa');
    expect(nameKey('राहुल')).toBe(nameKey('Rahul'));
    expect(nameKey('ਹਰਪ੍ਰੀਤ')).toBe(nameKey('Harpreet'));
  });
  it('requires a manual choice when two customers share the name', () => {
    const r = matchCustomers('राहुल', customers);
    expect(r.requiresSelection).toBe(true);
    expect(r.selectedId).toBeNull();
    expect(r.matches.map((m) => m.id)).toEqual(['1', '2']);
  });
  it('selects a single clear match, including full names', () => {
    expect(matchCustomers('rahul sharma', customers)).toMatchObject({ selectedId: '1', requiresSelection: false });
    expect(matchCustomers('ਹਰਪ੍ਰੀਤ', customers)).toMatchObject({ selectedId: '4', requiresSelection: false });
    // Nukta letter ਸ਼ (decomposes under NFC) in a Gurmukhi surname.
    expect(nameKey('ਰਾਹੁਲ ਸ਼ਰਮਾ')).toBe(nameKey('Rahul Sharma'));
    expect(matchCustomers('ਰਾਹੁਲ ਸ਼ਰਮਾ', customers)).toMatchObject({ selectedId: '1', requiresSelection: false });
  });
  it('never auto-selects when two customers have exactly the same name', () => {
    const dup = [...customers, { id: '5', name: 'Rahul Sharma' }];
    const r = matchCustomers('ਰਾਹੁਲ ਸ਼ਰਮਾ', dup);
    expect(r).toMatchObject({ selectedId: null, requiresSelection: true });
    expect(r.matches.slice(0, 2).map((m) => m.id).sort()).toEqual(['1', '5']);
  });
  it('never auto-selects a fuzzy match', () => {
    expect(matchCustomers('Harprit', customers).selectedId).toBe('4'); // spelling variant, same key
    const r = matchCustomers('Harpr', customers); // partial name: suggested, never auto-selected
    expect(r.matches[0]?.id).toBe('4');
    expect(r.requiresSelection).toBe(true);
    expect(matchCustomers('Zubin', customers).matches).toEqual([]);
  });
});

describe('credit utilisation (brief: limit ₹5,000, outstanding ₹4,200 → 84%)', () => {
  it('computes levels with default thresholds', () => {
    expect(creditUtilization(500000, 420000)).toEqual({ level: 'approaching', percent: 84, availableCredit: 80000, label: 'Approaching limit' });
    expect(creditUtilization(500000, 340000).level).toBe('normal');
    expect(creditUtilization(500000, 460000).level).toBe('near');
    expect(creditUtilization(500000, 500000)).toMatchObject({ level: 'reached', percent: 100, label: 'Limit reached' });
    expect(creditUtilization(500000, 600000)).toMatchObject({ level: 'reached', percent: 120, label: 'Limit exceeded', availableCredit: -100000 });
    expect(creditUtilization(null, 1)).toMatchObject({ level: 'no_limit', percent: null });
    expect(creditUtilization(500000, -1000)).toMatchObject({ level: 'normal', percent: 0 });
  });
  it('respects custom thresholds', () => {
    expect(creditUtilization(100000, 60000, { warnPct: 50, nearPct: 80 }).level).toBe('approaching');
  });
  it('credit switched off needs an override; no-override customers are blocked', () => {
    const snap = { balance: 0, oldestOverdueDays: 0, openEntries: 0 };
    const off = { creditLimit: null, maxOverdueDays: null, maxOpenEntries: null, creditEnabled: false };
    expect(evaluateCreditLimit(off, snap, 100, 'warn').decision).toBe('override_required');
    expect(evaluateCreditLimit({ ...off, allowOverride: false }, snap, 100, 'warn').decision).toBe('block');
    const lim = { creditLimit: 100, maxOverdueDays: null, maxOpenEntries: null, allowOverride: false };
    expect(evaluateCreditLimit(lim, snap, 200, 'require_override').decision).toBe('block');
    expect(evaluateCreditLimit(lim, snap, 200, 'warn').decision).toBe('warn');
  });
});

describe('reminder rules from offsets', () => {
  const item = (dueDate: string, amount = 10000): OpenItem => ({ id: dueDate, amount, allocated: 0, dueDate, date: '2026-11-01', createdAt: '' });
  const base = { balance: 10000, items: [item('2026-11-20')], today: '2026-11-30', remindersEnabled: true, pausedUntil: null, hasContactConsent: true, hasPhone: true };
  it('builds stable rule keys including custom intervals', () => {
    expect(rulesFromOffsets([10, -3, 0, 10]).map((r) => r.key)).toEqual(['before_due_3', 'on_due', 'overdue_10']);
    expect(decideReminder(base, rulesFromOffsets([10]))).toMatchObject({ send: true, rule: { key: 'overdue_10' } });
  });
  it('honours opt-out and the minimum gap', () => {
    const rules = rulesFromOffsets([10]);
    expect(decideReminder({ ...base, optedOut: true }, rules)).toEqual({ send: false, reason: 'opted_out' });
    expect(decideReminder({ ...base, lastReminderDate: '2026-11-29', minGapDays: 2 }, rules)).toEqual({ send: false, reason: 'too_soon' });
    expect(decideReminder({ ...base, lastReminderDate: '2026-11-28', minGapDays: 2 }, rules).send).toBe(true);
  });
  it('projects upcoming reminders with the gap applied', () => {
    const ctx = { ...base, items: [item('2026-12-05')], lastReminderDate: null, minGapDays: 2 };
    const up = projectUpcomingReminders(ctx, rulesFromOffsets([-3, -2, 0, 3]), '2026-11-30', '2026-12-10');
    expect(up.map((u) => [u.date, u.ruleKey])).toEqual([
      ['2026-12-02', 'before_due_3'],
      ['2026-12-05', 'on_due'],
      ['2026-12-08', 'overdue_3'],
    ]);
  });
});

describe('monthly statements (brief example)', () => {
  const e = (id: string, kind: LedgerEntry['kind'], date: string, amount: number): LedgerEntry => ({ id, kind, date, createdAt: `${date}T10:00:00Z`, reference: id, description: id, amount });
  const entries = [
    e('ob', 'opening_balance', '2026-10-15', 50000),
    e('u1', 'udhaar', '2026-11-01', 85000),
    e('p1', 'payment', '2026-11-05', 50000),
    e('u2', 'udhaar', '2026-11-09', 40000),
    e('p2', 'payment', '2026-11-15', 70000),
    e('u3', 'udhaar', '2026-12-02', 99999),
  ];
  it('November: opening ₹500, closing ₹550', () => {
    const s = buildPeriodStatement(entries, '2026-11-01', '2026-11-30');
    expect(s).toMatchObject({ openingBalance: 50000, totalDebits: 125000, totalPayments: 120000, totalAdjustments: 0, closingBalance: 55000 });
    expect(s.rows.map((r) => r.balance)).toEqual([135000, 85000, 125000, 55000]);
  });
  it('adjustments reduce the closing balance; empty periods carry the balance', () => {
    const s = buildPeriodStatement([...entries, e('r1', 'reversal', '2026-11-20', 40000)], '2026-11-01', '2026-11-30');
    expect(s).toMatchObject({ totalAdjustments: 40000, closingBalance: 15000 });
    expect(buildPeriodStatement(entries, '2027-01-01', '2027-01-31')).toMatchObject({ openingBalance: 154999, closingBalance: 154999, rows: [] });
  });
  it('previous month boundaries', () => {
    expect(previousMonth('2026-12-01')).toEqual({ start: '2026-11-01', end: '2026-11-30' });
    expect(previousMonth('2027-01-15')).toEqual({ start: '2026-12-01', end: '2026-12-31' });
    expect(previousMonth('2028-03-02')).toEqual({ start: '2028-02-01', end: '2028-02-29' });
  });
});

describe('voice: words that are both a number and an everyday word', () => {
  const amount = (s: string) => parseVoiceCommand(s, 'hi-IN').amountPaise;
  it('does not add "give" or "with" to the amount', () => {
    expect(amount('राहुल को उधार 500 दो')).toBe(50000);
    expect(amount('rahul ko 500 udhaar do')).toBe(50000);
    expect(amount('ਰਾਹੁਲ ਨੂੰ 500 ਉਧਾਰ ਦੋ')).toBe(50000);
    expect(amount('rahul ke khate mein 850 doodh ke saath udhaar likho')).toBe(85000);
    expect(amount('rahul ko udhaar 500 rupaye do')).toBe(50000);
  });
  it('still reads them as numbers when they count something', () => {
    expect(amount('rahul ko do sau rupaye udhaar')).toBe(20000);
    expect(amount('राहुल को दो हज़ार पांच सौ रुपये उधार')).toBe(250000);
    expect(amount('rahul ko saath rupaye udhaar')).toBe(6000);
    expect(amount('rahul ko paanch sau do rupaye udhaar')).toBe(50200);
    expect(parseVoiceCommand('rahul ko do kilo aata 90 rupaye udhaar', 'hi-IN').items[0]).toMatchObject({ quantity: '2', unit: 'kilo' });
  });
  it('asks for a check when it could be either', () => {
    const r = parseVoiceCommand('rahul ko udhaar paanch sau do', 'hi-IN');
    expect(r.amountPaise).toBe(50000);
    expect(r.issues).toContain('amount_unclear');
    expect(r.confidence).toBe('low');
  });
});
