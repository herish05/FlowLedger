'use client';

import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { api, errorMessage } from '@/lib/api';
import { useOrg } from '@/lib/session';
import { inr } from '@/lib/utils';
import { TrustDisclaimer } from '@/components/trust';
import { Card, CardHeader, ErrorPanel, NoAccess, PageHeader, SkeletonRows, Stat } from '@/components/ui/misc';
import { l, t, tx } from '@/lib/i18n/translate';

interface Overview {
  bands: { excellent: number; good: number; fair: number; needs_attention: number; not_enough_history: number };
  customers: { customerId: string; customerName: string; score: number | null; band: string | null; outstandingPaise: number; overduePaise: number; onTimePct: number | null }[];
  disclaimer: string;
}

const BAND_LABEL: Record<string, string> = { excellent: l('Excellent'), good: l('Good'), fair: l('Fair'), needs_attention: l('Needs attention') };

export default function TrustOverviewPage() {
  const { path, can } = useOrg();
  const q = useQuery({ queryKey: ['trust-overview'], queryFn: () => api<Overview>(path('trust/overview')), enabled: can('reports.read') });
  if (!can('reports.read')) return <NoAccess what="the repayment overview" />;
  const d = q.data;
  return (
    <div>
      <PageHeader
        title={t('Repayment overview')}
        description={t('TrustScore profiles of your customers, from your own records only.')}
        actions={can('customers.manage_credit') ? <Link href="/trust/shared" className="text-sm font-medium text-navy-700 underline">{t('Shared with you')}</Link> : undefined}
      />
      {q.error ? <ErrorPanel message={errorMessage(q.error)} onRetry={() => q.refetch()} /> : null}
      {!d ? <SkeletonRows rows={6} /> : (
        <div className="flex flex-col gap-5">
          <TrustDisclaimer text={d.disclaimer} />
          <Card className="grid grid-cols-2 gap-4 p-5 sm:grid-cols-5">
            <Stat label={t('Excellent')} value={d.bands.excellent} tone="positive" />
            <Stat label={t('Good')} value={d.bands.good} tone="positive" />
            <Stat label={t('Fair')} value={d.bands.fair} tone="pending" />
            <Stat label={t('Needs attention')} value={d.bands.needs_attention} tone="danger" />
            <Stat label={t('Not enough history')} value={d.bands.not_enough_history} />
          </Card>
          <Card>
            <CardHeader title={t('Customers')} description={t('Most overdue first. Use this alongside your own judgement — it does not approve credit.')} />
            <div className="overflow-x-auto">
              <table className="w-full min-w-[560px] text-left text-sm">
                <thead className="text-xs text-muted">
                  <tr><th className="px-5 py-2">{t('Customer')}</th><th>{t('Profile')}</th><th className="text-right">{t('On time')}</th><th className="text-right">{t('Outstanding')}</th><th className="px-5 text-right">{t('Overdue')}</th></tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {d.customers.map((c) => (
                    <tr key={c.customerId}>
                      <td className="px-5 py-2.5"><Link className="font-medium hover:underline" href={`/customers/${c.customerId}`}>{c.customerName}</Link></td>
                      <td>{c.score === null ? <span className="text-muted">{t('Not enough history')}</span> : `${c.score} · ${tx(BAND_LABEL[c.band ?? ''] ?? '')}`}</td>
                      <td className="num text-right">{c.onTimePct === null ? '—' : `${c.onTimePct}%`}</td>
                      <td className="num text-right">{inr(c.outstandingPaise)}</td>
                      <td className="num px-5 text-right">{inr(c.overduePaise)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>
        </div>
      )}
    </div>
  );
}
