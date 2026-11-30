/**
 * Translation functions (no React, no 'use client', so server components can import them too).
 * Keys are the English phrases: `t('Send code')`. See index.tsx for the provider.
 */
import type { Lang } from './core';
import { PHRASES, type Phrase } from './en';
import { hi } from './hi';
import { pa } from './pa';

export type { Phrase };
const DICTS: Record<Exclude<Lang, 'en'>, Partial<Record<Phrase, string>>> = { hi, pa };
let current: Lang = 'en';

/** Set by the I18nProvider while rendering. */
export function setCurrentLang(l: Lang) {
  current = l;
}

function interpolate(s: string, vars?: Record<string, string | number>) {
  return vars ? s.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m)) : s;
}

/** Translate a known phrase. `{name}` placeholders are filled from `vars`. */
export function t(key: Phrase, vars?: Record<string, string | number>): string {
  const s = current === 'en' ? key : (DICTS[current][key] ?? key);
  return interpolate(s, vars);
}

/** Translate text that arrives dynamically (e.g. from a label map built with `l()`); unknown text is returned unchanged. */
export function tx(key: string | null | undefined, vars?: Record<string, string | number>): string {
  if (!key) return '';
  const s = current === 'en' ? key : ((DICTS[current] as Record<string, string>)[key] ?? key);
  return interpolate(s, vars);
}

/** Marks a literal for extraction without translating it yet (for module-level label maps). */
export const l = <S extends Phrase>(s: S): S => s;

export const ALL_PHRASES = PHRASES;
