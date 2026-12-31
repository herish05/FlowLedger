'use client';

import * as React from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, Ban, CheckCircle2, Package, Plus, Search, ShieldAlert, Trash2, X } from 'lucide-react';
import type { CreateSaleResponse, Paginated, ProductDto, SalePaymentMode } from '@flowledger/contracts';
import { computeInvoice, stateCodeFromGstin, supplyTypeFor } from '@flowledger/domain';
import { api, ApiError, errorMessage } from '@/lib/api';
import { useOrg } from '@/lib/session';
import { useSubmitKey } from '@/lib/submit-key';
import {
  addDays,
  cn,
  date,
  GST_RATE_OPTIONS,
  gstRateLabel,
  inr,
  milliToQty,
  paiseToInput,
  qtyToMilli,
  rupeesToPaise,
  SALE_MODE_LABELS,
} from '@/lib/utils';
import { AckShare } from './ack-share';
import { CustomerPicker, useDebounced, type PickedCustomer } from './customer-picker';
import { InvoicePdfButton, TaxTotals, useInvoiceSettings } from './sales';
import { Button } from './ui/button';
import { Field, Input, Select, Textarea } from './ui/input';
import { t, tx } from '@/lib/i18n/translate';

interface Line {
  key: string;
  productId: string | null;
  name: string;
  unit: string;
  hsnCode: string;
  qty: string;
  price: string;
  discount: string;
  gstRateBp: number;
  priceIncludesTax: boolean;
}

const MODES: SalePaymentMode[] = ['cash', 'upi', 'card', 'bank_transfer', 'credit'];

let lineSeq = 0;
const newLine = (p?: ProductDto): Line => ({
  key: `l${++lineSeq}`,
  productId: p?.id ?? null,
  name: p?.name ?? '',
  unit: p?.unit ?? '',
  hsnCode: p?.hsnCode ?? '',
  qty: '1',
  price: p ? paiseToInput(p.salePricePaise) : '',
  discount: '',
  gstRateBp: p?.gstRateBp ?? 0,
  priceIncludesTax: p?.priceIncludesTax ?? true,
});

interface CreditDetails {
  decision?: string;
  canOverride?: boolean;
  violations?: { code: string; message: string }[];
}

export function SaleForm() {
  const { path, today, can } = useOrg();
  const qc = useQueryClient();
  const settings = useInvoiceSettings();
  const gstRegistered = settings.data?.documentType === 'tax_invoice';
  const [lines, setLines] = React.useState<Line[]>([]);
  const [mode, setMode] = React.useState<SalePaymentMode>('cash');
  const [customer, setCustomer] = React.useState<PickedCustomer | null>(null);
  const [buyerName, setBuyerName] = React.useState('');
  const [buyerGstin, setBuyerGstin] = React.useState('');
  const [dueDate, setDueDate] = React.useState('');
  const [notes, setNotes] = React.useState('');
  const [overrideReason, setOverrideReason] = React.useState('');
  const [credit, setCredit] = React.useState<CreditDetails | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [alreadySaved, setAlreadySaved] = React.useState(false);
  const [lineErrors, setLineErrors] = React.useState<Record<string, string>>({});
  const [result, setResult] = React.useState<CreateSaleResponse | null>(null);
  const submitKey = useSubmitKey();

  const update = (key: string, patch: Partial<Line>) => {
    setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  };

  // Live estimate using the same GST maths as the server. The server's figures are final.
  const estimate = React.useMemo(() => {
    const parsed = lines.map((l) => ({
      quantityMilli: qtyToMilli(l.qty),
      unitPricePaise: rupeesToPaise(l.price || '0'),
      discountPaise: l.discount.trim() ? rupeesToPaise(l.discount) : 0,
      gstRateBp: gstRegistered ? l.gstRateBp : 0,
      taxInclusive: l.priceIncludesTax,
    }));
    if (!parsed.length || parsed.some((p) => !p.quantityMilli || p.unitPricePaise === null || p.discountPaise === null)) return null;
    try {
      const seller = stateCodeFromGstin(settings.data?.gstin) ?? settings.data?.stateCode ?? null;
      const supply = supplyTypeFor(seller, stateCodeFromGstin(buyerGstin.trim().toUpperCase() || null));
      const t = computeInvoice(
        parsed.map((p) => ({ ...p, quantityMilli: p.quantityMilli!, unitPricePaise: p.unitPricePaise!, discountPaise: p.discountPaise! })),
        supply,
        settings.data?.roundInvoiceTotals ?? true,
      );
      return { ...t, supplyType: supply, totalPaise: t.grandTotalPaise, discountPaise: parsed.reduce((s, p) => s + p.discountPaise!, 0) };
    } catch {
      return null;
    }
  }, [lines, gstRegistered, settings.data, buyerGstin]);

  const submit = useMutation({
    mutationFn: (body: object) => api<CreateSaleResponse>(path('sales'), { method: 'POST', body, headers: submitKey.headers() }),
    onSuccess: (r) => {
      setResult(r);
      qc.invalidateQueries({ queryKey: ['sales'] });
      qc.invalidateQueries({ queryKey: ['reports'] });
      qc.invalidateQueries({ queryKey: ['dashboard'] });
      if (r.sale.customerId) {
        qc.invalidateQueries({ queryKey: ['customers'] });
        qc.invalidateQueries({ queryKey: ['customer', r.sale.customerId] });
        qc.invalidateQueries({ queryKey: ['udhaar'] });
      }
    },
  });

  const needsReason = credit?.decision === 'override_required' && credit.canOverride;
  const blocked = credit?.decision === 'block' || (credit?.decision === 'override_required' && !credit.canOverride);

  const onSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const errs: Record<string, string> = {};
    const body = lines.map((l) => {
      const quantityMilli = qtyToMilli(l.qty);
      const unitPricePaise = l.price.trim() ? rupeesToPaise(l.price) : null;
      const discountPaise = l.discount.trim() ? rupeesToPaise(l.discount) : 0;
      if (!l.productId && !l.name.trim()) errs[l.key] = t('Enter an item name');
      else if (!quantityMilli) errs[l.key] = t('Quantity like 1, 2.5 or 0.250');
      else if (!l.productId && unitPricePaise === null) errs[l.key] = t('Enter a price');
      else if (l.price.trim() && unitPricePaise === null) errs[l.key] = t('Price like 45 or 45.50');
      else if (discountPaise === null) errs[l.key] = t('Discount like 10 or 10.50');
      return {
        productId: l.productId ?? undefined,
        name: l.name.trim() || undefined,
        unit: l.unit.trim() || undefined,
        hsnCode: l.hsnCode.trim() || undefined,
        quantityMilli: quantityMilli ?? 0,
        unitPricePaise: unitPricePaise ?? undefined,
        priceIncludesTax: l.priceIncludesTax,
        discountPaise: discountPaise ?? 0,
        gstRateBp: gstRegistered ? l.gstRateBp : 0,
      };
    });
    setLineErrors(errs);
    if (!lines.length) return setError(t('Add at least one item'));
    if (Object.keys(errs).length) return setError(t('Fix the highlighted items'));
    if (mode === 'credit' && !customer) return setError(t('Choose the customer for a credit sale'));
    if (needsReason && !overrideReason.trim()) return setError(t('Give a reason for going over the credit limit'));
    try {
      await submit.mutateAsync({
        paymentMode: mode,
        customerId: customer?.id,
        buyerName: !customer ? buyerName.trim() || undefined : undefined,
        buyerGstin: buyerGstin.trim() || undefined,
        dueDate: mode === 'credit' && dueDate ? dueDate : undefined,
        notes: notes.trim() || undefined,
        overrideReason: overrideReason.trim() || undefined,
        lines: body,
      });
    } catch (err) {
      if (err instanceof ApiError && (err.code === 'CREDIT_LIMIT_OVERRIDE_REQUIRED' || err.code === 'CREDIT_LIMIT_BLOCKED')) {
        setCredit((err.details as CreditDetails) ?? { decision: 'block' });
      }
      setAlreadySaved(err instanceof ApiError && err.code === 'IDEMPOTENCY_KEY_REUSED');
      const fe = err instanceof ApiError ? Object.entries(err.fieldErrors)[0] : undefined;
      setError(fe ? fe[1] : errorMessage(err));
    }
  };

  const reset = () => {
    submitKey.renew();
    setAlreadySaved(false);
    setError(null);
    setResult(null);
    setLines([]);
    setCustomer(null);
    setBuyerName('');
    setBuyerGstin('');
    setDueDate('');
    setNotes('');
    setOverrideReason('');
    setCredit(null);
    setMode('cash');
  };

  if (result) {
    const s = result.sale;
    return (
      <div className="mx-auto flex max-w-lg flex-col items-center text-center">
        <div className="flex size-14 items-center justify-center rounded-full bg-positive-soft text-positive">
          <CheckCircle2 className="size-8" aria-hidden />
        </div>
        <p className="mt-3 text-lg font-semibold">{s.documentType === 'tax_invoice' ? t('Tax invoice {n} issued', { n: s.invoiceNumber }) : t('Bill {n} issued', { n: s.invoiceNumber })}</p>
        <p className="num mt-1 text-3xl font-semibold tracking-tight">{inr(s.totalPaise, { compactWhole: false })}</p>
        <p className="mt-1 text-sm text-muted">
          {s.customerName ?? s.buyerName ?? t('Walk-in customer')} · {tx(SALE_MODE_LABELS[s.paymentMode])}
        </p>
        <div className="mt-4 w-full rounded-xl border border-line p-4 text-left">
          <TaxTotals t={s} />
        </div>
        {s.paymentMode === 'credit' && result.balanceAfterPaise !== null ? (
          <p className="num mt-3 rounded-lg bg-navy-50 px-3 py-2 text-sm">
            {t('Customer balance now')} <strong>{inr(result.balanceAfterPaise)}</strong>
            {s.dueDate ? <> · {t('due {date}', { date: date(s.dueDate) })}</> : null}
          </p>
        ) : null}
        <div className="mt-4 flex w-full flex-col gap-2">
          <InvoicePdfButton sale={s} />
        </div>
        {s.paymentMode === 'credit' && s.creditTransactionId && can('acknowledgements.send') ? (
          <div className="mt-4 w-full">
            <p className="mb-2 flex items-center justify-center gap-1.5 text-xs text-pending">
              <AlertTriangle className="size-3.5" aria-hidden /> {t('The udhaar is not yet acknowledged by the customer')}
            </p>
            <AckShare entryId={s.creditTransactionId} customerPhone={customer?.phone ?? null} />
          </div>
        ) : null}
        <Button className="mt-4 w-full" onClick={reset}>
          <Plus /> {t('New sale')}
        </Button>
      </div>
    );
  }

  return (
    <form onSubmit={onSubmit} noValidate className="grid gap-5 lg:grid-cols-[1fr_20rem]">
      <div className="flex flex-col gap-4">
        <ProductSearch
          onPick={(p) => {
            setLines((ls) => {
              const existing = ls.find((l) => l.productId === p.id);
              if (existing) {
                const q = qtyToMilli(existing.qty) ?? 0;
                return ls.map((l) => (l.key === existing.key ? { ...l, qty: milliToQty(q + 1000) } : l));
              }
              return [...ls, newLine(p)];
            });
          }}
        />
        {!gstRegistered && settings.data ? (
          <p className="rounded-lg bg-info-soft px-3 py-2 text-sm text-info">
            {t('No GSTIN is set, so this will be a bill of supply without GST. Add your GSTIN in Settings → Invoices & GST to issue tax invoices.')}
          </p>
        ) : null}
        {lines.length ? (
          <ul className="flex flex-col gap-3" aria-label={t('Items')}>
            {lines.map((l, i) => (
              <li key={l.key} className={cn('rounded-xl border bg-surface p-3', lineErrors[l.key] ? 'border-danger' : 'border-line')}>
                <div className="flex items-start gap-2">
                  {l.productId ? (
                    <p className="flex-1 pt-2.5 font-medium">{l.name}</p>
                  ) : (
                    <Input
                      aria-label={t('Item {n} name', { n: i + 1 })}
                      placeholder={t('Item name')}
                      className="flex-1"
                      value={l.name}
                      onChange={(e) => update(l.key, { name: e.target.value })}
                    />
                  )}
                  <Button type="button" variant="ghost" size="icon" aria-label={t('Remove {name}', { name: l.name || String(i + 1) })} onClick={() => setLines((ls) => ls.filter((x) => x.key !== l.key))}>
                    <Trash2 />
                  </Button>
                </div>
                <div className="mt-2 grid grid-cols-3 gap-2 sm:grid-cols-[1fr_1fr_1fr_auto]">
                  <label className="flex flex-col gap-1 text-xs text-muted">
                    {t('Qty')}{l.unit ? ` (${l.unit})` : ''}
                    <Input inputMode="decimal" className="num h-10" value={l.qty} onChange={(e) => update(l.key, { qty: e.target.value })} />
                  </label>
                  <label className="flex flex-col gap-1 text-xs text-muted">
                    {t('Price ₹')}{gstRegistered && l.gstRateBp ? (l.priceIncludesTax ? ` ${t('incl. GST')}` : ' + GST') : ''}
                    <Input inputMode="decimal" className="num h-10" value={l.price} onChange={(e) => update(l.key, { price: e.target.value })} />
                  </label>
                  <label className="flex flex-col gap-1 text-xs text-muted">
                    {t('Discount ₹')}
                    <Input inputMode="decimal" className="num h-10" placeholder="0" value={l.discount} onChange={(e) => update(l.key, { discount: e.target.value })} />
                  </label>
                  {gstRegistered ? (
                    <label className="col-span-3 flex flex-col gap-1 text-xs text-muted sm:col-span-1">
                      GST
                      <Select className="h-10 sm:w-24" value={l.gstRateBp} onChange={(e) => update(l.key, { gstRateBp: Number(e.target.value) })}>
                        {GST_RATE_OPTIONS.map((r) => (
                          <option key={r} value={r}>
                            {gstRateLabel(r)}
                          </option>
                        ))}
                      </Select>
                    </label>
                  ) : null}
                </div>
                {gstRegistered && l.gstRateBp ? (
                  <label className="mt-2 flex items-center gap-2 text-xs text-muted">
                    <input type="checkbox" checked={l.priceIncludesTax} onChange={(e) => update(l.key, { priceIncludesTax: e.target.checked })} />
                    {t('Price already includes GST (MRP)')}
                  </label>
                ) : null}
                {lineErrors[l.key] ? (
                  <p role="alert" className="mt-1.5 text-sm text-danger">
                    {lineErrors[l.key]}
                  </p>
                ) : null}
              </li>
            ))}
          </ul>
        ) : (
          <div className="flex flex-col items-center rounded-xl border border-dashed border-line px-6 py-10 text-center text-sm text-muted">
            <Package className="mb-2 size-6 text-subtle" aria-hidden />
            {t('Search a product above, or add an item that is not in your list.')}
          </div>
        )}
        <Button type="button" variant="secondary" size="sm" className="self-start" onClick={() => setLines((ls) => [...ls, newLine()])}>
          <Plus /> {t('Add item not in list')}
        </Button>
      </div>

      <div className="flex flex-col gap-4 lg:sticky lg:top-6 lg:self-start">
        <fieldset>
          <legend className="mb-1.5 text-sm font-medium">{t('Payment')}</legend>
          <div role="radiogroup" aria-label={t('Payment')} className="grid grid-cols-2 gap-2">
            {MODES.map((m) => (
              <button
                key={m}
                type="button"
                role="radio"
                aria-checked={mode === m}
                onClick={() => {
                  setMode(m);
                  setCredit(null);
                }}
                className={cn(
                  'h-11 rounded-lg border px-3 text-sm font-medium',
                  m === 'credit' && 'col-span-2',
                  mode === m ? 'border-navy-900 bg-navy-900 text-white' : 'border-line bg-surface hover:bg-navy-50',
                )}
              >
                {tx(SALE_MODE_LABELS[m])}
              </button>
            ))}
          </div>
        </fieldset>

        <Field id="sale-customer" label={t('Customer')} optional={mode !== 'credit'} hint={mode === 'credit' ? t('Required: the amount is added to their udhaar.') : undefined}>
          <CustomerPicker id="sale-customer" value={customer} onChange={(c) => { setCustomer(c); setCredit(null); }} />
        </Field>
        {!customer && mode !== 'credit' ? (
          <Field id="sale-buyer" label={t('Walk-in buyer name')} optional>
            <Input id="sale-buyer" maxLength={120} value={buyerName} onChange={(e) => setBuyerName(e.target.value)} />
          </Field>
        ) : null}
        {gstRegistered ? (
          <Field id="sale-gstin" label={t('Buyer GSTIN')} optional hint={t('For B2B invoices. A different state means IGST.')}>
            <Input id="sale-gstin" maxLength={15} className="uppercase" value={buyerGstin} onChange={(e) => setBuyerGstin(e.target.value)} />
          </Field>
        ) : null}
        {mode === 'credit' ? (
          <Field id="sale-due" label={t('Payment due')} optional hint={t("Defaults to the customer's payment terms.")}>
            <div className="flex flex-wrap gap-2">
              {[7, 15, 30].map((d) => {
                const v = addDays(today, d);
                return (
                  <button
                    key={d}
                    type="button"
                    aria-pressed={dueDate === v}
                    onClick={() => setDueDate(dueDate === v ? '' : v)}
                    className={cn('h-10 rounded-full border px-3 text-sm', dueDate === v ? 'border-navy-900 bg-navy-900 text-white' : 'border-line')}
                  >
                    {t('{n} days', { n: d })}
                  </button>
                );
              })}
              <input id="sale-due" type="date" min={today} value={dueDate} onChange={(e) => setDueDate(e.target.value)} className="h-10 rounded-full border border-line bg-surface px-3 text-sm" />
            </div>
          </Field>
        ) : null}
        <Field id="sale-notes" label={t('Notes')} optional>
          <Textarea id="sale-notes" maxLength={500} className="min-h-14" value={notes} onChange={(e) => setNotes(e.target.value)} />
        </Field>

        {credit && mode === 'credit' ? <CreditNotice credit={credit} /> : null}
        {needsReason ? (
          <Field id="sale-override" label={t('Reason to go over the limit')} hint={t('Saved in the audit log.')}>
            <Input id="sale-override" value={overrideReason} onChange={(e) => setOverrideReason(e.target.value)} />
          </Field>
        ) : null}

        <div className="rounded-xl border border-line bg-canvas p-4">
          <p className="mb-2 text-xs font-medium tracking-wide text-subtle uppercase">{t('Estimate')}</p>
          {estimate ? (
            <TaxTotals t={estimate} />
          ) : (
            <p className="text-sm text-muted">{lines.length ? t('Fill in quantity and price to see the total.') : t('No items yet.')}</p>
          )}
          <p className="mt-2 text-xs text-muted">{t('Final amounts are calculated when the invoice is issued.')}</p>
        </div>

        {error ? (
          <p role="alert" className="rounded-lg bg-danger-soft px-3 py-2 text-sm text-danger">
            {error}
          </p>
        ) : null}
        {alreadySaved ? (
          <Button type="button" variant="secondary" onClick={reset}>
            {t('Start a new sale')}
          </Button>
        ) : null}
        <Button type="submit" size="lg" loading={submit.isPending} disabled={blocked}>
          {estimate ? `${t('Issue invoice')} · ${inr(estimate.totalPaise)}` : t('Issue invoice')}
        </Button>
      </div>
    </form>
  );
}

function CreditNotice({ credit }: { credit: CreditDetails }) {
  const blocked = credit.decision === 'block' || (credit.decision === 'override_required' && !credit.canOverride);
  const Icon = blocked ? Ban : ShieldAlert;
  return (
    <div role="status" className={cn('rounded-xl border p-3.5 text-sm', blocked ? 'border-danger/25 bg-danger-soft text-danger' : 'border-pending/25 bg-pending-soft text-pending')}>
      <p className="flex items-center gap-2 font-semibold">
        <Icon className="size-4 shrink-0" aria-hidden />
        {credit.decision === 'block'
          ? t('Blocked by your credit policy')
          : credit.canOverride
            ? t('Over the credit limit — give a reason to continue')
            : t('Over the credit limit — ask a manager or owner')}
      </p>
      {credit.violations?.length ? (
        <ul className="mt-1.5 list-disc space-y-1 pl-6">
          {credit.violations.map((v) => (
            <li key={v.code}>{v.message}</li>
          ))}
        </ul>
      ) : null}
      {blocked ? <p className="mt-1.5">{t('Choose a different payment mode, or take cash.')}</p> : null}
    </div>
  );
}

/** Product combobox: type to search the catalogue, Enter or tap to add. */
function ProductSearch({ onPick }: { onPick: (p: ProductDto) => void }) {
  const { path, can } = useOrg();
  const [query, setQuery] = React.useState('');
  const [open, setOpen] = React.useState(false);
  const [active, setActive] = React.useState(0);
  const debounced = useDebounced(query.trim(), 200);
  const results = useQuery({
    queryKey: ['products', 'picker', debounced],
    queryFn: () => api<Paginated<ProductDto>>(path('products'), { query: { search: debounced, pageSize: 8 } }),
    enabled: open && can('products.read'),
    staleTime: 15_000,
  });
  const items = results.data?.items ?? [];
  const pick = (p: ProductDto) => {
    onPick(p);
    setQuery('');
    setActive(0);
    // Close so the list does not cover the item just added; typing again reopens it.
    setOpen(false);
  };
  if (!can('products.read')) return null;
  return (
    <div className="relative">
      <label htmlFor="product-search" className="mb-1.5 block text-sm font-medium">
        {t('Add product')}
      </label>
      <div className="relative">
        <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-subtle" aria-hidden />
        <Input
          id="product-search"
          role="combobox"
          aria-expanded={open && items.length > 0}
          aria-controls="product-search-list"
          aria-autocomplete="list"
          autoComplete="off"
          placeholder={t('Search by name or SKU')}
          className="pl-9"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setOpen(true);
            setActive(0);
          }}
          onFocus={() => setOpen(true)}
          onClick={() => setOpen(true)}
          onBlur={() => setTimeout(() => setOpen(false), 150)}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') {
              e.preventDefault();
              setActive((a) => Math.min(a + 1, items.length - 1));
            } else if (e.key === 'ArrowUp') {
              e.preventDefault();
              setActive((a) => Math.max(a - 1, 0));
            } else if (e.key === 'Enter' && items[active]) {
              e.preventDefault();
              pick(items[active]!);
            } else if (e.key === 'Escape') setOpen(false);
          }}
        />
        {query ? (
          <button type="button" aria-label={t('Clear search')} onClick={() => setQuery('')} className="absolute top-1/2 right-2 -translate-y-1/2 rounded p-1.5 text-subtle hover:bg-navy-50">
            <X className="size-4" />
          </button>
        ) : null}
      </div>
      {open && (items.length || (debounced && results.isFetched)) ? (
        <ul id="product-search-list" role="listbox" className="absolute z-20 mt-1 max-h-72 w-full overflow-y-auto rounded-xl border border-line bg-surface py-1 shadow-lg">
          {items.map((p, i) => (
            <li
              key={p.id}
              role="option"
              aria-selected={i === active}
              onMouseDown={(e) => {
                e.preventDefault();
                pick(p);
              }}
              onMouseEnter={() => setActive(i)}
              className={cn('flex cursor-pointer items-center justify-between gap-3 px-3 py-2.5 text-sm', i === active && 'bg-navy-50')}
            >
              <span className="min-w-0">
                <span className="block truncate font-medium">{p.name}</span>
                <span className="block text-xs text-muted">
                  {p.sku ? `${p.sku} · ` : ''}{t('per {unit}', { unit: p.unit })}
                  {p.gstRateBp ? ` · GST ${gstRateLabel(p.gstRateBp)}` : ''}
                </span>
              </span>
              <span className="num shrink-0 font-medium">{inr(p.salePricePaise, { compactWhole: false })}</span>
            </li>
          ))}
          {!items.length ? <li className="px-3 py-2.5 text-sm text-muted">{t('No product matches “{query}”. Use “Add item not in list”.', { query: debounced })}</li> : null}
        </ul>
      ) : null}
    </div>
  );
}
