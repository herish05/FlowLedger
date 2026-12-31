'use client';

import * as React from 'react';
import Link from 'next/link';
import { Suspense } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { AlertTriangle, ArrowDownLeft, ArrowUpRight, Banknote, CircleCheck, Landmark, Telescope } from 'lucide-react';
import { toast } from 'sonner';
import type { CashActualResponse, CashForecastResponse, OpeningCashDto } from '@flowledger/contracts';
import { api, errorMessage } from '@/lib/api';
import { serverText } from '@/lib/server-text';
import { useOrg } from '@/lib/session';
import { addDays, cn, date, dateTime, inr, paiseToInput, rupeesToPaise } from '@/lib/utils';
import { useListParams } from '@/lib/use-list-params';
import { useInvalidateMoneyOut } from '@/components/money-out-forms';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Field, Input } from '@/components/ui/input';
import { Card, ErrorPanel, PageHeader, Segmented, Skeleton, NoAccess } from '@/components/ui/misc';
import { t } from '@/lib/i18n/translate';

const HATCH = 'bg-[repeating-linear-gradient(135deg,transparent_0_10px,rgba(11,27,63,0.035)_10px_20px)]';

function CashFlowView() {
  const { path, can, today } = useOrg();
  const monthStart = `${today.slice(0, 8)}01`;
  const [p, setP] = useListParams({ from: '', to: '', horizon: '30' });
  const from = p.from || monthStart;
  const to = p.to || today;
  const [editingOpening, setEditingOpening] = React.useState(false);

  const opening = useQuery({
    queryKey: ['cashflow', 'opening'],
    queryFn: () => api<{ openingBalance: OpeningCashDto | null }>(path('cashflow/opening-balance')),
  });
  const actual = useQuery({
    queryKey: ['cashflow', 'actual', from, to],
    queryFn: () => api<CashActualResponse>(path('cashflow/actual'), { query: { from, to } }),
    enabled: from <= to,
    placeholderData: (prev) => prev,
  });
  const forecast = useQuery({
    queryKey: ['cashflow', 'forecast', p.horizon],
    queryFn: () => api<CashForecastResponse>(path('cashflow/forecast'), { query: { horizon: p.horizon } }),
    placeholderData: (prev) => prev,
  });

  const ob = opening.data?.openingBalance ?? null;
  const preset = !p.from && !p.to ? 'month' : p.from === addDays(today, -29) && p.to === today ? '30' : 'custom';

  return (
    <div>
      <PageHeader title={t('Cash flow')} description={t('What actually moved through cash and bank, and — separately — what is expected next.')} />

      {opening.data && !ob ? (
        <Card className="mb-6 border-pending/30 bg-pending-soft/60 p-5">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex gap-3">
              <AlertTriangle className="mt-0.5 size-5 shrink-0 text-pending" aria-hidden />
              <div>
                <p className="font-semibold text-ink">{t('Set your opening cash and bank balance')}</p>
                <p className="mt-0.5 text-sm text-muted">
                  {t('Without it, balances here only count money recorded in FlowLedger, so they will look lower than what you really hold.')}
                </p>
              </div>
            </div>
            {can('settings.manage') ? (
              <Button onClick={() => setEditingOpening(true)}>{t('Set opening balance')}</Button>
            ) : (
              <p className="text-sm text-muted">{t('Ask the owner to set it.')}</p>
            )}
          </div>
        </Card>
      ) : null}

      {/* ------------------------------------------------------------ ACTUAL */}
      <section aria-labelledby="actual-h" className="mb-8">
        <div className="mb-3 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <h2 id="actual-h" className="flex items-center gap-2 text-lg font-semibold">
            <span className="inline-flex h-6 items-center gap-1 rounded-full bg-positive-soft px-2 text-xs font-semibold text-positive">
              <CircleCheck className="size-3.5" aria-hidden /> {t('Actual')}
            </span>
            {t('Money that actually moved')}
          </h2>
          <div className="flex flex-col gap-2 sm:items-end">
            <Segmented
              label={t('Period')}
              value={preset as 'month' | '30' | 'custom'}
              onChange={(v) => {
                if (v === 'month') setP({ from: '', to: '' });
                else if (v === '30') setP({ from: addDays(today, -29), to: today });
                else setP({ from, to });
              }}
              options={[
                { value: 'month', label: t('This month') },
                { value: '30', label: t('Last 30 days') },
                { value: 'custom', label: t('Custom') },
              ]}
            />
            {preset === 'custom' ? (
              <div className="flex items-center gap-2 text-sm">
                <label className="sr-only" htmlFor="cf-from">{t('From')}</label>
                <Input id="cf-from" type="date" className="h-10 w-auto" value={from} max={to} onChange={(e) => setP({ from: e.target.value, to })} />
                <span className="text-muted">to</span>
                <label className="sr-only" htmlFor="cf-to">To</label>
                <Input id="cf-to" type="date" className="h-10 w-auto" value={to} min={from} max={today} onChange={(e) => setP({ from, to: e.target.value })} />
              </div>
            ) : null}
          </div>
        </div>
        {actual.error ? <ErrorPanel message={errorMessage(actual.error)} onRetry={() => actual.refetch()} /> : null}
        {!actual.data ? <Skeleton className="h-48" /> : <ActualView a={actual.data} />}
      </section>

      {/* ------------------------------------------------------------ FORECAST */}
      <section aria-labelledby="forecast-h" className="mb-8">
        <div className="mb-3 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <h2 id="forecast-h" className="flex items-center gap-2 text-lg font-semibold">
            <span className="inline-flex h-6 items-center gap-1 rounded-full border border-dashed border-navy-600 bg-navy-50 px-2 text-xs font-semibold text-navy-700">
              <Telescope className="size-3.5" aria-hidden /> {t('Forecast')}
            </span>
            {t('Expected, not yet real')}
          </h2>
          <Segmented
            label={t('Forecast horizon')}
            value={p.horizon as '7' | '30' | '90'}
            onChange={(v) => setP({ horizon: v })}
            options={[
              { value: '7', label: t('7 days') },
              { value: '30', label: t('30 days') },
              { value: '90', label: t('90 days') },
            ]}
          />
        </div>
        {forecast.error ? <ErrorPanel message={errorMessage(forecast.error)} onRetry={() => forecast.refetch()} /> : null}
        {!forecast.data ? <Skeleton className="h-48" /> : <ForecastView f={forecast.data} />}
      </section>

      {/* ------------------------------------------------------------ OPENING BALANCE */}
      <section aria-labelledby="opening-h">
        <Card className="p-5">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
            <div>
              <h2 id="opening-h" className="text-[15px] font-semibold">{t('Opening balance')}</h2>
              {ob ? (
                <p className="num mt-1 text-sm text-muted">
                  {t('As of {date}: cash {cash}, bank {bank} · set {when}', { date: date(ob.asOfDate), cash: inr(ob.cashPaise), bank: inr(ob.bankPaise), when: dateTime(ob.setAt) })}
                </p>
              ) : (
                <p className="mt-1 text-sm text-muted">{t('Not set yet.')}</p>
              )}
            </div>
            {can('settings.manage') ? (
              <Button variant="secondary" onClick={() => setEditingOpening(true)}>{ob ? t('Change') : t('Set opening balance')}</Button>
            ) : null}
          </div>
        </Card>
      </section>

      <Dialog open={editingOpening} onOpenChange={setEditingOpening}>
        <DialogContent title={t('Opening cash and bank balance')} description={t('What you held on the day you started using FlowLedger.')}>
          {editingOpening ? <OpeningForm current={ob} onDone={() => setEditingOpening(false)} /> : null}
        </DialogContent>
      </Dialog>
    </div>
  );
}

function ActualView({ a }: { a: CashActualResponse }) {
  const [allDays, setAllDays] = React.useState(false);
  const days = allDays ? a.days : a.days.filter((d) => d.inflowPaise || d.outflowPaise);
  const maxFlow = Math.max(1, ...a.days.map((d) => Math.max(d.inflowPaise, d.outflowPaise)));
  return (
    <Card className="overflow-hidden">
      <div className="grid grid-cols-2 gap-px bg-line md:grid-cols-4">
        <Cell label={`${t('Opening')} · ${date(a.from)}`} value={inr(a.openingPaise)} />
        <Cell label={t('Money in')} value={inr(a.totalInflowPaise)} tone="positive" icon={<ArrowDownLeft className="size-4" aria-hidden />} />
        <Cell label={t('Money out')} value={inr(a.totalOutflowPaise)} tone="danger" icon={<ArrowUpRight className="size-4" aria-hidden />} />
        <Cell label={`${t('Closing')} · ${date(a.to)}`} value={inr(a.closingPaise)} strong />
      </div>
      <div className="grid gap-4 border-t border-line p-5 md:grid-cols-[1fr_1.4fr]">
        <div>
          <h3 className="mb-2 text-sm font-semibold">{t('Where it sits now')}</h3>
          <dl className="space-y-2 text-sm">
            <div className="flex items-center justify-between gap-3">
              <dt className="flex items-center gap-2 text-muted"><Banknote className="size-4" aria-hidden /> {t('Cash in hand')}</dt>
              <dd className="num font-medium">{inr(a.byAccount.cashPaise)}</dd>
            </div>
            <div className="flex items-center justify-between gap-3">
              <dt className="flex items-center gap-2 text-muted"><Landmark className="size-4" aria-hidden /> {t('Bank & UPI')}</dt>
              <dd className="num font-medium">{inr(a.byAccount.bankPaise)}</dd>
            </div>
          </dl>
        </div>
        <div>
          <h3 className="mb-2 text-sm font-semibold">{t('By source')}</h3>
          {a.bySource.length ? (
            <table className="w-full text-sm">
              <caption className="sr-only">{t('Money in and out by source')}</caption>
              <thead>
                <tr className="text-left text-xs text-muted">
                  <th className="pb-1 font-medium">{t('Source')}</th>
                  <th className="pb-1 text-right font-medium">In</th>
                  <th className="pb-1 text-right font-medium">{t('Out')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {a.bySource.map((s) => (
                  <tr key={s.source}>
                    <td className="py-1.5">{serverText(s.label)}</td>
                    <td className="num py-1.5 text-right text-positive">{s.inflowPaise ? inr(s.inflowPaise) : '—'}</td>
                    <td className="num py-1.5 text-right text-danger">{s.outflowPaise ? inr(s.outflowPaise) : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <p className="text-sm text-muted">{t('No cash or bank movement in this period.')}</p>
          )}
        </div>
      </div>
      <div className="border-t border-line">
        <div className="flex items-center justify-between px-5 py-3">
          <h3 className="text-sm font-semibold">{t('Day by day')}</h3>
          <label className="flex cursor-pointer items-center gap-2 text-sm text-muted">
            <input type="checkbox" className="size-4 accent-navy-900" checked={allDays} onChange={(e) => setAllDays(e.target.checked)} />
            {t('Include quiet days')}
          </label>
        </div>
        {days.length ? (
          <ul className="divide-y divide-line border-t border-line">
            {[...days].reverse().map((d) => (
              <li key={d.date} className="grid grid-cols-[5.5rem_1fr_auto] items-center gap-3 px-5 py-2 text-sm sm:grid-cols-[7rem_1fr_8rem_8rem_8rem]">
                <span className="text-muted">{date(d.date).slice(0, 6)}</span>
                <span className="flex flex-col gap-1" aria-hidden>
                  <span className="h-1.5 rounded-full bg-positive/70" style={{ width: `${(d.inflowPaise / maxFlow) * 100}%` }} />
                  <span className="h-1.5 rounded-full bg-danger/60" style={{ width: `${(d.outflowPaise / maxFlow) * 100}%` }} />
                </span>
                <span className="num hidden text-right text-positive sm:block">{d.inflowPaise ? `+${inr(d.inflowPaise)}` : ''}</span>
                <span className="num hidden text-right text-danger sm:block">{d.outflowPaise ? `−${inr(d.outflowPaise)}` : ''}</span>
                <span className="num text-right font-medium">
                  <span className="sr-only">{t('In {in}, out {out}, closing', { in: inr(d.inflowPaise), out: inr(d.outflowPaise) })} </span>
                  {inr(d.closingPaise)}
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="border-t border-line px-5 py-4 text-sm text-muted">{t('No days with movement in this period.')}</p>
        )}
      </div>
    </Card>
  );
}

function ForecastView({ f }: { f: CashForecastResponse }) {
  const negative = f.lowestBalance.balancePaise < 0;
  const flowDays = f.days.filter((d) => d.expectedInPaise || d.expectedOutPaise);
  return (
    <div className={cn('overflow-hidden rounded-[var(--radius-card)] border-2 border-dashed border-navy-600/40 bg-surface', HATCH)}>
      <div className="grid grid-cols-2 gap-px md:grid-cols-4">
        <Cell label={t('Projected start (today’s actual)')} value={inr(f.startingBalancePaise)} transparent />
        <Cell label={t('Expected in')} value={inr(f.totalExpectedInPaise)} tone="positive" icon={<ArrowDownLeft className="size-4" aria-hidden />} transparent />
        <Cell label={t('Expected out')} value={inr(f.totalExpectedOutPaise)} tone="danger" icon={<ArrowUpRight className="size-4" aria-hidden />} transparent />
        <Cell label={t('Projected on {date}', { date: date(f.endDate) })} value={inr(f.endingBalancePaise)} strong transparent tone={f.endingBalancePaise < 0 ? 'danger' : undefined} />
      </div>

      <div className="flex flex-col gap-5 border-t border-dashed border-navy-600/30 p-5">
        <div
          role={negative ? 'alert' : undefined}
          className={cn('flex items-start gap-3 rounded-xl px-4 py-3 text-sm', negative ? 'bg-danger-soft text-danger' : 'bg-surface/80 text-muted')}
        >
          {negative ? <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden /> : null}
          <p>
            {t('Projected lowest point: {amount} on {date}.', { amount: inr(f.lowestBalance.balancePaise), date: date(f.lowestBalance.date) })}
            {negative ? ` ${t('Cash is projected to run short — plan collections or delay a payment before then.')}` : ''}
          </p>
        </div>

        <div className="grid gap-5 lg:grid-cols-2">
          <div>
            <h3 className="mb-2 text-sm font-semibold">{t('Expected flows')}</h3>
            {f.upcoming.length ? (
              <ul className="divide-y divide-line rounded-xl border border-line bg-surface text-sm">
                {f.upcoming.map((u, i) => {
                  const body = (
                    <>
                      <span className="w-14 shrink-0 text-muted">{date(u.date).slice(0, 6)}</span>
                      <span className="min-w-0 flex-1 truncate">{u.label}</span>
                      <span className={cn('num shrink-0', u.direction === 'in' ? 'text-positive' : 'text-danger')}>
                        {u.direction === 'in' ? '+' : '−'}{inr(u.amountPaise)}
                      </span>
                    </>
                  );
                  return (
                    <li key={`${u.date}-${i}`}>
                      {u.href ? (
                        <Link href={u.href} className="flex items-center gap-3 px-3 py-2 hover:bg-navy-50/50">{body}</Link>
                      ) : (
                        <div className="flex items-center gap-3 px-3 py-2">{body}</div>
                      )}
                    </li>
                  );
                })}
              </ul>
            ) : (
              <p className="rounded-xl border border-line bg-surface px-3 py-3 text-sm text-muted">{t('Nothing dated in this window.')}</p>
            )}
            {f.bySource.length ? (
              <dl className="mt-3 space-y-1 text-sm">
                {f.bySource.map((s) => (
                  <div key={s.source} className="flex justify-between gap-3">
                    <dt className="text-muted">{serverText(s.label)}</dt>
                    <dd className="num">{s.inPaise ? <span className="text-positive">+{inr(s.inPaise)}</span> : <span className="text-danger">−{inr(s.outPaise)}</span>}</dd>
                  </div>
                ))}
              </dl>
            ) : null}
          </div>

          <div>
            <h3 className="mb-2 text-sm font-semibold">{t('Projected balance on days with expected flows')}</h3>
            {flowDays.length ? (
              <ul className="divide-y divide-line rounded-xl border border-line bg-surface text-sm">
                {flowDays.map((d) => (
                  <li key={d.date} className="flex items-center justify-between gap-3 px-3 py-2">
                    <span className="text-muted">{date(d.date).slice(0, 6)}</span>
                    <span className="num flex-1 text-right text-xs text-muted">
                      {d.expectedInPaise ? <span className="text-positive">+{inr(d.expectedInPaise)} </span> : null}
                      {d.expectedOutPaise ? <span className="text-danger">−{inr(d.expectedOutPaise)}</span> : null}
                    </span>
                    <span className={cn('num w-28 text-right font-medium', d.projectedBalancePaise < 0 && 'text-danger')}>
                      <span className="sr-only">{t('Projected balance')} </span>{inr(d.projectedBalancePaise)}
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="rounded-xl border border-line bg-surface px-3 py-3 text-sm text-muted">{t('Balance is projected to stay at {amount}.', { amount: inr(f.startingBalancePaise) })}</p>
            )}
            {f.excluded.overdueReceivablesPaise || f.excluded.overduePayablesPaise ? (
              <div className="mt-3 rounded-xl border border-line bg-surface px-3 py-2 text-sm">
                <p className="font-medium">{t('Not in the projection (already overdue, timing unknown)')}</p>
                <ul className="num mt-1 space-y-0.5 text-muted">
                  {f.excluded.overdueReceivablesPaise ? (
                    <li>{t('Overdue from customers:')} <Link href="/customers?filter=overdue" className="text-navy-700 hover:underline">{inr(f.excluded.overdueReceivablesPaise)}</Link></li>
                  ) : null}
                  {f.excluded.overduePayablesPaise ? (
                    <li>{t('Overdue to suppliers:')} <Link href="/payables?status=overdue" className="text-navy-700 hover:underline">{inr(f.excluded.overduePayablesPaise)}</Link></li>
                  ) : null}
                </ul>
              </div>
            ) : null}
          </div>
        </div>

        <div>
          <h3 className="mb-1.5 text-sm font-semibold">{t('Assumptions')}</h3>
          <ul className="list-disc space-y-1 pl-5 text-sm text-muted">
            {f.assumptions.map((a) => <li key={a}>{serverText(a)}</li>)}
          </ul>
        </div>
      </div>
    </div>
  );
}

function Cell({
  label,
  value,
  tone,
  icon,
  strong,
  transparent,
}: {
  label: string;
  value: string;
  tone?: 'positive' | 'danger';
  icon?: React.ReactNode;
  strong?: boolean;
  transparent?: boolean;
}) {
  return (
    <div className={cn('min-w-0 p-4 sm:p-5', transparent ? 'bg-surface/60' : 'bg-surface')}>
      <p className="flex items-center gap-1.5 text-[13px] font-medium text-muted">{icon}{label}</p>
      <p className={cn('num mt-1 truncate font-semibold tracking-tight', strong ? 'text-2xl' : 'text-xl', tone === 'positive' && 'text-positive', tone === 'danger' && 'text-danger')}>
        {value}
      </p>
    </div>
  );
}

function OpeningForm({ current, onDone }: { current: OpeningCashDto | null; onDone: () => void }) {
  const { path, today } = useOrg();
  const invalidate = useInvalidateMoneyOut();
  const [asOf, setAsOf] = React.useState(current?.asOfDate ?? today);
  const [cash, setCash] = React.useState(current ? paiseToInput(current.cashPaise) : '');
  const [bank, setBank] = React.useState(current ? paiseToInput(current.bankPaise) : '');
  const [error, setError] = React.useState<string | null>(null);
  const toPaise = (v: string) => (v.trim() === '' || v.trim() === '0' ? 0 : rupeesToPaise(v));
  const save = useMutation({
    mutationFn: (body: object) => api<OpeningCashDto>(path('cashflow/opening-balance'), { method: 'PUT', body }),
    onSuccess: () => {
      invalidate();
      toast.success(t('Opening balance saved'));
      onDone();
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
        const c = toPaise(cash);
        const b = toPaise(bank);
        if (c === null || b === null) return setError(t('Enter amounts like 25000 or 25000.50 (0 if none)'));
        if (!asOf) return setError(t('Choose the date'));
        save.mutate({ asOfDate: asOf, cashPaise: c, bankPaise: b });
      }}
    >
      {current ? (
        <p className="rounded-lg bg-info-soft px-3 py-2 text-sm text-info">
          {t('Changing this never edits history: the previous opening balance is reversed on its own date and the new one is recorded. Both stay in the audit log.')}
        </p>
      ) : null}
      <Field id="ob-date" label={t('As of date')}>
        <Input id="ob-date" type="date" max={today} value={asOf} onChange={(e) => setAsOf(e.target.value)} />
      </Field>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field id="ob-cash" label={t('Cash in hand (₹)')}>
          <Input id="ob-cash" inputMode="decimal" className="num" placeholder="0" value={cash} onChange={(e) => setCash(e.target.value)} />
        </Field>
        <Field id="ob-bank" label={t('Bank & UPI (₹)')}>
          <Input id="ob-bank" inputMode="decimal" className="num" placeholder="0" value={bank} onChange={(e) => setBank(e.target.value)} />
        </Field>
      </div>
      {error ? <p role="alert" className="rounded-lg bg-danger-soft px-3 py-2 text-sm text-danger">{error}</p> : null}
      <Button type="submit" size="lg" loading={save.isPending}>{t('Save opening balance')}</Button>
    </form>
  );
}

export default function CashFlowPage() {
  const { can } = useOrg();
  if (!can('cashflow.read')) return <NoAccess />;
  return <Suspense><CashFlowView /></Suspense>;
}
