'use client';

import * as React from 'react';
import Link from 'next/link';
import { Suspense } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Download, Wallet } from 'lucide-react';
import { toast } from 'sonner';
import { downloadFile } from '@/lib/download';
import { PAYMENT_METHODS, type Paginated, type PaymentDto } from '@flowledger/contracts';
import { api, errorMessage } from '@/lib/api';
import { useOrg } from '@/lib/session';
import { date, dateTime, inr, METHOD_LABELS } from '@/lib/utils';
import { useListParams } from '@/lib/use-list-params';
import { useQuickActions } from '@/components/quick-actions';
import { Badge } from '@/components/status';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Select } from '@/components/ui/input';
import { Card, EmptyState, ErrorPanel, PageHeader, Pagination, SkeletonRows } from '@/components/ui/misc';
import { Attachments } from '@/components/attachments';
import { t } from '@/lib/i18n/translate';

function PaymentsList() {
  const { path, can } = useOrg();
  const { openPayment } = useQuickActions();
  const [p, setP] = useListParams({ method: '' });
  const [selected, setSelected] = React.useState<PaymentDto | null>(null);
  const q = useQuery({
    queryKey: ['payments', 'list', p],
    queryFn: () => api<Paginated<PaymentDto>>(path('payments'), { query: { method: p.method, page: p.page, pageSize: 25 } }),
    placeholderData: (prev) => prev,
  });
  return (
    <div>
      <PageHeader
        title={t('Payments')}
        description={t('Money received from customers and how it was applied.')}
        actions={can('payments.create') ? <Button variant="positive" onClick={() => openPayment()}><Wallet /> {t('Record payment')}</Button> : undefined}
      />
      <Card>
        <div className="flex border-b border-line p-4">
          <label className="sr-only" htmlFor="method-filter">{t('Method')}</label>
          <Select id="method-filter" className="h-10 sm:w-56" value={p.method} onChange={(e) => setP({ method: e.target.value })}>
            <option value="">{t('All methods')}</option>
            {PAYMENT_METHODS.map((m) => <option key={m} value={m}>{METHOD_LABELS[m]}</option>)}
          </Select>
        </div>
        {q.error ? <ErrorPanel message={errorMessage(q.error)} onRetry={() => q.refetch()} /> : null}
        {q.isLoading ? <SkeletonRows /> : null}
        {q.data && !q.data.items.length ? (
          <EmptyState icon={<Wallet className="size-5" />} title={t('No payments recorded')} description={t('Payments you record show here with the entries they settled.')}
            action={can('payments.create') ? <Button onClick={() => openPayment()}>{t('Record payment')}</Button> : undefined} />
        ) : null}
        {q.data?.items.length ? (
          <>
            <ul className="divide-y divide-line">
              {q.data.items.map((pay) => (
                <li key={pay.id}>
                  <button onClick={() => setSelected(pay)} className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left hover:bg-navy-50/40 sm:px-5">
                    <span className="min-w-0">
                      <span className="block truncate font-medium">{pay.customerName}</span>
                      <span className="block text-xs text-muted">{METHOD_LABELS[pay.method]} · {pay.reference} · {date(pay.paymentDate)}</span>
                    </span>
                    <span className="text-right">
                      <span className="num block font-semibold text-positive">{inr(pay.amountPaise)}</span>
                      {pay.unappliedPaise ? <span className="num block text-xs text-info">{inr(pay.unappliedPaise)} advance</span> : null}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
            <Pagination page={q.data.page} pageSize={q.data.pageSize} total={q.data.total} onPage={(page) => setP({ page })} />
          </>
        ) : null}
      </Card>
      <Dialog open={!!selected} onOpenChange={(o) => !o && setSelected(null)}>
        {selected ? (
          <DialogContent title={`Payment ${selected.reference}`} description={`${selected.customerName} · ${METHOD_LABELS[selected.method]} · ${date(selected.paymentDate)}`}>
            <p className="num text-3xl font-semibold text-positive">{inr(selected.amountPaise)}</p>
            <dl className="mt-3 space-y-1 text-sm text-muted">
              {selected.externalReference ? <div>{t('Reference')}: <span className="text-ink">{selected.externalReference}</span></div> : null}
              {selected.notes ? <div>{t('Notes')}: <span className="text-ink">{selected.notes}</span></div> : null}
              <div>Recorded {dateTime(selected.createdAt)}</div>
            </dl>
            <h3 className="mt-5 mb-2 text-sm font-semibold">{t('Applied to')}</h3>
            {selected.allocations.length ? (
              <ul className="divide-y divide-line rounded-lg border border-line text-sm">
                {selected.allocations.map((a) => (
                  <li key={a.id} className="flex items-center justify-between gap-3 px-3 py-2">
                    <span>
                      <Link href={`/udhaar/${a.creditTransactionId}`} className="font-medium text-navy-700 hover:underline">{a.creditReference}</Link>
                      {a.voidedAt ? <span className="block text-xs text-muted">Released {dateTime(a.voidedAt)}: {a.voidReason}</span> : null}
                    </span>
                    <span className="flex items-center gap-2">
                      {a.voidedAt ? <Badge tone="neutral">{t('Released')}</Badge> : null}
                      <span className={`num ${a.voidedAt ? 'text-muted line-through' : 'font-medium'}`}>{inr(a.amountPaise)}</span>
                    </span>
                  </li>
                ))}
              </ul>
            ) : <p className="text-sm text-muted">{t('Not applied to any entry.')}</p>}
            {selected.unappliedPaise ? <p className="num mt-3 text-sm text-info">{inr(selected.unappliedPaise)} held as advance — applied to the next udhaar automatically.</p> : null}
            <div className="mt-5"><Attachments entityType="payment" entityId={selected.id} /></div>
            <div className="mt-5 flex flex-wrap items-center gap-3">
              <Button
                variant="secondary"
                onClick={() => downloadFile(path(`payments/${selected.id}/receipt`), `receipt-${selected.reference}.pdf`).catch((e) => toast.error(errorMessage(e)))}
              >
                <Download /> {t('Receipt (PDF)')}
              </Button>
              <Link href={`/customers/${selected.customerId}`} className="text-sm font-medium text-navy-700 hover:underline">{t('Open customer')}</Link>
            </div>
          </DialogContent>
        ) : null}
      </Dialog>
    </div>
  );
}

export default function PaymentsPage() {
  return <Suspense><PaymentsList /></Suspense>;
}
