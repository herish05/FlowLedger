'use client';

/**
 * Dependency-free UI translations (English, Hindi, Punjabi).
 * Keys are the English phrases themselves: `t('Send code')`. `scripts/i18n-extract.mjs` collects every
 * `t('…')` / `l('…')` literal into `en.ts` (the Phrase type), and TypeScript then requires `hi.ts` and
 * `pa.ts` to translate every phrase. Data (names, descriptions, server messages) is never translated.
 */
import * as React from 'react';
import { isLang, LANG_COOKIE, LANGS, type Lang } from './core';
import { setCurrentLang } from './translate';
export { isLang, LANG_COOKIE, LANGS, type Lang };
export { ALL_PHRASES, l, t, tx, type Phrase } from './translate';

const Ctx = React.createContext<{ lang: Lang; setLang: (l: Lang) => void }>({ lang: 'en', setLang: () => {} });

function detect(): Lang {
  try {
    const stored = localStorage.getItem(LANG_COOKIE);
    if (isLang(stored)) return stored;
  } catch {
    // storage unavailable
  }
  const nav = typeof navigator !== 'undefined' ? navigator.language.toLowerCase() : 'en';
  return nav.startsWith('hi') ? 'hi' : nav.startsWith('pa') ? 'pa' : 'en';
}

/**
 * `initial` comes from the fl_lang cookie (read on the server), so the first render is already in the
 * right language. Changing language remounts the tree so every `t()` call re-runs.
 */
export function I18nProvider({ initial, children }: { initial: Lang | null; children: React.ReactNode }) {
  const [lang, setLangState] = React.useState<Lang>(initial ?? 'en');
  setCurrentLang(lang);
  React.useEffect(() => {
    if (!initial) {
      const d = detect();
      if (d !== lang) setLangState(d);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  React.useEffect(() => {
    document.documentElement.lang = LANGS.find((x) => x.code === lang)!.htmlLang;
  }, [lang]);
  const setLang = React.useCallback((l: Lang) => {
    try {
      localStorage.setItem(LANG_COOKIE, l);
    } catch {
      // storage unavailable
    }
    document.cookie = `${LANG_COOKIE}=${l}; path=/; max-age=31536000; samesite=lax`;
    setLangState(l);
  }, []);
  const value = React.useMemo(() => ({ lang, setLang }), [lang, setLang]);
  return (
    <Ctx.Provider value={value}>
      <React.Fragment key={lang}>{children}</React.Fragment>
    </Ctx.Provider>
  );
}

export const useLang = () => React.useContext(Ctx);
