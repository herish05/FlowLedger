'use client';

import * as React from 'react';
import Link from 'next/link';
import { useMutation, useQuery } from '@tanstack/react-query';
import { AlertTriangle, CheckCircle2, Clock, RotateCcw, Undo2 } from 'lucide-react';
import { toast } from 'sonner';
import type { BillDto, Paginated, SupplierPaymentDto } from '@flowledger/contracts';
import { api, errorMessage } from '@/lib/api';
import { supplierUndoTargetOf, UndoDialog } from '@/components/corrections';
import { useOrg } from '@/lib/session';
import { cn, date, dateTime, inr, METHOD_LABELS } from '@/lib/utils';
import { ReverseForm, useInvalidateMoneyOut } from './money-out-forms';
import { useQuickActions } from './quick-actions';
import { Badge } from './status';
import { Button } from './ui/button';
import { Dialog, DialogContent } from './ui/dialog';
import { ErrorPanel, Skeleton } from './ui/misc';
import { Attachments } from './attachments';
import { t, tx } from '@/lib/i18n/translate';

export function BillStatusBadge({ bill, today }: { bill: Pick<BillDto, 'status' | 'kind' | 'openPaise' | 'dueDate'>; today: string }) {
  if (bill.kind === 'reversal') return <Badge tone="neutral" icon={<RotateCcw aria-hidden />}>{t('Reversal')}</Badge>;
  if (bill.status === 'reversed') return <Badge tone="neutral" icon={<RotateCcw aria-hidden />}>{t('Reversed')}</Badge>;
  if (bill.openPaise === 0) return <Badge tone="positive" icon={<CheckCircle2 aria-hidden />}>{t('Paid')}</Badge>;
  if (bill.dueDate && bill.dueDate < today) return <Badge tone="danger" icon={<AlertTriangle aria-hidden />}>{t('Overdue')}</Badge>;
  return <Badge tone="info" icon={<Clock aria-hidden />}>{t('Open')}</Badge>;
}

/** Bill detail with payments applied and (for permitted roles) reversal. */
export function BillDetailDialog({ billId, onClose }: { billId: string | null; onClose: () => void }) {
  const { path, can, today } = useOrg();
  const { openSupplierPayment } = useQuickActions();
  const invalidate = useInvalidateMoneyOut();
  const [reversing, setReversing] = React.useState(false);
  const q = useQuery({
    queryKey: ['payables', 'bill', billId],
    queryFn: () => api<BillDto>(path(`payables/bills/${billId}`)),
    enabled: !!billId,
  });
  const payments = useQuery({
    queryKey: ['payables', 'payments', 'supplier', q.data?.supplierId],
    queryFn: () => api<Paginated<SupplierPaymentDto>>(path('payables/payments'), { query: { supplierId: q.data!.supplierId, pageSize: 100 } }),
    enabled: !!q.data,
  });
  const reverse = useMutation({
    mutationFn: (reason: string) => api<{ original: BillDto; reversal: BillDto }>(path(`payables/bills/${billId}/reverse`), { method: 'POST', body: { reason } }),
    onSuccess: (r) => {
      invalidate();
      toast.success(t('Bill reversed with {ref}', { ref: r.reversal.reference }));
      setReversing(false);
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const b = q.data;
  const applied = (payments.data?.items ?? []).flatMap((p) =>
    p.allocations.filter((a) => a.purchaseId === billId).map((a) => ({ ...a, payment: p })),
  );

  return (
    <>
      <Dialog open={!!billId && !reversing} onOpenChange={(o) => !o && onClose()}>
        <DialogContent
          wide
          title={b ? t('Bill {n}', { n: b.reference }) : t('Bill')}
          description={b ? `${b.supplierName}${b.billNumber ? ` · ${t('supplier bill {n}', { n: b.billNumber })}` : ''} · ${date(b.billDate)}` : undefined}
        >
          {q.error ? <ErrorPanel message={errorMessage(q.error)} /> : null}
          {!b ? (
            <Skeleton className="h-40" />
          ) : (
            <div className="flex flex-col gap-5">
              <div className="flex flex-wrap items-end justify-between gap-3">
                <div>
                  <p className={`num text-3xl font-semibold tracking-tight ${b.status === 'reversed' ? 'text-muted line-through' : ''}`}>{inr(b.amountPaise)}</p>
                  <p className="mt-1 text-sm text-muted">{b.description}</p>
                </div>
                <BillStatusBadge bill={b} today={today} />
              </div>
              <dl className="grid grid-cols-2 gap-3 rounded-xl bg-canvas p-4 text-sm sm:grid-cols-4">
                <div>
                  <dt className="text-muted">{t('Due')}</dt>
                  <dd className="font-medium">{date(b.dueDate)}</dd>
                </div>
                <div>
                  <dt className="text-muted">{t('Paid')}</dt>
                  <dd className="num font-medium text-positive">{inr(b.paidPaise)}</dd>
                </div>
                <div>
                  <dt className="text-muted">{t('Still owed')}</dt>
                  <dd className="num font-medium">{inr(b.openPaise)}</dd>
                </div>
                <div>
                  <dt className="text-muted">{t('Recorded')}</dt>
                  <dd className="font-medium">{dateTime(b.createdAt)}</dd>
                </div>
              </dl>
              {b.reversesId ? <p className="text-sm text-muted">{t('This entry reverses an earlier bill.')}</p> : null}
              {b.reversedById ? <p className="text-sm text-muted">{t('This bill was reversed. It stays here for your records and no longer counts as owed.')}</p> : null}
              {b.items.length ? (
                <div>
                  <h3 className="mb-2 text-sm font-semibold">{t('Items')}</h3>
                  <ul className="divide-y divide-line rounded-lg border border-line text-sm">
                    {b.items.map((it, i) => (
                      <li key={i} className="flex justify-between gap-3 px-3 py-2">
                        <span>
                          {it.name} <span className="text-muted">× {it.quantity}{it.unit ? ` ${it.unit}` : ''}</span>
                        </span>
                        <span className="num">{inr(it.amountPaise)}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
              {b.kind === 'bill' ? (
                <div>
                  <h3 className="mb-2 text-sm font-semibold">{t('Payments applied')}</h3>
                  {payments.isLoading ? <Skeleton className="h-10" /> : null}
                  {payments.data && !applied.length ? <p className="text-sm text-muted">{t('No payments applied yet.')}</p> : null}
                  {applied.length ? (
                    <ul className="divide-y divide-line rounded-lg border border-line text-sm">
                      {applied.map((a) => (
                        <li key={a.id} className="flex items-center justify-between gap-3 px-3 py-2">
                          <span>
                            {a.payment.reference} · {tx(METHOD_LABELS[a.payment.method])} · {date(a.payment.paymentDate)}
                            {a.voidedAt ? <span className="block text-xs text-muted">{t('Released: {reason}', { reason: a.voidReason ?? '' })}</span> : null}
                          </span>
                          <span className={`num ${a.voidedAt ? 'text-muted line-through' : 'font-medium'}`}>{inr(a.amountPaise)}</span>
                        </li>
                      ))}
                    </ul>
                  ) : null}
                </div>
              ) : null}
              {b.notes ? <p className="text-sm text-muted">{t('Notes')}: <span className="text-ink">{b.notes}</span></p> : null}
              <Attachments entityType="purchase" entityId={b.id} />
              <div className="flex flex-wrap gap-2 border-t border-line pt-4">
                {b.kind === 'bill' && b.status === 'posted' && b.openPaise > 0 && can('payables.create') ? (
                  <Button
                    onClick={() => {
                      onClose();
                      openSupplierPayment(b.supplierId);
                    }}
                  >
                    {t('Pay supplier')}
                  </Button>
                ) : null}
                {b.kind === 'bill' && b.status === 'posted' && can('payables.correct') ? (
                  <Button variant="secondary" onClick={() => setReversing(true)}>
                    <RotateCcw /> {t('Reverse bill')}
                  </Button>
                ) : null}
                <Button variant="ghost" asChild>
                  <Link href={`/suppliers/${b.supplierId}`} onClick={onClose}>{t('Open supplier')}</Link>
                </Button>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>
      <Dialog open={reversing} onOpenChange={(o) => !o && setReversing(false)}>
        <DialogContent title={b ? t('Reverse bill {ref}?', { ref: b.reference }) : t('Reverse bill')} description={b ? `${b.supplierName} · ${inr(b.amountPaise)}` : undefined}>
          {reversing ? (
            <>
              {b && b.paidPaise > 0 ? (
                <p className="mb-3 rounded-lg bg-pending-soft px-3 py-2 text-sm text-pending">
                  {t('{amount} already paid against this bill will be released and applied to the supplier’s other open bills, or kept as an advance.', { amount: inr(b.paidPaise) })}
                </p>
              ) : null}
              <ReverseForm loading={reverse.isPending} onSubmit={(reason) => reverse.mutate(reason)} />
            </>
          ) : null}
        </DialogContent>
      </Dialog>
    </>
  );
}

/** One supplier payment with the bills it was applied to. */
export function SupplierPaymentRow({ p, showSupplier }: { p: SupplierPaymentDto; showSupplier?: boolean }) {
  const { can } = useOrg();
  const [undo, setUndo] = React.useState(false);
  return (
    <li className="px-5 py-3">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="truncate font-medium">{showSupplier ? p.supplierName : `${tx(METHOD_LABELS[p.method])} · ${p.reference}`}</p>
          <p className="text-xs text-muted">
            {showSupplier ? `${tx(METHOD_LABELS[p.method])} · ${p.reference} · ` : ''}
            {date(p.paymentDate)}
            {p.externalReference ? ` · ${p.externalReference}` : ''}
          </p>
        </div>
        <div className="flex items-center gap-1">
          <p className={cn('num font-semibold', p.reversal && 'text-muted line-through')}>{inr(p.amountPaise)}</p>
          {!p.reversal && can('payables.correct') ? (
            <Button variant="ghost" size="sm" aria-label={t('Undo {ref}', { ref: p.reference })} onClick={() => setUndo(true)}>
              <Undo2 />
            </Button>
          ) : null}
        </div>
      </div>
      {p.reversal ? <p className="mt-1 text-xs text-muted">{t('Undone')}: {p.reversal.reason}</p> : null}
      {p.allocations.length ? (
        <p className="mt-1 text-xs text-muted">
          {t('Applied to')}:{' '}
          {p.allocations.map((a, i) => (
            <span key={a.id} className={a.voidedAt ? 'line-through' : ''}>
              {i ? ', ' : ''}
              {a.billReference} ({inr(a.amountPaise)})
            </span>
          ))}
        </p>
      ) : null}
      {p.unappliedPaise ? <p className="num mt-1 text-xs text-info">{t('{amount} held as advance', { amount: inr(p.unappliedPaise) })}</p> : null}
      <UndoDialog target={undo ? supplierUndoTargetOf(p) : null} onClose={() => setUndo(false)} />
    </li>
  );
}
