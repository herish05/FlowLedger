/** Server-safe language constants (no React). */
export type Lang = 'en' | 'hi' | 'pa';
export const LANGS: { code: Lang; label: string; htmlLang: string }[] = [
  { code: 'en', label: 'English', htmlLang: 'en-IN' },
  { code: 'hi', label: 'हिन्दी', htmlLang: 'hi-IN' },
  { code: 'pa', label: 'ਪੰਜਾਬੀ', htmlLang: 'pa-IN' },
];
export const LANG_COOKIE = 'fl_lang';
export const isLang = (v: unknown): v is Lang => v === 'en' || v === 'hi' || v === 'pa';
