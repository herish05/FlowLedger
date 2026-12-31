'use client';

import * as React from 'react';
import Link from 'next/link';
import { Suspense } from 'react';
import { useRouter } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { Search, UserPlus, Users } from 'lucide-react';
import type { CustomerSummary, Paginated } from '@flowledger/contracts';
import { api, errorMessage } from '@/lib/api';
import { useOrg } from '@/lib/session';
import { cn, dateTime, initials, inr } from '@/lib/utils';
import { useListParams } from '@/lib/use-list-params';
import { useDebounced } from '@/components/customer-picker';
import { CustomerForm } from '@/components/customer-forms';
import { VerificationBadge } from '@/components/status';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Input, Select } from '@/components/ui/input';
import { Card, EmptyState, ErrorPanel, PageHeader, Pagination, Segmented, SkeletonRows } from '@/components/ui/misc';
import { t } from '@/lib/i18n/translate';

function CustomersList() {
  const { path, can } = useOrg();
  const router = useRouter();
  const [p, setP] = useListParams({ filter: 'all', sort: 'recent', search: '' });
  const [search, setSearch] = React.useState(p.search);
  const [adding, setAdding] = React.useState(false);
  const debounced = useDebounced(search, 300);
  React.useEffect(() => {
    if (debounced !== p.search) setP({ search: debounced });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [debounced]);

  const q = useQuery({
    queryKey: ['customers', 'list', p],
    queryFn: () => api<Paginated<CustomerSummary>>(path('customers'), { query: { filter: p.filter, sort: p.sort, search: p.search, page: p.page, pageSize: 25 } }),
    placeholderData: (prev) => prev,
  });

  return (
    <div>
      <PageHeader
        title={t('Customers')}
        description={t('Balances are live from the ledger.')}
        actions={can('customers.write') ? <Button onClick={() => setAdding(true)}><UserPlus /> {t('Add customer')}</Button> : undefined}
      />
      <Card>
        <div className="flex flex-col gap-3 border-b border-line p-4 lg:flex-row lg:items-center">
          <Segmented
            label={t('Filter customers')}
            value={p.filter as 'all' | 'outstanding' | 'overdue' | 'advance'}
            onChange={(v) => setP({ filter: v })}
            options={[
              { value: 'all', label: t('All') },
              { value: 'outstanding', label: t('Owe you') },
              { value: 'overdue', label: t('Overdue') },
              { value: 'advance', label: t('Advance') },
            ]}
          />
          <div className="flex flex-1 gap-2">
            <div className="relative flex-1">
              <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-subtle" aria-hidden />
              <Input aria-label={t('Search customers')} placeholder={t('Name, phone or code')} className="h-10 pl-9" value={search} onChange={(e) => setSearch(e.target.value)} />
            </div>
            <label className="sr-only" htmlFor="cust-sort">{t('Sort')}</label>
            <Select id="cust-sort" className="h-10 w-40" value={p.sort} onChange={(e) => setP({ sort: e.target.value })}>
              <option value="recent">{t('Recent activity')}</option>
              <option value="balance_desc">{t('Highest balance')}</option>
              <option value="name">{t('Name A–Z')}</option>
            </Select>
          </div>
        </div>
        {q.error ? <ErrorPanel message={errorMessage(q.error)} onRetry={() => q.refetch()} /> : null}
        {q.isLoading ? <SkeletonRows /> : null}
        {q.data && q.data.items.length === 0 ? (
          <EmptyState
            icon={<Users className="size-5" />}
            title={p.search || p.filter !== 'all' ? t('No customers match') : t('No customers yet')}
            description={p.search || p.filter !== 'all' ? t('Try another search or filter.') : t('Add a customer with just their name. Phone and address are optional.')}
            action={can('customers.write') && !p.search ? <Button onClick={() => setAdding(true)}>{t('Add customer')}</Button> : undefined}
          />
        ) : null}
        {q.data && q.data.items.length ? (
          <>
            <ul className="divide-y divide-line">
              {q.data.items.map((c) => (
                <li key={c.id}>
                  <Link href={`/customers/${c.id}`} className="flex items-center gap-3 px-4 py-3 hover:bg-navy-50/40 sm:px-5">
                    <span className="flex size-10 shrink-0 items-center justify-center rounded-full bg-navy-50 text-sm font-semibold text-navy-900" aria-hidden>
                      {initials(c.name)}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center gap-2">
                        <span className="truncate font-medium">{c.name}</span>
                        <span className="hidden sm:inline"><VerificationBadge level={c.verificationLevel} /></span>
                      </span>
                      <span className="block truncate text-xs text-muted">
                        {c.phone ?? t('No phone')} · {t('active {date}', { date: dateTime(c.lastActivityAt) })}
                      </span>
                    </span>
                    <span className="text-right">
                      <span className={cn('num block font-semibold', c.balancePaise < 0 && 'text-positive', c.balancePaise === 0 && 'text-subtle')}>
                        {c.balancePaise < 0 ? t('{amount} adv.', { amount: inr(-c.balancePaise) }) : inr(c.balancePaise)}
                      </span>
                      {c.overduePaise > 0 ? <span className="num block text-xs font-medium text-danger">{t('{amount} overdue', { amount: inr(c.overduePaise) })}</span> : null}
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
        <DialogContent title={t('Add customer')} description={t('Only the name is required.')}>
          {adding ? <CustomerForm onSaved={(c) => { setAdding(false); router.push(`/customers/${c.id}`); }} /> : null}
        </DialogContent>
      </Dialog>
    </div>
  );
}

export default function CustomersPage() {
  return (
    <Suspense>
      <CustomersList />
    </Suspense>
  );
}
