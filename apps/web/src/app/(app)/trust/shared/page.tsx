'use client';

import * as React from 'react';
import { Suspense } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import type { SharedTrustSummaryDto } from '@flowledger/contracts';
import { api, errorMessage } from '@/lib/api';
import { useOrg } from '@/lib/session';
import { dateTime } from '@/lib/utils';
import { LANG_OPTIONS, TrustProfileView, type TrustLang } from '@/components/trust';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Card, EmptyState, ErrorPanel, NoAccess, PageHeader, Segmented, SkeletonRows } from '@/components/ui/misc';
import { t } from '@/lib/i18n/translate';

interface Received {
  shareId: string;
  phone: string | null;
  sharedAt: string;
  expiresAt: string;
}

function SharedInner() {
  const { path, can } = useOrg();
  const router = useRouter();
  const params = useSearchParams();
  const open = params.get('open');
  const [lang, setLang] = React.useState<TrustLang>('en');
  const allowed = can('customers.manage_credit');
  const list = useQuery({ queryKey: ['trust-shared'], queryFn: () => api<Received[]>(path('trust/shared')), enabled: allowed });
  const view = useQuery({
    queryKey: ['trust-shared', open, lang],
    queryFn: () => api<SharedTrustSummaryDto>(path(`trust/shared/${open}`), { query: { lang } }),
    enabled: allowed && !!open,
    retry: false,
  });
  if (!allowed) return <NoAccess />;
  const close = () => router.replace('/trust/shared');
  return (
    <div>
      <PageHeader title={t('Shared with you')} description={t('Repayment summaries customers chose to share with your business. They can stop sharing at any time.')} />
      {list.error ? <ErrorPanel message={errorMessage(list.error)} onRetry={() => list.refetch()} /> : null}
      {!list.data ? <SkeletonRows rows={3} /> : list.data.length === 0 ? (
        <EmptyState title={t('Nothing shared yet')} description={t('Give customers your share code (Settings → TrustScore). They can share their profile from their FlowLedger portal.')} />
      ) : (
        <Card>
          <ul className="divide-y divide-line">
            {list.data.map((s) => (
              <li key={s.shareId}>
                <button className="flex w-full items-center justify-between gap-3 px-5 py-3 text-left hover:bg-navy-50/40" onClick={() => router.replace(`/trust/shared?open=${s.shareId}`)}>
                  <span>
                    <span className="block font-medium">{t('Customer')} {s.phone ?? ''}</span>
                    <span className="block text-sm text-muted">{t('Shared {when} · available until {until}', { when: dateTime(s.sharedAt), until: dateTime(s.expiresAt) })}</span>
                  </span>
                  <span className="text-sm font-medium text-navy-700">{t('View')}</span>
                </button>
              </li>
            ))}
          </ul>
        </Card>
      )}
      <Dialog open={!!open} onOpenChange={(o) => !o && close()}>
        <DialogContent wide title={view.data ? t('{name}’s repayment profile', { name: view.data.customerName }) : t('Shared profile')} description={t('The customer can see that you viewed this.')}>
          {view.error ? <ErrorPanel message={errorMessage(view.error)} /> : null}
          {view.isLoading ? <SkeletonRows rows={4} /> : null}
          {view.data ? (
            <div className="flex flex-col gap-4">
              <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-muted">
                <span>{view.data.shopsCounted === 1 ? t('Across 1 shop · totals only, no individual transactions') : t('Across {n} shops · totals only, no individual transactions', { n: view.data.shopsCounted })}</span>
                <Segmented value={lang} onChange={setLang} options={LANG_OPTIONS} label={t('Language')} />
              </div>
              <TrustProfileView p={view.data.profile} />
              <p className="text-sm text-muted">{t('An informational tool to support your decision. It does not approve credit or guarantee repayment.')}</p>
            </div>
          ) : null}
        </DialogContent>
      </Dialog>
    </div>
  );
}

export default function SharedWithYouPage() {
  return (
    <Suspense fallback={<SkeletonRows rows={3} />}>
      <SharedInner />
    </Suspense>
  );
}
