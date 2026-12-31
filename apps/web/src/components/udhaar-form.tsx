'use client';

import * as React from 'react';
import { useFieldArray, useForm } from 'react-hook-form';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, Ban, CheckCircle2, ChevronDown, Plus, ShieldAlert, Trash2 } from 'lucide-react';
import type { CreateUdhaarResponse, CreditCheckResponse } from '@flowledger/contracts';
import { api, ApiError, errorMessage } from '@/lib/api';
import { useOrg } from '@/lib/session';
import { useSubmitKey } from '@/lib/submit-key';
import { addDays, cn, date, inr, rupeesToPaise } from '@/lib/utils';
import { Button } from './ui/button';
import { Field, Input, Textarea } from './ui/input';
import { CustomerPicker, useDebounced, usePickedCustomer, type PickedCustomer } from './customer-picker';
import { AckShare } from './ack-share';
import { l, t, tx } from '@/lib/i18n/translate';

interface Values {
  amount: string;
  description: string;
  dueDate: string;
  transactionDate: string;
  invoiceNumber: string;
  notes: string;
  overrideReason: string;
  items: { name: string; quantity: string; amount: string }[];
}

const DUE_CHIPS = [
  { days: 7, label: l('7 days') },
  { days: 15, label: l('15 days') },
  { days: 30, label: l('30 days') },
];

export function UdhaarForm({ initialCustomerId, onDone }: { initialCustomerId?: string | null; onDone?: () => void }) {
  const { path, today } = useOrg();
  const qc = useQueryClient();
  const [customer, setCustomer] = React.useState<PickedCustomer | null>(null);
  const [customerError, setCustomerError] = React.useState<string | null>(null);
  const [more, setMore] = React.useState(false);
  const [result, setResult] = React.useState<CreateUdhaarResponse | null>(null);
  const prefill = usePickedCustomer(initialCustomerId);

  React.useEffect(() => {
    if (prefill.data && !customer) {
      const c = prefill.data;
      setCustomer({ id: c.id, name: c.name, phone: c.phone, balancePaise: c.balancePaise });
    }
    // Only apply the prefill once.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [prefill.data]);

  const form = useForm<Values>({
    defaultValues: { amount: '', description: '', dueDate: '', transactionDate: '', invoiceNumber: '', notes: '', overrideReason: '', items: [] },
  });
  const items = useFieldArray({ control: form.control, name: 'items' });
  const amountStr = form.watch('amount');
  const dueDate = form.watch('dueDate');
  const amountPaise = rupeesToPaise(amountStr);
  const debouncedAmount = useDebounced(amountPaise, 350);

  const check = useQuery({
    queryKey: ['credit-check', customer?.id, debouncedAmount],
    queryFn: () =>
      api<CreditCheckResponse>(path('udhaar/credit-check'), { query: { customerId: customer!.id, amountPaise: debouncedAmount! } }),
    enabled: !!customer && !!debouncedAmount && debouncedAmount > 0,
    staleTime: 5_000,
  });
  const decision = check.data && debouncedAmount === amountPaise ? check.data : null;
  const blocked = decision?.decision === 'block' || (decision?.decision === 'override_required' && !decision.canOverride);
  const needsReason = decision?.decision === 'override_required' && decision.canOverride;

  const submitKey = useSubmitKey();
  const submit = useMutation({
    mutationFn: (body: object) => api<CreateUdhaarResponse>(path('udhaar'), { method: 'POST', body, headers: submitKey.headers() }),
    onSuccess: (res) => {
      submitKey.renew();
      setResult(res);
      qc.invalidateQueries({ queryKey: ['udhaar'] });
      qc.invalidateQueries({ queryKey: ['customers'] });
      qc.invalidateQueries({ queryKey: ['customer', res.entry.customerId] });
      qc.invalidateQueries({ queryKey: ['dashboard'] });
    },
  });

  const onSubmit = form.handleSubmit(async (v) => {
    form.clearErrors();
    setCustomerError(null);
    let ok = true;
    if (!customer) {
      setCustomerError(t('Choose or add a customer'));
      ok = false;
    }
    if (!amountPaise || amountPaise <= 0) {
      form.setError('amount', { message: t('Enter an amount like 850 or 850.50') });
      ok = false;
    }
    if (!v.description.trim()) {
      form.setError('description', { message: t('Add a short description') });
      ok = false;
    }
    const lineItems = v.items.map((it, i) => {
      const p = rupeesToPaise(it.amount);
      if (!it.name.trim()) {
        form.setError(`items.${i}.name`, { message: t('Item name needed') });
        ok = false;
      }
      if (!p) {
        form.setError(`items.${i}.amount`, { message: t('Enter amount') });
        ok = false;
      }
      return { name: it.name.trim(), quantity: it.quantity.trim() || '1', amountPaise: p ?? 0 };
    });
    if (ok && lineItems.length && amountPaise) {
      const sum = lineItems.reduce((s, i) => s + i.amountPaise, 0);
      if (sum !== amountPaise) {
        form.setError('amount', { message: t('Items add up to {sum}, but the amount is {amount}', { sum: inr(sum), amount: inr(amountPaise) }) });
        ok = false;
      }
    }
    if (needsReason && !v.overrideReason.trim()) {
      form.setError('overrideReason', { message: t('Give a reason for going over the limit') });
      ok = false;
    }
    if (!ok || !customer || !amountPaise) return;
    try {
      await submit.mutateAsync({
        customerId: customer.id,
        amountPaise,
        description: v.description.trim(),
        transactionDate: v.transactionDate || undefined,
        dueDate: v.dueDate || undefined,
        invoiceNumber: v.invoiceNumber || undefined,
        notes: v.notes || undefined,
        items: lineItems.length ? lineItems : undefined,
        overrideReason: v.overrideReason.trim() || undefined,
      });
    } catch (e) {
      if (e instanceof ApiError) {
        for (const [k, m] of Object.entries(e.fieldErrors)) form.setError(k as keyof Values, { message: m });
        if (e.code === 'CREDIT_LIMIT_OVERRIDE_REQUIRED' || e.code === 'CREDIT_LIMIT_BLOCKED') {
          qc.setQueryData(['credit-check', customer.id, amountPaise], e.details);
        }
      }
      form.setError('root', { message: errorMessage(e) });
    }
  });

  if (result) {
    return (
      <div className="flex flex-col items-center text-center">
        <div className="flex size-14 items-center justify-center rounded-full bg-positive-soft text-positive">
          <CheckCircle2 className="size-8" aria-hidden />
        </div>
        <p className="mt-3 text-lg font-semibold">{t('Udhaar recorded')}</p>
        <p className="num mt-1 text-3xl font-semibold tracking-tight">{inr(result.entry.amountPaise)}</p>
        <p className="mt-1 text-sm text-muted">
          {result.entry.customerName} · {result.entry.reference}
        </p>
        <p className="num mt-3 rounded-lg bg-navy-50 px-3 py-2 text-sm">
          {t('New balance:')} <strong>{inr(result.balanceAfterPaise)}</strong>
          {result.entry.dueDate ? <> · {t('due {date}', { date: date(result.entry.dueDate) })}</> : null}
        </p>
        <p className="mt-3 flex items-center gap-1.5 text-xs text-pending">
          <AlertTriangle className="size-3.5" aria-hidden /> {t('Not yet acknowledged by the customer')}
        </p>
        <div className="mt-5 w-full">
          <AckShare entryId={result.entry.id} customerPhone={customer?.phone ?? null} />
        </div>
        <div className="mt-3 flex w-full flex-col gap-2 sm:flex-row">
          <Button
            variant="secondary"
            className="flex-1"
            onClick={() => {
              setResult(null);
              form.reset();
              setCustomer(null);
              setMore(false);
            }}
          >
            <Plus /> {t('Record another')}
          </Button>
          {onDone ? (
            <Button variant="ghost" className="flex-1" onClick={onDone}>
              {t('Done')}
            </Button>
          ) : null}
        </div>
      </div>
    );
  }

  const { errors } = form.formState;
  return (
    <form onSubmit={onSubmit} noValidate className="flex flex-col gap-4">
      <Field id="udhaar-customer" label={t('Customer')} error={customerError ?? undefined}>
        <CustomerPicker id="udhaar-customer" value={customer} onChange={setCustomer} invalid={!!customerError} autoFocus={!initialCustomerId} />
      </Field>

      <Field id="udhaar-amount" label={t('Amount')} error={errors.amount?.message}>
        <div className="relative">
          <span className="pointer-events-none absolute top-1/2 left-4 -translate-y-1/2 text-2xl font-semibold text-subtle">₹</span>
          <input
            id="udhaar-amount"
            inputMode="decimal"
            autoComplete="off"
            placeholder="0"
            aria-invalid={!!errors.amount || undefined}
            className="num h-16 w-full rounded-xl border border-line bg-surface pr-4 pl-10 text-3xl font-semibold tracking-tight placeholder:text-line focus:border-navy-600 focus:ring-2 focus:ring-navy-100 focus:outline-none aria-[invalid=true]:border-danger"
            {...form.register('amount')}
            autoFocus={!!initialCustomerId}
          />
        </div>
      </Field>

      <Field id="udhaar-desc" label={t('Description')} error={errors.description?.message}>
        <Input id="udhaar-desc" placeholder={t('e.g. Grocery purchase')} maxLength={200} aria-invalid={!!errors.description} {...form.register('description')} />
      </Field>

      <fieldset>
        <legend className="mb-1.5 text-sm font-medium">
          {t('Expected payment')} <span className="font-normal text-subtle">({t('optional')})</span>
        </legend>
        <div className="flex flex-wrap gap-2">
          {DUE_CHIPS.map((c) => {
            const d = addDays(today, c.days);
            const active = dueDate === d;
            return (
              <button
                key={c.days}
                type="button"
                aria-pressed={active}
                onClick={() => form.setValue('dueDate', active ? '' : d)}
                className={cn(
                  'h-10 rounded-full border px-4 text-sm font-medium',
                  active ? 'border-navy-900 bg-navy-900 text-white' : 'border-line bg-surface hover:bg-navy-50',
                )}
              >
                {t('{n} days', { n: c.days })}
              </button>
            );
          })}
          <label className="sr-only" htmlFor="udhaar-due">
            {t('Pick expected payment date')}
          </label>
          <input
            id="udhaar-due"
            type="date"
            min={today}
            className="h-10 rounded-full border border-line bg-surface px-3 text-sm"
            {...form.register('dueDate')}
          />
        </div>
        {dueDate ? <p className="mt-1.5 text-sm text-muted">{t('Due {date}', { date: date(dueDate) })}</p> : null}
      </fieldset>

      <CreditPanel decision={decision} loading={check.isFetching && !decision} />

      {needsReason ? (
        <Field id="udhaar-override" label={t('Reason to go over the limit')} error={errors.overrideReason?.message} hint={t('This is saved in the audit log.')}>
          <Input id="udhaar-override" placeholder={t('e.g. Regular customer, festival purchase')} {...form.register('overrideReason')} />
        </Field>
      ) : null}

      <button
        type="button"
        onClick={() => setMore((m) => !m)}
        aria-expanded={more}
        className="flex h-10 items-center gap-1.5 self-start text-sm font-medium text-navy-700"
      >
        <ChevronDown className={cn('size-4 transition-transform', more && 'rotate-180')} aria-hidden /> {t('More details')}
      </button>

      {more ? (
        <div className="flex flex-col gap-4 rounded-xl border border-line bg-canvas/60 p-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field id="udhaar-txdate" label={t('Transaction date')} hint={t('Defaults to today.')}>
              <Input id="udhaar-txdate" type="date" max={today} {...form.register('transactionDate')} />
            </Field>
            <Field id="udhaar-invoice" label={t('Bill / invoice no.')} optional>
              <Input id="udhaar-invoice" maxLength={60} {...form.register('invoiceNumber')} />
            </Field>
          </div>
          <Field id="udhaar-notes" label={t('Notes')} optional>
            <Textarea id="udhaar-notes" maxLength={1000} {...form.register('notes')} />
          </Field>
          <div>
            <p className="mb-2 text-sm font-medium">
              {t('Items')} <span className="font-normal text-subtle">{t('(optional — line totals must add up to the amount)')}</span>
            </p>
            <div className="flex flex-col gap-2">
              {items.fields.map((f, i) => (
                <div key={f.id} className="grid grid-cols-[1fr_4.5rem_6.5rem_2.75rem] items-start gap-2">
                  <Input aria-label={t('Item {n} name', { n: i + 1 })} placeholder={t('Item')} aria-invalid={!!errors.items?.[i]?.name} {...form.register(`items.${i}.name`)} />
                  <Input aria-label={t('Item {n} quantity', { n: i + 1 })} placeholder={t('Qty')} inputMode="decimal" {...form.register(`items.${i}.quantity`)} />
                  <Input aria-label={t('Item {n} line total in rupees', { n: i + 1 })} placeholder="₹" inputMode="decimal" className="num" aria-invalid={!!errors.items?.[i]?.amount} {...form.register(`items.${i}.amount`)} />
                  <Button type="button" variant="ghost" size="icon" aria-label={t('Remove item {n}', { n: i + 1 })} onClick={() => items.remove(i)}>
                    <Trash2 />
                  </Button>
                </div>
              ))}
            </div>
            <Button type="button" variant="secondary" size="sm" className="mt-2" onClick={() => items.append({ name: '', quantity: '1', amount: '' })}>
              <Plus /> {t('Add item')}
            </Button>
          </div>
        </div>
      ) : null}

      {errors.root ? (
        <p role="alert" className="rounded-lg bg-danger-soft px-3 py-2 text-sm text-danger">
          {errors.root.message}
        </p>
      ) : null}

      <Button type="submit" size="lg" loading={submit.isPending || (prefill.isLoading && !customer)} disabled={blocked}>
        {amountPaise ? `${t('Record udhaar')} · ${inr(amountPaise)}` : t('Record udhaar')}
      </Button>
      <p className="text-center text-xs text-muted">{t('The entry will show as “not acknowledged” until your customer confirms it.')}</p>
    </form>
  );
}

function CreditPanel({ decision, loading }: { decision: CreditCheckResponse | null; loading: boolean }) {
  if (loading) return <p className="text-sm text-muted">{t('Checking credit limit…')}</p>;
  if (!decision) return null;
  if (decision.decision === 'allow') {
    const u = decision.projectedUtilization;
    if (u.level === 'approaching' || u.level === 'near') {
      return (
        <p role="status" className={cn('num rounded-lg px-3 py-2 text-sm', u.level === 'near' ? 'bg-danger-soft text-danger' : 'bg-pending-soft text-pending')}>
          {t('After this entry: {pct}% of the credit limit used', { pct: u.percent ?? 0 })} · {tx(u.label)}
          {decision.availableCreditPaise !== null ? ` · ${t('{amount} available', { amount: inr(decision.availableCreditPaise) })}` : ''}
        </p>
      );
    }
    return decision.availableCreditPaise !== null ? (
      <p className="num text-sm text-muted">
        {t('Within limit · balance after this entry {balance} · {amount} available', { balance: inr(decision.projectedBalancePaise), amount: inr(decision.availableCreditPaise) })}
      </p>
    ) : null;
  }
  const blocked = decision.decision === 'block' || (decision.decision === 'override_required' && !decision.canOverride);
  const Icon = blocked ? Ban : decision.decision === 'override_required' ? ShieldAlert : AlertTriangle;
  const title =
    decision.decision === 'block'
      ? t('Blocked by your credit policy')
      : decision.decision === 'override_required'
        ? decision.canOverride
          ? t('Over the credit limit — your approval is needed')
          : t('Over the credit limit — ask a manager or owner to record this')
        : t('This goes over the customer’s credit limit');
  return (
    <div
      role="status"
      className={cn('rounded-xl border p-3.5 text-sm', blocked ? 'border-danger/25 bg-danger-soft text-danger' : 'border-pending/25 bg-pending-soft text-pending')}
    >
      <p className="flex items-center gap-2 font-semibold">
        <Icon className="size-4 shrink-0" aria-hidden /> {title}
      </p>
      <ul className="mt-1.5 list-disc space-y-1 pl-6">
        {decision.violations.map((v) => (
          <li key={v.code}>{v.message}</li>
        ))}
      </ul>
      {decision.decision === 'warn' ? <p className="mt-1.5">{t('You can still record it. The warning is saved with the entry.')}</p> : null}
    </div>
  );
}
