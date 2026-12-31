'use client';

import * as React from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { LifeBuoy, ShieldAlert } from 'lucide-react';
import { toast } from 'sonner';
import { ABUSE_CATEGORIES, type SubscriptionDto, type SupportGrantDto } from '@flowledger/contracts';
import { api, errorMessage } from '@/lib/api';
import { serverText } from '@/lib/server-text';
import { useOrg } from '@/lib/session';
import { cn, date, dateTime, inr, todayLocal } from '@/lib/utils';
import { Badge } from './status';
import { Button } from './ui/button';
import { Dialog, DialogContent } from './ui/dialog';
import { Field, Input, Select, Textarea } from './ui/input';
import { Card, CardHeader, ErrorPanel, SkeletonRows } from './ui/misc';
import { l, t, tx } from '@/lib/i18n/translate';

const GRANT_TONE: Record<SupportGrantDto['status'], 'pending' | 'positive' | 'neutral' | 'danger'> = {
  requested: 'pending',
  approved: 'positive',
  denied: 'neutral',
  revoked: 'neutral',
  expired: 'neutral',
};
const GRANT_LABEL: Record<SupportGrantDto['status'], string> = {
  requested: l('Waiting for you'),
  approved: l('Access allowed'),
  denied: l('Declined'),
  revoked: l('Ended'),
  expired: l('Expired'),
};

/** Owners decide whether FlowLedger support may look at this business's records. */
export function SupportAccessCard() {
  const { path } = useOrg();
  const qc = useQueryClient();
  const [approving, setApproving] = React.useState<SupportGrantDto | null>(null);
  const [hours, setHours] = React.useState('');
  const q = useQuery({ queryKey: ['support-access'], queryFn: () => api<SupportGrantDto[]>(path('support-access')) });
  const decide = useMutation({
    mutationFn: ({ id, action, hours }: { id: string; action: 'approve' | 'deny' | 'revoke'; hours?: number }) =>
      api<SupportGrantDto[]>(path(`support-access/${id}/${action}`), { method: 'POST', body: action === 'approve' ? (hours ? { hours } : {}) : undefined }),
    onSuccess: (data, v) => {
      qc.setQueryData(['support-access'], data);
      setApproving(null);
      toast.success(v.action === 'approve' ? t('Support can now view your records (read-only)') : v.action === 'deny' ? t('Request declined') : t('Support access ended'));
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const h = Number(hours);
  const hoursValid = !hours || (Number.isInteger(h) && h >= 1 && h <= 72);

  return (
    <Card>
      <CardHeader
        title={t('FlowLedger support access')}
        description={t('FlowLedger staff cannot see your customers or amounts unless you allow it here. Access is read-only, ends automatically, and every view is written to your audit log.')}
      />
      {q.error ? <ErrorPanel message={errorMessage(q.error)} onRetry={() => q.refetch()} /> : null}
      {q.isLoading ? <SkeletonRows rows={2} /> : null}
      {q.data && !q.data.length ? <p className="px-5 pb-5 text-sm text-muted">{t('No requests. Support only asks when you contact them about a problem.')}</p> : null}
      {q.data?.length ? (
        <ul className="divide-y divide-line border-t border-line">
          {q.data.map((g) => (
            <li key={g.id} className="flex flex-col gap-2 px-5 py-4 sm:flex-row sm:items-start sm:justify-between">
              <div className="min-w-0 text-sm">
                <p className="flex flex-wrap items-center gap-2 font-medium">
                  {g.adminName ?? t('FlowLedger support')} <Badge tone={GRANT_TONE[g.status]}>{tx(GRANT_LABEL[g.status])}</Badge>
                </p>
                <p className="mt-1">“{g.reason}”</p>
                <p className="mt-1 text-xs text-muted">
                  {g.requestedHours === 1 ? t('Asked {date} for 1 hour', { date: dateTime(g.createdAt) }) : t('Asked {date} for {n} hours', { date: dateTime(g.createdAt), n: g.requestedHours })}
                  {g.status === 'approved' && g.expiresAt ? ` · ${t('ends {date}', { date: dateTime(g.expiresAt) })}` : ''}
                </p>
              </div>
              <div className="flex shrink-0 gap-2">
                {g.status === 'requested' ? (
                  <>
                    <Button size="sm" onClick={() => { setHours(String(g.requestedHours)); setApproving(g); }}>{t('Allow')}</Button>
                    <Button size="sm" variant="secondary" loading={decide.isPending && decide.variables?.id === g.id && decide.variables.action === 'deny'} onClick={() => decide.mutate({ id: g.id, action: 'deny' })}>
                      {t('Decline')}
                    </Button>
                  </>
                ) : null}
                {g.status === 'approved' ? (
                  <Button size="sm" variant="danger" loading={decide.isPending && decide.variables?.id === g.id} onClick={() => decide.mutate({ id: g.id, action: 'revoke' })}>
                    {t('End access now')}
                  </Button>
                ) : null}
              </div>
            </li>
          ))}
        </ul>
      ) : null}
      <Dialog open={!!approving} onOpenChange={(o) => !o && setApproving(null)}>
        {approving ? (
          <DialogContent title={t('Allow read-only support access?')} description={t('Reason given: “{reason}”', { reason: approving.reason })}>
            <ul className="mb-4 list-disc space-y-1 pl-5 text-sm text-muted">
              <li>{t('Support can view customer balances and recent activity. They cannot change anything.')}</li>
              <li>{t('Access ends automatically after the hours you choose. You can end it earlier.')}</li>
              <li>{t('Every time they look, it is recorded in your audit log.')}</li>
            </ul>
            <Field id="grant-hours" label={t('For how many hours?')} hint={t('Between 1 and 72.')} error={hoursValid ? undefined : t('Enter 1 to 72 hours')}>
              <Input id="grant-hours" inputMode="numeric" value={hours} onChange={(e) => setHours(e.target.value.replace(/\D/g, '').slice(0, 2))} />
            </Field>
            <div className="mt-5 flex justify-end gap-2">
              <Button variant="secondary" onClick={() => setApproving(null)}>{t('Cancel')}</Button>
              <Button disabled={!hoursValid} loading={decide.isPending} onClick={() => decide.mutate({ id: approving.id, action: 'approve', hours: hours ? h : undefined })}>
                {t('Allow access')}
              </Button>
            </div>
          </DialogContent>
        ) : null}
      </Dialog>
    </Card>
  );
}

const STATUS_LABEL: Record<SubscriptionDto['status'], string> = { trial: l('Free trial'), active: l('Active'), past_due: l('Payment due'), cancelled: l('Cancelled') };

function UsageBar({ label, used, limit }: { label: string; used: number; limit: number | null }) {
  const pct = limit ? Math.min(100, Math.round((used / limit) * 100)) : 0;
  return (
    <div>
      <div className="flex justify-between text-sm">
        <span className="text-muted">{label}</span>
        <span className="num font-medium">{used}{limit ? ` / ${limit}` : ` (${t('no limit')})`}</span>
      </div>
      {limit ? (
        <div className="mt-1.5 h-2 overflow-hidden rounded-full bg-navy-50" role="progressbar" aria-label={label} aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
          <div className={cn('h-full rounded-full', pct >= 90 ? 'bg-danger' : pct >= 70 ? 'bg-pending' : 'bg-navy-700')} style={{ width: `${pct}%` }} />
        </div>
      ) : null}
    </div>
  );
}

export function PlanCard() {
  const { path } = useOrg();
  const q = useQuery({ queryKey: ['subscription'], queryFn: () => api<SubscriptionDto>(path('subscription')) });
  const s = q.data;
  const daysLeft = s?.trialEndsAt ? Math.max(0, Math.ceil((Date.parse(s.trialEndsAt) - Date.parse(todayLocal())) / 86_400_000)) : null;
  return (
    <Card>
      <CardHeader title={t('Plan & billing')} />
      {q.error ? <ErrorPanel message={errorMessage(q.error)} onRetry={() => q.refetch()} /> : null}
      {q.isLoading ? <SkeletonRows rows={2} /> : null}
      {s ? (
        <div className="flex flex-col gap-4 px-5 pb-5">
          <div className="flex flex-wrap items-end justify-between gap-2">
            <div>
              <p className="text-lg font-semibold">{s.plan.name}</p>
              <p className="num text-sm text-muted">{s.plan.monthlyPricePaise ? t('{amount} / month', { amount: inr(s.plan.monthlyPricePaise) }) : t('Free')}</p>
            </div>
            <Badge tone={s.status === 'active' ? 'positive' : s.status === 'trial' ? 'info' : 'pending'}>
              {tx(STATUS_LABEL[s.status])}
              {s.status === 'trial' && daysLeft !== null ? ` · ${t('Days left: {n}', { n: daysLeft })}` : ''}
            </Badge>
          </div>
          <UsageBar label={t('Customers')} used={s.usage.customers} limit={s.plan.maxCustomers} />
          <UsageBar label={t('Staff accounts')} used={s.usage.staff} limit={s.plan.maxStaff} />
          {s.plan.features.length ? (
            <div>
              <p className="mb-1.5 text-sm text-muted">{t('Included')}</p>
              <ul className="flex flex-wrap gap-1.5">
                {s.plan.features.map((f) => (
                  <li key={f}><Badge tone="neutral">{serverText(f.replace(/_/g, ' '))}</Badge></li>
                ))}
              </ul>
            </div>
          ) : null}
          {s.currentPeriodEnd ? <p className="text-sm text-muted">{t('Paid until {date}', { date: date(s.currentPeriodEnd) })}</p> : null}
          <p className="rounded-lg bg-canvas p-3 text-sm text-muted">
            {t('Online billing is not connected yet. To change plan, contact FlowLedger support.')}
          </p>
        </div>
      ) : null}
    </Card>
  );
}

const CATEGORY_LABELS: Record<(typeof ABUSE_CATEGORIES)[number], string> = {
  harassment: l('Harassment'),
  threats: l('Threats'),
  wrong_records: l('Wrong records'),
  privacy: l('Privacy concern'),
  fraud: l('Fraud'),
  spam: l('Spam or fake messages'),
  other: l('Something else'),
};

/** Report a safety problem to FlowLedger (not to another business). */
export function HelpSafetyCard() {
  const { path } = useOrg();
  const [open, setOpen] = React.useState(false);
  const [category, setCategory] = React.useState<(typeof ABUSE_CATEGORIES)[number]>('other');
  const [description, setDescription] = React.useState('');
  const send = useMutation({
    mutationFn: () => api(path('abuse-reports'), { method: 'POST', body: { category, description: description.trim() } }),
    onSuccess: () => {
      toast.success(t('Report sent to FlowLedger. Thank you.'));
      setOpen(false);
      setDescription('');
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const valid = description.trim().length >= 10;
  return (
    <Card>
      <CardHeader
        title={t('Help & safety')}
        description={t('Something wrong, unsafe or suspicious? Tell FlowLedger. Reports go to our team, not to any business.')}
        action={
          <Button size="sm" variant="secondary" onClick={() => setOpen(true)}>
            <ShieldAlert /> {t('Report a problem')}
          </Button>
        }
      />
      <p className="flex items-start gap-2 px-5 pb-5 text-sm text-muted">
        <LifeBuoy className="mt-0.5 size-4 shrink-0" aria-hidden />
        {t('FlowLedger will never ask for your password, OTP, UPI PIN or card details.')}
      </p>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent title={t('Report a problem to FlowLedger')} description={t('Our team reviews every report.')}>
          <div className="flex flex-col gap-4">
            <Field id="abuse-category" label={t('What kind of problem?')}>
              <Select id="abuse-category" value={category} onChange={(e) => setCategory(e.target.value as typeof category)}>
                {ABUSE_CATEGORIES.map((c) => <option key={c} value={c}>{tx(CATEGORY_LABELS[c])}</option>)}
              </Select>
            </Field>
            <Field id="abuse-text" label={t('What happened?')} hint={t("At least 10 characters. Don't include passwords or PINs.")} error={description && !valid ? t('Please add a little more detail') : undefined}>
              <Textarea id="abuse-text" rows={4} maxLength={2000} value={description} onChange={(e) => setDescription(e.target.value)} />
            </Field>
            <div className="flex justify-end gap-2">
              <Button variant="secondary" onClick={() => setOpen(false)}>{t('Cancel')}</Button>
              <Button disabled={!valid} loading={send.isPending} onClick={() => send.mutate()}>{t('Send report')}</Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
