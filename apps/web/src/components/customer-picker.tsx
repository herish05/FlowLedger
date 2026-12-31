'use client';

import * as React from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Loader2, Plus, Search, X } from 'lucide-react';
import type { CustomerDetail, CustomerSummary, Paginated } from '@flowledger/contracts';
import { api, errorMessage } from '@/lib/api';
import { useOrg } from '@/lib/session';
import { useSubmitKey } from '@/lib/submit-key';
import { cn, inr } from '@/lib/utils';
import { toast } from 'sonner';
import { t } from '@/lib/i18n/translate';

export interface PickedCustomer {
  id: string;
  name: string;
  phone: string | null;
  balancePaise: number;
}

function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = React.useState(value);
  React.useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}
export { useDebounced };

/** Searchable customer combobox with inline "add new customer by name". */
export function CustomerPicker({
  id,
  value,
  onChange,
  invalid,
  autoFocus,
}: {
  id: string;
  value: PickedCustomer | null;
  onChange: (c: PickedCustomer | null) => void;
  invalid?: boolean;
  autoFocus?: boolean;
}) {
  const { path, can } = useOrg();
  const qc = useQueryClient();
  const [query, setQuery] = React.useState('');
  const [open, setOpen] = React.useState(false);
  const [active, setActive] = React.useState(0);
  const debounced = useDebounced(query.trim(), 200);
  const listId = `${id}-list`;

  const results = useQuery({
    queryKey: ['customers', 'picker', debounced],
    queryFn: () => api<Paginated<CustomerSummary>>(path('customers'), { query: { search: debounced, pageSize: 8, sort: 'recent' } }),
    enabled: open && !value,
    staleTime: 10_000,
  });

  const submitKey = useSubmitKey();
  const lastName = React.useRef('');
  const create = useMutation({
    mutationFn: (name: string) => {
      // Trying the same name again is a retry; another name is another customer.
      if (lastName.current && lastName.current !== name) submitKey.renew();
      lastName.current = name;
      return api<CustomerDetail>(path('customers'), { method: 'POST', body: { name }, headers: submitKey.headers() });
    },
    onSuccess: (c) => {
      submitKey.renew();
      qc.invalidateQueries({ queryKey: ['customers'] });
      toast.success(t('Added {name}', { name: c.name }));
      onChange({ id: c.id, name: c.name, phone: c.phone, balancePaise: c.balancePaise });
      setQuery('');
      setOpen(false);
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const items = results.data?.items ?? [];
  const canCreate = can('customers.write') && query.trim().length > 0;
  const optionCount = items.length + (canCreate ? 1 : 0);

  if (value) {
    return (
      <div className="flex h-12 items-center justify-between gap-3 rounded-lg border border-line bg-navy-50/50 px-3">
        <div className="min-w-0">
          <p className="truncate text-[15px] font-medium">{value.name}</p>
          <p className="num text-xs text-muted">
            {value.balancePaise > 0 ? t('Owes {amount}', { amount: inr(value.balancePaise) }) : value.balancePaise < 0 ? t('Advance {amount}', { amount: inr(-value.balancePaise) }) : t('No balance')}
            {value.phone ? ` · ${value.phone}` : ''}
          </p>
        </div>
        <button
          type="button"
          onClick={() => onChange(null)}
          className="flex size-9 shrink-0 items-center justify-center rounded-lg text-muted hover:bg-navy-100"
          aria-label={t('Change customer (currently {name})', { name: value.name })}
        >
          <X className="size-4" />
        </button>
      </div>
    );
  }

  const choose = (i: number) => {
    if (i < items.length) {
      const c = items[i]!;
      onChange({ id: c.id, name: c.name, phone: c.phone, balancePaise: c.balancePaise });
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
        placeholder={t('Search name or phone, or type a new name')}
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
        <ul
          id={listId}
          role="listbox"
          className="absolute inset-x-0 top-full z-50 mt-1 max-h-72 overflow-y-auto rounded-xl border border-line bg-surface p-1 shadow-lg"
        >
          {results.isLoading ? (
            <li className="flex items-center gap-2 px-3 py-3 text-sm text-muted">
              <Loader2 className="size-4 animate-spin" /> {t('Searching…')}
            </li>
          ) : null}
          {items.map((c, i) => (
            <li
              key={c.id}
              id={`${id}-opt-${i}`}
              role="option"
              aria-selected={active === i}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => choose(i)}
              onMouseEnter={() => setActive(i)}
              className={cn('flex cursor-pointer items-center justify-between gap-3 rounded-lg px-3 py-2.5', active === i && 'bg-navy-50')}
            >
              <span className="min-w-0">
                <span className="block truncate text-sm font-medium">{c.name}</span>
                {c.phone ? <span className="block text-xs text-muted">{c.phone}</span> : null}
              </span>
              <span className={cn('num shrink-0 text-sm', c.balancePaise > 0 ? 'text-ink' : 'text-muted')}>
                {c.balancePaise !== 0 ? inr(c.balancePaise) : '—'}
              </span>
            </li>
          ))}
          {!results.isLoading && items.length === 0 && !canCreate ? (
            <li className="px-3 py-3 text-sm text-muted">{t('No customers found.')}</li>
          ) : null}
          {canCreate ? (
            <li
              id={`${id}-opt-${items.length}`}
              role="option"
              aria-selected={active === items.length}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => choose(items.length)}
              onMouseEnter={() => setActive(items.length)}
              className={cn(
                'flex cursor-pointer items-center gap-2 rounded-lg px-3 py-2.5 text-sm font-medium text-navy-700',
                active === items.length && 'bg-navy-50',
              )}
            >
              {create.isPending ? <Loader2 className="size-4 animate-spin" /> : <Plus className="size-4" />}
              {t('Add new customer “{name}”', { name: query.trim() })}
            </li>
          ) : null}
        </ul>
      ) : null}
    </div>
  );
}

/** Load a customer as a PickedCustomer (for prefilled dialogs). */
export function usePickedCustomer(customerId: string | null | undefined) {
  const { path } = useOrg();
  return useQuery({
    queryKey: ['customer', customerId],
    queryFn: () => api<CustomerDetail>(path(`customers/${customerId}`)),
    enabled: !!customerId,
  });
}
