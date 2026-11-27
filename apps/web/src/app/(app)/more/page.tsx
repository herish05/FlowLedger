'use client';

import Link from 'next/link';
import { ChevronRight } from 'lucide-react';
import { useVisibleNav } from '@/components/app-shell';
import { LanguageSwitcher } from '@/components/language-switcher';
import { Card } from '@/components/ui/misc';
import { l, t, tx } from '@/lib/i18n/translate';

/** Mobile "More" menu listing every section the user can access, grouped like the sidebar. */
export default function MorePage() {
  const nav = useVisibleNav();
  const sections = [
    { title: null as string | null, items: nav.filter((n) => !n.group && n.href !== '/audit' && n.href !== '/settings') },
    { title: 'Sales', items: nav.filter((n) => n.group === 'Sales') },
    { title: 'Money out', items: nav.filter((n) => n.group === 'Money out') },
    { title: 'Insights', items: nav.filter((n) => n.group === 'Insights') },
    { title: l('Business'), items: nav.filter((n) => n.href === '/audit' || n.href === '/settings') },
  ].filter((s) => s.items.length);
  return (
    <div>
      <div className="mb-4 flex items-center justify-between gap-2">
        <h1 className="text-2xl font-semibold tracking-tight">{t('More')}</h1>
        <LanguageSwitcher />
      </div>
      <div className="flex flex-col gap-5">
        {sections.map((s) => (
          <section key={s.title ?? 'main'} aria-label={s.title ? tx(s.title) : t('Main')}>
            {s.title ? <h2 className="mb-2 px-1 text-xs font-semibold tracking-wider text-subtle uppercase">{tx(s.title)}</h2> : null}
            <Card>
              <ul className="divide-y divide-line">
                {s.items.map((n) => (
                  <li key={n.href}>
                    <Link href={n.href} className="flex min-h-14 items-center gap-3 px-4">
                      <n.icon className="size-5 text-muted" />
                      <span className="flex-1 font-medium">{tx(n.label)}</span>
                      <ChevronRight className="size-4 text-subtle" aria-hidden />
                    </Link>
                  </li>
                ))}
              </ul>
            </Card>
          </section>
        ))}
      </div>
    </div>
  );
}
