/** Chart of accounts created for every organization at registration. */
export const SYSTEM_ACCOUNTS = [
  { code: '1000', name: 'Cash in hand', type: 'asset' },
  { code: '1010', name: 'Bank & UPI', type: 'asset' },
  /** Customer sub-ledger control account. Negative customer balance = advance received. */
  { code: '1100', name: 'Accounts receivable (udhaar)', type: 'asset' },
  /** Supplier sub-ledger control account. */
  { code: '2000', name: 'Accounts payable (suppliers)', type: 'liability' },
  /** GST collected on sales, payable to the government (net of credit notes). */
  { code: '2100', name: 'GST output payable', type: 'liability' },
  { code: '3000', name: 'Opening balance equity', type: 'equity' },
  { code: '4000', name: 'Sales', type: 'income' },
  { code: '5000', name: 'Operating expenses', type: 'expense' },
  { code: '5100', name: 'Purchases', type: 'expense' },
  /** Amounts the shop gives up: settlement discounts and bad debts. */
  { code: '5200', name: 'Discounts and bad debts', type: 'expense' },
] as const;

export type SystemAccountCode = (typeof SYSTEM_ACCOUNTS)[number]['code'];

/**
 * Default reminder templates. Polite, factual, no threats, no public shaming.
 * Placeholders: {{customer}}, {{shop}}, {{amount}}, {{dueDate}}, {{balance}}, {{link}}.
 */
export const DEFAULT_TEMPLATES = [
  // Reminders: respectful, factual, no threats, always "ignore if already paid". Amounts are filled
  // from the ledger at send time.
  {
    key: 'reminder.before_due',
    language: 'en',
    body: 'Hello {{customer}}, a friendly note from {{shop}}: {{amount}} is due on {{dueDate}}. Your current balance is {{balance}}. Thank you.',
  },
  {
    key: 'reminder.on_due',
    language: 'en',
    body: 'Hello {{customer}}, a payment of {{amount}} is due today at {{shop}}. Please make the payment at your convenience. Please ignore if already paid. Thank you.',
  },
  {
    key: 'reminder.overdue',
    language: 'en',
    body: 'Hello {{customer}}, a payment of {{balance}} is currently outstanding at {{shop}}. Please make the payment at your convenience. Please ignore if already paid. Thank you.',
  },
  {
    key: 'reminder.before_due',
    language: 'hi',
    body: 'नमस्ते {{customer}} जी, {{shop}} की ओर से याद दिलाना: {{amount}} का भुगतान {{dueDate}} को देय है। आपका मौजूदा बकाया {{balance}} है। धन्यवाद।',
  },
  {
    key: 'reminder.on_due',
    language: 'hi',
    body: 'नमस्ते {{customer}} जी, आपकी दुकान {{shop}} में {{amount}} का भुगतान आज देय है। कृपया अपनी सुविधा के अनुसार भुगतान करें। यदि भुगतान हो चुका है तो कृपया इसे अनदेखा करें। धन्यवाद।',
  },
  {
    key: 'reminder.overdue',
    language: 'hi',
    body: 'नमस्ते {{customer}} जी, आपकी दुकान {{shop}} में {{balance}} का भुगतान बाकी है। कृपया अपनी सुविधा के अनुसार भुगतान करें। यदि भुगतान हो चुका है तो कृपया इसे अनदेखा करें। धन्यवाद।',
  },
  {
    key: 'reminder.before_due',
    language: 'pa',
    body: 'ਸਤ ਸ੍ਰੀ ਅਕਾਲ {{customer}} ਜੀ, {{shop}} ਵੱਲੋਂ ਯਾਦ ਦਿਵਾਉਣਾ: {{amount}} ਦਾ ਭੁਗਤਾਨ {{dueDate}} ਨੂੰ ਬਣਦਾ ਹੈ। ਤੁਹਾਡਾ ਮੌਜੂਦਾ ਬਕਾਇਆ {{balance}} ਹੈ। ਧੰਨਵਾਦ।',
  },
  {
    key: 'reminder.on_due',
    language: 'pa',
    body: 'ਸਤ ਸ੍ਰੀ ਅਕਾਲ {{customer}} ਜੀ, {{shop}} ਵਿੱਚ ਤੁਹਾਡਾ {{amount}} ਦਾ ਭੁਗਤਾਨ ਅੱਜ ਬਣਦਾ ਹੈ। ਕਿਰਪਾ ਕਰਕੇ ਆਪਣੀ ਸਹੂਲਤ ਅਨੁਸਾਰ ਭੁਗਤਾਨ ਕਰੋ। ਜੇ ਭੁਗਤਾਨ ਹੋ ਚੁੱਕਾ ਹੈ ਤਾਂ ਕਿਰਪਾ ਕਰਕੇ ਅਣਡਿੱਠਾ ਕਰੋ। ਧੰਨਵਾਦ।',
  },
  {
    key: 'reminder.overdue',
    language: 'pa',
    body: 'ਸਤ ਸ੍ਰੀ ਅਕਾਲ {{customer}} ਜੀ, {{shop}} ਵਿੱਚ ਤੁਹਾਡਾ {{balance}} ਦਾ ਭੁਗਤਾਨ ਬਾਕੀ ਹੈ। ਕਿਰਪਾ ਕਰਕੇ ਆਪਣੀ ਸਹੂਲਤ ਅਨੁਸਾਰ ਭੁਗਤਾਨ ਕਰੋ। ਜੇ ਭੁਗਤਾਨ ਹੋ ਚੁੱਕਾ ਹੈ ਤਾਂ ਕਿਰਪਾ ਕਰਕੇ ਅਣਡਿੱਠਾ ਕਰੋ। ਧੰਨਵਾਦ।',
  },
  {
    key: 'ack.link',
    language: 'en',
    body: '{{shop}} recorded {{amount}} on your account ({{reference}}). Please review and confirm or raise a query: {{link}}',
  },
  {
    key: 'ack.otp',
    language: 'en',
    body: 'Your code to confirm entry {{reference}} with {{shop}} is {{code}}. It expires in 10 minutes. Do not share it with anyone else.',
  },
  {
    key: 'statement.share',
    language: 'en',
    body: 'Hello {{customer}}, your account statement from {{shop}} for {{period}} is ready. Closing balance: {{balance}}. View or download: {{link}}',
  },
  {
    key: 'statement.share',
    language: 'hi',
    body: 'नमस्ते {{customer}} जी, {{shop}} से {{period}} का आपका खाता विवरण तैयार है। अंतिम बकाया: {{balance}}। देखें या डाउनलोड करें: {{link}}',
  },
  {
    key: 'statement.share',
    language: 'pa',
    body: 'ਸਤ ਸ੍ਰੀ ਅਕਾਲ {{customer}} ਜੀ, {{shop}} ਤੋਂ {{period}} ਦਾ ਤੁਹਾਡਾ ਖਾਤਾ ਵੇਰਵਾ ਤਿਆਰ ਹੈ। ਆਖਰੀ ਬਕਾਇਆ: {{balance}}। ਵੇਖੋ ਜਾਂ ਡਾਊਨਲੋਡ ਕਰੋ: {{link}}',
  },
] as const;

/** Pick a template in the customer's language, falling back to English. */
export function templateBody(key: string, language: string): string {
  const t =
    DEFAULT_TEMPLATES.find((x) => x.key === key && x.language === language) ??
    DEFAULT_TEMPLATES.find((x) => x.key === key && x.language === 'en');
  if (!t) throw new Error(`Missing template ${key}`);
  return t.body;
}
