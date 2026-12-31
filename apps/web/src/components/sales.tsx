'use client';

import * as React from 'react';
import Link from 'next/link';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, CircleSlash, Clock, Download, FileText, RotateCcw, Undo2 } from 'lucide-react';
import { toast } from 'sonner';
import type { CreditNoteDto, InvoiceSettingsDto, SaleDto, SalePaymentStatus } from '@flowledger/contracts';
import { api, ApiError, errorMessage } from '@/lib/api';
import { downloadFile } from '@/lib/download';
import { useOrg } from '@/lib/session';
import { useSubmitKey } from '@/lib/submit-key';
import { cn, date, gstRateLabel, inr, milliToQty, qtyToMilli, SALE_MODE_LABELS, SETTLEMENT_LABELS } from '@/lib/utils';
import { Badge } from './status';
import { Button } from './ui/button';
import { Field, Input, Select } from './ui/input';
import { SkeletonRows } from './ui/misc';
import { Attachments } from './attachments';
import { l, t, tx } from '@/lib/i18n/translate';

export function useInvoiceSettings() {
  const { path, orgId, can } = useOrg();
  return useQuery({
    queryKey: ['sales', 'settings', orgId],
    queryFn: () => api<InvoiceSettingsDto>(path('sales/settings')),
    enabled: can('sales.read'),
    staleTime: 60_000,
  });
}

const STATUS: Record<SalePaymentStatus, { tone: 'positive' | 'pending' | 'danger' | 'neutral' | 'info'; label: string; icon: React.ReactNode }> = {
  paid: { tone: 'positive', label: l('Paid'), icon: <CheckCircle2 aria-hidden /> },
  partially_paid: { tone: 'info', label: l('Part paid'), icon: <Clock aria-hidden /> },
  unpaid: { tone: 'pending', label: l('Unpaid'), icon: <Clock aria-hidden /> },
  overdue: { tone: 'danger', label: l('Overdue'), icon: <Clock aria-hidden /> },
  returned: { tone: 'neutral', label: l('Returned'), icon: <CircleSlash aria-hidden /> },
};

export function SaleStatusBadge({ status }: { status: SalePaymentStatus }) {
  const s = STATUS[status];
  return (
    <Badge tone={s.tone} icon={s.icon}>
      {tx(s.label)}
    </Badge>
  );
}

export const SALE_STATUS_OPTIONS: { value: '' | SalePaymentStatus; label: string }[] = [
  { value: '', label: l('All') },
  { value: 'unpaid', label: l('Unpaid') },
  { value: 'partially_paid', label: l('Part paid') },
  { value: 'overdue', label: l('Overdue') },
  { value: 'paid', label: l('Paid') },
  { value: 'returned', label: l('Returned') },
];

function useDownload() {
  const [busy, setBusy] = React.useState<string | null>(null);
  const run = async (key: string, p: string, name: string, query?: Record<string, string | number | undefined>) => {
    setBusy(key);
    try {
      await downloadFile(p, name, query);
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(null);
    }
  };
  return { busy, run };
}

export function InvoicePdfButton({ sale, variant = 'secondary', size = 'md' }: { sale: Pick<SaleDto, 'id' | 'invoiceNumber'>; variant?: 'secondary' | 'primary' | 'ghost'; size?: 'sm' | 'md' }) {
  const { path } = useOrg();
  const dl = useDownload();
  return (
    <Button variant={variant} size={size} loading={dl.busy === 'pdf'} onClick={() => dl.run('pdf', path(`sales/${sale.id}/pdf`), `${sale.invoiceNumber.replace(/\//g, '-')}.pdf`)}>
      <Download /> {t('Invoice PDF')}
    </Button>
  );
}

/** Totals block: taxable value, CGST/SGST or IGST, round-off and grand total. */
export function TaxTotals({ t: x }: { t: Pick<SaleDto, 'taxablePaise' | 'cgstPaise' | 'sgstPaise' | 'igstPaise' | 'roundOffPaise' | 'totalPaise' | 'supplyType' | 'discountPaise'> }) {
  const row = (label: string, v: number, strong = false) => (
    <div className={cn('flex justify-between gap-3', strong ? 'text-base font-semibold text-ink' : 'text-muted')}>
      <dt>{label}</dt>
      <dd className="num">{inr(v, { compactWhole: false })}</dd>
    </div>
  );
  return (
    <dl className="flex flex-col gap-1 text-sm">
      {x.discountPaise ? row(t('Discounts given'), x.discountPaise) : null}
      {row(t('Taxable value'), x.taxablePaise)}
      {x.supplyType === 'inter_state' ? (x.igstPaise ? row('IGST', x.igstPaise) : null) : x.cgstPaise || x.sgstPaise ? (
        <>
          {row('CGST', x.cgstPaise)}
          {row('SGST', x.sgstPaise)}
        </>
      ) : null}
      {x.roundOffPaise ? row(t('Round off'), x.roundOffPaise) : null}
      <div className="my-1 h-px bg-line" />
      {row(t('Total'), x.totalPaise, true)}
    </dl>
  );
}

/** Full invoice: lines, GST breakdown, payment status, credit notes, PDF and returns. Render inside a <DialogContent>. */
export function SaleDetail({ saleId }: { saleId: string }) {
  const { path, can } = useOrg();
  const dl = useDownload();
  const [returning, setReturning] = React.useState(false);
  const q = useQuery({ queryKey: ['sales', 'detail', saleId], queryFn: () => api<SaleDto>(path(`sales/${saleId}`)) });
  if (q.isLoading) return <SkeletonRows rows={4} />;
  if (q.error) return <p role="alert" className="text-sm text-danger">{errorMessage(q.error)}</p>;
  const s = q.data!;
  if (returning) return <CreditNoteForm sale={s} onDone={() => setReturning(false)} />;
  const returnable = s.items.some((i) => i.returnedQuantityMilli < i.quantityMilli);
  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="text-sm text-muted">
            {s.documentType === 'tax_invoice' ? t('Tax invoice') : t('Bill of supply')} · {date(s.saleDate)} · {tx(SALE_MODE_LABELS[s.paymentMode])}
          </p>
          <p className="font-medium">
            {s.customerId ? (
              <Link href={`/customers/${s.customerId}`} className="hover:underline">{s.customerName}</Link>
            ) : (
              s.buyerName ?? t('Walk-in customer')
            )}
            {s.buyerGstin ? <span className="ml-2 text-xs font-normal text-muted">GSTIN {s.buyerGstin}</span> : null}
          </p>
        </div>
        <SaleStatusBadge status={s.paymentStatus} />
      </div>

      <div className="overflow-x-auto rounded-xl border border-line">
        <table className="w-full min-w-[34rem] text-sm">
          <thead className="bg-canvas text-left text-xs text-muted">
            <tr>
              <th className="px-3 py-2 font-medium">{t('Item')}</th>
              <th className="px-3 py-2 text-right font-medium">{t('Qty')}</th>
              <th className="px-3 py-2 text-right font-medium">{t('Rate')}</th>
              <th className="px-3 py-2 text-right font-medium">GST</th>
              <th className="px-3 py-2 text-right font-medium">{t('Amount')}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {s.items.map((i) => (
              <tr key={i.id}>
                <td className="px-3 py-2">
                  <span className="font-medium">{i.name}</span>
                  {i.hsnCode ? <span className="block text-xs text-muted">HSN {i.hsnCode}</span> : null}
                  {i.returnedQuantityMilli ? (
                    <span className="block text-xs text-pending">{t('Returned')} {milliToQty(i.returnedQuantityMilli)}{i.unit ? ` ${i.unit}` : ''}</span>
                  ) : null}
                </td>
                <td className="num px-3 py-2 text-right">{milliToQty(i.quantityMilli)}{i.unit ? ` ${i.unit}` : ''}</td>
                <td className="num px-3 py-2 text-right">
                  {inr(i.unitPricePaise, { compactWhole: false })}
                  {i.gstRateBp && i.priceIncludesTax ? <span className="block text-[11px] text-subtle">{t('incl. GST')}</span> : null}
                  {i.discountPaise ? <span className="block text-[11px] text-subtle">{t('Discount')} −{inr(i.discountPaise)}</span> : null}
                </td>
                <td className="num px-3 py-2 text-right">{gstRateLabel(i.gstRateBp)}</td>
                <td className="num px-3 py-2 text-right font-medium">{inr(i.totalPaise, { compactWhole: false })}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <div className="rounded-xl bg-canvas p-4 text-sm">
          {s.paymentMode === 'credit' ? (
            <>
              <p className="text-muted">{t('Still owed on this invoice')}</p>
              <p className={cn('num text-2xl font-semibold', s.outstandingPaise > 0 && s.paymentStatus === 'overdue' && 'text-danger')}>{inr(s.outstandingPaise)}</p>
              <p className="mt-1 text-muted">
                {s.dueDate ? t('Due {date}', { date: date(s.dueDate) }) : t('No due date')}
                {s.creditTransactionId ? (
                  <>
                    {' · '}
                    <Link href={`/udhaar/${s.creditTransactionId}`} className="font-medium text-navy-700 hover:underline">
                      {t('Udhaar')} {s.creditReference}
                    </Link>
                  </>
                ) : null}
              </p>
            </>
          ) : (
            <p className="text-muted">{t('Paid at the counter by {mode}.', { mode: tx(SALE_MODE_LABELS[s.paymentMode]) })}</p>
          )}
          {s.returnedPaise ? <p className="num mt-2 text-pending">{t('Returned')}: {inr(s.returnedPaise)}</p> : null}
        </div>
        <TaxTotals t={s} />
      </div>

      {s.creditNotes.length ? (
        <div>
          <p className="mb-2 text-sm font-medium">{t('Credit notes')}</p>
          <ul className="divide-y divide-line rounded-xl border border-line">
            {s.creditNotes.map((n) => (
              <li key={n.id} className="flex items-center justify-between gap-3 px-3 py-2 text-sm">
                <span className="min-w-0">
                  <span className="font-medium">{n.noteNumber}</span>
                  <span className="block text-xs text-muted">{date(n.noteDate)} · {SETTLEMENT_LABELS[n.settlement]}</span>
                </span>
                <span className="flex items-center gap-2">
                  <span className="num font-medium">{inr(n.totalPaise)}</span>
                  <Button
                    size="sm"
                    variant="ghost"
                    aria-label={t('Download credit note {n}', { n: n.noteNumber })}
                    loading={dl.busy === n.id}
                    onClick={() => dl.run(n.id, path(`credit-notes/${n.id}/pdf`), `${n.noteNumber.replace(/\//g, '-')}.pdf`)}
                  >
                    <Download />
                  </Button>
                </span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {s.notes ? <p className="text-sm text-muted">{t('Note: {note}', { note: s.notes })}</p> : null}

      <Attachments entityType="sale" entityId={s.id} />

      <div className="flex flex-col gap-2 sm:flex-row sm:justify-end">
        {can('sales.return') && returnable ? (
          <Button variant="secondary" onClick={() => setReturning(true)}>
            <Undo2 /> {t('Return items / credit note')}
          </Button>
        ) : null}
        <InvoicePdfButton sale={s} variant="primary" />
      </div>
    </div>
  );
}

/** Issue a credit note for returned items. Amounts are computed by the server; this shows what can be returned. */
export function CreditNoteForm({ sale, onDone }: { sale: SaleDto; onDone: () => void }) {
  const { path, today } = useOrg();
  const qc = useQueryClient();
  const [qty, setQty] = React.useState<Record<string, string>>({});
  const [reason, setReason] = React.useState('');
  const defaultSettlement = sale.paymentMode === 'credit' ? 'adjust_balance' : sale.paymentMode === 'cash' ? 'cash' : sale.paymentMode;
  const [settlement, setSettlement] = React.useState<string>(defaultSettlement);
  const [noteDate, setNoteDate] = React.useState('');
  const [error, setError] = React.useState<string | null>(null);
  const submitKey = useSubmitKey();
  const [result, setResult] = React.useState<{ creditNote: CreditNoteDto; balanceAfterPaise: number | null } | null>(null);

  const submit = useMutation({
    mutationFn: (body: object) =>
      api<{ creditNote: CreditNoteDto; sale: SaleDto; balanceAfterPaise: number | null }>(path(`sales/${sale.id}/credit-notes`), {
        method: 'POST',
        body,
        headers: submitKey.headers(),
      }),
    onSuccess: (r) => {
      setResult(r);
      qc.setQueryData(['sales', 'detail', sale.id], r.sale);
      qc.invalidateQueries({ queryKey: ['sales'] });
      qc.invalidateQueries({ queryKey: ['customers'] });
      qc.invalidateQueries({ queryKey: ['dashboard'] });
      qc.invalidateQueries({ queryKey: ['reports'] });
      if (sale.customerId) qc.invalidateQueries({ queryKey: ['customer', sale.customerId] });
    },
  });

  if (result) {
    return (
      <div className="flex flex-col items-center text-center">
        <div className="flex size-14 items-center justify-center rounded-full bg-positive-soft text-positive">
          <RotateCcw className="size-7" aria-hidden />
        </div>
        <p className="mt-3 text-lg font-semibold">{t('Credit note {n} issued', { n: result.creditNote.noteNumber })}</p>
        <p className="num mt-1 text-2xl font-semibold">{inr(result.creditNote.totalPaise)}</p>
        <p className="mt-1 text-sm text-muted">{tx(SETTLEMENT_LABELS[result.creditNote.settlement])}</p>
        {result.balanceAfterPaise !== null ? (
          <p className="num mt-3 rounded-lg bg-navy-50 px-3 py-2 text-sm">
            {result.balanceAfterPaise < 0 ? (
              <>{t('Customer now has an advance of')} <strong>{inr(-result.balanceAfterPaise)}</strong></>
            ) : (
              <>{t('Customer balance now')} <strong>{inr(result.balanceAfterPaise)}</strong></>
            )}
          </p>
        ) : null}
        <Button className="mt-5 w-full" variant="secondary" onClick={onDone}>
          {t('Back to invoice')}
        </Button>
      </div>
    );
  }

  const lines = sale.items.map((i) => {
    const remaining = i.quantityMilli - i.returnedQuantityMilli;
    const raw = qty[i.id] ?? '';
    const milli = raw.trim() ? qtyToMilli(raw) : 0;
    return { item: i, remaining, raw, milli };
  });

  const onSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const chosen = lines.filter((l) => l.raw.trim());
    for (const l of chosen) {
      if (!l.milli) return setError(t('Enter a valid quantity for {item}', { item: l.item.name }));
      if (l.milli > l.remaining) return setError(t('Only {qty} of {item} can be returned', { qty: milliToQty(l.remaining), item: l.item.name }));
    }
    if (!chosen.length) return setError(t('Enter how many of each item came back'));
    if (reason.trim().length < 3) return setError(t('Give a short reason (at least 3 characters)'));
    submit.mutate(
      {
        reason: reason.trim(),
        settlement,
        noteDate: noteDate || undefined,
        lines: chosen.map((l) => ({ saleItemId: l.item.id, quantityMilli: l.milli! })),
      },
      {
        onError: (err) => {
          const fe = err instanceof ApiError ? Object.values(err.fieldErrors)[0] : undefined;
          setError(fe ?? errorMessage(err));
        },
      },
    );
  };

  const settlementOptions = [
    ...(sale.customerId ? ['adjust_balance'] : []),
    'cash',
    'upi',
    'bank_transfer',
    'card',
  ];

  return (
    <form onSubmit={onSubmit} noValidate className="flex flex-col gap-4">
      <p className="text-sm text-muted">
        {t('Returning items from {invoice}. The original invoice stays unchanged; a credit note records the return and reverses the GST.', { invoice: sale.invoiceNumber })}
      </p>
      <ul className="divide-y divide-line rounded-xl border border-line">
        {lines.map(({ item, remaining, raw }) => (
          <li key={item.id} className="flex items-center justify-between gap-3 px-3 py-2.5">
            <span className="min-w-0 text-sm">
              <span className="block font-medium">{item.name}</span>
              <span className="block text-xs text-muted">
                {t('Sold {sold} · can return {left}', { sold: `${milliToQty(item.quantityMilli)}${item.unit ? ` ${item.unit}` : ''}`, left: milliToQty(remaining) })}
              </span>
            </span>
            {remaining > 0 ? (
              <span className="flex items-center gap-1.5">
                <Input
                  aria-label={t('Quantity of {item} to return', { item: item.name })}
                  inputMode="decimal"
                  placeholder="0"
                  className="num h-10 w-20 text-right"
                  value={raw}
                  onChange={(e) => setQty((q) => ({ ...q, [item.id]: e.target.value }))}
                />
                <button
                  type="button"
                  className="h-10 rounded-lg px-2 text-xs font-medium text-navy-700 hover:bg-navy-50"
                  onClick={() => setQty((q) => ({ ...q, [item.id]: milliToQty(remaining) }))}
                >
                  {t('All')}
                </button>
              </span>
            ) : (
              <span className="text-xs text-muted">{t('Fully returned')}</span>
            )}
          </li>
        ))}
      </ul>
      <Field id="cn-reason" label={t('Reason')}>
        <Input id="cn-reason" maxLength={300} placeholder={t('e.g. Damaged packet')} value={reason} onChange={(e) => setReason(e.target.value)} />
      </Field>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field
          id="cn-settlement"
          label={t('How the money goes back')}
          hint={settlement === 'adjust_balance' ? t('Reduces what the customer owes. Any extra becomes an advance.') : t('Record the refund you hand back now.')}
        >
          <Select id="cn-settlement" value={settlement} onChange={(e) => setSettlement(e.target.value)}>
            {settlementOptions.map((o) => (
              <option key={o} value={o}>
                {SETTLEMENT_LABELS[o]}
              </option>
            ))}
          </Select>
        </Field>
        <Field id="cn-date" label={t('Credit note date')} optional hint={t('Defaults to today.')}>
          <Input id="cn-date" type="date" min={sale.saleDate} max={today} value={noteDate} onChange={(e) => setNoteDate(e.target.value)} />
        </Field>
      </div>
      {error ? (
        <p role="alert" className="rounded-lg bg-danger-soft px-3 py-2 text-sm text-danger">
          {error}
        </p>
      ) : null}
      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <Button type="button" variant="ghost" onClick={onDone}>
          {t('Cancel')}
        </Button>
        <Button type="submit" loading={submit.isPending}>
          <FileText /> {t('Issue credit note')}
        </Button>
      </div>
    </form>
  );
}
