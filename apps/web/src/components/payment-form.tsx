'use client';

import * as React from 'react';
import { useForm } from 'react-hook-form';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, Info } from 'lucide-react';
import { PAYMENT_METHODS, type CreatePaymentResponse, type Paginated, type UdhaarDto } from '@flowledger/contracts';
import { api, ApiError, errorMessage } from '@/lib/api';
import { useOrg } from '@/lib/session';
import { useSubmitKey } from '@/lib/submit-key';
import { cn, date, inr, METHOD_LABELS, paiseToInput, rupeesToPaise } from '@/lib/utils';
import { Button } from './ui/button';
import { Field, Input, Select, Textarea } from './ui/input';
import { CustomerPicker, usePickedCustomer, type PickedCustomer } from './customer-picker';
import { t, tx } from '@/lib/i18n/translate';

interface Values {
  amount: string;
  method: (typeof PAYMENT_METHODS)[number];
  paymentDate: string;
  externalReference: string;
  notes: string;
  discount: string;
}

export function PaymentForm({ initialCustomerId, onDone }: { initialCustomerId?: string | null; onDone?: () => void }) {
  const { path, today, can } = useOrg();
  const qc = useQueryClient();
  const [customer, setCustomer] = React.useState<PickedCustomer | null>(null);
  const [customerError, setCustomerError] = React.useState<string | null>(null);
  const [manual, setManual] = React.useState(false);
  const [alloc, setAlloc] = React.useState<Record<string, string>>({});
  const [result, setResult] = React.useState<CreatePaymentResponse | null>(null);
  const submitKey = useSubmitKey();
  const [settle, setSettle] = React.useState(false);
  const prefill = usePickedCustomer(initialCustomerId);

  React.useEffect(() => {
    if (prefill.data && !customer) {
      const c = prefill.data;
      setCustomer({ id: c.id, name: c.name, phone: c.phone, balancePaise: c.balancePaise });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [prefill.data]);

  const form = useForm<Values>({
    defaultValues: { amount: '', method: 'cash', paymentDate: '', externalReference: '', notes: '', discount: '' },
  });
  const amountPaise = rupeesToPaise(form.watch('amount'));
  const method = form.watch('method');
  const discountPaise = settle ? rupeesToPaise(form.watch('discount')) : null;

  const open = useQuery({
    queryKey: ['udhaar', 'open', customer?.id],
    queryFn: () =>
      api<Paginated<UdhaarDto>>(path('udhaar'), { query: { customerId: customer!.id, status: 'open', pageSize: 100 } }),
    enabled: !!customer && manual,
  });

  const submit = useMutation({
    mutationFn: (body: object) =>
      api<CreatePaymentResponse>(path('payments'), { method: 'POST', body, headers: submitKey.headers() }),
    onSuccess: (res) => {
      setResult(res);
      submitKey.renew();
      for (const k of [['payments'], ['udhaar'], ['customers'], ['customer', res.payment.customerId], ['dashboard'], ['promises']]) {
        qc.invalidateQueries({ queryKey: k });
      }
    },
  });

  const onSubmit = form.handleSubmit(async (v) => {
    form.clearErrors();
    setCustomerError(null);
    let ok = true;
    if (!customer) {
      setCustomerError(t('Choose a customer'));
      ok = false;
    }
    if (!amountPaise) {
      form.setError('amount', { message: t('Enter an amount like 500 or 500.50') });
      ok = false;
    }
    if (settle && v.discount.trim() && !discountPaise) {
      form.setError('discount', { message: t('Enter a valid amount') });
      ok = false;
    }
    let allocations: { creditTransactionId: string; amountPaise: number }[] | undefined;
    if (manual) {
      allocations = [];
      for (const [id, val] of Object.entries(alloc)) {
        if (!val.trim()) continue;
        const p = rupeesToPaise(val);
        if (!p) {
          form.setError('root', { message: t('Check the amounts entered against entries') });
          ok = false;
          continue;
        }
        allocations.push({ creditTransactionId: id, amountPaise: p });
      }
      const total = allocations.reduce((s, a) => s + a.amountPaise, 0);
      if (amountPaise && total > amountPaise) {
        form.setError('root', { message: t('You allocated {total} but the payment is {amount}', { total: inr(total), amount: inr(amountPaise) }) });
        ok = false;
      }
      if (!allocations.length) allocations = undefined;
    }
    if (!ok || !customer || !amountPaise) return;
    try {
      await submit.mutateAsync({
        customerId: customer.id,
        amountPaise,
        method: v.method,
        paymentDate: v.paymentDate || undefined,
        externalReference: v.externalReference.trim() || undefined,
        notes: v.notes.trim() || undefined,
        allocations,
        discountPaise: discountPaise || undefined,
      });
    } catch (e) {
      if (e instanceof ApiError) {
        for (const [k, m] of Object.entries(e.fieldErrors)) form.setError(k as keyof Values, { message: m });
      }
      form.setError('root', { message: errorMessage(e) });
    }
  });

  if (result) {
    const p = result.payment;
    return (
      <div className="flex flex-col items-center text-center">
        <div className="flex size-14 items-center justify-center rounded-full bg-positive-soft text-positive">
          <CheckCircle2 className="size-8" aria-hidden />
        </div>
        <p className="mt-3 text-lg font-semibold">{t('Payment recorded')}</p>
        <p className="num mt-1 text-3xl font-semibold tracking-tight text-positive">{inr(p.amountPaise)}</p>
        <p className="mt-1 text-sm text-muted">
          {p.customerName} · {tx(METHOD_LABELS[p.method])} · {p.reference}
        </p>
        {result.discount ? <p className="num mt-1 text-sm text-muted">{t('Discount of {amount} given', { amount: inr(result.discount.amountPaise) })}</p> : null}
        <p className="num mt-3 rounded-lg bg-navy-50 px-3 py-2 text-sm">
          {result.balanceAfterPaise > 0 ? (
            <>{t('Remaining balance:')} <strong>{inr(result.balanceAfterPaise)}</strong></>
          ) : result.balanceAfterPaise < 0 ? (
            <>{t('Advance held:')} <strong>{inr(-result.balanceAfterPaise)}</strong></>
          ) : (
            <strong>{t('Fully settled')}</strong>
          )}
        </p>
        {p.allocations.length ? (
          <ul className="mt-3 w-full divide-y divide-line rounded-lg border border-line text-left text-sm">
            {p.allocations.map((a) => (
              <li key={a.id} className="flex justify-between px-3 py-2">
                <span>{t('Applied to {ref}', { ref: a.creditReference })}</span>
                <span className="num">{inr(a.amountPaise)}</span>
              </li>
            ))}
          </ul>
        ) : null}
        <div className="mt-5 flex w-full flex-col gap-2 sm:flex-row">
          <Button
            variant="secondary"
            className="flex-1"
            onClick={() => {
              setResult(null);
              form.reset();
              setAlloc({});
              setManual(false);
              setSettle(false);
            }}
          >
            {t('Record another payment')}
          </Button>
          {onDone ? (
            <Button className="flex-1" onClick={onDone}>
              {t('Done')}
            </Button>
          ) : null}
        </div>
      </div>
    );
  }

  const { errors } = form.formState;
  const balance = customer?.balancePaise ?? null;
  return (
    <form onSubmit={onSubmit} noValidate className="flex flex-col gap-4">
      <Field id="pay-customer" label={t('Customer')} error={customerError ?? undefined}>
        <CustomerPicker
          id="pay-customer"
          value={customer}
          onChange={(c) => {
            setCustomer(c);
            setAlloc({});
            setSettle(false);
          }}
          invalid={!!customerError}
          autoFocus={!initialCustomerId}
        />
      </Field>

      <Field id="pay-amount" label={t('Amount received')} error={errors.amount?.message}>
        <div className="relative">
          <span className="pointer-events-none absolute top-1/2 left-4 -translate-y-1/2 text-2xl font-semibold text-subtle">₹</span>
          <input
            id="pay-amount"
            inputMode="decimal"
            autoComplete="off"
            placeholder="0"
            aria-invalid={!!errors.amount || undefined}
            className="num h-16 w-full rounded-xl border border-line bg-surface pr-4 pl-10 text-3xl font-semibold tracking-tight placeholder:text-line focus:border-navy-600 focus:ring-2 focus:ring-navy-100 focus:outline-none aria-[invalid=true]:border-danger"
            {...form.register('amount')}
          />
        </div>
      </Field>
      {customer && balance !== null ? (
        <div className="num -mt-2 flex flex-wrap gap-x-4 gap-y-1 text-sm text-muted">
          <span>{t('Current balance {amount}', { amount: inr(balance) })}</span>
          {amountPaise ? <span>{t('After this {amount}', { amount: inr(balance - amountPaise - (discountPaise ?? 0)) })}</span> : null}
          {balance > 0 ? (
            <button type="button" className="font-medium text-navy-700 hover:underline" onClick={() => form.setValue('amount', paiseToInput(balance))}>
              {t('Pay full balance')}
            </button>
          ) : null}
        </div>
      ) : null}
      {customer && amountPaise && balance !== null && amountPaise > balance ? (
        <p className="flex items-start gap-2 rounded-lg bg-info-soft px-3 py-2 text-sm text-info">
          <Info className="mt-0.5 size-4 shrink-0" aria-hidden />
          {balance > 0 ? t('{amount} more than the balance', { amount: inr(amountPaise - balance) }) : t('There is no balance due')} — {t('the extra is kept as an advance and applied to future udhaar automatically.')}
        </p>
      ) : null}

      {can('payments.waive') && balance !== null && amountPaise && amountPaise < balance ? (
        settle ? (
          <Field id="pay-discount" label={t('Discount on the rest')} hint={t('This part will not be collected. It is shown separately from money received.')} error={errors.discount?.message}>
            <Input id="pay-discount" inputMode="decimal" autoComplete="off" placeholder="₹" className="num" aria-invalid={!!errors.discount} {...form.register('discount')} />
          </Field>
        ) : (
          <button
            type="button"
            className="-mt-2 inline-flex min-h-11 items-center self-start text-sm font-medium text-navy-700 hover:underline"
            onClick={() => {
              form.setValue('discount', paiseToInput(balance - amountPaise));
              setSettle(true);
            }}
          >
            {t('Settle now and give the remaining {amount} as discount', { amount: inr(balance - amountPaise) })}
          </button>
        )
      ) : null}

      <div className="grid gap-4 sm:grid-cols-2">
        <Field id="pay-method" label={t('Method')}>
          <Select id="pay-method" {...form.register('method')}>
            {PAYMENT_METHODS.map((m) => (
              <option key={m} value={m}>
                {tx(METHOD_LABELS[m])}
              </option>
            ))}
          </Select>
        </Field>
        <Field id="pay-date" label={t('Payment date')} hint={t('Defaults to today.')}>
          <Input id="pay-date" type="date" max={today} {...form.register('paymentDate')} />
        </Field>
      </div>
      {method !== 'cash' ? (
        <Field
          id="pay-ref"
          label={method === 'upi' ? t('UPI reference (UTR)') : t('Reference number')}
          optional
          hint={t('Prevents the same transfer being recorded twice.')}
          error={errors.externalReference?.message}
        >
          <Input id="pay-ref" maxLength={80} autoComplete="off" {...form.register('externalReference')} />
        </Field>
      ) : null}
      <Field id="pay-notes" label={t('Notes')} optional>
        <Textarea id="pay-notes" maxLength={500} className="min-h-14" {...form.register('notes')} />
      </Field>

      {customer ? (
        <div>
          <label className="flex min-h-11 cursor-pointer items-center gap-3 text-sm">
            <input type="checkbox" className="size-5 accent-navy-900" checked={manual} onChange={(e) => setManual(e.target.checked)} />
            {t('Choose which entries this pays')}
            <span className="text-muted">{t('(otherwise oldest due first)')}</span>
          </label>
          {manual ? (
            <div className="mt-2 rounded-xl border border-line">
              {open.isLoading ? <p className="p-3 text-sm text-muted">{t('Loading open entries…')}</p> : null}
              {open.data && open.data.items.length === 0 ? <p className="p-3 text-sm text-muted">{t('No open entries for this customer.')}</p> : null}
              <ul className="divide-y divide-line">
                {open.data?.items.map((e) => (
                  <li key={e.id} className="flex items-center justify-between gap-3 px-3 py-2">
                    <div className="min-w-0 text-sm">
                      <p className="truncate font-medium">{e.description}</p>
                      <p className="num text-xs text-muted">
                        {e.reference} · {date(e.transactionDate)} · {t('{amount} left', { amount: inr(e.openPaise) })}
                      </p>
                    </div>
                    <Input
                      aria-label={t('Amount for {ref}', { ref: e.reference })}
                      inputMode="decimal"
                      placeholder="₹"
                      className="num h-10 w-28"
                      value={alloc[e.id] ?? ''}
                      onChange={(ev) => setAlloc((a) => ({ ...a, [e.id]: ev.target.value }))}
                    />
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </div>
      ) : null}

      {errors.root ? (
        <p role="alert" className={cn('rounded-lg bg-danger-soft px-3 py-2 text-sm text-danger')}>
          {errors.root.message}
        </p>
      ) : null}
      <Button type="submit" variant="positive" size="lg" loading={submit.isPending || (prefill.isLoading && !customer)}>
        {amountPaise ? `${t('Record payment')} · ${inr(amountPaise)}` : t('Record payment')}
      </Button>
      <p className="text-center text-xs text-muted">{t('Record a payment only after you have received the money.')}</p>
    </form>
  );
}
