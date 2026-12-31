'use client';

import * as React from 'react';
import { useFieldArray, useForm } from 'react-hook-form';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, Info, Loader2, Plus, Search, Trash2, X } from 'lucide-react';
import { toast } from 'sonner';
import {
  EXPENSE_CATEGORIES,
  PAYMENT_METHODS,
  type BillDto,
  type ExpenseDto,
  type Paginated,
  type RecurringExpenseDto,
  type SupplierDetail,
  type SupplierPaymentDto,
  type SupplierSummary,
} from '@flowledger/contracts';
import { api, ApiError, errorMessage } from '@/lib/api';
import { useOrg } from '@/lib/session';
import { useSubmitKey } from '@/lib/submit-key';
import {
  addDays,
  cn,
  date,
  EXPENSE_CATEGORY_LABELS,
  inr,
  METHOD_LABELS,
  MONEY_OUT_KEYS,
  paiseToInput,
  rupeesToPaise,
} from '@/lib/utils';
import { useDebounced } from './customer-picker';
import { Button } from './ui/button';
import { Field, Input, Select, Textarea } from './ui/input';
import { t, tx } from '@/lib/i18n/translate';

export function useInvalidateMoneyOut() {
  const qc = useQueryClient();
  return () => {
    for (const k of MONEY_OUT_KEYS) qc.invalidateQueries({ queryKey: [...k] });
  };
}

function RupeeInput({ id, invalid, ...props }: React.InputHTMLAttributes<HTMLInputElement> & { id: string; invalid?: boolean }) {
  return (
    <div className="relative">
      <span className="pointer-events-none absolute top-1/2 left-4 -translate-y-1/2 text-2xl font-semibold text-subtle">₹</span>
      <input
        id={id}
        inputMode="decimal"
        autoComplete="off"
        placeholder="0"
        aria-invalid={invalid || undefined}
        className="num h-14 w-full rounded-xl border border-line bg-surface pr-4 pl-10 text-2xl font-semibold tracking-tight placeholder:text-line focus:border-navy-600 focus:ring-2 focus:ring-navy-100 focus:outline-none aria-[invalid=true]:border-danger"
        {...props}
      />
    </div>
  );
}

function RootError({ message }: { message?: string }) {
  if (!message) return null;
  return (
    <p role="alert" className="rounded-lg bg-danger-soft px-3 py-2 text-sm text-danger">
      {message}
    </p>
  );
}

// ------------------------------------------------------------------ Supplier picker

export interface PickedSupplier {
  id: string;
  name: string;
  payablePaise: number;
}

export function usePickedSupplier(supplierId: string | null | undefined) {
  const { path } = useOrg();
  return useQuery({
    queryKey: ['supplier', supplierId],
    queryFn: () => api<SupplierDetail>(path(`suppliers/${supplierId}`)),
    enabled: !!supplierId,
  });
}

/** Searchable supplier combobox with inline "add new supplier by name". */
export function SupplierPicker({
  id,
  value,
  onChange,
  invalid,
  autoFocus,
}: {
  id: string;
  value: PickedSupplier | null;
  onChange: (s: PickedSupplier | null) => void;
  invalid?: boolean;
  autoFocus?: boolean;
}) {
  const { path, can } = useOrg();
  const invalidate = useInvalidateMoneyOut();
  const [query, setQuery] = React.useState('');
  const [open, setOpen] = React.useState(false);
  const [active, setActive] = React.useState(0);
  const debounced = useDebounced(query.trim(), 200);
  const listId = `${id}-list`;

  const results = useQuery({
    queryKey: ['suppliers', 'picker', debounced],
    queryFn: () => api<Paginated<SupplierSummary>>(path('suppliers'), { query: { search: debounced, pageSize: 8 } }),
    enabled: open && !value,
    staleTime: 10_000,
  });
  const create = useMutation({
    mutationFn: (name: string) => api<SupplierDetail>(path('suppliers'), { method: 'POST', body: { name } }),
    onSuccess: (s) => {
      invalidate();
      toast.success(t('Added supplier {name}', { name: s.name }));
      onChange({ id: s.id, name: s.name, payablePaise: s.payablePaise });
      setQuery('');
      setOpen(false);
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const items = results.data?.items ?? [];
  const canCreate = can('suppliers.write') && query.trim().length > 0;
  const optionCount = items.length + (canCreate ? 1 : 0);

  if (value) {
    return (
      <div className="flex h-12 items-center justify-between gap-3 rounded-lg border border-line bg-navy-50/50 px-3">
        <div className="min-w-0">
          <p className="truncate text-[15px] font-medium">{value.name}</p>
          <p className="num text-xs text-muted">
            {value.payablePaise > 0 ? t('You owe {amount}', { amount: inr(value.payablePaise) }) : value.payablePaise < 0 ? t('Advance paid {amount}', { amount: inr(-value.payablePaise) }) : t('Nothing owed')}
          </p>
        </div>
        <button
          type="button"
          onClick={() => onChange(null)}
          className="flex size-9 shrink-0 items-center justify-center rounded-lg text-muted hover:bg-navy-100"
          aria-label={t('Change supplier (currently {name})', { name: value.name })}
        >
          <X className="size-4" />
        </button>
      </div>
    );
  }

  const choose = (i: number) => {
    if (i < items.length) {
      const s = items[i]!;
      onChange({ id: s.id, name: s.name, payablePaise: s.payablePaise });
      setOpen(false);
      setQuery('');
    } else if (canCreate) {
      create.mutate(query.trim());
    }
  };

  return (
    <div className="relative">
      <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-subtle" aria-hidden />
      <input
        id={id}
        role="combobox"
        aria-expanded={open}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-invalid={invalid || undefined}
        aria-activedescendant={open && optionCount ? `${id}-opt-${active}` : undefined}
        autoComplete="off"
        autoFocus={autoFocus}
        placeholder={t('Search supplier, or type a new name')}
        value={query}
        onChange={(e) => {
          setQuery(e.target.value);
          setOpen(true);
          setActive(0);
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => setTimeout(() => setOpen(false), 150)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') {
            e.preventDefault();
            setOpen(true);
            setActive((a) => Math.min(a + 1, Math.max(optionCount - 1, 0)));
          } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            setActive((a) => Math.max(a - 1, 0));
          } else if (e.key === 'Enter' && open && optionCount) {
            e.preventDefault();
            choose(active);
          } else if (e.key === 'Escape') {
            setOpen(false);
          }
        }}
        className={cn(
          'h-12 w-full rounded-lg border border-line bg-surface pr-3 pl-9 text-[15px] placeholder:text-subtle focus:border-navy-600 focus:ring-2 focus:ring-navy-100 focus:outline-none',
          invalid && 'border-danger',
        )}
      />
      {open ? (
        <ul id={listId} role="listbox" className="absolute inset-x-0 top-full z-50 mt-1 max-h-72 overflow-y-auto rounded-xl border border-line bg-surface p-1 shadow-lg">
          {results.isLoading ? (
            <li className="flex items-center gap-2 px-3 py-3 text-sm text-muted">
              <Loader2 className="size-4 animate-spin" /> {t('Searching…')}
            </li>
          ) : null}
          {items.map((s, i) => (
            <li
              key={s.id}
              id={`${id}-opt-${i}`}
              role="option"
              aria-selected={active === i}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => choose(i)}
              onMouseEnter={() => setActive(i)}
              className={cn('flex cursor-pointer items-center justify-between gap-3 rounded-lg px-3 py-2.5', active === i && 'bg-navy-50')}
            >
              <span className="min-w-0">
                <span className="block truncate text-sm font-medium">{s.name}</span>
                {s.gstin ? <span className="block text-xs text-muted">GSTIN {s.gstin}</span> : null}
              </span>
              <span className="num shrink-0 text-sm text-muted">{s.payablePaise !== 0 ? inr(s.payablePaise) : '—'}</span>
            </li>
          ))}
          {!results.isLoading && items.length === 0 && !canCreate ? <li className="px-3 py-3 text-sm text-muted">{t('No suppliers found.')}</li> : null}
          {canCreate ? (
            <li
              id={`${id}-opt-${items.length}`}
              role="option"
              aria-selected={active === items.length}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => choose(items.length)}
              onMouseEnter={() => setActive(items.length)}
              className={cn('flex cursor-pointer items-center gap-2 rounded-lg px-3 py-2.5 text-sm font-medium text-navy-700', active === items.length && 'bg-navy-50')}
            >
              {create.isPending ? <Loader2 className="size-4 animate-spin" /> : <Plus className="size-4" />}
              {t('Add new supplier “{name}”', { name: query.trim() })}
            </li>
          ) : null}
        </ul>
      ) : null}
    </div>
  );
}

// ------------------------------------------------------------------ Supplier form (create / edit)

interface SupplierValues {
  name: string;
  phone: string;
  gstin: string;
  paymentTermsDays: string;
  address: string;
  notes: string;
}

export function SupplierForm({ existing, onSaved }: { existing?: SupplierDetail; onSaved: (s: SupplierDetail) => void }) {
  const { path } = useOrg();
  const invalidate = useInvalidateMoneyOut();
  const form = useForm<SupplierValues>({
    defaultValues: {
      name: existing?.name ?? '',
      phone: existing?.phone?.replace(/^\+91/, '') ?? '',
      gstin: existing?.gstin ?? '',
      paymentTermsDays: existing?.paymentTermsDays != null ? String(existing.paymentTermsDays) : '',
      address: existing?.address ?? '',
      notes: existing?.notes ?? '',
    },
  });
  const save = useMutation({
    mutationFn: (body: object) =>
      existing
        ? api<SupplierDetail>(path(`suppliers/${existing.id}`), { method: 'PATCH', body })
        : api<SupplierDetail>(path('suppliers'), { method: 'POST', body }),
  });
  const onSubmit = form.handleSubmit(async (v) => {
    form.clearErrors();
    if (!v.name.trim()) return form.setError('name', { message: t('Name is required') });
    const terms = v.paymentTermsDays.trim();
    if (terms && !/^\d{1,3}$/.test(terms)) return form.setError('paymentTermsDays', { message: t('Enter days, e.g. 15') });
    const body: Record<string, unknown> = {
      name: v.name.trim(),
      phone: v.phone.trim() || (existing ? null : undefined),
      gstin: v.gstin.trim() || (existing ? null : undefined),
      paymentTermsDays: terms ? Number(terms) : null,
      address: v.address.trim() || (existing ? null : undefined),
      notes: v.notes.trim() || (existing ? null : undefined),
    };
    try {
      const s = await save.mutateAsync(body);
      invalidate();
      toast.success(existing ? t('Supplier updated') : t('{name} added', { name: s.name }));
      onSaved(s);
    } catch (e) {
      if (e instanceof ApiError) for (const [k, m] of Object.entries(e.fieldErrors)) form.setError(k as keyof SupplierValues, { message: m });
      form.setError('root', { message: errorMessage(e) });
    }
  });
  const { errors } = form.formState;
  return (
    <form onSubmit={onSubmit} noValidate className="flex flex-col gap-4">
      <Field id="sup-name" label={t('Supplier name')} error={errors.name?.message}>
        <Input id="sup-name" autoFocus maxLength={160} aria-invalid={!!errors.name} {...form.register('name')} />
      </Field>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field id="sup-phone" label={t('Mobile')} optional error={errors.phone?.message}>
          <Input id="sup-phone" inputMode="tel" placeholder="98765 43210" aria-invalid={!!errors.phone} {...form.register('phone')} />
        </Field>
        <Field id="sup-terms" label={t('Payment terms (days)')} optional hint={t('Sets the due date of new bills.')} error={errors.paymentTermsDays?.message}>
          <Input id="sup-terms" inputMode="numeric" placeholder="e.g. 15" aria-invalid={!!errors.paymentTermsDays} {...form.register('paymentTermsDays')} />
        </Field>
      </div>
      <Field id="sup-gstin" label="GSTIN" optional hint={t('15 characters, e.g. 03AABCU9603R1ZX')} error={errors.gstin?.message}>
        <Input id="sup-gstin" className="uppercase" maxLength={15} autoComplete="off" aria-invalid={!!errors.gstin} {...form.register('gstin')} />
      </Field>
      <Field id="sup-address" label={t('Address')} optional>
        <Textarea id="sup-address" maxLength={300} className="min-h-14" {...form.register('address')} />
      </Field>
      <Field id="sup-notes" label={t('Notes')} optional>
        <Textarea id="sup-notes" maxLength={1000} className="min-h-14" {...form.register('notes')} />
      </Field>
      <RootError message={errors.root?.message} />
      <Button type="submit" size="lg" loading={save.isPending}>
        {existing ? t('Save changes') : t('Add supplier')}
      </Button>
    </form>
  );
}

// ------------------------------------------------------------------ Bill form

interface BillValues {
  amount: string;
  billNumber: string;
  billDate: string;
  dueDate: string;
  description: string;
  notes: string;
  items: { name: string; quantity: string; amount: string }[];
}

const DUE_CHIPS = [7, 15, 30];

export function BillForm({ initialSupplierId, onDone }: { initialSupplierId?: string | null; onDone: (b: BillDto) => void }) {
  const { path, today } = useOrg();
  const invalidate = useInvalidateMoneyOut();
  const [supplier, setSupplier] = React.useState<PickedSupplier | null>(null);
  const [supplierError, setSupplierError] = React.useState<string | null>(null);
  const [showItems, setShowItems] = React.useState(false);
  const prefill = usePickedSupplier(initialSupplierId);
  React.useEffect(() => {
    if (prefill.data && !supplier) setSupplier({ id: prefill.data.id, name: prefill.data.name, payablePaise: prefill.data.payablePaise });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [prefill.data]);

  const form = useForm<BillValues>({ defaultValues: { amount: '', billNumber: '', billDate: '', dueDate: '', description: '', notes: '', items: [] } });
  const items = useFieldArray({ control: form.control, name: 'items' });
  const amountPaise = rupeesToPaise(form.watch('amount'));
  const billDate = form.watch('billDate') || today;
  const dueDate = form.watch('dueDate');
  const submitKey = useSubmitKey();
  const save = useMutation({ mutationFn: (body: object) => api<BillDto>(path('payables/bills'), { method: 'POST', body, headers: submitKey.headers() }) });

  const onSubmit = form.handleSubmit(async (v) => {
    form.clearErrors();
    setSupplierError(null);
    let ok = true;
    if (!supplier) {
      setSupplierError(t('Choose a supplier'));
      ok = false;
    }
    if (!amountPaise) {
      form.setError('amount', { message: t('Enter the bill total, e.g. 42500') });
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
    if (ok && lineItems.length && amountPaise && lineItems.reduce((s, i) => s + i.amountPaise, 0) !== amountPaise) {
      form.setError('root', { message: t('Items add up to {items}, but the bill total is {total}', { items: inr(lineItems.reduce((s, i) => s + i.amountPaise, 0)), total: inr(amountPaise) }) });
      ok = false;
    }
    if (!ok || !supplier || !amountPaise) return;
    try {
      const b = await save.mutateAsync({
        supplierId: supplier.id,
        amountPaise,
        billNumber: v.billNumber.trim() || undefined,
        billDate: v.billDate || undefined,
        dueDate: v.dueDate || undefined,
        description: v.description.trim(),
        notes: v.notes.trim() || undefined,
        items: lineItems.length ? lineItems : undefined,
      });
      submitKey.renew();
      invalidate();
      toast.success(t('Bill {ref} recorded', { ref: b.reference }));
      onDone(b);
    } catch (e) {
      if (e instanceof ApiError) for (const [k, m] of Object.entries(e.fieldErrors)) form.setError(k as keyof BillValues, { message: m });
      form.setError('root', { message: errorMessage(e) });
    }
  });

  const { errors } = form.formState;
  return (
    <form onSubmit={onSubmit} noValidate className="flex flex-col gap-4">
      <Field id="bill-supplier" label={t('Supplier')} error={supplierError ?? undefined}>
        <SupplierPicker id="bill-supplier" value={supplier} onChange={setSupplier} invalid={!!supplierError} autoFocus={!initialSupplierId} />
      </Field>
      <Field id="bill-amount" label={t('Bill total')} error={errors.amount?.message}>
        <RupeeInput id="bill-amount" invalid={!!errors.amount} {...form.register('amount')} />
      </Field>
      <Field id="bill-desc" label={t('Description')} error={errors.description?.message}>
        <Input id="bill-desc" placeholder={t('e.g. FMCG stock')} maxLength={200} aria-invalid={!!errors.description} {...form.register('description')} />
      </Field>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field id="bill-no" label={t('Supplier’s bill no.')} optional hint={t('Prevents recording the same paper bill twice.')}>
          <Input id="bill-no" maxLength={60} autoComplete="off" {...form.register('billNumber')} />
        </Field>
        <Field id="bill-date" label={t('Bill date')} hint={t('Defaults to today.')}>
          <Input id="bill-date" type="date" max={today} {...form.register('billDate')} />
        </Field>
      </div>
      <fieldset>
        <legend className="mb-1.5 text-sm font-medium">
          {t('Due date')} <span className="font-normal text-subtle">({t('optional — otherwise from supplier terms')})</span>
        </legend>
        <div className="flex flex-wrap gap-2">
          {DUE_CHIPS.map((days) => {
            const d = addDays(billDate, days);
            const active = dueDate === d;
            return (
              <button
                key={days}
                type="button"
                aria-pressed={active}
                onClick={() => form.setValue('dueDate', active ? '' : d)}
                className={cn('h-10 rounded-full border px-4 text-sm font-medium', active ? 'border-navy-900 bg-navy-900 text-white' : 'border-line bg-surface hover:bg-navy-50')}
              >
                {t('{n} days', { n: days })}
              </button>
            );
          })}
          <label className="sr-only" htmlFor="bill-due">{t('Pick due date')}</label>
          <input id="bill-due" type="date" min={billDate} className="h-10 rounded-full border border-line bg-surface px-3 text-sm" {...form.register('dueDate')} />
        </div>
        {dueDate ? <p className="mt-1.5 text-sm text-muted">{t('Due {date}', { date: date(dueDate) })}</p> : null}
      </fieldset>
      <button type="button" aria-expanded={showItems} onClick={() => setShowItems((s) => !s)} className="flex h-10 items-center gap-1.5 self-start text-sm font-medium text-navy-700">
        <Plus className="size-4" aria-hidden /> {showItems ? t('Hide items and notes') : t('Add items or notes')}
      </button>
      {showItems ? (
        <div className="flex flex-col gap-4 rounded-xl border border-line bg-canvas/60 p-4">
          <div>
            <p className="mb-2 text-sm font-medium">
              {t('Items')} <span className="font-normal text-subtle">({t('line totals must add up to the bill total')})</span>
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
          <Field id="bill-notes" label={t('Notes')} optional>
            <Textarea id="bill-notes" maxLength={1000} className="min-h-14" {...form.register('notes')} />
          </Field>
        </div>
      ) : null}
      <RootError message={errors.root?.message} />
      <Button type="submit" size="lg" loading={save.isPending || (prefill.isLoading && !supplier)}>
        {amountPaise ? `${t('Record bill')} · ${inr(amountPaise)}` : t('Record bill')}
      </Button>
      <p className="text-center text-xs text-muted">{t('A bill records what you owe. It doesn’t move cash until you pay the supplier.')}</p>
    </form>
  );
}

// ------------------------------------------------------------------ Supplier payment form

interface SupPayValues {
  amount: string;
  method: (typeof PAYMENT_METHODS)[number];
  paymentDate: string;
  externalReference: string;
  notes: string;
}

export function SupplierPaymentForm({ initialSupplierId, onDone }: { initialSupplierId?: string | null; onDone?: () => void }) {
  const { path, today } = useOrg();
  const invalidate = useInvalidateMoneyOut();
  const [supplier, setSupplier] = React.useState<PickedSupplier | null>(null);
  const [supplierError, setSupplierError] = React.useState<string | null>(null);
  const [manual, setManual] = React.useState(false);
  const [alloc, setAlloc] = React.useState<Record<string, string>>({});
  const [result, setResult] = React.useState<{ payment: SupplierPaymentDto; balanceAfterPaise: number } | null>(null);
  const submitKey = useSubmitKey();
  const prefill = usePickedSupplier(initialSupplierId);
  React.useEffect(() => {
    if (prefill.data && !supplier) setSupplier({ id: prefill.data.id, name: prefill.data.name, payablePaise: prefill.data.payablePaise });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [prefill.data]);

  const form = useForm<SupPayValues>({ defaultValues: { amount: '', method: 'bank_transfer', paymentDate: '', externalReference: '', notes: '' } });
  const amountPaise = rupeesToPaise(form.watch('amount'));
  const method = form.watch('method');
  const openBills = useQuery({
    queryKey: ['payables', 'bills', 'open', supplier?.id],
    queryFn: () => api<Paginated<BillDto>>(path('payables/bills'), { query: { supplierId: supplier!.id, status: 'open', pageSize: 100 } }),
    enabled: !!supplier && manual,
  });
  const submit = useMutation({
    mutationFn: (body: object) =>
      api<{ payment: SupplierPaymentDto; balanceAfterPaise: number }>(path('payables/payments'), {
        method: 'POST',
        body,
        headers: submitKey.headers(),
      }),
    onSuccess: (res) => {
      setResult(res);
      submitKey.renew();
      invalidate();
    },
  });

  const onSubmit = form.handleSubmit(async (v) => {
    form.clearErrors();
    setSupplierError(null);
    let ok = true;
    if (!supplier) {
      setSupplierError(t('Choose a supplier'));
      ok = false;
    }
    if (!amountPaise) {
      form.setError('amount', { message: t('Enter an amount like 5000 or 5000.50') });
      ok = false;
    }
    let allocations: { purchaseId: string; amountPaise: number }[] | undefined;
    if (manual) {
      allocations = [];
      for (const [pid, val] of Object.entries(alloc)) {
        if (!val.trim()) continue;
        const p = rupeesToPaise(val);
        if (!p) {
          form.setError('root', { message: t('Check the amounts entered against bills') });
          ok = false;
          continue;
        }
        allocations.push({ purchaseId: pid, amountPaise: p });
      }
      const total = allocations.reduce((s, a) => s + a.amountPaise, 0);
      if (amountPaise && total > amountPaise) {
        form.setError('root', { message: t('You allocated {allocated} but the payment is {amount}', { allocated: inr(total), amount: inr(amountPaise) }) });
        ok = false;
      }
      if (!allocations.length) allocations = undefined;
    }
    if (!ok || !supplier || !amountPaise) return;
    try {
      await submit.mutateAsync({
        supplierId: supplier.id,
        amountPaise,
        method: v.method,
        paymentDate: v.paymentDate || undefined,
        externalReference: v.externalReference.trim() || undefined,
        notes: v.notes.trim() || undefined,
        allocations,
      });
    } catch (e) {
      if (e instanceof ApiError) {
        for (const [k, m] of Object.entries(e.fieldErrors)) form.setError(k as keyof SupPayValues, { message: m });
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
        <p className="mt-3 text-lg font-semibold">{t('Payment to supplier recorded')}</p>
        <p className="num mt-1 text-3xl font-semibold tracking-tight">{inr(p.amountPaise)}</p>
        <p className="mt-1 text-sm text-muted">
          {p.supplierName} · {tx(METHOD_LABELS[p.method])} · {p.reference}
        </p>
        <p className="num mt-3 rounded-lg bg-navy-50 px-3 py-2 text-sm">
          {result.balanceAfterPaise > 0 ? (
            <>{t('Still owed')}: <strong>{inr(result.balanceAfterPaise)}</strong></>
          ) : result.balanceAfterPaise < 0 ? (
            <>{t('Advance paid')}: <strong>{inr(-result.balanceAfterPaise)}</strong></>
          ) : (
            <strong>{t('Fully settled')}</strong>
          )}
        </p>
        {p.allocations.length ? (
          <ul className="mt-3 w-full divide-y divide-line rounded-lg border border-line text-left text-sm">
            {p.allocations.map((a) => (
              <li key={a.id} className="flex justify-between px-3 py-2">
                <span>{t('Applied to {bill}', { bill: a.billReference })}</span>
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
            }}
          >
            {t('Record another')}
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
  const balance = supplier?.payablePaise ?? null;
  return (
    <form onSubmit={onSubmit} noValidate className="flex flex-col gap-4">
      <Field id="sp-supplier" label={t('Supplier')} error={supplierError ?? undefined}>
        <SupplierPicker
          id="sp-supplier"
          value={supplier}
          onChange={(s) => {
            setSupplier(s);
            setAlloc({});
          }}
          invalid={!!supplierError}
          autoFocus={!initialSupplierId}
        />
      </Field>
      <Field id="sp-amount" label={t('Amount paid')} error={errors.amount?.message}>
        <RupeeInput id="sp-amount" invalid={!!errors.amount} {...form.register('amount')} />
      </Field>
      {supplier && balance !== null ? (
        <div className="num -mt-2 flex flex-wrap gap-x-4 gap-y-1 text-sm text-muted">
          <span>{t('You owe {amount}', { amount: inr(balance) })}</span>
          {amountPaise ? <span>{t('After this payment {amount}', { amount: inr(balance - amountPaise) })}</span> : null}
          {balance > 0 ? (
            <button type="button" className="font-medium text-navy-700 hover:underline" onClick={() => form.setValue('amount', paiseToInput(balance))}>
              {t('Pay full balance')}
            </button>
          ) : null}
        </div>
      ) : null}
      {supplier && amountPaise && balance !== null && amountPaise > balance ? (
        <p className="flex items-start gap-2 rounded-lg bg-info-soft px-3 py-2 text-sm text-info">
          <Info className="mt-0.5 size-4 shrink-0" aria-hidden />
          {balance > 0 ? t('{amount} more than you owe', { amount: inr(amountPaise - balance) }) : t('You don’t owe this supplier anything')} — {t('the extra is kept as an advance and applied to their next bill automatically.')}
        </p>
      ) : null}
      <div className="grid gap-4 sm:grid-cols-2">
        <Field id="sp-method" label={t('Method')}>
          <Select id="sp-method" {...form.register('method')}>
            {PAYMENT_METHODS.map((m) => (
              <option key={m} value={m}>
                {tx(METHOD_LABELS[m])}
              </option>
            ))}
          </Select>
        </Field>
        <Field id="sp-date" label={t('Payment date')} hint={t('Defaults to today.')}>
          <Input id="sp-date" type="date" max={today} {...form.register('paymentDate')} />
        </Field>
      </div>
      {method !== 'cash' ? (
        <Field id="sp-ref" label={method === 'upi' ? t('UPI reference (UTR)') : t('Reference (UTR / NEFT / cheque no.)')} optional hint={t('Prevents the same transfer being recorded twice.')} error={errors.externalReference?.message}>
          <Input id="sp-ref" maxLength={80} autoComplete="off" {...form.register('externalReference')} />
        </Field>
      ) : null}
      <Field id="sp-notes" label={t('Notes')} optional>
        <Textarea id="sp-notes" maxLength={500} className="min-h-14" {...form.register('notes')} />
      </Field>
      {supplier ? (
        <div>
          <label className="flex min-h-11 cursor-pointer items-center gap-3 text-sm">
            <input type="checkbox" className="size-5 accent-navy-900" checked={manual} onChange={(e) => setManual(e.target.checked)} />
            {t('Choose which bills this pays')}
            <span className="text-muted">({t('otherwise oldest due first')})</span>
          </label>
          {manual ? (
            <div className="mt-2 rounded-xl border border-line">
              {openBills.isLoading ? <p className="p-3 text-sm text-muted">{t('Loading open bills…')}</p> : null}
              {openBills.data && openBills.data.items.length === 0 ? <p className="p-3 text-sm text-muted">{t('No open bills for this supplier.')}</p> : null}
              <ul className="divide-y divide-line">
                {openBills.data?.items.map((b) => (
                  <li key={b.id} className="flex items-center justify-between gap-3 px-3 py-2">
                    <div className="min-w-0 text-sm">
                      <p className="truncate font-medium">{b.billNumber ? t('Bill {n}', { n: b.billNumber }) : b.description}</p>
                      <p className="num text-xs text-muted">
                        {b.reference} · {t('due {date}', { date: date(b.dueDate) })} · {t('open {amount}', { amount: inr(b.openPaise) })}
                      </p>
                    </div>
                    <Input
                      aria-label={t('Amount for {ref}', { ref: b.reference })}
                      inputMode="decimal"
                      placeholder="₹"
                      className="num h-10 w-28"
                      value={alloc[b.id] ?? ''}
                      onChange={(ev) => setAlloc((a) => ({ ...a, [b.id]: ev.target.value }))}
                    />
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </div>
      ) : null}
      <RootError message={errors.root?.message} />
      <Button type="submit" size="lg" loading={submit.isPending || (prefill.isLoading && !supplier)}>
        {amountPaise ? `${t('Record payment')} · ${inr(amountPaise)}` : t('Record payment')}
      </Button>
      <p className="text-center text-xs text-muted">{t('Record this after the money has actually left your account.')}</p>
    </form>
  );
}

// ------------------------------------------------------------------ Expense form

interface ExpenseValues {
  amount: string;
  category: (typeof EXPENSE_CATEGORIES)[number];
  method: (typeof PAYMENT_METHODS)[number];
  expenseDate: string;
  payee: string;
  description: string;
  notes: string;
}

export function ExpenseForm({ onDone }: { onDone: (e: ExpenseDto) => void }) {
  const { path, today } = useOrg();
  const invalidate = useInvalidateMoneyOut();
  const form = useForm<ExpenseValues>({
    defaultValues: { amount: '', category: 'supplies', method: 'cash', expenseDate: '', payee: '', description: '', notes: '' },
  });
  const amountPaise = rupeesToPaise(form.watch('amount'));
  const submitKey = useSubmitKey();
  const save = useMutation({ mutationFn: (body: object) => api<ExpenseDto>(path('expenses'), { method: 'POST', body, headers: submitKey.headers() }) });
  const onSubmit = form.handleSubmit(async (v) => {
    form.clearErrors();
    let ok = true;
    if (!amountPaise) {
      form.setError('amount', { message: t('Enter an amount like 250') });
      ok = false;
    }
    if (!v.description.trim()) {
      form.setError('description', { message: t('What was it for?') });
      ok = false;
    }
    if (!ok || !amountPaise) return;
    try {
      const e = await save.mutateAsync({
        amountPaise,
        category: v.category,
        method: v.method,
        expenseDate: v.expenseDate || undefined,
        payee: v.payee.trim() || undefined,
        description: v.description.trim(),
        notes: v.notes.trim() || undefined,
      });
      submitKey.renew();
      invalidate();
      toast.success(t('Expense {ref} recorded', { ref: e.reference }));
      onDone(e);
    } catch (e) {
      if (e instanceof ApiError) for (const [k, m] of Object.entries(e.fieldErrors)) form.setError(k as keyof ExpenseValues, { message: m });
      form.setError('root', { message: errorMessage(e) });
    }
  });
  const { errors } = form.formState;
  return (
    <form onSubmit={onSubmit} noValidate className="flex flex-col gap-4">
      <Field id="exp-amount" label={t('Amount')} error={errors.amount?.message}>
        <RupeeInput id="exp-amount" autoFocus invalid={!!errors.amount} {...form.register('amount')} />
      </Field>
      <Field id="exp-desc" label={t('What was it for?')} error={errors.description?.message}>
        <Input id="exp-desc" placeholder={t('e.g. Electricity bill')} maxLength={200} aria-invalid={!!errors.description} {...form.register('description')} />
      </Field>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field id="exp-cat" label={t('Category')}>
          <Select id="exp-cat" {...form.register('category')}>
            {EXPENSE_CATEGORIES.map((c) => (
              <option key={c} value={c}>
                {tx(EXPENSE_CATEGORY_LABELS[c])}
              </option>
            ))}
          </Select>
        </Field>
        <Field id="exp-method" label={t('Paid by')}>
          <Select id="exp-method" {...form.register('method')}>
            {PAYMENT_METHODS.map((m) => (
              <option key={m} value={m}>
                {tx(METHOD_LABELS[m])}
              </option>
            ))}
          </Select>
        </Field>
        <Field id="exp-date" label={t('Date')} hint={t('Defaults to today.')}>
          <Input id="exp-date" type="date" max={today} {...form.register('expenseDate')} />
        </Field>
        <Field id="exp-payee" label={t('Paid to')} optional>
          <Input id="exp-payee" maxLength={120} {...form.register('payee')} />
        </Field>
      </div>
      <Field id="exp-notes" label={t('Notes')} optional>
        <Textarea id="exp-notes" maxLength={1000} className="min-h-14" {...form.register('notes')} />
      </Field>
      <RootError message={errors.root?.message} />
      <Button type="submit" size="lg" loading={save.isPending}>
        {amountPaise ? `${t('Record expense')} · ${inr(amountPaise)}` : t('Record expense')}
      </Button>
    </form>
  );
}

// ------------------------------------------------------------------ Recurring schedule form

interface RecurringValues {
  description: string;
  category: (typeof EXPENSE_CATEGORIES)[number];
  amount: string;
  method: (typeof PAYMENT_METHODS)[number];
  payee: string;
  frequency: 'weekly' | 'monthly';
  startDate: string;
  endDate: string;
}

export function RecurringForm({ onDone }: { onDone: (r: RecurringExpenseDto) => void }) {
  const { path, today } = useOrg();
  const invalidate = useInvalidateMoneyOut();
  const form = useForm<RecurringValues>({
    defaultValues: { description: '', category: 'rent', amount: '', method: 'bank_transfer', payee: '', frequency: 'monthly', startDate: today, endDate: '' },
  });
  const amountPaise = rupeesToPaise(form.watch('amount'));
  const frequency = form.watch('frequency');
  const save = useMutation({ mutationFn: (body: object) => api<RecurringExpenseDto>(path('expenses/recurring'), { method: 'POST', body }) });
  const onSubmit = form.handleSubmit(async (v) => {
    form.clearErrors();
    let ok = true;
    if (!v.description.trim()) {
      form.setError('description', { message: t('Name this expense, e.g. Shop rent') });
      ok = false;
    }
    if (!amountPaise) {
      form.setError('amount', { message: t('Enter the usual amount') });
      ok = false;
    }
    if (!v.startDate) {
      form.setError('startDate', { message: t('Choose the first date') });
      ok = false;
    } else if (v.frequency === 'monthly' && Number(v.startDate.slice(8, 10)) > 28) {
      form.setError('startDate', { message: t('Monthly schedules must start on day 1–28, so every month has that date') });
      ok = false;
    }
    if (v.endDate && v.startDate && v.endDate < v.startDate) {
      form.setError('endDate', { message: t('End date is before the start date') });
      ok = false;
    }
    if (!ok || !amountPaise) return;
    try {
      const r = await save.mutateAsync({
        description: v.description.trim(),
        category: v.category,
        amountPaise,
        method: v.method,
        payee: v.payee.trim() || undefined,
        frequency: v.frequency,
        startDate: v.startDate,
        endDate: v.endDate || undefined,
      });
      invalidate();
      toast.success(t('Schedule saved'));
      onDone(r);
    } catch (e) {
      if (e instanceof ApiError) for (const [k, m] of Object.entries(e.fieldErrors)) form.setError(k as keyof RecurringValues, { message: m });
      form.setError('root', { message: errorMessage(e) });
    }
  });
  const { errors } = form.formState;
  return (
    <form onSubmit={onSubmit} noValidate className="flex flex-col gap-4">
      <p className="flex items-start gap-2 rounded-lg bg-info-soft px-3 py-2 text-sm text-info">
        <Info className="mt-0.5 size-4 shrink-0" aria-hidden />
        {t('Schedules never record anything by themselves. They appear in your cash-flow forecast and as “due” reminders that you record with one tap once you’ve actually paid.')}
      </p>
      <Field id="rec-desc" label={t('Name')} error={errors.description?.message}>
        <Input id="rec-desc" autoFocus placeholder={t('e.g. Shop rent')} maxLength={200} aria-invalid={!!errors.description} {...form.register('description')} />
      </Field>
      <Field id="rec-amount" label={t('Usual amount')} error={errors.amount?.message}>
        <RupeeInput id="rec-amount" invalid={!!errors.amount} {...form.register('amount')} />
      </Field>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field id="rec-freq" label={t('Repeats')}>
          <Select id="rec-freq" {...form.register('frequency')}>
            <option value="monthly">{t('Every month')}</option>
            <option value="weekly">{t('Every week')}</option>
          </Select>
        </Field>
        <Field id="rec-start" label={t('First date')} hint={frequency === 'monthly' ? t('Repeats on this day each month (1–28).') : t('Repeats on this weekday.')} error={errors.startDate?.message}>
          <Input id="rec-start" type="date" aria-invalid={!!errors.startDate} {...form.register('startDate')} />
        </Field>
        <Field id="rec-cat" label={t('Category')}>
          <Select id="rec-cat" {...form.register('category')}>
            {EXPENSE_CATEGORIES.map((c) => (
              <option key={c} value={c}>
                {tx(EXPENSE_CATEGORY_LABELS[c])}
              </option>
            ))}
          </Select>
        </Field>
        <Field id="rec-method" label={t('Usually paid by')}>
          <Select id="rec-method" {...form.register('method')}>
            {PAYMENT_METHODS.map((m) => (
              <option key={m} value={m}>
                {tx(METHOD_LABELS[m])}
              </option>
            ))}
          </Select>
        </Field>
        <Field id="rec-payee" label={t('Paid to')} optional>
          <Input id="rec-payee" maxLength={120} {...form.register('payee')} />
        </Field>
        <Field id="rec-end" label={t('Ends on')} optional error={errors.endDate?.message}>
          <Input id="rec-end" type="date" aria-invalid={!!errors.endDate} {...form.register('endDate')} />
        </Field>
      </div>
      <RootError message={errors.root?.message} />
      <Button type="submit" size="lg" loading={save.isPending}>
        {t('Save schedule')}
      </Button>
    </form>
  );
}

/** Turn one scheduled occurrence into a real expense, with an editable amount. */
export function RecordOccurrenceForm({
  schedule,
  occurrence,
  onDone,
}: {
  schedule: RecurringExpenseDto;
  occurrence: string;
  onDone: (e: ExpenseDto) => void;
}) {
  const { path, today } = useOrg();
  const invalidate = useInvalidateMoneyOut();
  const [amount, setAmount] = React.useState(paiseToInput(schedule.amountPaise));
  const [method, setMethod] = React.useState(schedule.method);
  const [expenseDate, setExpenseDate] = React.useState(today);
  const [error, setError] = React.useState<string | null>(null);
  const amountPaise = rupeesToPaise(amount);
  const save = useMutation({
    mutationFn: () =>
      api<ExpenseDto>(path(`expenses/recurring/${schedule.id}/record`), {
        method: 'POST',
        body: { occurrenceDate: occurrence, amountPaise: amountPaise ?? undefined, method, expenseDate },
      }),
    onSuccess: (e) => {
      invalidate();
      toast.success(t('Recorded {what} · {amount}', { what: schedule.description, amount: inr(e.amountPaise) }));
      onDone(e);
    },
    onError: (e) => setError(errorMessage(e)),
  });
  return (
    <form
      noValidate
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        setError(null);
        if (!amountPaise) return setError(t('Enter the amount actually paid'));
        save.mutate();
      }}
    >
      <p className="text-sm text-muted">
        {t('Scheduled for {date}. Change the amount if what you paid was different.', { date: date(occurrence) })}
      </p>
      <Field id="occ-amount" label={t('Amount paid')}>
        <RupeeInput id="occ-amount" value={amount} onChange={(e) => setAmount(e.target.value)} invalid={!amountPaise} />
      </Field>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field id="occ-method" label={t('Paid by')}>
          <Select id="occ-method" value={method} onChange={(e) => setMethod(e.target.value as typeof method)}>
            {PAYMENT_METHODS.map((m) => (
              <option key={m} value={m}>
                {tx(METHOD_LABELS[m])}
              </option>
            ))}
          </Select>
        </Field>
        <Field id="occ-date" label={t('Date paid')}>
          <Input id="occ-date" type="date" max={today} value={expenseDate} onChange={(e) => setExpenseDate(e.target.value)} />
        </Field>
      </div>
      <RootError message={error ?? undefined} />
      <Button type="submit" size="lg" loading={save.isPending}>
        {amountPaise ? `${t('Record expense')} · ${inr(amountPaise)}` : t('Record expense')}
      </Button>
    </form>
  );
}

/** Reason + confirm for any reversal (bill or expense). */
export function ReverseForm({
  loading,
  onSubmit,
}: {
  loading: boolean;
  onSubmit: (reason: string) => void;
}) {
  const [reason, setReason] = React.useState('');
  const [error, setError] = React.useState<string | null>(null);
  return (
    <form
      noValidate
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (reason.trim().length < 3) return setError(t('Explain why (at least 3 characters)'));
        onSubmit(reason.trim());
      }}
    >
      <p className="text-sm text-muted">
        {t('It stays in your records, marked reversed, and an equal opposite entry is added. Nothing is deleted. This is saved in the audit log.')}
      </p>
      <Field id="rev-reason" label={t('Reason')} error={error ?? undefined}>
        <Textarea id="rev-reason" autoFocus maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} aria-invalid={!!error} />
      </Field>
      <Button type="submit" variant="danger" size="lg" loading={loading}>
        {t('Reverse')}
      </Button>
    </form>
  );
}
