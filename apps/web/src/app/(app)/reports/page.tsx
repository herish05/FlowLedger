'use client';

import * as React from 'react';
import Link from 'next/link';
import { Suspense } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Download, Phone } from 'lucide-react';
import { toast } from 'sonner';
import type { CollectionsReportDto, GstSummaryDto, GstSummaryRow, ReceivablesAgingDto, SalesReportDto } from '@flowledger/contracts';
import { api, errorMessage } from '@/lib/api';
import { downloadFile } from '@/lib/download';
import { useOrg } from '@/lib/session';
import { cn, date, gstRateLabel, inr, METHOD_LABELS, monthStartOf, SALE_MODE_LABELS } from '@/lib/utils';
import { useListParams } from '@/lib/use-list-params';
import { Button } from '@/components/ui/button';
import { Input, Select } from '@/components/ui/input';
import { Card, EmptyState, ErrorPanel, NoAccess, PageHeader, SkeletonRows, Stat } from '@/components/ui/misc';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { l, t, tx } from '@/lib/i18n/translate';

const money = (p: number) => inr(p, { compactWhole: false });

/** Card header whose controls drop below the text on narrow screens. */
function ReportHeader({ title, description, action }: { title: React.ReactNode; description?: React.ReactNode; action?: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-3 px-5 pt-4 pb-3 sm:flex-row sm:items-start sm:justify-between">
      <div className="min-w-0">
        <h2 className="text-[15px] font-semibold text-ink">{title}</h2>
        {description ? <p className="mt-0.5 text-sm text-muted">{description}</p> : null}
      </div>
      {action ? <div className="shrink-0">{action}</div> : null}
    </div>
  );
}

function DateRange({ from, to, onChange, disabled }: { from: string; to: string; onChange: (r: { from: string; to: string }) => void; disabled?: boolean }) {
  return (
    <div className={cn('flex flex-wrap items-center gap-2', disabled && 'opacity-50')}>
      <Input aria-label={t('From')} type="date" className="h-10 w-auto" value={from} max={to} disabled={disabled} onChange={(e) => e.target.value && onChange({ from: e.target.value, to })} />
      <span className="text-sm text-muted">to</span>
      <Input aria-label={t('To')} type="date" className="h-10 w-auto" value={to} min={from} disabled={disabled} onChange={(e) => e.target.value && onChange({ from, to: e.target.value })} />
    </div>
  );
}

function CsvButton({ path, name, query }: { path: string; name: string; query: Record<string, string | undefined> }) {
  const [busy, setBusy] = React.useState(false);
  return (
    <Button
      variant="secondary"
      size="sm"
      loading={busy}
      onClick={async () => {
        setBusy(true);
        try {
          await downloadFile(path, name, { ...query, format: 'csv' });
        } catch (e) {
          toast.error(errorMessage(e));
        } finally {
          setBusy(false);
        }
      }}
    >
      <Download /> CSV
    </Button>
  );
}

function ReportsView() {
  const { today } = useOrg();
  const [p, setP] = useListParams({ tab: 'sales', from: '', to: '', groupBy: 'day' });
  const from = p.from || monthStartOf(today);
  const to = p.to || today;
  return (
    <div>
      <PageHeader title={t('Reports')} description={t('Sales, GST, receivables and collections. Download any report as CSV for your accountant.')} />
      <Tabs value={p.tab} onValueChange={(v) => setP({ tab: v })}>
        <TabsList className="mb-4">
          <TabsTrigger value="sales">{t('Sales')}</TabsTrigger>
          <TabsTrigger value="gst">{t('GST summary')}</TabsTrigger>
          <TabsTrigger value="aging">{t('Receivables aging')}</TabsTrigger>
          <TabsTrigger value="collections">{t('Collections')}</TabsTrigger>
        </TabsList>
      </Tabs>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <DateRange from={from} to={to} disabled={p.tab === 'aging'} onChange={(r) => setP({ from: r.from, to: r.to })} />
        {p.tab === 'aging' ? <p className="text-sm text-muted">{t('Aging is always as of today.')}</p> : null}
      </div>
      {p.tab === 'sales' ? <SalesReport from={from} to={to} groupBy={p.groupBy} setGroupBy={(g) => setP({ groupBy: g })} /> : null}
      {p.tab === 'gst' ? <GstReport from={from} to={to} /> : null}
      {p.tab === 'aging' ? <AgingReport /> : null}
      {p.tab === 'collections' ? <CollectionsReport from={from} to={to} /> : null}
    </div>
  );
}

const GROUPS: { value: string; label: string }[] = [
  { value: 'day', label: l('Day') },
  { value: 'month', label: l('Month') },
  { value: 'product', label: l('Product') },
  { value: 'customer', label: l('Customer') },
  { value: 'payment_mode', label: l('Payment mode') },
];

function SalesReport({ from, to, groupBy, setGroupBy }: { from: string; to: string; groupBy: string; setGroupBy: (g: string) => void }) {
  const { path } = useOrg();
  const q = useQuery({
    queryKey: ['reports', 'sales', from, to, groupBy],
    queryFn: () => api<SalesReportDto>(path('reports/sales'), { query: { from, to, groupBy } }),
    placeholderData: (prev) => prev,
  });
  const label = (key: string, l: string) => (groupBy === 'payment_mode' ? tx(SALE_MODE_LABELS[key] ?? l) : groupBy === 'day' ? date(l) : l);
  return (
    <Card>
      <ReportHeader
        title={t('Sales')}
        description={t('Net sales = invoices − returns (credit notes), including GST.')}
        action={
          <div className="flex items-center gap-2">
            <Select aria-label={t('Group by')} className="h-9 w-36" value={groupBy} onChange={(e) => setGroupBy(e.target.value)}>
              {GROUPS.map((g) => (
                <option key={g.value} value={g.value}>
                  {t('By {group}', { group: tx(g.label).toLowerCase() })}
                </option>
              ))}
            </Select>
            <CsvButton path={path('reports/sales')} name="sales.csv" query={{ from, to, groupBy }} />
          </div>
        }
      />
      {q.error ? <ErrorPanel message={errorMessage(q.error)} onRetry={() => q.refetch()} /> : null}
      {q.isLoading ? <SkeletonRows /> : null}
      {q.data && !q.data.rows.length ? <EmptyState title={t('No sales in this period')} /> : null}
      {q.data?.rows.length ? (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[40rem] text-sm whitespace-nowrap">
            <thead className="border-y border-line bg-canvas text-left text-xs text-muted">
              <tr>
                <th className="px-5 py-2 font-medium">{tx(GROUPS.find((g) => g.value === groupBy)?.label)}</th>
                <th className="px-3 py-2 text-right font-medium">{t('Invoices')}</th>
                <th className="px-3 py-2 text-right font-medium">{t('Gross')}</th>
                <th className="px-3 py-2 text-right font-medium">{t('Returns')}</th>
                <th className="px-3 py-2 text-right font-medium">{t('Net')}</th>
                <th className="px-3 py-2 text-right font-medium">GST</th>
                <th className="px-3 py-2 text-right font-medium">{t('Paid now')}</th>
                <th className="px-5 py-2 text-right font-medium">{t('On credit')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {q.data.rows.map((r) => (
                <tr key={r.key}>
                  <td className="px-5 py-2 font-medium">{label(r.key, r.label)}</td>
                  <td className="num px-3 py-2 text-right">{r.invoices}</td>
                  <td className="num px-3 py-2 text-right">{money(r.grossPaise)}</td>
                  <td className="num px-3 py-2 text-right text-pending">{r.returnsPaise ? `−${money(r.returnsPaise)}` : '—'}</td>
                  <td className="num px-3 py-2 text-right font-semibold">{money(r.netPaise)}</td>
                  <td className="num px-3 py-2 text-right">{money(r.taxPaise)}</td>
                  <td className="num px-3 py-2 text-right">{money(r.cashPaise)}</td>
                  <td className="num px-5 py-2 text-right">{money(r.creditPaise)}</td>
                </tr>
              ))}
            </tbody>
            <tfoot className="border-t-2 border-line font-semibold">
              <tr>
                <td className="px-5 py-2">{t('Total')}</td>
                <td className="num px-3 py-2 text-right">{q.data.totals.invoices}</td>
                <td className="num px-3 py-2 text-right">{money(q.data.totals.grossPaise)}</td>
                <td className="num px-3 py-2 text-right text-pending">{q.data.totals.returnsPaise ? `−${money(q.data.totals.returnsPaise)}` : '—'}</td>
                <td className="num px-3 py-2 text-right">{money(q.data.totals.netPaise)}</td>
                <td className="num px-3 py-2 text-right">{money(q.data.totals.taxPaise)}</td>
                <td className="num px-3 py-2 text-right">{money(q.data.totals.cashPaise)}</td>
                <td className="num px-5 py-2 text-right">{money(q.data.totals.creditPaise)}</td>
              </tr>
            </tfoot>
          </table>
        </div>
      ) : null}
    </Card>
  );
}

function GstTable({ title, rows }: { title: string; rows: GstSummaryRow[] }) {
  return (
    <div>
      <p className="px-5 pb-2 text-sm font-medium">{title}</p>
      {rows.length ? (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[32rem] text-sm whitespace-nowrap">
            <thead className="border-y border-line bg-canvas text-left text-xs text-muted">
              <tr>
                <th className="px-5 py-2 font-medium">{t('Rate')}</th>
                <th className="px-3 py-2 text-right font-medium">{t('Taxable')}</th>
                <th className="px-3 py-2 text-right font-medium">CGST</th>
                <th className="px-3 py-2 text-right font-medium">SGST</th>
                <th className="px-5 py-2 text-right font-medium">IGST</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {rows.map((r) => (
                <tr key={r.gstRateBp}>
                  <td className="px-5 py-2">{gstRateLabel(r.gstRateBp)}</td>
                  <td className="num px-3 py-2 text-right">{money(r.taxablePaise)}</td>
                  <td className="num px-3 py-2 text-right">{money(r.cgstPaise)}</td>
                  <td className="num px-3 py-2 text-right">{money(r.sgstPaise)}</td>
                  <td className="num px-5 py-2 text-right">{money(r.igstPaise)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="px-5 pb-2 text-sm text-muted">{t('None in this period.')}</p>
      )}
    </div>
  );
}

function GstReport({ from, to }: { from: string; to: string }) {
  const { path } = useOrg();
  const q = useQuery({
    queryKey: ['reports', 'gst', from, to],
    queryFn: () => api<GstSummaryDto>(path('reports/gst'), { query: { from, to } }),
    placeholderData: (prev) => prev,
  });
  return (
    <Card>
      <ReportHeader
        title={t('GST summary')}
        description={t('Output GST by rate, net of credit notes. A summary to review with your accountant — not a filed GST return.')}
        action={<CsvButton path={path('reports/gst')} name="gst-summary.csv" query={{ from, to }} />}
      />
      {q.error ? <ErrorPanel message={errorMessage(q.error)} onRetry={() => q.refetch()} /> : null}
      {q.isLoading ? <SkeletonRows /> : null}
      {q.data ? (
        <div className="flex flex-col gap-5 pb-5">
          <div className="grid grid-cols-2 gap-4 px-5 sm:grid-cols-4">
            <Stat label={t('Net taxable value')} value={money(q.data.totals.taxablePaise)} />
            <Stat label={t('Net GST')} value={money(q.data.totals.taxPaise)} />
            <Stat label={t('B2B invoices')} value={q.data.b2bInvoices} sub="buyer has a GSTIN" />
            <Stat label={t('B2C invoices')} value={q.data.b2cInvoices} />
          </div>
          <GstTable title={t('Net (sales − credit notes)')} rows={q.data.net} />
          <GstTable title={t('Sales')} rows={q.data.sales} />
          <GstTable title={t('Credit notes')} rows={q.data.creditNotes} />
        </div>
      ) : null}
    </Card>
  );
}

function AgingReport() {
  const { path } = useOrg();
  const q = useQuery({ queryKey: ['reports', 'aging'], queryFn: () => api<ReceivablesAgingDto>(path('reports/receivables-aging')) });
  const tot = q.data?.totals;
  return (
    <div className="flex flex-col gap-4">
      {q.error ? <ErrorPanel message={errorMessage(q.error)} onRetry={() => q.refetch()} /> : null}
      {tot ? (
        <Card className="overflow-hidden">
          <div className="grid grid-cols-2 gap-px bg-line sm:grid-cols-3 lg:grid-cols-6">
            {(
              [
                [l('Total owed'), tot.totalPaise, 'default'],
                [l('Not yet due'), tot.currentPaise, 'default'],
                [l('1–30 days late'), tot.d1to30Paise, 'pending'],
                [l('31–60 days late'), tot.d31to60Paise, 'danger'],
                [l('61–90 days late'), tot.d61to90Paise, 'danger'],
                [l('Over 90 days'), tot.over90Paise, 'danger'],
              ] as const
            ).map(([l, v, tone]) => (
              <div key={l} className="bg-surface p-4">
                <Stat label={tx(l)} value={inr(v)} tone={v > 0 ? tone : 'default'} />
              </div>
            ))}
          </div>
          <p className="border-t border-line px-5 py-2 text-xs text-muted">
            {tot.customersWithBalance === 1 ? t('1 customer owes money') : t('{n} customers owe money', { n: tot.customersWithBalance })}
            {tot.advancesPaise ? ` · ${t('you hold {amount} in customer advances', { amount: inr(tot.advancesPaise) })}` : ''} · {t('as of {date}', { date: date(q.data!.asOf) })}
          </p>
        </Card>
      ) : null}
      <Card>
        <ReportHeader
          title={t('Who to collect from first')}
          description={t('Ranked by how late and how much, missed promises and time since the last payment. Open disputes lower the priority.')}
          action={<CsvButton path={path('reports/receivables-aging')} name="receivables-aging.csv" query={{}} />}
        />
        {q.isLoading ? <SkeletonRows /> : null}
        {q.data && !q.data.customers.length ? <EmptyState title={t('Nobody owes you money')} description={t('All customer balances are settled.')} /> : null}
        {q.data?.customers.length ? (
          <ul className="divide-y divide-line border-t border-line">
            {q.data.customers.map((c) => (
              <li key={c.customerId} className="px-4 py-3 sm:px-5">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <Link href={`/customers/${c.customerId}`} className="font-medium hover:underline">
                      {c.customerName}
                    </Link>
                    <p className="text-xs text-muted">
                      {c.oldestDueDate ? t('Oldest due {date}', { date: date(c.oldestDueDate) }) : t('Nothing overdue')} · {c.lastPaymentDate ? t('last paid {date}', { date: date(c.lastPaymentDate) }) : t('never paid')}
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    <span className="text-right">
                      <span className="num block font-semibold">{inr(c.totalPaise)}</span>
                      <span
                        className={cn(
                          'num inline-block rounded-full px-2 text-xs font-medium',
                          c.priorityScore >= 60 ? 'bg-danger-soft text-danger' : c.priorityScore >= 30 ? 'bg-pending-soft text-pending' : 'bg-navy-50 text-muted',
                        )}
                        title={t('Collection priority (0–100)')}
                      >
                        {t('Priority {n}', { n: c.priorityScore })}
                      </span>
                    </span>
                    {c.phone ? (
                      <Button asChild variant="secondary" size="icon" aria-label={t('Call {name}', { name: c.customerName })}>
                        <a href={`tel:${c.phone}`}>
                          <Phone />
                        </a>
                      </Button>
                    ) : null}
                  </div>
                </div>
                {c.priorityReasons.length ? <p className="mt-1 text-xs text-muted">{c.priorityReasons.join(' · ')}</p> : null}
                <div className="num mt-2 grid grid-cols-5 gap-1 text-[11px] text-muted">
                  {(
                    [
                      [t('Not due'), c.currentPaise],
                      ['1–30', c.d1to30Paise],
                      ['31–60', c.d31to60Paise],
                      ['61–90', c.d61to90Paise],
                      ['90+', c.over90Paise],
                    ] as const
                  ).map(([l, v]) => (
                    <span key={l} className={cn('rounded bg-canvas px-1.5 py-1', v > 0 && l !== 'Not due' && 'text-danger')}>
                      <span className="block">{l}</span>
                      <span className="block font-medium">{v ? inr(v) : '—'}</span>
                    </span>
                  ))}
                </div>
              </li>
            ))}
          </ul>
        ) : null}
      </Card>
    </div>
  );
}

function CollectionsReport({ from, to }: { from: string; to: string }) {
  const { path } = useOrg();
  const q = useQuery({
    queryKey: ['reports', 'collections', from, to],
    queryFn: () => api<CollectionsReportDto>(path('reports/collections'), { query: { from, to } }),
    placeholderData: (prev) => prev,
  });
  const max = Math.max(1, ...(q.data?.byDay.map((d) => d.amountPaise) ?? [1]));
  return (
    <div className="flex flex-col gap-4">
      {q.error ? <ErrorPanel message={errorMessage(q.error)} onRetry={() => q.refetch()} /> : null}
      <Card>
        <ReportHeader
          title={q.data ? t('Collected {amount}', { amount: inr(q.data.totalPaise) }) : t('Collections')}
          description={t('Money received from customers. Returns (credit notes) are not counted as collections.')}
          action={<CsvButton path={path('reports/collections')} name="collections.csv" query={{ from, to }} />}
        />
        {q.isLoading ? <SkeletonRows /> : null}
        {q.data && !q.data.totalPaise ? <EmptyState title={t('No payments received in this period')} /> : null}
        {q.data?.byMethod.length ? (
          <div className="grid gap-5 px-5 pb-5 md:grid-cols-2">
            <div>
              <p className="mb-2 text-sm font-medium">{t('By method')}</p>
              <ul className="flex flex-col gap-2 text-sm">
                {q.data.byMethod.map((m) => (
                  <li key={m.method} className="flex justify-between gap-3">
                    <span>
                      {tx(METHOD_LABELS[m.method] ?? m.method)} <span className="text-xs text-muted">· {m.count}</span>
                    </span>
                    <span className="num font-medium">{inr(m.amountPaise)}</span>
                  </li>
                ))}
              </ul>
            </div>
            <div>
              <p className="mb-2 text-sm font-medium">{t('By day')}</p>
              <ul className="flex flex-col gap-1.5 text-sm">
                {q.data.byDay.map((d) => (
                  <li key={d.date} className="grid grid-cols-[5.5rem_1fr_auto] items-center gap-2">
                    <span className="text-muted">{date(d.date).slice(0, 6)}</span>
                    <span className="h-2 overflow-hidden rounded-full bg-navy-50" aria-hidden>
                      <span className="block h-full rounded-full bg-positive" style={{ width: `${Math.max(2, Math.round((d.amountPaise / max) * 100))}%` }} />
                    </span>
                    <span className="num w-24 text-right">{inr(d.amountPaise)}</span>
                  </li>
                ))}
              </ul>
            </div>
          </div>
        ) : null}
      </Card>
      {q.data?.recent.length ? (
        <Card>
          <ReportHeader title={t('Recent payments')} />
          <ul className="divide-y divide-line border-t border-line">
            {q.data.recent.map((r) => (
              <li key={r.id} className="flex items-center justify-between gap-3 px-4 py-2.5 text-sm sm:px-5">
                <span className="min-w-0">
                  <span className="block truncate font-medium">{r.customerName}</span>
                  <span className="block text-xs text-muted">
                    {r.reference} · {date(r.paymentDate)} · {tx(METHOD_LABELS[r.method] ?? r.method)}
                  </span>
                </span>
                <span className="num font-semibold text-positive">{inr(r.amountPaise)}</span>
              </li>
            ))}
          </ul>
        </Card>
      ) : null}
    </div>
  );
}

export default function ReportsPage() {
  const { can } = useOrg();
  if (!can('reports.read')) return <NoAccess />;
  return (
    <Suspense>
      <ReportsView />
    </Suspense>
  );
}
