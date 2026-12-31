'use client';

import * as React from 'react';
import { Suspense } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { CalendarClock, Pause, Play, Plus, Paperclip, Receipt, RotateCcw, Search } from 'lucide-react';
import { toast } from 'sonner';
import { EXPENSE_CATEGORIES, type ExpenseDto, type ExpenseListResponse, type RecurringExpenseDto } from '@flowledger/contracts';
import { api, errorMessage } from '@/lib/api';
import { useOrg } from '@/lib/session';
import { addDays, cn, date, EXPENSE_CATEGORY_LABELS, inr, METHOD_LABELS } from '@/lib/utils';
import { useListParams } from '@/lib/use-list-params';
import { useDebounced } from '@/components/customer-picker';
import { RecordOccurrenceForm, RecurringForm, ReverseForm, useInvalidateMoneyOut } from '@/components/money-out-forms';
import { useQuickActions } from '@/components/quick-actions';
import { Badge } from '@/components/status';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Input, Select } from '@/components/ui/input';
import { Card, EmptyState, ErrorPanel, PageHeader, Pagination, Segmented, SkeletonRows, NoAccess } from '@/components/ui/misc';
import { Attachments } from '@/components/attachments';
import { t, tx } from '@/lib/i18n/translate';

function ExpensesView() {
  const { can } = useOrg();
  const { openExpense } = useQuickActions();
  const [p, setP] = useListParams({ tab: 'expenses', category: '', from: '', to: '', search: '', reversed: '' });
  const [scheduling, setScheduling] = React.useState(false);
  return (
    <div>
      <PageHeader
        title={t('Expenses')}
        description={t('Money spent running the business. Corrections are reversals — nothing is deleted.')}
        actions={
          <>
            {p.tab === 'recurring' && can('expenses.correct') ? (
              <Button variant="secondary" onClick={() => setScheduling(true)}><CalendarClock /> {t('New schedule')}</Button>
            ) : null}
            {can('expenses.create') ? <Button onClick={() => openExpense()}><Plus /> {t('Add expense')}</Button> : null}
          </>
        }
      />
      <div className="mb-3">
        <Segmented
          label={t('Show')}
          value={p.tab as 'expenses' | 'recurring'}
          onChange={(v) => setP({ tab: v })}
          options={[
            { value: 'expenses', label: t('Expenses') },
            { value: 'recurring', label: t('Recurring') },
          ]}
        />
      </div>
      {p.tab === 'recurring' ? <RecurringList onNew={() => setScheduling(true)} /> : <ExpenseList p={p} setP={setP} />}
      <Dialog open={scheduling} onOpenChange={setScheduling}>
        <DialogContent title={t('New recurring expense')} description={t('For rent, wages and other regular payments.')}>
          {scheduling ? <RecurringForm onDone={() => { setScheduling(false); setP({ tab: 'recurring' }); }} /> : null}
        </DialogContent>
      </Dialog>
    </div>
  );
}

type Params = { category: string; from: string; to: string; search: string; reversed: string; page: number };

function ExpenseList({ p, setP }: { p: Params; setP: (patch: Partial<Params & { tab: string }>) => void }) {
  const { path, can, today } = useOrg();
  const { openExpense } = useQuickActions();
  const invalidate = useInvalidateMoneyOut();
  const [search, setSearch] = React.useState(p.search);
  const [reversing, setReversing] = React.useState<ExpenseDto | null>(null);
  const [attaching, setAttaching] = React.useState<ExpenseDto | null>(null);
  const debounced = useDebounced(search, 300);
  React.useEffect(() => {
    if (debounced !== p.search) setP({ search: debounced });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [debounced]);
  const monthStart = `${today.slice(0, 8)}01`;
  const preset = !p.from && !p.to ? 'all' : p.from === monthStart && p.to === today ? 'month' : p.from === addDays(today, -29) && p.to === today ? '30' : 'custom';

  const q = useQuery({
    queryKey: ['expenses', 'list', p],
    queryFn: () =>
      api<ExpenseListResponse>(path('expenses'), {
        query: { category: p.category, from: p.from, to: p.to, search: p.search, includeReversed: p.reversed === '1' ? 'true' : undefined, page: p.page, pageSize: 25 },
      }),
    placeholderData: (prev) => prev,
  });
  const reverse = useMutation({
    mutationFn: ({ id, reason }: { id: string; reason: string }) => api(path(`expenses/${id}/reverse`), { method: 'POST', body: { reason } }),
    onSuccess: () => {
      invalidate();
      toast.success(t('Expense reversed'));
      setReversing(null);
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  return (
    <>
      <Card>
        <div className="flex flex-col gap-3 border-b border-line p-4">
          <div className="flex flex-col gap-3 lg:flex-row lg:items-center">
            <Segmented
              label={t('Period')}
              value={preset as 'all' | 'month' | '30' | 'custom'}
              onChange={(v) => {
                if (v === 'all') setP({ from: '', to: '' });
                else if (v === 'month') setP({ from: monthStart, to: today });
                else if (v === '30') setP({ from: addDays(today, -29), to: today });
                else setP({ from: p.from || monthStart, to: p.to || today });
              }}
              options={[
                { value: 'all', label: t('All time') },
                { value: 'month', label: t('This month') },
                { value: '30', label: t('Last 30 days') },
                { value: 'custom', label: t('Custom') },
              ]}
            />
            {preset === 'custom' ? (
              <div className="flex items-center gap-2 text-sm">
                <label className="sr-only" htmlFor="exp-from">{t('From')}</label>
                <Input id="exp-from" type="date" className="h-10 w-auto" value={p.from} max={p.to || today} onChange={(e) => setP({ from: e.target.value })} />
                <span className="text-muted">to</span>
                <label className="sr-only" htmlFor="exp-to">To</label>
                <Input id="exp-to" type="date" className="h-10 w-auto" value={p.to} min={p.from} onChange={(e) => setP({ to: e.target.value })} />
              </div>
            ) : null}
          </div>
          <div className="flex flex-col gap-2 sm:flex-row">
            <div className="relative flex-1">
              <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-subtle" aria-hidden />
              <Input aria-label={t('Search expenses')} placeholder={t('Description, paid to or reference')} className="h-10 pl-9" value={search} onChange={(e) => setSearch(e.target.value)} />
            </div>
            <label className="sr-only" htmlFor="exp-cat-filter">{t('Category')}</label>
            <Select id="exp-cat-filter" className="h-10 sm:w-48" value={p.category} onChange={(e) => setP({ category: e.target.value })}>
              <option value="">{t('All categories')}</option>
              {EXPENSE_CATEGORIES.map((c) => <option key={c} value={c}>{tx(EXPENSE_CATEGORY_LABELS[c])}</option>)}
            </Select>
            <label className="flex h-10 shrink-0 cursor-pointer items-center gap-2 px-1 text-sm text-muted">
              <input type="checkbox" className="size-4 accent-navy-900" checked={p.reversed === '1'} onChange={(e) => setP({ reversed: e.target.checked ? '1' : '' })} />
              {t('Show reversals')}
            </label>
          </div>
        </div>

        {q.data ? (
          <div className="border-b border-line px-5 py-4">
            <p className="text-[13px] font-medium text-muted">{t('Net spent')}{p.from || p.to ? ` · ${date(p.from || null)} – ${date(p.to || null)}` : ''}</p>
            <p className="num mt-1 text-2xl font-semibold tracking-tight">{inr(q.data.netTotalPaise)}</p>
            {q.data.byCategory.length ? (
              <ul className="mt-3 flex flex-wrap gap-2" aria-label={t('By category')}>
                {q.data.byCategory.map((c) => (
                  <li key={c.category}>
                    <button
                      onClick={() => setP({ category: p.category === c.category ? '' : c.category })}
                      aria-pressed={p.category === c.category}
                      className={cn(
                        'num inline-flex h-8 items-center gap-1.5 rounded-full border px-3 text-xs font-medium',
                        p.category === c.category ? 'border-navy-900 bg-navy-900 text-white' : 'border-line bg-surface hover:bg-navy-50',
                      )}
                    >
                      {tx(EXPENSE_CATEGORY_LABELS[c.category])} <span className={p.category === c.category ? 'text-white/80' : 'text-muted'}>{inr(c.netPaise)}</span>
                    </button>
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        ) : null}

        {q.error ? <ErrorPanel message={errorMessage(q.error)} onRetry={() => q.refetch()} /> : null}
        {q.isLoading ? <SkeletonRows /> : null}
        {q.data && !q.data.items.length ? (
          <EmptyState
            icon={<Receipt className="size-5" />}
            title={p.category || p.search || p.from ? t('No expenses match') : t('No expenses recorded')}
            description={p.category || p.search || p.from ? t('Try another period or filter.') : t('Record rent, electricity, transport and other running costs to see where money goes.')}
            action={can('expenses.create') ? <Button onClick={() => openExpense()}>{t('Add expense')}</Button> : undefined}
          />
        ) : null}
        {q.data?.items.length ? (
          <>
            <ul className="divide-y divide-line">
              {q.data.items.map((e) => (
                <li key={e.id} className="flex items-center justify-between gap-3 px-4 py-3 sm:px-5">
                  <span className="min-w-0">
                    <span className={cn('flex flex-wrap items-center gap-2 font-medium', e.status === 'reversed' && 'text-muted')}>
                      <span className={cn('truncate', e.status === 'reversed' && 'line-through')}>{e.description}</span>
                      {e.status === 'reversed' ? <Badge tone="neutral" icon={<RotateCcw aria-hidden />}>{t('Reversed')}</Badge> : null}
                      {e.kind === 'reversal' ? <Badge tone="neutral" icon={<RotateCcw aria-hidden />}>{t('Reversal')}</Badge> : null}
                      {e.recurringExpenseId ? <Badge tone="info" icon={<CalendarClock aria-hidden />}>{t('Scheduled')}</Badge> : null}
                    </span>
                    <span className="block truncate text-xs text-muted">
                      {tx(EXPENSE_CATEGORY_LABELS[e.category])} · {tx(METHOD_LABELS[e.method])} · {date(e.expenseDate)} · {e.reference}{e.payee ? ` · ${e.payee}` : ''}
                    </span>
                  </span>
                  <span className="flex shrink-0 items-center gap-2">
                    <span className={cn('num font-semibold', e.kind === 'reversal' && 'text-positive', e.status === 'reversed' && 'text-muted line-through')}>
                      {e.kind === 'reversal' ? '−' : ''}{inr(e.amountPaise)}
                    </span>
                    {e.kind === 'expense' ? (
                      <Button variant="ghost" size="sm" aria-label={t('Bills and receipts for {name}', { name: e.description })} onClick={() => setAttaching(e)}>
                        <Paperclip />
                      </Button>
                    ) : null}
                    {can('expenses.correct') && e.kind === 'expense' && e.status === 'posted' ? (
                      <Button variant="ghost" size="sm" aria-label={t('Reverse {what}', { what: e.description })} onClick={() => setReversing(e)}>
                        <RotateCcw />
                        <span className="hidden sm:inline">{t('Reverse')}</span>
                      </Button>
                    ) : null}
                  </span>
                </li>
              ))}
            </ul>
            <Pagination page={q.data.page} pageSize={q.data.pageSize} total={q.data.total} onPage={(page) => setP({ page })} />
          </>
        ) : null}
      </Card>
      <Dialog open={!!attaching} onOpenChange={(o) => !o && setAttaching(null)}>
        {attaching ? (
          <DialogContent title={`${attaching.reference} · ${attaching.description}`} description={`${inr(attaching.amountPaise)} · ${date(attaching.expenseDate)}`}>
            <Attachments entityType="expense" entityId={attaching.id} />
          </DialogContent>
        ) : null}
      </Dialog>
      <Dialog open={!!reversing} onOpenChange={(o) => !o && setReversing(null)}>
        {reversing ? (
          <DialogContent title={t('Reverse {what}?', { what: reversing.reference })} description={`${reversing.description} · ${inr(reversing.amountPaise)} · ${date(reversing.expenseDate)}`}>
            <ReverseForm loading={reverse.isPending} onSubmit={(reason) => reverse.mutate({ id: reversing.id, reason })} />
          </DialogContent>
        ) : null}
      </Dialog>
    </>
  );
}

function RecurringList({ onNew }: { onNew: () => void }) {
  const { path, can } = useOrg();
  const invalidate = useInvalidateMoneyOut();
  const [recording, setRecording] = React.useState<{ schedule: RecurringExpenseDto; occurrence: string } | null>(null);
  const q = useQuery({ queryKey: ['expenses', 'recurring'], queryFn: () => api<RecurringExpenseDto[]>(path('expenses/recurring')) });
  const toggle = useMutation({
    mutationFn: (r: RecurringExpenseDto) => api<RecurringExpenseDto>(path(`expenses/recurring/${r.id}`), { method: 'PATCH', body: { active: !r.active } }),
    onSuccess: (r) => {
      invalidate();
      toast.success(r.active ? t('Schedule resumed') : t('Schedule paused'));
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  return (
    <>
      <p className="mb-3 text-sm text-muted">
        {t('Schedules never record expenses on their own. When a date comes up it shows as due — tap Record once you have actually paid. Upcoming dates are used in the cash-flow forecast.')}
      </p>
      <Card>
        {q.error ? <ErrorPanel message={errorMessage(q.error)} onRetry={() => q.refetch()} /> : null}
        {q.isLoading ? <SkeletonRows rows={3} /> : null}
        {q.data && !q.data.length ? (
          <EmptyState
            icon={<CalendarClock className="size-5" />}
            title={t('No recurring expenses')}
            description={t('Add rent, wages or subscriptions so they show up in your forecast and remind you when due.')}
            action={can('expenses.correct') ? <Button onClick={onNew}>{t('New schedule')}</Button> : undefined}
          />
        ) : null}
        {q.data?.length ? (
          <ul className="divide-y divide-line">
            {q.data.map((r) => (
              <li key={r.id} className={cn('px-4 py-4 sm:px-5', !r.active && 'opacity-70')}>
                <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                  <div className="min-w-0">
                    <p className="flex flex-wrap items-center gap-2 font-medium">
                      {r.description}
                      {!r.active ? <Badge tone="neutral" icon={<Pause aria-hidden />}>{t('Paused')}</Badge> : null}
                    </p>
                    <p className="num text-sm text-muted">
                      {inr(r.amountPaise)} · {r.frequency === 'monthly' ? t('monthly on day {n}', { n: Number(r.startDate.slice(8, 10)) }) : t('weekly')} · {tx(EXPENSE_CATEGORY_LABELS[r.category])} · {tx(METHOD_LABELS[r.method])}
                      {r.payee ? ` · ${r.payee}` : ''}
                    </p>
                    <p className="mt-0.5 text-xs text-muted">
                      {r.nextOccurrence ? t('Next: {date}', { date: date(r.nextOccurrence) }) : r.active ? t('No further dates') : t('Paused')}
                      {r.endDate ? ` · ${t('ends {date}', { date: date(r.endDate) })}` : ''}
                      {r.lastRecorded ? ` · ${t('last recorded {date}', { date: date(r.lastRecorded.expenseDate) })}` : ''}
                    </p>
                  </div>
                  {can('expenses.correct') ? (
                    <Button variant="secondary" size="sm" loading={toggle.isPending && toggle.variables?.id === r.id} onClick={() => toggle.mutate(r)}>
                      {r.active ? <><Pause /> {t('Pause')}</> : <><Play /> {t('Resume')}</>}
                    </Button>
                  ) : null}
                </div>
                {r.dueOccurrences.length ? (
                  <ul className="mt-3 flex flex-wrap gap-2" aria-label={t('Due dates for {name}', { name: r.description })}>
                    {r.dueOccurrences.map((d) => (
                      <li key={d} className="flex h-9 items-center gap-2 rounded-full border border-pending/30 bg-pending-soft pr-1 pl-3 text-sm text-pending">
                        <span>{t('Due {date}', { date: date(d) })}</span>
                        {can('expenses.create') && r.active ? (
                          <button
                            onClick={() => setRecording({ schedule: r, occurrence: d })}
                            className="h-7 rounded-full bg-surface px-3 text-xs font-semibold text-ink shadow-xs hover:bg-navy-50"
                          >
                            {t('Record')}
                          </button>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                ) : null}
              </li>
            ))}
          </ul>
        ) : null}
      </Card>
      <Dialog open={!!recording} onOpenChange={(o) => !o && setRecording(null)}>
        {recording ? (
          <DialogContent title={t('Record {what}', { what: recording.schedule.description })} description={t('Creates an actual expense for this date.')}>
            <RecordOccurrenceForm schedule={recording.schedule} occurrence={recording.occurrence} onDone={() => setRecording(null)} />
          </DialogContent>
        ) : null}
      </Dialog>
    </>
  );
}

export default function ExpensesPage() {
  const { can } = useOrg();
  if (!can('expenses.read')) return <NoAccess />;
  return <Suspense><ExpensesView /></Suspense>;
}
