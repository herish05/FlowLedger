'use client';

import * as React from 'react';
import Link from 'next/link';
import { Suspense } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CalendarClock, Plus } from 'lucide-react';
import { toast } from 'sonner';
import type { Paginated, PromiseDto } from '@flowledger/contracts';
import { api, errorMessage } from '@/lib/api';
import { useOrg } from '@/lib/session';
import { addDays, date, inr } from '@/lib/utils';
import { useListParams } from '@/lib/use-list-params';
import { useQuickActions } from '@/components/quick-actions';
import { PromiseBadge } from '@/components/status';
import { Button } from '@/components/ui/button';
import { ConfirmDialog, Dialog, DialogContent } from '@/components/ui/dialog';
import { Field, Input } from '@/components/ui/input';
import { Card, EmptyState, ErrorPanel, PageHeader, Pagination, Segmented, SkeletonRows } from '@/components/ui/misc';
import { t } from '@/lib/i18n/translate';

type StatusFilter = '' | 'upcoming' | 'missed' | 'fulfilled' | 'partially_fulfilled';

function PromisesList() {
  const { path, can, today } = useOrg();
  const qc = useQueryClient();
  const { openPromise } = useQuickActions();
  const [p, setP] = useListParams({ status: 'upcoming' });
  const [resched, setResched] = React.useState<PromiseDto | null>(null);
  const [cancel, setCancel] = React.useState<PromiseDto | null>(null);
  const [newDate, setNewDate] = React.useState('');
  const q = useQuery({
    queryKey: ['promises', 'list', p],
    queryFn: () => api<Paginated<PromiseDto>>(path('promises'), { query: { status: p.status, page: p.page, pageSize: 25 } }),
    placeholderData: (prev) => prev,
  });
  const invalidate = () => {
    qc.invalidateQueries({ queryKey: ['promises'] });
    qc.invalidateQueries({ queryKey: ['dashboard'] });
    qc.invalidateQueries({ queryKey: ['customer'] });
  };
  const reschedule = useMutation({
    mutationFn: () => api<PromiseDto>(path(`promises/${resched!.id}/reschedule`), { method: 'POST', body: { promisedDate: newDate } }),
    onSuccess: () => { toast.success(t('Promise rescheduled')); setResched(null); invalidate(); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const cancelM = useMutation({
    mutationFn: () => api<PromiseDto>(path(`promises/${cancel!.id}/cancel`), { method: 'POST' }),
    onSuccess: () => { toast.success(t('Promise cancelled')); setCancel(null); invalidate(); },
    onError: (e) => { setCancel(null); toast.error(errorMessage(e)); },
  });

  // "upcoming" in the database may already be past due; the API evaluates the real status on read.
  const items = q.data?.items ?? [];
  return (
    <div>
      <PageHeader
        title={t('Payment promises')}
        description={t('Commitments customers made to pay by a date.')}
        actions={can('promises.write') ? <Button onClick={() => openPromise()}><Plus /> {t('Add promise')}</Button> : undefined}
      />
      <Card>
        <div className="border-b border-line p-4">
          <Segmented<StatusFilter>
            label={t('Promise status')}
            value={p.status as StatusFilter}
            onChange={(v) => setP({ status: v })}
            options={[
              { value: 'upcoming', label: t('Open') },
              { value: 'missed', label: t('Missed') },
              { value: 'partially_fulfilled', label: t('Partly kept') },
              { value: 'fulfilled', label: t('Kept') },
              { value: '', label: t('All') },
            ]}
          />
        </div>
        {q.error ? <ErrorPanel message={errorMessage(q.error)} onRetry={() => q.refetch()} /> : null}
        {q.isLoading ? <SkeletonRows /> : null}
        {q.data && !items.length ? (
          <EmptyState icon={<CalendarClock className="size-5" />} title={t('No promises here')} description={t('Record a promise when a customer tells you when they will pay.')} />
        ) : null}
        {items.length ? (
          <>
            <ul className="divide-y divide-line">
              {items.map((pr) => (
                <li key={pr.id} className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:justify-between sm:px-5">
                  <div className="min-w-0">
                    <Link href={`/customers/${pr.customerId}`} className="font-medium hover:underline">{pr.customerName}</Link>
                    <p className="num text-sm text-muted">
                      {t('{amount} by {date} · paid {paid}', { amount: inr(pr.promisedAmountPaise), date: date(pr.promisedDate), paid: inr(pr.paidTowardsPaise) })}
                      {pr.status === 'upcoming' && pr.promisedDate === today ? ` · ${t('due today')}` : ''}
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <PromiseBadge status={pr.status} />
                    {can('promises.write') && ['upcoming', 'missed', 'partially_fulfilled'].includes(pr.status) ? (
                      <Button size="sm" variant="secondary" onClick={() => { setResched(pr); setNewDate(addDays(today, 7)); }}>{t('Reschedule')}</Button>
                    ) : null}
                    {can('promises.write') && pr.status === 'upcoming' ? (
                      <Button size="sm" variant="ghost" onClick={() => setCancel(pr)}>{t('Cancel')}</Button>
                    ) : null}
                  </div>
                </li>
              ))}
            </ul>
            <Pagination page={q.data!.page} pageSize={q.data!.pageSize} total={q.data!.total} onPage={(page) => setP({ page })} />
          </>
        ) : null}
      </Card>
      <Dialog open={!!resched} onOpenChange={(o) => !o && setResched(null)}>
        <DialogContent title={t('Reschedule promise')} description={resched ? `${resched.customerName} · ${inr(resched.promisedAmountPaise)}` : undefined}>
          <form className="flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); if (newDate) reschedule.mutate(); }}>
            <Field id="resched-date" label={t('New date')}>
              <Input id="resched-date" type="date" min={today} value={newDate} onChange={(e) => setNewDate(e.target.value)} />
            </Field>
            <p className="text-xs text-muted">{t('The old promise is kept in history as “rescheduled”.')}</p>
            <Button type="submit" loading={reschedule.isPending}>{t('Save new date')}</Button>
          </form>
        </DialogContent>
      </Dialog>
      <ConfirmDialog
        open={!!cancel}
        onOpenChange={(o) => !o && setCancel(null)}
        title={t('Cancel this promise?')}
        description={cancel ? t('{name}’s promise of {amount} will be marked cancelled.', { name: cancel.customerName, amount: inr(cancel.promisedAmountPaise) }) : ''}
        confirmLabel={t('Cancel promise')}
        loading={cancelM.isPending}
        onConfirm={() => cancelM.mutate()}
      />
    </div>
  );
}

export default function PromisesPage() {
  return <Suspense><PromisesList /></Suspense>;
}
