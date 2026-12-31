/**
 * Deterministic parser for spoken udhaar commands in Punjabi, Hindi and English, in Gurmukhi,
 * Devanagari or Latin script. It turns a transcript into a DRAFT for the shopkeeper to review.
 * It never decides anything financial on its own: every result requires explicit confirmation,
 * and anything uncertain is reported as an issue instead of guessed.
 *
 * Supported: digits (incl. Devanagari/Gurmukhi numerals), decimals, Indian grouping (1,250),
 * number words with saadhe / dedh / dhai / sava / paune, durations as due dates, quantities with units.
 */

export type VoiceLanguage = 'pa-IN' | 'hi-IN' | 'en-IN';

export type VoiceIssue =
  | 'customer_missing'
  | 'amount_missing'
  | 'amount_ambiguous'
  | 'amount_unclear'
  | 'type_unclear'
  | 'type_conflict';

export interface VoiceItem {
  name: string;
  quantity: string;
  unit: string;
}

export interface VoiceParseResult {
  customerQuery: string | null;
  amountPaise: number | null;
  /** Every distinct amount heard, in paise, so the reviewer can pick one. */
  amountCandidates: number[];
  transactionType: 'credit' | 'payment' | 'unknown';
  description: string | null;
  items: VoiceItem[];
  dueInDays: number | null;
  language: VoiceLanguage;
  confidence: 'high' | 'medium' | 'low';
  issues: VoiceIssue[];
  requiresConfirmation: true;
}

// ------------------------------------------------------------------ Vocabulary

const nfc = (w: string) => w.normalize('NFC');
const set = (...words: string[]) => new Set(words.map(nfc));
/** Vocabulary keys must be NFC too: letters with nukta (ज़, ਸ਼) decompose under NFC. */
function nfcKeys<T>(record: Record<string, T>): Record<string, T> {
  return Object.fromEntries(Object.entries(record).map(([k, v]) => [nfc(k), v]));
}

const CURRENCY = set('₹', 'rs', 'rs.', 'inr', 'rupee', 'rupees', 'rupay', 'rupaye', 'rupaiye', 'rupaiya', 'rupaya', 'rupiye', 'rupye', 'rupaiyan',
  'रुपये', 'रुपए', 'रुपया', 'रूपये', 'रूपए', 'रुपैया', 'ਰੁਪਏ', 'ਰੁਪਈਏ', 'ਰੁਪਿਆ', 'ਰੁਪਈਆ', 'ਰੁਪੈ');
const PAISE = set('paise', 'paisa', 'पैसे', 'पैसा', 'ਪੈਸੇ', 'ਪੈਸਾ');
const DURATION: Record<string, number> = nfcKeys({
  din: 1, dino: 1, dinon: 1, day: 1, days: 1, दिन: 1, दिनों: 1, ਦਿਨ: 1, ਦਿਨਾਂ: 1,
  hafte: 7, hafta: 7, haftey: 7, week: 7, weeks: 7, हफ्ते: 7, हफ़्ते: 7, हफ्ता: 7, ਹਫ਼ਤੇ: 7, ਹਫਤੇ: 7, ਹਫ਼ਤਾ: 7,
  mahine: 30, mahina: 30, month: 30, months: 30, महीने: 30, महीना: 30, ਮਹੀਨੇ: 30, ਮਹੀਨਾ: 30,
});
const UNITS = set('kilo', 'kg', 'kgs', 'kilogram', 'gram', 'gm', 'g', 'litre', 'liter', 'ltr', 'l', 'ml', 'packet', 'packets', 'pkt',
  'piece', 'pieces', 'pc', 'pcs', 'dozen', 'darjan', 'bottle', 'botal', 'box', 'bag', 'bori',
  'किलो', 'ग्राम', 'लीटर', 'पैकेट', 'दर्जन', 'बोतल', 'बोरी', 'ਕਿੱਲੋ', 'ਕਿਲੋ', 'ਗ੍ਰਾਮ', 'ਲੀਟਰ', 'ਪੈਕਟ', 'ਦਰਜਨ', 'ਬੋਤਲ', 'ਬੋਰੀ');

const CREDIT_STRONG = set('udhaar', 'udhar', 'udaar', 'udhari', 'udhaari', 'credit', 'baaki', 'baki', 'baqi', 'उधार', 'उधारी', 'बाकी', 'बाक़ी', 'ਉਧਾਰ', 'ਉਧਾਰੀ', 'ਬਾਕੀ');
const CREDIT_WEAK = set('add', 'jod', 'jodo', 'jod', 'likh', 'likho', 'likhdo', 'daal', 'daalo', 'pa', 'paa', 'pao', 'जोड़', 'जोड़ो', 'जोड़', 'लिख', 'लिखो', 'डाल', 'डालो', 'ਜੋੜ', 'ਜੋੜੋ', 'ਲਿਖ', 'ਲਿਖੋ', 'ਪਾ', 'ਪਾਓ', 'ਪਾਦੇ');
const PAYMENT_STRONG = set('jama', 'paid', 'payment', 'received', 'receive', 'mile', 'mila', 'wapas', 'vapas', 'जमा', 'मिले', 'मिला', 'वापस', 'ਜਮ੍ਹਾਂ', 'ਜਮ੍ਹਾ', 'ਜਮਾ', 'ਮਿਲੇ', 'ਮਿਲਿਆ', 'ਵਾਪਸ');
const ACCOUNT = set('account', 'accounts', 'khata', 'khate', 'khaate', 'khaata', 'naam', 'खाता', 'खाते', 'नाम', 'ਖਾਤਾ', 'ਖਾਤੇ', 'ਨਾਮ', 'ਨਾਂ');
const POSSESSIVE = set('de', 'da', 'di', 'dey', 'ke', 'ka', 'ki', "'s", 'ne', 'ko', 'nu', 'noo',
  'के', 'का', 'की', 'ने', 'को', 'ਦੇ', 'ਦਾ', 'ਦੀ', 'ਨੇ', 'ਨੂੰ');
const HONORIFIC = set('ji', 'jee', 'sahab', 'saab', 'sahib', 'bhaiya', 'bhai', 'veer', 'ji,', 'जी', 'साहब', 'भैया', 'भाई', 'ਜੀ', 'ਸਾਹਿਬ', 'ਵੀਰ', 'ਭਾਈ');
const FILLER = set('to', 'for', 'in', 'into', 'the', 'a', 'an', 'of', 'please', 'plz', 'kindly', 'and', 'on',
  'vich', 'ch', 'wich', 'mein', 'me', 'main', 'par', 'te', 'ate', 'aur', 'or', 'baad', 'bad', 'ka', 'kar', 'karo', 'kardo', 'kar', 'do', 'dena',
  'dedo', 'saath', 'sath', 'tera', 'diyo', 'deo', 'hai', 'he', 'h', 'kiye', 'kitte', 'kite', 'gaye', 'gaya', 'ho', 'hun', 'rupay', 'wala', 'wale', 'sirf', 'bas',
  'साथ', 'ਨਾਲ', 'ਦੋ', 'में', 'पर', 'और', 'कर', 'करो', 'दो', 'दे', 'देना', 'है', 'किए', 'किये', 'गए', 'बाद', 'वाले', 'बस',
  'ਵਿੱਚ', 'ਵਿਚ', 'ਚ', 'ਤੇ', 'ਅਤੇ', 'ਕਰ', 'ਕਰੋ', 'ਦਿਓ', 'ਹੈ', 'ਕੀਤੇ', 'ਗਏ', 'ਬਾਅਦ', 'ਵਾਲੇ', 'ਬੱਸ');
const NEXT = set('agle', 'agla', 'next', 'अगले', 'अगला', 'ਅਗਲੇ', 'ਅਗਲਾ');
const RELATIVE_DAY: Record<string, number> = nfcKeys({ kal: 1, tomorrow: 1, कल: 1, ਕੱਲ੍ਹ: 1, ਭਲਕੇ: 1, parson: 2, parso: 2, परसों: 2, ਪਰਸੋਂ: 2 });

// Values in quarter-units so 1.25, 1.5, 2.5 stay integers.
const NUMBER_WORDS: Record<string, number> = {};
const addWords = (value: number, ...words: string[]) => words.forEach((w) => (NUMBER_WORDS[nfc(w)] = value * 4));
addWords(1, 'ek', 'ik', 'ikk', 'one', 'एक', 'ਇੱਕ', 'ਇਕ');
addWords(2, 'do', 'two', 'दो', 'ਦੋ');
addWords(3, 'teen', 'tin', 'three', 'तीन', 'ਤਿੰਨ');
addWords(4, 'char', 'chaar', 'four', 'चार', 'ਚਾਰ');
addWords(5, 'paanch', 'panch', 'panj', 'five', 'पांच', 'पाँच', 'ਪੰਜ');
addWords(6, 'chhe', 'chhah', 'chah', 'six', 'छह', 'छः', 'छे', 'ਛੇ');
addWords(7, 'saat', 'satt', 'seven', 'सात', 'ਸੱਤ');
addWords(8, 'aath', 'ath', 'atth', 'eight', 'आठ', 'ਅੱਠ');
addWords(9, 'nau', 'naun', 'nine', 'नौ', 'ਨੌਂ', 'ਨੌ');
addWords(10, 'das', 'dus', 'ten', 'दस', 'ਦਸ');
addWords(11, 'gyarah', 'gyara', 'eleven', 'ग्यारह', 'ਗਿਆਰਾਂ');
addWords(12, 'barah', 'baarah', 'bara', 'twelve', 'बारह', 'ਬਾਰਾਂ');
addWords(13, 'terah', 'tera', 'thirteen', 'तेरह', 'ਤੇਰਾਂ');
addWords(14, 'chaudah', 'chauda', 'fourteen', 'चौदह', 'ਚੌਦਾਂ');
addWords(15, 'pandrah', 'pandra', 'fifteen', 'पंद्रह', 'पन्द्रह', 'ਪੰਦਰਾਂ');
addWords(16, 'solah', 'sola', 'sixteen', 'सोलह', 'ਸੋਲਾਂ');
addWords(17, 'satrah', 'satara', 'seventeen', 'सत्रह', 'ਸਤਾਰਾਂ');
addWords(18, 'atharah', 'athara', 'eighteen', 'अठारह', 'ਅਠਾਰਾਂ');
addWords(19, 'unnis', 'unni', 'nineteen', 'उन्नीस', 'ਉੱਨੀ');
addWords(20, 'bees', 'bis', 'vih', 'veeh', 'twenty', 'बीस', 'ਵੀਹ');
addWords(30, 'tees', 'tis', 'tih', 'thirty', 'तीस', 'ਤੀਹ');
addWords(40, 'chalis', 'chaalis', 'chali', 'forty', 'चालीस', 'ਚਾਲੀ');
addWords(50, 'pachas', 'pachaas', 'panjah', 'fifty', 'पचास', 'ਪੰਜਾਹ');
addWords(60, 'saath', 'sath', 'sixty', 'साठ', 'ਸੱਠ');
addWords(70, 'sattar', 'seventy', 'सत्तर', 'ਸੱਤਰ');
addWords(80, 'assi', 'ussi', 'eighty', 'अस्सी', 'ਅੱਸੀ');
addWords(90, 'nabbe', 'nabbey', 'ninety', 'नब्बे', 'ਨੱਬੇ');

const MULTIPLIERS: Record<string, number> = {};
['sau', 'so', 'hundred', 'सौ', 'ਸੌ'].forEach((w) => (MULTIPLIERS[nfc(w)] = 100));
['hazaar', 'hazar', 'hajar', 'hajaar', 'thousand', 'हज़ार', 'हजार', 'ਹਜ਼ਾਰ', 'ਹਜਾਰ'].forEach((w) => (MULTIPLIERS[nfc(w)] = 1000));
['lakh', 'lac', 'lakhs', 'लाख', 'ਲੱਖ', 'ਲਖ'].forEach((w) => (MULTIPLIERS[nfc(w)] = 100000));

/** Fraction words applied to the following multiplier: value in quarter units as (add, absolute). */
const FRACTIONS: Record<string, { kind: 'plus_half' | 'plus_quarter' | 'minus_quarter' | 'abs'; value?: number }> = {};
['saadhe', 'sade', 'saade', 'sadhe', 'साढ़े', 'साढे', 'ਸਾਢੇ'].forEach((w) => (FRACTIONS[nfc(w)] = { kind: 'plus_half' }));
['sava', 'sawa', 'सवा', 'ਸਵਾ'].forEach((w) => (FRACTIONS[nfc(w)] = { kind: 'plus_quarter' }));
['paune', 'paune', 'pone', 'पौने', 'ਪੌਣੇ'].forEach((w) => (FRACTIONS[nfc(w)] = { kind: 'minus_quarter' }));
['dedh', 'derh', 'dhedh', 'डेढ़', 'डेढ', 'ਡੇਢ'].forEach((w) => (FRACTIONS[nfc(w)] = { kind: 'abs', value: 6 }));
['dhai', 'dhaai', 'adhai', 'ढाई', 'ਢਾਈ'].forEach((w) => (FRACTIONS[nfc(w)] = { kind: 'abs', value: 10 }));

// ------------------------------------------------------------------ Normalisation

function toAsciiDigits(s: string): string {
  return s.replace(/[०-९]/g, (d) => String(d.charCodeAt(0) - 0x0966)).replace(/[੦-੯]/g, (d) => String(d.charCodeAt(0) - 0x0a66));
}

export function tokenize(transcript: string): string[] {
  let s = toAsciiDigits(transcript.normalize('NFC')).toLowerCase();
  s = s.replace(/(\d),(?=\d{2,3}\b)/g, '$1'); // 1,250 / 1,00,000
  s = s.replace(/\/-/g, ' ');
  s = s.replace(/₹\s*/g, ' ₹ ');
  s = s.replace(/'s\b/g, " 's");
  s = s.replace(/(\d)(rs\.?|rupees|rupaye)\b/g, '$1 $2');
  s = s.replace(/(\d)(kg|g|ml|l|ltr)\b/g, '$1 $2');
  s = s.replace(/[!?;:,"“”()।॥|]/g, ' ').replace(/(?<!\d)\.|\.(?!\d)/g, ' ');
  return s.split(/\s+/).filter(Boolean);
}

const isDigits = (t: string) => /^\d+(\.\d{1,2})?$/.test(t);
const isNumberToken = (t: string) => isDigits(t) || t in NUMBER_WORDS || t in MULTIPLIERS || t in FRACTIONS;

/** Number words that are also everyday words: "do" (two / give), "saath" (sixty / with), "tera" (thirteen / your). */
const DOUBLE_MEANING = set('do', 'दो', 'ਦੋ', 'saath', 'sath', 'tera');
const countsSomething = (t: string | undefined) =>
  t !== undefined && (t in MULTIPLIERS || t in DURATION || CURRENCY.has(t) || UNITS.has(t) || PAISE.has(t));

/** "500 do" means "give 500", not 502: such a word is a number only when something countable follows it. */
function isNumberAt(tokens: string[], i: number): boolean {
  const t = tokens[i];
  if (t === undefined || !isNumberToken(t)) return false;
  if (!DOUBLE_MEANING.has(t)) return true;
  const prev = tokens[i - 1];
  return !(prev && isDigits(prev)) && countsSomething(tokens[i + 1]);
}

interface NumberGroup {
  start: number;
  end: number; // inclusive
  /** Value in paise, or null when the words could not be evaluated safely. */
  paise: number | null;
  wordsOnly: boolean;
  /** A word that may or may not belong to the number follows it. */
  doubtful: boolean;
}

/** Evaluate a run of number tokens (quarter-unit arithmetic, no floats). */
function evaluate(tokens: string[]): number | null {
  let total = 0; // quarter units
  let current = 0;
  let fraction: (typeof FRACTIONS)[string] | null = null;
  let sawAny = false;
  for (const t of tokens) {
    if (isDigits(t)) {
      if (t.includes('.')) {
        if (tokens.length !== 1) return null;
        const [r, p = '0'] = t.split('.') as [string, string?];
        return Number(r) * 100 + Number((p ?? '').padEnd(2, '0'));
      }
      current += Number(t) * 4;
      sawAny = true;
    } else if (t in NUMBER_WORDS) {
      current += NUMBER_WORDS[t]!;
      sawAny = true;
    } else if (t in FRACTIONS) {
      if (fraction) return null;
      fraction = FRACTIONS[t]!;
    } else if (t in MULTIPLIERS) {
      const m = MULTIPLIERS[t]!;
      let base = current === 0 ? 4 : current;
      if (fraction) {
        if (fraction.kind === 'abs') {
          if (current !== 0) return null;
          base = fraction.value!;
        } else if (fraction.kind === 'plus_half') base = (current === 0 ? 4 : current) + 2;
        else if (fraction.kind === 'plus_quarter') base = (current === 0 ? 4 : current) + 1;
        else {
          if (current === 0) return null;
          base = current - 1;
        }
        fraction = null;
      }
      if (m === 100) current = base * 100;
      else {
        total += base * m;
        current = 0;
      }
      sawAny = true;
    }
  }
  if (fraction || !sawAny) return null; // e.g. "saadhe aath" without a multiplier is unclear
  const quarters = total + current;
  return quarters * 25; // quarter-rupee units → paise
}

function findNumberGroups(tokens: string[]): NumberGroup[] {
  const groups: NumberGroup[] = [];
  let i = 0;
  while (i < tokens.length) {
    if (!isNumberAt(tokens, i)) {
      i++;
      continue;
    }
    const start = i;
    while (i < tokens.length) {
      const t = tokens[i]!;
      const prev = tokens[i - 1];
      if (isNumberAt(tokens, i)) {
        // Two plain digit tokens in a row are two different numbers ("850 300").
        if (i > start && isDigits(t) && prev && isDigits(prev)) break;
        i++;
      } else if (['aur', 'and', 'te', 'ate', 'और', 'ਅਤੇ', 'ਤੇ'].includes(t) && prev && prev in MULTIPLIERS && tokens[i + 1] && !isDigits(tokens[i + 1]!) && isNumberAt(tokens, i + 1)) {
        i++; // "ek hazaar aur paanch sau"
      } else break;
    }
    const slice = tokens.slice(start, i).filter((t) => isNumberToken(t));
    // "paanch sau do" can be "give 500" or "502": keep 500, but ask the shopkeeper to check it.
    const doubtful = i < tokens.length && DOUBLE_MEANING.has(tokens[i]!) && !isDigits(tokens[i - 1]!);
    groups.push({ start, end: i - 1, paise: evaluate(slice), wordsOnly: !slice.some(isDigits), doubtful });
  }
  return groups;
}

// ------------------------------------------------------------------ Parsing

export function parseVoiceCommand(transcript: string, language: VoiceLanguage): VoiceParseResult {
  const tokens = tokenize(transcript);
  const used = new Set<number>();
  const issues: VoiceIssue[] = [];
  const items: VoiceItem[] = [];
  let dueInDays: number | null = null;

  // Relative due words: "kal", "agle hafte"
  tokens.forEach((t, i) => {
    if (t in RELATIVE_DAY) {
      dueInDays = RELATIVE_DAY[t]!;
      used.add(i);
    }
    if (NEXT.has(t) && tokens[i + 1] && tokens[i + 1]! in DURATION) {
      dueInDays = DURATION[tokens[i + 1]!]!;
      used.add(i).add(i + 1);
    }
  });

  const strong: number[] = [];
  const weak: number[] = [];
  let unclear = false;
  for (const g of findNumberGroups(tokens)) {
    const next = tokens[g.end + 1];
    const after = tokens[g.end + 2];
    const prev = tokens[g.start - 1];
    for (let k = g.start; k <= g.end; k++) used.add(k);
    if (next && next in DURATION) {
      if (g.paise !== null && g.paise % 100 === 0) dueInDays = (g.paise / 100) * DURATION[next]!;
      used.add(g.end + 1);
      continue;
    }
    if (next && UNITS.has(next)) {
      used.add(g.end + 1);
      const name = after && !FILLER.has(after) && !CURRENCY.has(after) && !isNumberToken(after) ? after : '';
      if (name) used.add(g.end + 2);
      items.push({ name, quantity: g.paise !== null ? String(g.paise / 100) : tokens.slice(g.start, g.end + 1).join(' '), unit: next });
      continue;
    }
    if (next && PAISE.has(next)) {
      // "50 paise" belongs to the preceding rupee amount.
      used.add(g.end + 1);
      if (g.paise !== null && g.paise < 10000 && strong.length) strong[strong.length - 1]! += g.paise / 100;
      continue;
    }
    if (g.paise === null) {
      unclear = true;
      continue;
    }
    if (g.doubtful) unclear = true;
    const currencyNear = (next && CURRENCY.has(next)) || (prev && CURRENCY.has(prev));
    if (next && CURRENCY.has(next)) used.add(g.end + 1);
    if (prev && CURRENCY.has(prev)) used.add(g.start - 1);
    if (g.paise <= 0) continue;
    (currencyNear ? strong : weak).push(g.paise);
  }
  tokens.forEach((t, i) => CURRENCY.has(t) && used.add(i));

  const distinct = (xs: number[]) => [...new Set(xs)];
  const strongD = distinct(strong);
  const weakD = distinct(weak);
  let amountPaise: number | null = null;
  let amountSure = false;
  if (strongD.length === 1) {
    amountPaise = strongD[0]!;
    amountSure = true;
  } else if (strongD.length > 1) issues.push('amount_ambiguous');
  else if (weakD.length === 1) amountPaise = weakD[0]!;
  else if (weakD.length > 1) issues.push('amount_ambiguous');
  else issues.push(unclear ? 'amount_unclear' : 'amount_missing');
  if (unclear && amountPaise !== null) issues.push('amount_unclear');
  const amountCandidates = distinct([...strong, ...weak]);

  // Transaction type
  let creditStrong = false;
  let creditWeak = false;
  let paymentStrong = false;
  tokens.forEach((t, i) => {
    if (CREDIT_STRONG.has(t)) (creditStrong = true), used.add(i);
    else if (CREDIT_WEAK.has(t)) (creditWeak = true), used.add(i);
    else if (PAYMENT_STRONG.has(t)) (paymentStrong = true), used.add(i);
  });
  let transactionType: VoiceParseResult['transactionType'] = 'unknown';
  if (creditStrong && paymentStrong) issues.push('type_conflict');
  else if (paymentStrong) transactionType = 'payment';
  else if (creditStrong || creditWeak) transactionType = 'credit';
  else issues.push('type_unclear');

  // Customer name: words just before a possessive marker ("Rahul de", "राहुल के", "Rahul's", "ਰਾਹੁਲ ਦੇ").
  const isNameWord = (t: string, i: number) =>
    !used.has(i) && !FILLER.has(t) && !POSSESSIVE.has(t) && !ACCOUNT.has(t) && !HONORIFIC.has(t) && !isNumberToken(t) && !CURRENCY.has(t) && /\p{L}/u.test(t);
  let nameIdx: number[] = [];
  for (let i = 1; i < tokens.length && !nameIdx.length; i++) {
    if (!POSSESSIVE.has(tokens[i]!)) continue;
    let j = i - 1;
    while (j >= 0 && HONORIFIC.has(tokens[j]!)) j--;
    const run: number[] = [];
    while (j >= 0 && run.length < 3 && isNameWord(tokens[j]!, j)) run.unshift(j--);
    if (run.length) nameIdx = run;
  }
  if (!nameIdx.length) {
    // "for Rahul" / "to Rahul" / "Rahul 850 udhaar"
    for (let i = 0; i < tokens.length && !nameIdx.length; i++) {
      if ((tokens[i] === 'for' || tokens[i] === 'to') && tokens[i + 1] && isNameWord(tokens[i + 1]!, i + 1)) {
        nameIdx = [i + 1];
        if (tokens[i + 2] && isNameWord(tokens[i + 2]!, i + 2) && !ACCOUNT.has(tokens[i + 2]!)) nameIdx.push(i + 2);
      }
    }
  }
  if (!nameIdx.length && tokens[0] && isNameWord(tokens[0], 0)) nameIdx = [0];
  nameIdx.forEach((i) => used.add(i));
  const customerQuery = nameIdx.length ? nameIdx.map((i) => tokens[i]).join(' ') : null;
  if (!customerQuery) issues.push('customer_missing');

  // Whatever meaningful words remain become the description ("aata daal", "medicines").
  const rest = tokens.filter(
    (t, i) => !used.has(i) && !FILLER.has(t) && !POSSESSIVE.has(t) && !ACCOUNT.has(t) && !HONORIFIC.has(t) && !NEXT.has(t) && t !== "'s" && /\p{L}/u.test(t),
  );
  const itemText = items.filter((i) => i.name).map((i) => `${i.name} ${i.quantity} ${i.unit}`);
  const description = [...itemText, ...rest].join(', ').slice(0, 200) || null;

  const confidence: VoiceParseResult['confidence'] =
    issues.length === 0 && amountSure && (creditStrong || paymentStrong) ? 'high' : issues.length === 0 ? 'medium' : 'low';
  return {
    customerQuery,
    amountPaise,
    amountCandidates,
    transactionType,
    description,
    items,
    dueInDays,
    language,
    confidence,
    issues,
    requiresConfirmation: true,
  };
}

// ------------------------------------------------------------------ Customer matching across scripts

const DEVANAGARI: Record<string, string> = nfcKeys({
  अ: 'a', आ: 'aa', इ: 'i', ई: 'ee', उ: 'u', ऊ: 'oo', ए: 'e', ऐ: 'ai', ओ: 'o', औ: 'au', ऋ: 'ri',
  क: 'k', ख: 'kh', ग: 'g', घ: 'gh', ङ: 'n', च: 'ch', छ: 'chh', ज: 'j', झ: 'jh', ञ: 'n', ट: 't', ठ: 'th', ड: 'd', ढ: 'dh', ण: 'n',
  त: 't', थ: 'th', द: 'd', ध: 'dh', न: 'n', प: 'p', फ: 'ph', ब: 'b', भ: 'bh', म: 'm', य: 'y', र: 'r', ल: 'l', व: 'v',
  श: 'sh', ष: 'sh', स: 's', ह: 'h', ळ: 'l', क़: 'k', ख़: 'kh', ग़: 'g', ज़: 'z', ड़: 'r', ढ़: 'rh', फ़: 'f',
});
const DEVANAGARI_MATRA: Record<string, string> = { 'ा': 'aa', 'ि': 'i', 'ी': 'ee', 'ु': 'u', 'ू': 'oo', 'ृ': 'ri', 'े': 'e', 'ै': 'ai', 'ो': 'o', 'ौ': 'au' };
const GURMUKHI: Record<string, string> = nfcKeys({
  ਅ: 'a', ਆ: 'aa', ਇ: 'i', ਈ: 'ee', ਉ: 'u', ਊ: 'oo', ਏ: 'e', ਐ: 'ai', ਓ: 'o', ਔ: 'au',
  ਕ: 'k', ਖ: 'kh', ਗ: 'g', ਘ: 'gh', ਙ: 'n', ਚ: 'ch', ਛ: 'chh', ਜ: 'j', ਝ: 'jh', ਞ: 'n', ਟ: 't', ਠ: 'th', ਡ: 'd', ਢ: 'dh', ਣ: 'n',
  ਤ: 't', ਥ: 'th', ਦ: 'd', ਧ: 'dh', ਨ: 'n', ਪ: 'p', ਫ: 'ph', ਬ: 'b', ਭ: 'bh', ਮ: 'm', ਯ: 'y', ਰ: 'r', ਲ: 'l', ਵ: 'v', ੜ: 'r',
  ਸ: 's', ਹ: 'h', ਸ਼: 'sh', ਖ਼: 'kh', ਗ਼: 'g', ਜ਼: 'z', ਫ਼: 'f', ਲ਼: 'l',
});
const GURMUKHI_MATRA: Record<string, string> = { 'ਾ': 'aa', 'ਿ': 'i', 'ੀ': 'ee', 'ੁ': 'u', 'ੂ': 'oo', 'ੇ': 'e', 'ੈ': 'ai', 'ੋ': 'o', 'ੌ': 'au' };
const NASAL = set('ं', 'ँ', 'ੰ', 'ਂ');
const VIRAMA = set('्', '੍');
const SKIP = set('़', '਼', 'ੱ', 'ः');

/** Rough phonetic Latin transliteration of Devanagari/Gurmukhi, good enough for name matching. */
export function transliterate(text: string): string {
  const chars = [...text.normalize('NFC')];
  let out = '';
  for (let i = 0; i < chars.length; i++) {
    const c = chars[i]!;
    const pair = c + (chars[i + 1] ?? '');
    const cons = DEVANAGARI[pair] ?? GURMUKHI[pair];
    const base = cons ?? DEVANAGARI[c] ?? GURMUKHI[c];
    if (cons) i++;
    if (base !== undefined) {
      out += base;
      const isConsonant = !/^[aeiou]/.test(base);
      const next = chars[i + 1];
      const nextIsConsonant =
        next !== undefined &&
        !(next in DEVANAGARI_MATRA) &&
        !(next in GURMUKHI_MATRA) &&
        !VIRAMA.has(next) &&
        /[ऀ-੿]/.test(next) &&
        !NASAL.has(next) &&
        !SKIP.has(next);
      if (isConsonant && nextIsConsonant) {
        // Inherent vowel, except medial schwa deletion: after a vowel, before a consonant that is
        // itself followed by a vowel sign or a conjunct (ਹਰਪ੍ਰੀਤ → harpreet, not harapreet).
        // Word-final schwa is always dropped (nothing is appended at the end).
        const afterNext = chars[i + 2];
        const prevIsVowel = /[aeiou]$/.test(out.slice(0, out.length - base.length));
        const nextLeadsToVowel =
          afterNext !== undefined && (afterNext in DEVANAGARI_MATRA || afterNext in GURMUKHI_MATRA || VIRAMA.has(afterNext));
        if (!(prevIsVowel && nextLeadsToVowel)) out += 'a';
      }
      continue;
    }
    if (c in DEVANAGARI_MATRA) out += DEVANAGARI_MATRA[c];
    else if (c in GURMUKHI_MATRA) out += GURMUKHI_MATRA[c];
    else if (NASAL.has(c)) out += 'n';
    else if (VIRAMA.has(c) || SKIP.has(c)) continue;
    else out += c;
  }
  return out;
}

/** Spelling-tolerant form: raahul / rahool / राहुल / ਰਾਹੁਲ → "rahul". */
export function nameKey(name: string): string {
  let s = transliterate(name.toLowerCase()).replace(/[^a-z\s]/g, '');
  s = s.replace(/aa/g, 'a').replace(/ee|ii/g, 'i').replace(/oo|uu/g, 'u').replace(/w/g, 'v').replace(/ph/g, 'f').replace(/z/g, 'j').replace(/q/g, 'k').replace(/sh/g, 's');
  s = s.replace(/([bcdgjklmnprstv])h/g, '$1');
  s = s.replace(/(.)\1+/g, '$1');
  return s.split(/\s+/).filter(Boolean).join(' ');
}

const skeleton = (k: string) => k[0] + k.slice(1).replace(/[aeiouy]/g, '');

function levenshtein(a: string, b: string): number {
  const dp = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)] as number[]);
  for (let j = 1; j <= b.length; j++) dp[0]![j] = j;
  for (let i = 1; i <= a.length; i++)
    for (let j = 1; j <= b.length; j++)
      dp[i]![j] = Math.min(dp[i - 1]![j]! + 1, dp[i]![j - 1]! + 1, dp[i - 1]![j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
  return dp[a.length]![b.length]!;
}

export interface CustomerCandidate {
  id: string;
  name: string;
}

export interface CustomerMatch extends CustomerCandidate {
  score: number;
}

export interface CustomerMatchResult {
  matches: CustomerMatch[];
  /** Exactly one clear match was found. Otherwise the shopkeeper must pick. */
  selectedId: string | null;
  requiresSelection: boolean;
}

/** Score customers against a spoken name. Ties or weak matches always require a manual choice. */
export function matchCustomers(query: string, customers: readonly CustomerCandidate[]): CustomerMatchResult {
  const q = nameKey(query);
  if (!q) return { matches: [], selectedId: null, requiresSelection: true };
  const qTokens = q.split(' ');
  const scored: CustomerMatch[] = [];
  for (const c of customers) {
    const k = nameKey(c.name);
    const tokens = k.split(' ');
    let score = 0;
    if (k === q) score = 1;
    else if (qTokens.every((t) => tokens.includes(t))) score = 0.95;
    else if (qTokens.every((t) => tokens.some((x) => skeleton(x) === skeleton(t)))) score = 0.85;
    else if (qTokens.every((t) => t.length >= 3 && tokens.some((x) => x.startsWith(t)))) score = 0.75;
    else if (qTokens.every((t) => t.length >= 4 && tokens.some((x) => levenshtein(x, t) <= 1))) score = 0.7;
    if (score > 0) scored.push({ ...c, score });
  }
  scored.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
  const top = scored[0];
  const tied = scored.filter((m) => top && m.score === top.score).length > 1;
  const clear = Boolean(top && top.score >= 0.95 && !tied);
  return { matches: scored.slice(0, 8), selectedId: clear ? top!.id : null, requiresSelection: !clear };
}
