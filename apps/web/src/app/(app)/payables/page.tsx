'use client';

import * as React from 'react';
import Link from 'next/link';
import { Suspense } from 'react';
import { useQuery } from '@tanstack/react-query';
import { FileText, Search, Wallet } from 'lucide-react';
import type { BillDto, Paginated, PayablesSummary, SupplierPaymentDto } from '@flowledger/contracts';
import { api, errorMessage } from '@/lib/api';
import { useOrg } from '@/lib/session';
import { cn, date, inr } from '@/lib/utils';
import { useListParams } from '@/lib/use-list-params';
import { BillDetailDialog, BillStatusBadge, SupplierPaymentRow } from '@/components/bill-detail';
import { useDebounced } from '@/components/customer-picker';
import { useQuickActions } from '@/components/quick-actions';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Card, CardHeader, EmptyState, ErrorPanel, PageHeader, Pagination, Segmented, Skeleton, SkeletonRows, Stat, NoAccess } from '@/components/ui/misc';
import { l, t, tx } from '@/lib/i18n/translate';

const AGING_LABELS: Record<keyof PayablesSummary['aging'], string> = {
  current: l('Not yet due'),
  d1_30: '1–30 days overdue',
  d31_60: '31–60 days overdue',
  d61_90: '61–90 days overdue',
  d90_plus: l('Over 90 days overdue'),
};

function PayablesView() {
  const { path, can } = useOrg();
  const { openBill, openSupplierPayment } = useQuickActions();
  const [p, setP] = useListParams({ tab: 'bills', status: '', search: '', bill: '' });
  const summary = useQuery({ queryKey: ['payables', 'summary'], queryFn: () => api<PayablesSummary>(path('payables/summary')) });

  return (
    <div>
      <PageHeader
        title={t('Payables')}
        description={t('What you owe suppliers, and when it is due.')}
        actions={
          can('payables.create') ? (
            <>
              <Button variant="secondary" onClick={() => openSupplierPayment()}><Wallet /> {t('Pay supplier')}</Button>
              <Button onClick={() => openBill()}><FileText /> {t('Record bill')}</Button>
            </>
          ) : undefined
        }
      />

      {summary.error ? <ErrorPanel message={errorMessage(summary.error)} onRetry={() => summary.refetch()} /> : null}
      <Card className="overflow-hidden">
        <div className="grid grid-cols-2 gap-px bg-line md:grid-cols-4">
          <div className="col-span-2 bg-surface p-5 md:col-span-1">
            {summary.data ? (
              <Stat label={t('You owe suppliers')} value={inr(summary.data.totalPayablePaise)} sub={t('Suppliers: {n}', { n: summary.data.suppliersWithBalance })} />
            ) : <Skeleton className="h-14" />}
          </div>
          <div className="bg-surface p-4 sm:p-5">
            {summary.data ? <Stat label={t('Overdue')} tone={summary.data.overduePaise > 0 ? 'danger' : 'default'} value={inr(summary.data.overduePaise)} sub={t('past the due date')} /> : <Skeleton className="h-14" />}
          </div>
          <div className="bg-surface p-4 sm:p-5">
            {summary.data ? <Stat label={t('Due in next 7 days')} tone={summary.data.dueNext7DaysPaise > 0 ? 'pending' : 'default'} value={inr(summary.data.dueNext7DaysPaise)} /> : <Skeleton className="h-14" />}
          </div>
          <div className="col-span-2 bg-surface p-5 md:col-span-1">
            <p className="text-[13px] font-medium text-muted">{t('Next bills due')}</p>
            {summary.data ? (
              summary.data.upcoming.length ? (
                <ul className="mt-1 space-y-1 text-sm">
                  {summary.data.upcoming.slice(0, 3).map((u) => (
                    <li key={u.purchaseId}>
                      <button onClick={() => setP({ bill: u.purchaseId })} className="flex w-full justify-between gap-2 text-left hover:underline">
                        <span className="truncate">{u.supplierName}</span>
                        <span className={cn('num shrink-0', u.dueDate < summary.data.today ? 'text-danger' : 'text-muted')}>{date(u.dueDate).slice(0, 6)}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              ) : <p className="mt-1 text-sm text-muted">{t('Nothing due.')}</p>
            ) : <Skeleton className="mt-2 h-10" />}
          </div>
        </div>
      </Card>

      {summary.data && Object.values(summary.data.aging).some((v) => v > 0) ? (
        <Card className="mt-4">
          <CardHeader title={t('Payables by age')} description={t('Unpaid bills grouped by how far past the due date they are.')} />
          <div className="px-5 pb-5"><AgingBars aging={summary.data.aging} /></div>
        </Card>
      ) : null}

      <div className="mt-6 mb-3">
        <Segmented
          label={t('Show')}
          value={p.tab as 'bills' | 'payments'}
          onChange={(v) => setP({ tab: v })}
          options={[
            { value: 'bills', label: t('Bills') },
            { value: 'payments', label: t('Payments made') },
          ]}
        />
      </div>
      {p.tab === 'payments' ? <PaymentsList page={p.page} onPage={(page) => setP({ page })} /> : <BillsList p={p} setP={setP} />}
      <BillDetailDialog billId={p.bill || null} onClose={() => setP({ bill: '' })} />
    </div>
  );
}

function BillsList({
  p,
  setP,
}: {
  p: { status: string; search: string; page: number };
  setP: (patch: Partial<{ status: string; search: string; bill: string; page: number }>) => void;
}) {
  const { path, today, can } = useOrg();
  const { openBill } = useQuickActions();
  const [search, setSearch] = React.useState(p.search);
  const debounced = useDebounced(search, 300);
  React.useEffect(() => {
    if (debounced !== p.search) setP({ search: debounced });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [debounced]);
  const q = useQuery({
    queryKey: ['payables', 'bills', 'list', p.status, p.search, p.page],
    queryFn: () => api<Paginated<BillDto>>(path('payables/bills'), { query: { status: p.status, search: p.search, page: p.page, pageSize: 25 } }),
    placeholderData: (prev) => prev,
  });
  return (
    <Card>
      <div className="flex flex-col gap-3 border-b border-line p-4 lg:flex-row lg:items-center">
        <Segmented
          label={t('Bill status')}
          value={p.status as '' | 'open' | 'overdue' | 'paid' | 'reversed'}
          onChange={(v) => setP({ status: v })}
          options={[
            { value: '', label: t('All') },
            { value: 'open', label: t('Open') },
            { value: 'overdue', label: t('Overdue') },
            { value: 'paid', label: t('Paid') },
            { value: 'reversed', label: t('Reversed') },
          ]}
        />
        <div className="relative flex-1">
          <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-subtle" aria-hidden />
          <Input aria-label={t('Search bills')} placeholder={t('Supplier, bill no. or reference')} className="h-10 pl-9" value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
      </div>
      {q.error ? <ErrorPanel message={errorMessage(q.error)} onRetry={() => q.refetch()} /> : null}
      {q.isLoading ? <SkeletonRows /> : null}
      {q.data && !q.data.items.length ? (
        <EmptyState
          icon={<FileText className="size-5" />}
          title={p.status || p.search ? t('No bills match') : t('No supplier bills yet')}
          description={p.status || p.search ? t('Try another filter.') : t('Record purchases on credit to keep track of what you owe and when.')}
          action={can('payables.create') && !p.status && !p.search ? <Button onClick={() => openBill()}>{t('Record bill')}</Button> : undefined}
        />
      ) : null}
      {q.data?.items.length ? (
        <>
          <ul className="divide-y divide-line">
            {q.data.items.map((b) => (
              <li key={b.id}>
                <button onClick={() => setP({ bill: b.id })} className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left hover:bg-navy-50/40 sm:px-5">
                  <span className="min-w-0">
                    <span className={cn('block truncate font-medium', b.status === 'reversed' && 'text-muted line-through')}>{b.supplierName}</span>
                    <span className="block truncate text-xs text-muted">
                      {b.billNumber ? `${t('Bill {n}', { n: b.billNumber })} · ` : ''}{b.reference} · {date(b.billDate)}{b.dueDate ? ` · ${t('due {date}', { date: date(b.dueDate) })}` : ''}
                    </span>
                  </span>
                  <span className="flex shrink-0 flex-col items-end gap-1">
                    <span className="num font-semibold">{inr(b.kind === 'bill' && b.status === 'posted' && b.openPaise !== b.amountPaise ? b.openPaise : b.amountPaise)}</span>
                    {b.kind === 'bill' && b.status === 'posted' && b.openPaise > 0 && b.openPaise !== b.amountPaise ? (
                      <span className="num text-xs text-muted">{t('open of {amount}', { amount: inr(b.amountPaise) })}</span>
                    ) : null}
                    <BillStatusBadge bill={b} today={today} />
                  </span>
                </button>
              </li>
            ))}
          </ul>
          <Pagination page={q.data.page} pageSize={q.data.pageSize} total={q.data.total} onPage={(page) => setP({ page })} />
        </>
      ) : null}
    </Card>
  );
}

function PaymentsList({ page, onPage }: { page: number; onPage: (p: number) => void }) {
  const { path, can } = useOrg();
  const { openSupplierPayment } = useQuickActions();
  const q = useQuery({
    queryKey: ['payables', 'payments', 'list', page],
    queryFn: () => api<Paginated<SupplierPaymentDto>>(path('payables/payments'), { query: { page, pageSize: 25 } }),
    placeholderData: (prev) => prev,
  });
  return (
    <Card>
      {q.error ? <ErrorPanel message={errorMessage(q.error)} onRetry={() => q.refetch()} /> : null}
      {q.isLoading ? <SkeletonRows /> : null}
      {q.data && !q.data.items.length ? (
        <EmptyState icon={<Wallet className="size-5" />} title={t('No supplier payments yet')}
          action={can('payables.create') ? <Button onClick={() => openSupplierPayment()}>{t('Pay supplier')}</Button> : undefined} />
      ) : null}
      {q.data?.items.length ? (
        <>
          <ul className="divide-y divide-line">
            {q.data.items.map((pay) => <SupplierPaymentRow key={pay.id} p={pay} showSupplier />)}
          </ul>
          <Pagination page={q.data.page} pageSize={q.data.pageSize} total={q.data.total} onPage={onPage} />
        </>
      ) : null}
      {q.data?.items.length ? (
        <p className="border-t border-line px-5 py-3 text-xs text-muted">
          {t('Open a supplier to see their full statement.')} <Link href="/suppliers" className="font-medium text-navy-700 hover:underline">{t('Suppliers')}</Link>
        </p>
      ) : null}
    </Card>
  );
}

function AgingBars({ aging }: { aging: PayablesSummary['aging'] }) {
  const entries = Object.entries(aging) as [keyof PayablesSummary['aging'], number][];
  const total = entries.reduce((s, [, v]) => s + v, 0);
  const max = Math.max(...entries.map(([, v]) => v));
  return (
    <dl className="flex flex-col gap-3">
      {entries.map(([k, v]) => {
        const pct = max ? Math.round((v / max) * 100) : 0;
        const share = total ? Math.round((v / total) * 100) : 0;
        return (
          <div key={k} className="grid grid-cols-[8.5rem_1fr_auto] items-center gap-3 text-sm sm:grid-cols-[10rem_1fr_auto]">
            <dt className="text-muted">{tx(AGING_LABELS[k])}</dt>
            <div className="h-2.5 overflow-hidden rounded-full bg-navy-50" aria-hidden>
              <div
                className={cn('h-full rounded-full', k === 'current' ? 'bg-navy-600' : k === 'd1_30' ? 'bg-amber-500' : 'bg-danger')}
                style={{ width: `${Math.max(pct, v > 0 ? 2 : 0)}%` }}
              />
            </div>
            <dd className="num w-28 text-right font-medium">
              {inr(v)} <span className="text-xs font-normal text-subtle">{share}%</span>
            </dd>
          </div>
        );
      })}
    </dl>
  );
}

export default function PayablesPage() {
  const { can } = useOrg();
  if (!can('payables.read')) return <NoAccess />;
  return <Suspense><PayablesView /></Suspense>;
}
