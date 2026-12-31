'use client';

import * as React from 'react';
import { useForm } from 'react-hook-form';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import type { CustomerDetail, PromiseDto } from '@flowledger/contracts';
import { api, ApiError, errorMessage } from '@/lib/api';
import { useOrg } from '@/lib/session';
import { useSubmitKey } from '@/lib/submit-key';
import { addDays, inr, paiseToInput, rupeesToPaise } from '@/lib/utils';
import { Button } from './ui/button';
import { Field, Input, Select, Textarea } from './ui/input';
import { CustomerPicker, usePickedCustomer, type PickedCustomer } from './customer-picker';
import { t } from '@/lib/i18n/translate';

function invalidateCustomer(qc: ReturnType<typeof useQueryClient>, id?: string) {
  qc.invalidateQueries({ queryKey: ['customers'] });
  if (id) qc.invalidateQueries({ queryKey: ['customer', id] });
  qc.invalidateQueries({ queryKey: ['dashboard'] });
}

interface CustomerValues {
  name: string;
  phone: string;
  customerType: 'individual' | 'business';
  preferredLanguage: 'en' | 'hi' | 'pa';
  address: string;
  notes: string;
  customerReference: string;
  contactConsent: boolean;
  remindersEnabled: boolean;
  openingBalance: string;
  openingBalanceDueDate: string;
}

/** Create (name only is enough) or edit a customer. */
export function CustomerForm({ existing, onSaved }: { existing?: CustomerDetail; onSaved: (c: CustomerDetail) => void }) {
  const { path, can } = useOrg();
  const qc = useQueryClient();
  const submitKey = useSubmitKey();
  const [showMore, setShowMore] = React.useState(!!existing);
  const form = useForm<CustomerValues>({
    defaultValues: {
      name: existing?.name ?? '',
      phone: existing?.phone?.replace(/^\+91/, '') ?? '',
      customerType: existing?.customerType ?? 'individual',
      preferredLanguage: existing?.preferredLanguage ?? 'en',
      address: existing?.address ?? '',
      notes: existing?.notes ?? '',
      customerReference: existing?.customerReference ?? '',
      contactConsent: existing?.contactConsent ?? false,
      remindersEnabled: existing?.remindersEnabled ?? true,
      openingBalance: '',
      openingBalanceDueDate: '',
    },
  });
  const save = useMutation({
    mutationFn: (body: object) =>
      existing
        ? api<CustomerDetail>(path(`customers/${existing.id}`), { method: 'PATCH', body })
        : api<CustomerDetail>(path('customers'), { method: 'POST', body, headers: submitKey.headers() }),
    onSuccess: (c) => {
      submitKey.renew();
      invalidateCustomer(qc, c.id);
      toast.success(existing ? t('Customer updated') : t('Added {name}', { name: c.name }));
      onSaved(c);
    },
  });

  const onSubmit = form.handleSubmit(async (v) => {
    form.clearErrors();
    if (!v.name.trim()) return form.setError('name', { message: t('Name is required') });
    const opening = v.openingBalance.trim() ? rupeesToPaise(v.openingBalance) : 0;
    if (opening === null) return form.setError('openingBalance', { message: t('Enter a valid amount') });
    const body: Record<string, unknown> = {
      name: v.name.trim(),
      phone: v.phone.trim() || (existing ? null : undefined),
      customerType: v.customerType,
      preferredLanguage: v.preferredLanguage,
      address: v.address.trim() || (existing ? null : undefined),
      notes: v.notes.trim() || (existing ? null : undefined),
      customerReference: v.customerReference.trim() || (existing ? null : undefined),
      contactConsent: v.contactConsent,
    };
    if (existing) body.remindersEnabled = v.remindersEnabled;
    else if (opening > 0) {
      body.openingBalancePaise = opening;
      body.openingBalanceDueDate = v.openingBalanceDueDate || undefined;
    }
    try {
      await save.mutateAsync(body);
    } catch (e) {
      if (e instanceof ApiError) for (const [k, m] of Object.entries(e.fieldErrors)) form.setError(k as keyof CustomerValues, { message: m });
      form.setError('root', { message: errorMessage(e) });
    }
  });

  const { errors } = form.formState;
  return (
    <form onSubmit={onSubmit} noValidate className="flex flex-col gap-4">
      <Field id="c-name" label={t('Name')} error={errors.name?.message}>
        <Input id="c-name" autoFocus maxLength={120} aria-invalid={!!errors.name} {...form.register('name')} />
      </Field>
      <Field id="c-phone" label={t('Mobile number')} optional hint={t('Needed for reminders and OTP confirmation. You can add it later.')} error={errors.phone?.message}>
        <div className="flex">
          <span className="flex h-11 items-center rounded-l-lg border border-r-0 border-line bg-canvas px-3 text-sm text-muted">+91</span>
          <Input id="c-phone" type="tel" inputMode="numeric" autoComplete="tel-national" className="rounded-l-none" aria-invalid={!!errors.phone} {...form.register('phone')} />
        </div>
      </Field>
      {!showMore ? (
        <button type="button" className="self-start text-sm font-medium text-navy-700" onClick={() => setShowMore(true)}>
          + {t('Opening balance, address, notes…')}
        </button>
      ) : (
        <>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field id="c-type" label={t('Type')}>
              <Select id="c-type" {...form.register('customerType')}>
                <option value="individual">{t('Individual')}</option>
                <option value="business">{t('Business')}</option>
              </Select>
            </Field>
            <Field id="c-lang" label={t('Message language')}>
              <Select id="c-lang" {...form.register('preferredLanguage')}>
                <option value="en">{t('English')}</option>
                <option value="hi">हिन्दी (Hindi)</option>
                <option value="pa">ਪੰਜਾਬੀ (Punjabi)</option>
              </Select>
            </Field>
          </div>
          <Field id="c-ref" label={t('Your customer code')} optional error={errors.customerReference?.message}>
            <Input id="c-ref" maxLength={60} {...form.register('customerReference')} />
          </Field>
          <Field id="c-addr" label={t('Address')} optional>
            <Textarea id="c-addr" maxLength={300} className="min-h-14" {...form.register('address')} />
          </Field>
          <Field id="c-notes" label={t('Notes')} optional>
            <Textarea id="c-notes" maxLength={1000} className="min-h-14" {...form.register('notes')} />
          </Field>
          {!existing && can('udhaar.create') ? (
            <>
            <Field id="c-opening" label={t('Opening balance (already owed)')} optional hint={t('Carry over what they owe from your old register.')} error={errors.openingBalance?.message}>
              <Input id="c-opening" inputMode="decimal" placeholder="₹ 0" className="num" {...form.register('openingBalance')} />
            </Field>
            {form.watch('openingBalance').trim() ? (
              <Field id="c-opening-due" label={t('When should this be paid?')} optional hint={t('Without a date, the old balance is never shown as overdue.')} error={errors.openingBalanceDueDate?.message}>
                <Input id="c-opening-due" type="date" {...form.register('openingBalanceDueDate')} />
              </Field>
            ) : null}
            </>
          ) : null}
        </>
      )}
      <label className="flex min-h-11 cursor-pointer items-start gap-3 text-sm">
        <input type="checkbox" className="mt-0.5 size-5 accent-navy-900" {...form.register('contactConsent')} />
        <span>
          {t('Customer agreed to receive payment reminders by SMS/WhatsApp')}
          <span className="block text-xs text-muted">{t('Reminders are only sent with consent.')}</span>
        </span>
      </label>
      {existing ? (
        <label className="flex min-h-11 cursor-pointer items-center gap-3 text-sm">
          <input type="checkbox" className="size-5 accent-navy-900" {...form.register('remindersEnabled')} />
          {t('Automatic reminders on for this customer')}
        </label>
      ) : null}
      {errors.root ? (
        <p role="alert" className="rounded-lg bg-danger-soft px-3 py-2 text-sm text-danger">
          {errors.root.message}
        </p>
      ) : null}
      <Button type="submit" size="lg" loading={save.isPending}>
        {existing ? t('Save changes') : t('Add customer')}
      </Button>
    </form>
  );
}

export function CreditLimitsForm({ customer, onSaved }: { customer: CustomerDetail; onSaved: () => void }) {
  const { path } = useOrg();
  const qc = useQueryClient();
  const form = useForm({
    defaultValues: {
      limit: customer.creditLimitPaise !== null ? paiseToInput(customer.creditLimitPaise) : '',
      maxOverdueDays: customer.maxOverdueDays?.toString() ?? '',
      maxOpenEntries: customer.maxOpenEntries?.toString() ?? '',
      paymentTermsDays: customer.paymentTermsDays?.toString() ?? '',
    },
  });
  const save = useMutation({
    mutationFn: (body: object) => api<CustomerDetail>(path(`customers/${customer.id}/credit-limits`), { method: 'PUT', body }),
    onSuccess: () => {
      invalidateCustomer(qc, customer.id);
      toast.success(t('Credit limits saved'));
      onSaved();
    },
  });
  const intOrNull = (s: string) => (s.trim() === '' ? null : /^\d+$/.test(s.trim()) ? Number(s.trim()) : NaN);
  const onSubmit = form.handleSubmit(async (v) => {
    form.clearErrors();
    const limit = v.limit.trim() === '' ? null : rupeesToPaise(v.limit);
    if (limit === null && v.limit.trim() !== '') return form.setError('limit', { message: t('Enter a valid amount') });
    const body = {
      creditLimitPaise: limit,
      maxOverdueDays: intOrNull(v.maxOverdueDays),
      maxOpenEntries: intOrNull(v.maxOpenEntries),
      paymentTermsDays: intOrNull(v.paymentTermsDays),
    };
    for (const [k, val] of Object.entries(body)) {
      if (typeof val === 'number' && Number.isNaN(val)) return form.setError(k === 'creditLimitPaise' ? 'limit' : (k as 'maxOverdueDays'), { message: t('Enter a whole number') });
    }
    try {
      await save.mutateAsync(body);
    } catch (e) {
      form.setError('root', { message: errorMessage(e) });
    }
  });
  const { errors } = form.formState;
  return (
    <form onSubmit={onSubmit} noValidate className="flex flex-col gap-4">
      <p className="text-sm text-muted">{t('Leave a field empty for no limit. What happens when a limit is crossed is set in Settings (warn, require approval, or block).')}</p>
      <Field id="cl-limit" label={t('Maximum outstanding')} hint={t('Current balance {amount}', { amount: inr(customer.balancePaise) })} error={errors.limit?.message}>
        <Input id="cl-limit" inputMode="decimal" placeholder={t('₹ no limit')} className="num" {...form.register('limit')} />
      </Field>
      <div className="grid gap-4 sm:grid-cols-3">
        <Field id="cl-days" label={t('Max days overdue')} error={errors.maxOverdueDays?.message}>
          <Input id="cl-days" inputMode="numeric" {...form.register('maxOverdueDays')} />
        </Field>
        <Field id="cl-open" label={t('Max open entries')} error={errors.maxOpenEntries?.message}>
          <Input id="cl-open" inputMode="numeric" {...form.register('maxOpenEntries')} />
        </Field>
        <Field id="cl-terms" label={t('Payment terms (days)')} error={errors.paymentTermsDays?.message}>
          <Input id="cl-terms" inputMode="numeric" {...form.register('paymentTermsDays')} />
        </Field>
      </div>
      {errors.root ? <p role="alert" className="rounded-lg bg-danger-soft px-3 py-2 text-sm text-danger">{errors.root.message}</p> : null}
      <Button type="submit" loading={save.isPending}>
        {t('Save limits')}
      </Button>
    </form>
  );
}

export function PromiseForm({ initialCustomerId, onSaved }: { initialCustomerId?: string | null; onSaved: (p: PromiseDto) => void }) {
  const { path, today } = useOrg();
  const qc = useQueryClient();
  const [customer, setCustomer] = React.useState<PickedCustomer | null>(null);
  const [customerError, setCustomerError] = React.useState<string | null>(null);
  const prefill = usePickedCustomer(initialCustomerId);
  React.useEffect(() => {
    if (prefill.data && !customer) {
      const c = prefill.data;
      setCustomer({ id: c.id, name: c.name, phone: c.phone, balancePaise: c.balancePaise });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [prefill.data]);
  const form = useForm({ defaultValues: { amount: '', promisedDate: addDays(today, 7), notes: '' } });
  const save = useMutation({
    mutationFn: (body: object) => api<PromiseDto>(path('promises'), { method: 'POST', body }),
    onSuccess: (p) => {
      qc.invalidateQueries({ queryKey: ['promises'] });
      invalidateCustomer(qc, p.customerId);
      toast.success(t('Promise recorded'));
      onSaved(p);
    },
  });
  const onSubmit = form.handleSubmit(async (v) => {
    form.clearErrors();
    setCustomerError(null);
    const amt = rupeesToPaise(v.amount);
    if (!customer) setCustomerError(t('Choose a customer'));
    if (!amt) form.setError('amount', { message: t('Enter the promised amount') });
    if (!v.promisedDate) form.setError('promisedDate', { message: t('Choose a date') });
    if (!customer || !amt || !v.promisedDate) return;
    try {
      await save.mutateAsync({ customerId: customer.id, promisedAmountPaise: amt, promisedDate: v.promisedDate, notes: v.notes.trim() || undefined });
    } catch (e) {
      form.setError('root', { message: errorMessage(e) });
    }
  });
  const { errors } = form.formState;
  return (
    <form onSubmit={onSubmit} noValidate className="flex flex-col gap-4">
      <Field id="pr-customer" label={t('Customer')} error={customerError ?? undefined}>
        <CustomerPicker id="pr-customer" value={customer} onChange={setCustomer} invalid={!!customerError} autoFocus={!initialCustomerId} />
      </Field>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field id="pr-amount" label={t('Promised amount')} error={errors.amount?.message}>
          <Input id="pr-amount" inputMode="decimal" placeholder="₹" className="num" {...form.register('amount')} />
        </Field>
        <Field id="pr-date" label={t('Promised by')} error={errors.promisedDate?.message}>
          <Input id="pr-date" type="date" min={today} {...form.register('promisedDate')} />
        </Field>
      </div>
      <Field id="pr-notes" label={t('Notes')} optional>
        <Textarea id="pr-notes" maxLength={500} className="min-h-14" {...form.register('notes')} />
      </Field>
      <p className="text-xs text-muted">{t('If it isn’t paid by this date, you’ll see it as missed. A missed promise is a reminder to follow up, nothing more.')}</p>
      {errors.root ? <p role="alert" className="rounded-lg bg-danger-soft px-3 py-2 text-sm text-danger">{errors.root.message}</p> : null}
      <Button type="submit" loading={save.isPending || (prefill.isLoading && !customer)}>
        {t('Save promise')}
      </Button>
    </form>
  );
}
