'use client';

import { Languages } from 'lucide-react';
import { cn } from '@/lib/utils';
import { LANGS, t, useLang } from '@/lib/i18n';

/** Compact language switcher (English / हिन्दी / ਪੰਜਾਬੀ). */
export function LanguageSwitcher({ className, compact }: { className?: string; compact?: boolean }) {
  const { lang, setLang } = useLang();
  return (
    <label className={cn('inline-flex items-center gap-1.5 text-sm', className)}>
      <Languages className="size-4 text-muted" aria-hidden />
      <span className={compact ? 'sr-only' : 'text-muted'}>{t('Language')}</span>
      <select
        aria-label={t('Language')}
        className="h-9 rounded-lg border border-line bg-surface px-2 text-sm"
        value={lang}
        onChange={(e) => setLang(e.target.value as typeof lang)}
      >
        {LANGS.map((x) => (
          <option key={x.code} value={x.code} lang={x.htmlLang}>{x.label}</option>
        ))}
      </select>
    </label>
  );
}
