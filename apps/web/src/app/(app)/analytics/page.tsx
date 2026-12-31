'use client';

import * as React from 'react';
import Link from 'next/link';
import { Suspense } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Info } from 'lucide-react';
import type { BusinessAnalyticsDto } from '@flowledger/contracts';
import { api, errorMessage } from '@/lib/api';
import { serverText } from '@/lib/server-text';
import { useOrg } from '@/lib/session';
import { addDays, date, inr, monthStartOf } from '@/lib/utils';
import { useListParams } from '@/lib/use-list-params';
import { Input } from '@/components/ui/input';
import { Card, CardHeader, ErrorPanel, NoAccess, PageHeader, Segmented, Skeleton, SkeletonRows, Stat } from '@/components/ui/misc';
import { l, t, tx } from '@/lib/i18n/translate';

const MONTHS = [l('Jan'), l('Feb'), l('Mar'), l('Apr'), l('May'), l('Jun'), l('Jul'), l('Aug'), l('Sep'), l('Oct'), l('Nov'), l('Dec')];
const monthLabel = (m: string) => `${tx(MONTHS[Number(m.slice(5, 7)) - 1])} ${m.slice(2, 4)}`;
const pctLabel = (v: number | null) => (v === null ? '—' : `${v}%`);

/**
 * Accessible bar chart: SVG bars plus a visually hidden table with the same numbers.
 * Negative values (more returns than sales on a day) are drawn below the baseline.
 */
function BarChart({ data, label, formatLabel }: { data: { key: string; value: number }[]; label: string; formatLabel: (k: string) => string }) {
  const W = 640;
  const H = 180;
  const pad = 18;
  const max = Math.max(0, ...data.map((d) => d.value));
  const min = Math.min(0, ...data.map((d) => d.value));
  const span = max - min || 1;
  const baseY = pad + ((max - 0) / span) * (H - pad * 2);
  const bw = (W - pad * 2) / Math.max(1, data.length);
  const labelEvery = Math.ceil(data.length / 8);
  const [hover, setHover] = React.useState<number | null>(null);
  return (
    <figure>
      <svg viewBox={`0 0 ${W} ${H + 22}`} className="h-auto w-full" role="img" aria-label={label}>
        <line x1={pad} x2={W - pad} y1={baseY} y2={baseY} className="stroke-line" />
        {data.map((d, i) => {
          const h = (Math.abs(d.value) / span) * (H - pad * 2);
          const y = d.value >= 0 ? baseY - h : baseY;
          return (
            <g key={d.key} onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)}>
              <rect x={pad + i * bw} y={pad} width={bw} height={H - pad * 2} fill="transparent" />
              <rect
                x={pad + i * bw + bw * 0.15}
                y={y}
                width={Math.max(1, bw * 0.7)}
                height={Math.max(d.value ? 1 : 0, h)}
                rx={2}
                className={d.value < 0 ? 'fill-pending' : hover === i ? 'fill-navy-700' : 'fill-navy-600'}
              />
              {i % labelEvery === 0 ? (
                <text x={pad + i * bw + bw / 2} y={H + 14} textAnchor="middle" className="fill-subtle text-[11px]">
                  {formatLabel(d.key)}
                </text>
              ) : null}
            </g>
          );
        })}
        {hover !== null && data[hover] ? (
          <text x={W - pad} y={12} textAnchor="end" className="fill-ink text-[12px] font-medium">
            {formatLabel(data[hover]!.key)}: {inr(data[hover]!.value)}
          </text>
        ) : null}
      </svg>
      <table className="sr-only">
        <caption>{label}</caption>
        <tbody>
          {data.map((d) => (
            <tr key={d.key}>
              <th scope="row">{formatLabel(d.key)}</th>
              <td>{inr(d.value)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </figure>
  );
}

const PRESETS = [
  { value: 'month', label: l('This month') },
  { value: '30', label: l('Last 30 days') },
  { value: '90', label: l('Last 90 days') },
  { value: 'custom', label: l('Custom') },
] as const;

function AnalyticsView() {
  const { path, today } = useOrg();
  const [p, setP] = useListParams({ preset: 'month', from: '', to: '' });
  const range =
    p.preset === 'custom'
      ? { from: p.from || monthStartOf(today), to: p.to || today }
      : p.preset === 'month'
        ? { from: monthStartOf(today), to: today }
        : { from: addDays(today, -(Number(p.preset) - 1)), to: today };
  const q = useQuery({
    queryKey: ['reports', 'analytics', range.from, range.to],
    queryFn: () => api<BusinessAnalyticsDto>(path('analytics'), { query: range }),
    placeholderData: (prev) => prev,
  });
  const a = q.data;
  return (
    <div>
      <PageHeader title={t('Analytics')} description={t('How the business is doing, from your own records. Every figure is calculated, not guessed.')} />
      <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-center">
        <Segmented label={t('Period')} value={p.preset as (typeof PRESETS)[number]['value']} onChange={(v) => setP({ preset: v })} options={[...PRESETS]} />
        {p.preset === 'custom' ? (
          <div className="flex items-center gap-2">
            <Input aria-label={t('From')} type="date" className="h-10 w-auto" value={range.from} max={range.to} onChange={(e) => e.target.value && setP({ from: e.target.value })} />
            <span className="text-sm text-muted">to</span>
            <Input aria-label={t('To')} type="date" className="h-10 w-auto" value={range.to} min={range.from} max={today} onChange={(e) => e.target.value && setP({ to: e.target.value })} />
          </div>
        ) : null}
      </div>
      {q.error ? <ErrorPanel message={errorMessage(q.error)} onRetry={() => q.refetch()} /> : null}

      <Card className="overflow-hidden">
        <div className="grid grid-cols-2 gap-px bg-line lg:grid-cols-4">
          {(
            [
              [t('Net sales'), a ? inr(a.sales.netPaise) : null, a ? `${a.sales.invoices === 1 ? t('1 invoice') : t('{n} invoices', { n: a.sales.invoices })} · ${t('incl. GST')}` : '', 'default'],
              [t('Average invoice'), a ? inr(a.sales.averageInvoicePaise) : null, a ? t('{cash} paid now · {credit} on credit', { cash: inr(a.sales.cashPaise), credit: inr(a.sales.creditPaise) }) : '', 'default'],
              [t('Customers owe you'), a ? inr(a.receivables.outstandingPaise) : null, a ? t('{amount} overdue', { amount: inr(a.receivables.overduePaise) }) : '', a && a.receivables.overduePaise > 0 ? 'danger' : 'default'],
              [t('Collection rate'), a ? pctLabel(a.collectionRatePct) : null, t('collected ÷ what was due'), 'default'],
              [t('Days to get paid (DSO)'), a ? (a.dsoDays === null ? '—' : t('{n} days', { n: a.dsoDays })) : null, a?.dsoDays === null ? t('no credit sales in period') : t('average, credit sales'), 'default'],
              [t('Supplier dues'), a ? inr(a.supplierObligations.outstandingPaise) : null, a ? t('{amount} due in 30 days', { amount: inr(a.supplierObligations.dueNext30DaysPaise) }) : '', 'pending'],
              [t('Expenses'), a ? inr(a.expensesPaise) : null, t('in this period'), 'default'],
              [t('Top 5 customers hold'), a ? pctLabel(a.concentration.top5SharePct) : null, t('of what you are owed'), 'default'],
            ] as const
          ).map(([label, value, sub, tone]) => (
            <div key={label} className="bg-surface p-4 sm:p-5">
              {value !== null ? <Stat label={label} value={value} sub={sub} tone={tone} /> : <Skeleton className="h-14" />}
            </div>
          ))}
        </div>
      </Card>

      <div className="mt-4 grid gap-4 lg:grid-cols-[1fr_22rem]">
        <div className="flex flex-col gap-4">
          <Card>
            <CardHeader title={t('Daily net sales')} description={`${date(range.from)} – ${date(range.to)}. ${t('Returns are subtracted on the day they happen.')}`} />
            <div className="px-5 pb-5">
              {a ? <BarChart data={a.dailySales.map((d) => ({ key: d.date, value: d.netPaise }))} label={t('Daily net sales')} formatLabel={(k) => date(k).slice(0, 6)} /> : <SkeletonRows rows={2} />}
            </div>
          </Card>
          <Card>
            <CardHeader title={t('Last 12 months')} />
            <div className="px-5 pb-5">
              {a ? <BarChart data={a.monthlySales.map((m) => ({ key: m.month, value: m.netPaise }))} label={t('Monthly net sales, last 12 months')} formatLabel={monthLabel} /> : <SkeletonRows rows={2} />}
            </div>
          </Card>
        </div>

        <div className="flex flex-col gap-4">
          <Card>
            <CardHeader title={t('Gross profit')} description={t('Sales without GST, minus the cost of goods sold.')} />
            <div className="px-5 pb-5">
              {!a ? (
                <Skeleton className="h-16" />
              ) : a.grossProfit.available ? (
                <dl className="flex flex-col gap-1 text-sm">
                  <div className="flex justify-between"><dt className="text-muted">{t('Sales without GST')}</dt><dd className="num">{inr(a.grossProfit.netSalesExTaxPaise)}</dd></div>
                  <div className="flex justify-between"><dt className="text-muted">{t('Cost of goods sold')}</dt><dd className="num">−{inr(a.grossProfit.costPaise ?? 0)}</dd></div>
                  <div className="my-1 h-px bg-line" />
                  <div className="flex justify-between text-base font-semibold">
                    <dt>{t('Gross profit')}</dt>
                    <dd className={a.grossProfit.grossProfitPaise! < 0 ? 'num text-danger' : 'num text-positive'}>{inr(a.grossProfit.grossProfitPaise!)}</dd>
                  </div>
                  <p className="text-xs text-muted">{t('Margin {pct}. Rent, salaries and other expenses are not deducted.', { pct: pctLabel(a.grossProfit.marginPct) })}</p>
                </dl>
              ) : (
                <div className="rounded-lg bg-canvas p-3 text-sm">
                  <p className="font-medium">{t('Not available for this period')}</p>
                  <p className="mt-1 text-muted">{serverText(a.grossProfit.reason ?? '')}</p>
                  <Link href="/products" className="mt-2 inline-block text-sm font-medium text-navy-700 hover:underline">
                    {t('Add cost prices to products')}
                  </Link>
                </div>
              )}
            </div>
          </Card>
          <Card>
            <CardHeader title={t('Who owes the most')} description={t('Share of everything customers owe you.')} />
            {a ? (
              a.concentration.top.length ? (
                <ul className="divide-y divide-line border-t border-line">
                  {a.concentration.top.map((c) => (
                    <li key={c.customerId} className="px-5 py-2.5 text-sm">
                      <div className="flex justify-between gap-3">
                        <Link href={`/customers/${c.customerId}`} className="truncate font-medium hover:underline">{c.customerName}</Link>
                        <span className="num shrink-0">{inr(c.balancePaise)}</span>
                      </div>
                      <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-navy-50" aria-hidden>
                        <div className="h-full rounded-full bg-navy-600" style={{ width: `${Math.max(2, c.sharePct)}%` }} />
                      </div>
                      <p className="mt-0.5 text-xs text-muted">{t('{pct}% of the total', { pct: c.sharePct })}</p>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="px-5 pb-5 text-sm text-muted">{t('No customer owes you money.')}</p>
              )
            ) : (
              <SkeletonRows rows={3} />
            )}
          </Card>
          {a?.notes.length ? (
            <Card>
              <ul className="flex flex-col gap-2 p-4 text-xs text-muted">
                {a.notes.map((n) => (
                  <li key={n} className="flex gap-2">
                    <Info className="mt-0.5 size-3.5 shrink-0" aria-hidden /> {serverText(n)}
                  </li>
                ))}
              </ul>
            </Card>
          ) : null}
        </div>
      </div>
    </div>
  );
}

export default function AnalyticsPage() {
  const { can } = useOrg();
  if (!can('reports.read')) return <NoAccess />;
  return (
    <Suspense>
      <AnalyticsView />
    </Suspense>
  );
}
