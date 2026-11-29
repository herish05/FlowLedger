'use client';

import * as React from 'react';
import { useParams } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { Link2Off } from 'lucide-react';
import type { SharedTrustSummaryDto } from '@flowledger/contracts';
import { api, ApiError, errorMessage } from '@/lib/api';
import { dateTime } from '@/lib/utils';
import { Logo } from '@/components/logo';
import { LANG_OPTIONS, TrustProfileView } from '@/components/trust';
import { t, tx, useLang } from '@/lib/i18n';
import { Segmented } from '@/components/ui/misc';

/** A repayment profile a customer chose to share by link. Totals only; every view is shown to the customer. */
export default function SharedTrustLinkPage() {
  const { token } = useParams<{ token: string }>();
  const { lang, setLang } = useLang();
  const q = useQuery({
    queryKey: ['public-trust', token, lang],
    queryFn: () => api<SharedTrustSummaryDto>(`/public/trust/${token}`, { query: { lang }, noRedirect: true }),
    retry: false,
  });
  const gone = q.error instanceof ApiError && (q.error.status === 404 || q.error.status === 410);
  return (
    <div className="min-h-dvh bg-canvas">
      <header className="flex h-14 items-center border-b border-line bg-surface px-4"><Logo /></header>
      <main className="mx-auto w-full max-w-xl px-4 py-5">
        {q.isLoading ? <div className="h-64 animate-skeleton rounded-2xl bg-navy-100/60" role="status" aria-label={t('Loading')} /> : null}
        {gone ? (
          <div className="rounded-2xl border border-line bg-surface p-6 text-center">
            <Link2Off className="mx-auto mb-2 size-8 text-muted" aria-hidden />
            <p className="font-semibold">{(q.error as ApiError).status === 410 ? t('This link is no longer active') : t('This link is not valid')}</p>
            <p className="mt-1 text-sm text-muted">
              {(q.error as ApiError).status === 410 ? tx(errorMessage(q.error)) : t('Check the link, or ask the person to share their profile again.')}
            </p>
          </div>
        ) : q.error ? (
          <p role="alert" className="rounded-lg bg-danger-soft px-3 py-2 text-sm text-danger">{errorMessage(q.error)}</p>
        ) : null}
        {q.data ? (
          <div className="flex flex-col gap-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h1 className="text-xl font-semibold tracking-tight">{t('Repayment profile of {name}', { name: q.data.customerName })}</h1>
                <p className="text-sm text-muted">
                  {t('Shared by them on {from} · link valid until {to} · from {n} shop(s)', { from: dateTime(q.data.sharedAt), to: dateTime(q.data.expiresAt), n: q.data.shopsCounted })}
                </p>
              </div>
              <Segmented value={lang} onChange={setLang} options={LANG_OPTIONS} label={t('Language')} />
            </div>
            <section className="rounded-2xl border border-line bg-surface p-5">
              <TrustProfileView p={q.data.profile} />
            </section>
            <p className="text-sm text-muted">
              {t('Totals only — no shop names or individual transactions. The person who shared this can see that it was viewed and can stop sharing at any time. It is an informational tool and does not approve credit or guarantee repayment.')}
            </p>
          </div>
        ) : null}
      </main>
    </div>
  );
}
