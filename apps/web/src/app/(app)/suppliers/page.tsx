'use client';

import * as React from 'react';
import Link from 'next/link';
import { Suspense } from 'react';
import { useRouter } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { Search, Truck } from 'lucide-react';
import type { Paginated, SupplierSummary } from '@flowledger/contracts';
import { api, errorMessage } from '@/lib/api';
import { useOrg } from '@/lib/session';
import { cn, initials, inr } from '@/lib/utils';
import { useListParams } from '@/lib/use-list-params';
import { useDebounced } from '@/components/customer-picker';
import { SupplierForm } from '@/components/money-out-forms';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Card, EmptyState, ErrorPanel, PageHeader, Pagination, Segmented, SkeletonRows, NoAccess } from '@/components/ui/misc';
import { t } from '@/lib/i18n/translate';

function SuppliersList() {
  const { path, can } = useOrg();
  const router = useRouter();
  const [p, setP] = useListParams({ filter: 'all', search: '' });
  const [search, setSearch] = React.useState(p.search);
  const [adding, setAdding] = React.useState(false);
  const debounced = useDebounced(search, 300);
  React.useEffect(() => {
    if (debounced !== p.search) setP({ search: debounced });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [debounced]);

  const q = useQuery({
    queryKey: ['suppliers', 'list', p],
    queryFn: () => api<Paginated<SupplierSummary>>(path('suppliers'), { query: { filter: p.filter, search: p.search, page: p.page, pageSize: 25 } }),
    placeholderData: (prev) => prev,
  });

  return (
    <div>
      <PageHeader
        title={t('Suppliers')}
        description={t('Who you buy from, and what you owe each of them.')}
        actions={can('suppliers.write') ? <Button onClick={() => setAdding(true)}><Truck /> {t('Add supplier')}</Button> : undefined}
      />
      <Card>
        <div className="flex flex-col gap-3 border-b border-line p-4 lg:flex-row lg:items-center">
          <Segmented
            label={t('Filter suppliers')}
            value={p.filter as 'all' | 'payable' | 'overdue'}
            onChange={(v) => setP({ filter: v })}
            options={[
              { value: 'all', label: t('All') },
              { value: 'payable', label: t('You owe') },
              { value: 'overdue', label: t('Overdue') },
            ]}
          />
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-subtle" aria-hidden />
            <Input aria-label={t('Search suppliers')} placeholder={t('Name, phone or GSTIN')} className="h-10 pl-9" value={search} onChange={(e) => setSearch(e.target.value)} />
          </div>
        </div>
        {q.error ? <ErrorPanel message={errorMessage(q.error)} onRetry={() => q.refetch()} /> : null}
        {q.isLoading ? <SkeletonRows /> : null}
        {q.data && q.data.items.length === 0 ? (
          <EmptyState
            icon={<Truck className="size-5" />}
            title={p.search || p.filter !== 'all' ? t('No suppliers match') : t('No suppliers yet')}
            description={p.search || p.filter !== 'all' ? t('Try another search or filter.') : t('Add the distributors and wholesalers you buy from to track bills and payments.')}
            action={can('suppliers.write') && !p.search ? <Button onClick={() => setAdding(true)}>{t('Add supplier')}</Button> : undefined}
          />
        ) : null}
        {q.data && q.data.items.length ? (
          <>
            <ul className="divide-y divide-line">
              {q.data.items.map((s) => (
                <li key={s.id}>
                  <Link href={`/suppliers/${s.id}`} className="flex items-center gap-3 px-4 py-3 hover:bg-navy-50/40 sm:px-5">
                    <span className="flex size-10 shrink-0 items-center justify-center rounded-full bg-navy-50 text-sm font-semibold text-navy-900" aria-hidden>
                      {initials(s.name)}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-medium">{s.name}</span>
                      <span className="block truncate text-xs text-muted">
                        {[s.phone, s.gstin ? `GSTIN ${s.gstin}` : null].filter(Boolean).join(' · ') || t('No contact details')}
                      </span>
                    </span>
                    <span className="text-right">
                      <span className={cn('num block font-semibold', s.payablePaise < 0 && 'text-positive', s.payablePaise === 0 && 'text-subtle')}>
                        {s.payablePaise < 0 ? t('{amount} adv.', { amount: inr(-s.payablePaise) }) : inr(s.payablePaise)}
                      </span>
                      {s.overduePaise > 0 ? <span className="num block text-xs font-medium text-danger">{t('{amount} overdue', { amount: inr(s.overduePaise) })}</span> : null}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
            <Pagination page={q.data.page} pageSize={q.data.pageSize} total={q.data.total} onPage={(page) => setP({ page })} />
          </>
        ) : null}
      </Card>
      <Dialog open={adding} onOpenChange={setAdding}>
        <DialogContent title={t('Add supplier')} description={t('Only the name is required.')}>
          {adding ? <SupplierForm onSaved={(s) => { setAdding(false); router.push(`/suppliers/${s.id}`); }} /> : null}
        </DialogContent>
      </Dialog>
    </div>
  );
}

export default function SuppliersPage() {
  const { can } = useOrg();
  if (!can('suppliers.read')) return <NoAccess />;
  return <Suspense><SuppliersList /></Suspense>;
}
