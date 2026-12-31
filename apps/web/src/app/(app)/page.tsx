'use client';

import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import * as React from 'react';
import { AlertTriangle, ArrowDownLeft, ArrowUpRight, ChevronRight, Info, Mic, OctagonAlert, Plus, Receipt, ReceiptText, RotateCcw, Wallet } from 'lucide-react';
import type { DashboardResponse } from '@flowledger/contracts';
import { api, errorMessage } from '@/lib/api';
import { useOrg } from '@/lib/session';
import { cn, date, inr } from '@/lib/utils';
import { useQuickActions } from '@/components/quick-actions';
import { Button } from '@/components/ui/button';
import { Card, CardHeader, EmptyState, ErrorPanel, Skeleton, Stat } from '@/components/ui/misc';
import { PromiseBadge } from '@/components/status';
import { l, t, tx } from '@/lib/i18n/translate';

const AGING_LABELS: Record<keyof DashboardResponse['aging'], string> = {
  current: l('Not yet due'),
  d1_30: l('1–30 days overdue'),
  d31_60: l('31–60 days overdue'),
  d61_90: l('61–90 days overdue'),
  d90_plus: l('Over 90 days overdue'),
};

/** Dashboard alerts come from the API in English; known patterns are shown in the chosen language. */
function alertText(message: string): string {
  let m: RegExpMatchArray | null;
  if ((m = message.match(/^(\d+) customer (?:query needs|queries need) a response$/))) return Number(m[1]) === 1 ? t('1 customer query needs a response') : t('{n} customer queries need a response', { n: m[1]! });
  if ((m = message.match(/^(.+) is overdue across (\d+) customers?$/))) return t('{amount} is overdue across {n} customer(s)', { amount: m[1]!, n: m[2]! });
  if ((m = message.match(/^(\d+) payment (?:promise was|promises were) missed$/))) return Number(m[1]) === 1 ? t('1 payment promise was missed') : t('{n} payment promises were missed', { n: m[1]! });
  if ((m = message.match(/^(\d+) udhaar (?:entry is|entries are) not yet acknowledged by the customer$/))) return Number(m[1]) === 1 ? t('1 udhaar entry is not yet acknowledged by the customer') : t('{n} udhaar entries are not yet acknowledged by the customer', { n: m[1]! });
  if ((m = message.match(/^(.+) of supplier bills are past due$/))) return t('{amount} of supplier bills are past due', { amount: m[1]! });
  return tx(message);
}

/** How each kind of recent activity looks. `reduces`: it lowers what the customer owes. */
const ACTIVITY = {
  udhaar: { label: l('Udhaar given'), icon: ArrowUpRight, tone: 'bg-navy-50 text-navy-900', reduces: false },
  payment: { label: l('Payment received'), icon: ArrowDownLeft, tone: 'bg-positive-soft text-positive', reduces: true },
  reversal: { label: l('Correction'), icon: RotateCcw, tone: 'bg-navy-50 text-muted', reduces: true },
  payment_reversal: { label: l('Payment undone'), icon: RotateCcw, tone: 'bg-navy-50 text-muted', reduces: false },
  refund: { label: l('Advance returned'), icon: ArrowUpRight, tone: 'bg-navy-50 text-navy-900', reduces: false },
  discount: { label: l('Discount'), icon: ArrowDownLeft, tone: 'bg-navy-50 text-muted', reduces: true },
} as const;

export default function OverviewPage() {
  const { can, membership, user } = useOrg();
  if (!can('dashboard.read')) return <StaffHome name={user.name} org={membership.orgName} />;
  return <Dashboard />;
}

function Dashboard() {
  const { path, membership, can } = useOrg();
  const { openUdhaar, openPayment, openVoice } = useQuickActions();
  const q = useQuery({ queryKey: ['dashboard'], queryFn: () => api<DashboardResponse>(path('dashboard')), refetchInterval: 60_000 });

  return (
    <div>
      <div className="mb-6 flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="text-sm text-muted">{q.data ? date(q.data.today) : ' '}</p>
          <h1 className="text-2xl font-semibold tracking-tight">{membership.orgName}</h1>
        </div>
        <div className="flex flex-wrap gap-2">
          {can('sales.create') ? (
            <Button variant="secondary" asChild>
              <Link href="/sales/new">
                <ReceiptText /> {t('New sale')}
              </Link>
            </Button>
          ) : null}
          {can('udhaar.create') ? (
            <Button variant="secondary" onClick={() => openVoice()}>
              <Mic /> {t('Speak udhaar')}
            </Button>
          ) : null}
          {can('payments.create') ? (
            <Button variant="secondary" className="hidden sm:inline-flex" onClick={() => openPayment()}>
              <Wallet /> {t('Record payment')}
            </Button>
          ) : null}
          {can('udhaar.create') ? (
            <Button className="hidden sm:inline-flex" onClick={() => openUdhaar()}>
              <Plus /> {t('Add udhaar')}
            </Button>
          ) : null}
        </div>
      </div>

      {q.error ? <ErrorPanel message={errorMessage(q.error)} onRetry={() => q.refetch()} /> : null}

      {/* Hero numbers */}
      <Card className="overflow-hidden">
        <div className="grid grid-cols-2 gap-px bg-line lg:grid-cols-4">
          <div className="col-span-2 bg-navy-900 p-5 text-white lg:col-span-1">
            <p className="text-[13px] font-medium text-navy-100">{t('Customers owe you')}</p>
            {q.data ? (
              <>
                <p className="num mt-1 text-3xl font-semibold tracking-tight">{inr(q.data.totalOutstandingPaise)}</p>
                <p className="mt-1 text-[13px] text-navy-100">
                  {q.data.customersWithBalance === 1 ? t('1 customer') : t('{n} customers', { n: q.data.customersWithBalance })}
                  {q.data.advancesPaise ? ` · ${t('{amount} held as advances', { amount: inr(q.data.advancesPaise) })}` : ''}
                </p>
              </>
            ) : (
              <Skeleton className="mt-2 h-9 w-40 bg-white/15" />
            )}
          </div>
          <div className="bg-surface p-4 sm:p-5">
            {q.data ? (
              <Stat
                label={t('Overdue')}
                tone={q.data.overduePaise > 0 ? 'danger' : 'default'}
                value={inr(q.data.overduePaise)}
                sub={q.data.overdueCustomers === 1 ? t('1 customer past due date') : t('{n} customers past due date', { n: q.data.overdueCustomers })}
              />
            ) : (
              <StatSkeleton />
            )}
          </div>
          <div className="bg-surface p-4 sm:p-5">
            {q.data ? (
              <Stat label={t('Collected today')} tone="positive" value={inr(q.data.collectedTodayPaise)} sub={t('{amount} this month', { amount: inr(q.data.collectedThisMonthPaise) })} />
            ) : (
              <StatSkeleton />
            )}
          </div>
          <div className="col-span-2 bg-surface p-5 lg:col-span-1">
            {q.data ? (
              <Stat
                label={t('Udhaar given today')}
                value={inr(q.data.udhaarGivenTodayPaise)}
                sub={q.data.pendingAcknowledgements === 1 ? t('1 entry awaiting acknowledgement') : t('{n} entries awaiting acknowledgement', { n: q.data.pendingAcknowledgements })}
              />
            ) : (
              <StatSkeleton />
            )}
          </div>
        </div>
      </Card>

      {q.data && q.data.alerts.length ? (
        <ul className="mt-4 flex flex-col gap-2" aria-label={t('Alerts')}>
          {q.data.alerts.map((a, i) => {
            const Icon = a.severity === 'critical' ? OctagonAlert : a.severity === 'warning' ? AlertTriangle : Info;
            const cls =
              a.severity === 'critical'
                ? 'border-danger/20 bg-danger-soft text-danger'
                : a.severity === 'warning'
                  ? 'border-pending/20 bg-pending-soft text-pending'
                  : 'border-info/15 bg-info-soft text-info';
            const content = (
              <>
                <Icon className="size-4 shrink-0" aria-hidden />
                <span className="flex-1">{alertText(a.message)}</span>
                {a.href ? <ChevronRight className="size-4 shrink-0" aria-hidden /> : null}
              </>
            );
            return (
              <li key={i}>
                {a.href ? (
                  <Link href={a.href} className={cn('flex min-h-11 items-center gap-3 rounded-xl border px-4 py-2.5 text-sm font-medium', cls)}>
                    {content}
                  </Link>
                ) : (
                  <div className={cn('flex min-h-11 items-center gap-3 rounded-xl border px-4 py-2.5 text-sm font-medium', cls)}>{content}</div>
                )}
              </li>
            );
          })}
        </ul>
      ) : null}

      {q.data && (q.data.payables || q.data.cash || q.data.expensesThisMonthPaise !== null) ? <MoneyOut d={q.data} /> : null}

      <div className="mt-6 grid gap-6 lg:grid-cols-[1.4fr_1fr]">
        <div className="flex flex-col gap-6">
          <Card>
            <CardHeader title={t('Recent activity')} action={<Link href="/udhaar" className="text-sm font-medium text-navy-700 hover:underline">{t('View ledger')}</Link>} />
            {!q.data ? (
              <div className="space-y-3 px-5 pb-5">
                {[0, 1, 2, 3].map((i) => (
                  <Skeleton key={i} className="h-10" />
                ))}
              </div>
            ) : q.data.recentActivity.length === 0 ? (
              <EmptyState
                icon={<Plus className="size-5" />}
                title={t('No entries yet')}
                description={t('Record your first udhaar. It takes a few seconds — just a name and an amount.')}
                action={can('udhaar.create') ? <Button onClick={() => openUdhaar()}>{t('Add udhaar')}</Button> : undefined}
              />
            ) : (
              <ul className="divide-y divide-line">
                {q.data.recentActivity.map((a) => {
                  const look = ACTIVITY[a.type];
                  const Icon = look.icon;
                  return (
                    <li key={a.id}>
                      <Link
                        href={a.type === 'payment' || a.type === 'discount' ? `/customers/${a.customerId}` : `/udhaar/${a.id}`}
                        className="flex items-center gap-3 px-5 py-3 hover:bg-navy-50/50"
                      >
                        <span className={cn('flex size-9 shrink-0 items-center justify-center rounded-full', look.tone)} aria-hidden>
                          <Icon className="size-4" />
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-sm font-medium">{a.customerName}</span>
                          <span className="block text-xs text-muted">
                            {tx(look.label)} · {a.reference} · {date(a.date)}
                          </span>
                        </span>
                        <span className={cn('num text-sm font-semibold', a.type === 'payment' && 'text-positive')}>
                          {look.reduces ? '−' : ''}
                          {inr(a.amountPaise)}
                        </span>
                      </Link>
                    </li>
                  );
                })}
              </ul>
            )}
          </Card>

          <Card>
            <CardHeader title={t('Receivables by age')} description={t('Open udhaar grouped by how far past the due date it is.')} />
            <div className="px-5 pb-5">
              {!q.data ? (
                <Skeleton className="h-32" />
              ) : (
                <AgingBars aging={q.data.aging} />
              )}
            </div>
          </Card>
        </div>

        <div className="flex flex-col gap-6">
          <Card>
            <CardHeader title={t('Promises due')} action={<Link href="/promises" className="text-sm font-medium text-navy-700 hover:underline">{t('All promises')}</Link>} />
            {!q.data ? (
              <div className="px-5 pb-5"><Skeleton className="h-16" /></div>
            ) : q.data.promisesDueToday.length === 0 ? (
              <p className="px-5 pb-5 text-sm text-muted">{t('No payment promises are due today.')}</p>
            ) : (
              <ul className="divide-y divide-line">
                {q.data.promisesDueToday.map((p) => (
                  <li key={p.id}>
                    <Link href={`/customers/${p.customerId}`} className="flex items-center justify-between gap-3 px-5 py-3 hover:bg-navy-50/50">
                      <span className="min-w-0">
                        <span className="block truncate text-sm font-medium">{p.customerName}</span>
                        <span className="block text-xs text-muted">by {date(p.promisedDate)}</span>
                      </span>
                      <span className="flex flex-col items-end gap-1">
                        <span className="num text-sm font-semibold">{inr(p.promisedAmountPaise)}</span>
                        <PromiseBadge status={p.status} />
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </Card>

          <Card>
            <CardHeader title={t('Highest balances')} action={<Link href="/customers?sort=balance_desc" className="text-sm font-medium text-navy-700 hover:underline">{t('All customers')}</Link>} />
            {!q.data ? (
              <div className="px-5 pb-5"><Skeleton className="h-24" /></div>
            ) : q.data.topOutstanding.length === 0 ? (
              <p className="px-5 pb-5 text-sm text-muted">{t('Nobody owes you anything right now.')}</p>
            ) : (
              <ol className="divide-y divide-line">
                {q.data.topOutstanding.map((c) => (
                  <li key={c.customerId}>
                    <Link href={`/customers/${c.customerId}`} className="flex items-center justify-between gap-3 px-5 py-3 hover:bg-navy-50/50">
                      <span className="truncate text-sm font-medium">{c.name}</span>
                      <span className="text-right">
                        <span className="num block text-sm font-semibold">{inr(c.balancePaise)}</span>
                        {c.overduePaise > 0 ? <span className="num block text-xs text-danger">{t('{amount} overdue', { amount: inr(c.overduePaise) })}</span> : null}
                      </span>
                    </Link>
                  </li>
                ))}
              </ol>
            )}
          </Card>
        </div>
      </div>
    </div>
  );
}

/** Money-out strip: only the sections this role may see are present in the response. */
function MoneyOut({ d }: { d: DashboardResponse }) {
  const monthStart = `${d.today.slice(0, 8)}01`;
  const cells: React.ReactNode[] = [];
  if (d.payables) {
    cells.push(
      <Link key="pay" href="/payables" className="group block bg-surface p-4 hover:bg-navy-50/40 sm:p-5">
        <Stat
          label={t('You owe suppliers')}
          value={inr(d.payables.totalPayablePaise)}
          sub={
            d.payables.overduePaise > 0 ? (
              <span className="text-danger">{t('{amount} overdue', { amount: inr(d.payables.overduePaise) })} · {t('{amount} due in 7 days', { amount: inr(d.payables.dueNext7DaysPaise) })}</span>
            ) : (
              t('{amount} due in the next 7 days', { amount: inr(d.payables.dueNext7DaysPaise) })
            )
          }
        />
      </Link>,
    );
  }
  if (d.cash) {
    cells.push(
      <Link key="cash" href="/cash-flow" className="block bg-surface p-4 hover:bg-navy-50/40 sm:p-5">
        <Stat
          label={t('Cash & bank')}
          value={inr(d.cash.cashPaise + d.cash.bankPaise)}
          sub={
            d.cash.openingBalanceSet ? (
              t('Cash {cash} · Bank {bank}', { cash: inr(d.cash.cashPaise), bank: inr(d.cash.bankPaise) })
            ) : (
              <span className="text-pending">{t('Set your opening balance for accurate figures')}</span>
            )
          }
        />
      </Link>,
    );
  }
  if (d.expensesThisMonthPaise !== null) {
    cells.push(
      <Link key="exp" href={`/expenses?from=${monthStart}&to=${d.today}`} className="block bg-surface p-4 hover:bg-navy-50/40 sm:p-5">
        <Stat label={t('Expenses this month')} value={inr(d.expensesThisMonthPaise)} sub={t('net of reversals')} />
      </Link>,
    );
  }
  return (
    <section aria-label={t('Money out')} className="mt-6">
      <h2 className="mb-2 text-xs font-semibold tracking-wider text-subtle uppercase">{t('Money out & cash')}</h2>
      <Card className="overflow-hidden">
        <div className={cn('grid gap-px bg-line', cells.length === 3 ? 'sm:grid-cols-3' : cells.length === 2 ? 'sm:grid-cols-2' : '')}>{cells}</div>
      </Card>
    </section>
  );
}

function StatSkeleton() {
  return (
    <div>
      <Skeleton className="h-4 w-24" />
      <Skeleton className="mt-2 h-8 w-32" />
    </div>
  );
}

function AgingBars({ aging }: { aging: DashboardResponse['aging'] }) {
  const entries = Object.entries(aging) as [keyof DashboardResponse['aging'], number][];
  const total = entries.reduce((s, [, v]) => s + v, 0);
  if (total === 0) return <p className="text-sm text-muted">{t('No open udhaar.')}</p>;
  const max = Math.max(...entries.map(([, v]) => v));
  return (
    <dl className="flex flex-col gap-3">
      {entries.map(([k, v]) => {
        const pct = max ? Math.round((v / max) * 100) : 0;
        const share = Math.round((v / total) * 100);
        return (
          <div key={k} className="grid grid-cols-[8.5rem_1fr_auto] items-center gap-3 text-sm sm:grid-cols-[10rem_1fr_auto]">
            <dt className="text-muted">{tx(AGING_LABELS[k])}</dt>
            <div className="h-2.5 overflow-hidden rounded-full bg-navy-50" aria-hidden>
              <div
                className={cn('h-full rounded-full', k === 'current' ? 'bg-navy-600' : k === 'd1_30' ? 'bg-amber-500' : 'bg-danger')}
                style={{ width: `${Math.max(pct, v > 0 ? 2 : 0)}%` }}
              />
            </div>
            <dd className="num w-28 text-right font-medium">
              {inr(v)} <span className="text-xs font-normal text-subtle">{share}%</span>
            </dd>
          </div>
        );
      })}
    </dl>
  );
}

/** Home for roles without dashboard access (e.g. cashier): fast actions only. */
function StaffHome({ name, org }: { name: string; org: string }) {
  const { can } = useOrg();
  const { openUdhaar, openPayment, openPromise, openExpense, openVoice } = useQuickActions();
  return (
    <div>
      <p className="text-sm text-muted">{org}</p>
      <h1 className="text-2xl font-semibold tracking-tight">{t('Namaste, {name}', { name: name.split(' ')[0] ?? '' })}</h1>
      <div className="mt-6 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {can('udhaar.create') ? (
          <button onClick={() => openUdhaar()} className="flex min-h-24 flex-col items-start justify-between rounded-2xl bg-navy-900 p-5 text-left text-white">
            <Plus className="size-6" aria-hidden />
            <span className="text-lg font-semibold">{t('Add udhaar')}</span>
          </button>
        ) : null}
        {can('udhaar.create') ? (
          <button onClick={() => openVoice()} className="flex min-h-24 flex-col items-start justify-between rounded-2xl border border-line bg-surface p-5 text-left">
            <Mic className="size-6 text-navy-700" aria-hidden />
            <span className="text-lg font-semibold">{t('Speak udhaar')}</span>
          </button>
        ) : null}
        {can('sales.create') ? (
          <Link href="/sales/new" className="flex min-h-24 flex-col items-start justify-between rounded-2xl border border-line bg-surface p-5 text-left">
            <ReceiptText className="size-6 text-navy-700" aria-hidden />
            <span className="text-lg font-semibold">{t('New sale')}</span>
          </Link>
        ) : null}
        {can('payments.create') ? (
          <button onClick={() => openPayment()} className="flex min-h-24 flex-col items-start justify-between rounded-2xl border border-line bg-surface p-5 text-left">
            <Wallet className="size-6 text-positive" aria-hidden />
            <span className="text-lg font-semibold">{t('Record payment')}</span>
          </button>
        ) : null}
        {can('expenses.create') ? (
          <button onClick={() => openExpense()} className="flex min-h-24 flex-col items-start justify-between rounded-2xl border border-line bg-surface p-5 text-left">
            <Receipt className="size-6 text-pending" aria-hidden />
            <span className="text-lg font-semibold">{t('Add expense')}</span>
          </button>
        ) : null}
        {can('promises.write') ? (
          <button onClick={() => openPromise()} className="flex min-h-24 flex-col items-start justify-between rounded-2xl border border-line bg-surface p-5 text-left">
            <ArrowUpRight className="size-6 text-navy-700" aria-hidden />
            <span className="text-lg font-semibold">{t('Add promise')}</span>
          </button>
        ) : null}
      </div>
      {can('customers.read') ? (
        <Link href="/customers" className="mt-6 inline-flex items-center gap-1 text-sm font-medium text-navy-700 hover:underline">
          {t('Look up a customer’s balance')} <ChevronRight className="size-4" />
        </Link>
      ) : null}
    </div>
  );
}
