'use client';

import * as React from 'react';
import Link from 'next/link';
import { Suspense } from 'react';
import { useQuery } from '@tanstack/react-query';
import { BookOpen, Plus, Search } from 'lucide-react';
import type { Paginated, UdhaarDto } from '@flowledger/contracts';
import { api, errorMessage } from '@/lib/api';
import { useOrg } from '@/lib/session';
import { date, inr } from '@/lib/utils';
import { useListParams } from '@/lib/use-list-params';
import { useDebounced } from '@/components/customer-picker';
import { useQuickActions } from '@/components/quick-actions';
import { AckBadge, EntryStatusBadge } from '@/components/status';
import { Button } from '@/components/ui/button';
import { Input, Select } from '@/components/ui/input';
import { Card, EmptyState, ErrorPanel, PageHeader, Pagination, Segmented, SkeletonRows } from '@/components/ui/misc';
import { t } from '@/lib/i18n/translate';

const PAGE_SIZE = 25;

function LedgerList() {
  const { path, can, today } = useOrg();
  const { openUdhaar } = useQuickActions();
  const [p, setP] = useListParams({ status: '', ackStatus: '', search: '' });
  const [search, setSearch] = React.useState(p.search);
  const debounced = useDebounced(search, 300);
  React.useEffect(() => {
    if (debounced !== p.search) setP({ search: debounced });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [debounced]);

  const q = useQuery({
    queryKey: ['udhaar', 'list', p],
    queryFn: () =>
      api<Paginated<UdhaarDto>>(path('udhaar'), {
        query: { status: p.status, ackStatus: p.ackStatus, search: p.search, page: p.page, pageSize: PAGE_SIZE },
      }),
    placeholderData: (prev) => prev,
  });

  return (
    <div>
      <PageHeader
        title={t('Udhaar ledger')}
        description={t('Every credit entry, with payment and acknowledgement status.')}
        actions={can('udhaar.create') ? <Button onClick={() => openUdhaar()}><Plus /> {t('Add udhaar')}</Button> : undefined}
      />
      <Card>
        <div className="flex flex-col gap-3 border-b border-line p-4 lg:flex-row lg:items-center">
          <Segmented
            label={t('Payment status')}
            value={p.status as '' | 'open' | 'overdue' | 'settled' | 'reversed'}
            onChange={(v) => setP({ status: v })}
            options={[
              { value: '', label: t('All') },
              { value: 'open', label: t('Open') },
              { value: 'overdue', label: t('Overdue') },
              { value: 'settled', label: t('Settled') },
              { value: 'reversed', label: t('Reversed') },
            ]}
          />
          <div className="flex flex-1 gap-2">
            <label className="sr-only" htmlFor="ack-filter">{t('Acknowledgement')}</label>
            <Select id="ack-filter" className="h-10 lg:w-52" value={p.ackStatus} onChange={(e) => setP({ ackStatus: e.target.value })}>
              <option value="">{t('Any acknowledgement')}</option>
              <option value="pending">{t('Not acknowledged')}</option>
              <option value="acknowledged">{t('Acknowledged')}</option>
              <option value="disputed">{t('Disputed')}</option>
              <option value="clarification_requested">{t('Question asked')}</option>
              <option value="corrected">{t('Corrected')}</option>
            </Select>
            <div className="relative flex-1">
              <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-subtle" aria-hidden />
              <Input aria-label={t('Search entries')} placeholder={t('Customer, reference, description')} className="h-10 pl-9" value={search} onChange={(e) => setSearch(e.target.value)} />
            </div>
          </div>
        </div>
        {q.error ? <ErrorPanel message={errorMessage(q.error)} onRetry={() => q.refetch()} /> : null}
        {q.isLoading ? <SkeletonRows /> : null}
        {q.data && q.data.items.length === 0 ? (
          <EmptyState
            icon={<BookOpen className="size-5" />}
            title={p.status || p.ackStatus || p.search ? t('No entries match these filters') : t('No udhaar recorded yet')}
            description={p.status || p.ackStatus || p.search ? t('Try clearing a filter.') : t('Your first entry takes a few seconds.')}
            action={
              p.status || p.ackStatus || p.search ? (
                <Button variant="secondary" onClick={() => { setSearch(''); setP({ status: '', ackStatus: '', search: '' }); }}>{t('Clear filters')}</Button>
              ) : can('udhaar.create') ? (
                <Button onClick={() => openUdhaar()}>{t('Add udhaar')}</Button>
              ) : undefined
            }
          />
        ) : null}
        {q.data && q.data.items.length > 0 ? (
          <>
            {/* Desktop table */}
            <table className="hidden w-full text-sm md:table">
              <thead>
                <tr className="border-b border-line text-left text-xs font-medium tracking-wide text-muted uppercase">
                  <th className="px-5 py-2.5 font-medium">{t('Date')}</th>
                  <th className="px-3 py-2.5 font-medium">{t('Customer')}</th>
                  <th className="px-3 py-2.5 font-medium">{t('Description')}</th>
                  <th className="px-3 py-2.5 text-right font-medium">{t('Amount')}</th>
                  <th className="px-3 py-2.5 text-right font-medium">{t('Open')}</th>
                  <th className="px-3 py-2.5 font-medium">{t('Status')}</th>
                  <th className="px-5 py-2.5 font-medium">{t('Customer acknowledgement')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {q.data.items.map((e) => (
                  <tr key={e.id} className="group cursor-pointer hover:bg-navy-50/40">
                    <td className="px-5 py-3 whitespace-nowrap text-muted">
                      <Link href={`/udhaar/${e.id}`} className="outline-none">{date(e.transactionDate)}</Link>
                    </td>
                    <td className="px-3 py-3 font-medium">
                      <Link href={`/udhaar/${e.id}`} className="hover:underline">{e.customerName}</Link>
                    </td>
                    <td className="max-w-64 px-3 py-3">
                      <span className={e.status === 'reversed' ? 'text-muted line-through' : ''}>{e.description}</span>
                      <span className="block text-xs text-subtle">{e.reference}{e.dueDate ? ` · ${t('due {date}', { date: date(e.dueDate) })}` : ''}</span>
                    </td>
                    <td className="num px-3 py-3 text-right font-medium">{e.kind === 'reversal' ? '−' : ''}{inr(e.amountPaise)}</td>
                    <td className="num px-3 py-3 text-right">{e.kind === 'reversal' ? '—' : inr(e.openPaise)}</td>
                    <td className="px-3 py-3">{e.kind === 'reversal' ? <span className="text-xs text-muted">{t('Correction')}</span> : <EntryStatusBadge status={e.status} openPaise={e.openPaise} dueDate={e.dueDate} today={today} />}</td>
                    <td className="px-5 py-3">{e.kind === 'udhaar' ? <AckBadge status={e.ackStatus} /> : <span className="text-xs text-muted">—</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {/* Mobile list */}
            <ul className="divide-y divide-line md:hidden">
              {q.data.items.map((e) => (
                <li key={e.id}>
                  <Link href={`/udhaar/${e.id}`} className="block px-4 py-3 active:bg-navy-50">
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <p className="truncate font-medium">{e.customerName}</p>
                        <p className={`truncate text-sm ${e.status === 'reversed' ? 'text-muted line-through' : 'text-muted'}`}>{e.description}</p>
                      </div>
                      <div className="text-right">
                        <p className="num font-semibold">{e.kind === 'reversal' ? '−' : ''}{inr(e.amountPaise)}</p>
                        <p className="text-xs text-subtle">{date(e.transactionDate)}</p>
                      </div>
                    </div>
                    <div className="mt-2 flex flex-wrap gap-1.5">
                      {e.kind !== 'reversal' ? <EntryStatusBadge status={e.status} openPaise={e.openPaise} dueDate={e.dueDate} today={today} /> : null}
                      {e.kind === 'udhaar' ? <AckBadge status={e.ackStatus} /> : null}
                    </div>
                  </Link>
                </li>
              ))}
            </ul>
            <Pagination page={q.data.page} pageSize={q.data.pageSize} total={q.data.total} onPage={(page) => setP({ page })} />
          </>
        ) : null}
      </Card>
    </div>
  );
}

export default function UdhaarPage() {
  return (
    <Suspense>
      <LedgerList />
    </Suspense>
  );
}
