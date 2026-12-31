'use client';

import * as React from 'react';
import Link from 'next/link';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Ban, Gauge, ShieldOff } from 'lucide-react';
import { toast } from 'sonner';
import { REMINDER_CHANNELS, type CreditOverviewDto, type CreditUtilizationDto, type CustomerDetail } from '@flowledger/contracts';
import { api, ApiError, errorMessage } from '@/lib/api';
import { useOrg } from '@/lib/session';
import { cn, date, dateTime, inr, offsetLabel, parseOffsets, REMINDER_CHANNEL_LABELS } from '@/lib/utils';
import { Badge } from './status';
import { Button } from './ui/button';
import { Field, Input, Select } from './ui/input';
import { Card, CardHeader, ErrorPanel, SkeletonRows } from './ui/misc';
import { t, tx } from '@/lib/i18n/translate';

const LEVEL: Record<CreditUtilizationDto['level'], { tone: 'positive' | 'pending' | 'danger' | 'neutral'; bar: string }> = {
  no_limit: { tone: 'neutral', bar: 'bg-navy-600' },
  normal: { tone: 'positive', bar: 'bg-positive' },
  approaching: { tone: 'pending', bar: 'bg-pending' },
  near: { tone: 'danger', bar: 'bg-danger' },
  reached: { tone: 'danger', bar: 'bg-danger' },
};

/** "84% used · Approaching limit" badge, coloured by the business's thresholds. */
export function UtilizationBadge({ u }: { u: CreditUtilizationDto }) {
  return <Badge tone={LEVEL[u.level].tone}>{u.percent !== null ? `${u.percent}% · ${u.label}` : u.label}</Badge>;
}

export function UtilizationBar({ u, warnPct, nearPct }: { u: CreditUtilizationDto; warnPct: number; nearPct: number }) {
  if (u.percent === null) return null;
  const width = Math.min(100, Math.max(0, u.percent));
  return (
    <div>
      <div
        className="relative h-3 overflow-hidden rounded-full bg-navy-50"
        role="meter"
        aria-label={t('Credit limit used')}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={width}
        aria-valuetext={`${u.percent}% used, ${u.label}`}
      >
        <div className={cn('h-full rounded-full', LEVEL[u.level].bar)} style={{ width: `${width}%` }} />
        <span className="absolute inset-y-0 w-px bg-ink/30" style={{ left: `${warnPct}%` }} aria-hidden />
        <span className="absolute inset-y-0 w-px bg-ink/30" style={{ left: `${nearPct}%` }} aria-hidden />
      </div>
      <p className="mt-1 text-xs text-muted">
        {t('Markers at {warn}% (approaching) and {near}% (near limit). Change these in Settings.', { warn: warnPct, near: nearPct })}
      </p>
    </div>
  );
}

export function CreditTab({ customer, onEditLimits }: { customer: CustomerDetail; onEditLimits: () => void }) {
  const { path, can } = useOrg();
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ['customer', customer.id, 'credit'],
    queryFn: () => api<CreditOverviewDto>(path(`customers/${customer.id}/credit`)),
  });
  const toggle = useMutation({
    mutationFn: (patch: { creditEnabled?: boolean; allowLimitOverride?: boolean }) =>
      api<CustomerDetail>(path(`customers/${customer.id}/credit-limits`), {
        method: 'PUT',
        body: {
          creditLimitPaise: customer.creditLimitPaise,
          maxOverdueDays: customer.maxOverdueDays,
          maxOpenEntries: customer.maxOpenEntries,
          paymentTermsDays: customer.paymentTermsDays,
          ...patch,
        },
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['customer', customer.id] });
      qc.invalidateQueries({ queryKey: ['customers'] });
      toast.success(t('Credit settings saved'));
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  if (q.error) return <ErrorPanel message={errorMessage(q.error)} onRetry={() => q.refetch()} />;
  const o = q.data;
  if (!o) return <Card><SkeletonRows rows={3} /></Card>;
  const manage = can('customers.manage_credit');

  return (
    <div className="flex flex-col gap-4">
      <Card className="p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="flex items-center gap-2 font-semibold">
              <Gauge className="size-4 text-muted" aria-hidden /> {t('Credit limit')}
            </h2>
            <p className="num mt-1 text-2xl font-semibold tracking-tight">
              {o.creditLimitPaise === null ? t('No limit set') : inr(o.creditLimitPaise)}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {!o.creditEnabled ? <Badge tone="danger" icon={<Ban aria-hidden />}>{t('Credit off · cash only')}</Badge> : <UtilizationBadge u={o.utilization} />}
            {manage ? <Button size="sm" variant="secondary" onClick={onEditLimits}>{t('Edit limits')}</Button> : null}
          </div>
        </div>
        {o.creditEnabled ? (
          <div className="mt-4">
            <UtilizationBar u={o.utilization} warnPct={o.thresholds.warnPct} nearPct={o.thresholds.nearPct} />
          </div>
        ) : null}
        <dl className="mt-5 grid grid-cols-2 gap-4 text-sm sm:grid-cols-4">
          <div>
            <dt className="text-xs text-muted">{t('Outstanding')}</dt>
            <dd className="num mt-0.5 font-semibold">{inr(o.outstandingPaise)}</dd>
          </div>
          <div>
            <dt className="text-xs text-muted">{t('Available')}</dt>
            <dd className={cn('num mt-0.5 font-semibold', (o.utilization.availableCreditPaise ?? 0) < 0 && 'text-danger')}>
              {o.utilization.availableCreditPaise === null
                ? '—'
                : o.utilization.availableCreditPaise < 0
                  ? t('{amount} over', { amount: inr(-o.utilization.availableCreditPaise) })
                  : inr(o.utilization.availableCreditPaise)}
            </dd>
          </div>
          <div>
            <dt className="text-xs text-muted">{t('Overdue')}</dt>
            <dd className={cn('num mt-0.5 font-semibold', o.overduePaise > 0 && 'text-danger')}>{inr(o.overduePaise)}</dd>
          </div>
          <div>
            <dt className="text-xs text-muted">{t('Open entries')}</dt>
            <dd className="num mt-0.5 font-semibold">
              {o.openEntries}
              {o.maxOpenEntries !== null ? <span className="font-normal text-muted"> / {o.maxOpenEntries}</span> : null}
            </dd>
          </div>
          <div>
            <dt className="text-xs text-muted">{t('Max days overdue')}</dt>
            <dd className="mt-0.5 font-semibold">{o.maxOverdueDays ?? t('No limit')}</dd>
          </div>
          <div>
            <dt className="text-xs text-muted">{t('Payment terms')}</dt>
            <dd className="mt-0.5 font-semibold">{o.paymentTermsDays === null ? t('Business default') : t('{n} days', { n: o.paymentTermsDays })}</dd>
          </div>
          {o.oldestOutstanding ? (
            <div className="col-span-2">
              <dt className="text-xs text-muted">{t('Oldest unpaid')}</dt>
              <dd className="mt-0.5">
                <Link href={`/udhaar/${o.oldestOutstanding.creditTransactionId}`} className="font-medium hover:underline">
                  {o.oldestOutstanding.reference}
                </Link>{' '}
                <span className="num">{inr(o.oldestOutstanding.openPaise)}</span>
                <span className="text-muted"> · {date(o.oldestOutstanding.transactionDate)} · {t('{n} days', { n: o.oldestOutstanding.daysOutstanding })}</span>
              </dd>
            </div>
          ) : null}
        </dl>
      </Card>

      <Card>
        <CardHeader title={t('Credit controls')} description={t('Apply only to this customer. What happens at the limit (warn, approval, block) is set for the whole business in Settings.')} />
        <div className="flex flex-col gap-1 px-5 pb-5">
          <ToggleRow
            id="credit-enabled"
            label={t('Allow udhaar for this customer')}
            hint={t('Turn off to make this customer cash only. Existing balances are not changed.')}
            checked={o.creditEnabled}
            disabled={!manage || toggle.isPending}
            onChange={(v) => toggle.mutate({ creditEnabled: v })}
          />
          <ToggleRow
            id="allow-override"
            label={t('Allow managers to go over this customer’s limits')}
            hint={t('Turn off so nobody can override, even with a reason.')}
            checked={o.allowLimitOverride}
            disabled={!manage || toggle.isPending || !o.creditEnabled}
            onChange={(v) => toggle.mutate({ allowLimitOverride: v })}
          />
          {!manage ? <p className="mt-1 text-xs text-muted">{t('Only roles that manage credit can change these.')}</p> : null}
        </div>
      </Card>

      <Card>
        <CardHeader title={t('Recent limit overrides')} description={t('Every time someone went over a limit, with their reason.')} />
        {o.recentOverrides.length ? (
          <ul className="divide-y divide-line">
            {o.recentOverrides.map((r) => (
              <li key={`${r.creditTransactionId}-${r.createdAt}`} className="px-5 py-3 text-sm">
                <div className="flex justify-between gap-3">
                  <Link href={`/udhaar/${r.creditTransactionId}`} className="font-medium hover:underline">{r.reference}</Link>
                  <span className="num font-medium">{inr(r.amountPaise)}</span>
                </div>
                <p className="text-muted">“{r.reason}”</p>
                <p className="text-xs text-subtle">{r.byUserName ?? t('Unknown')} · {dateTime(r.createdAt)} · {r.mode.replace(/_/g, ' ')}</p>
              </li>
            ))}
          </ul>
        ) : (
          <p className="flex items-center gap-2 px-5 pb-5 text-sm text-muted">
            <ShieldOff className="size-4" aria-hidden /> {t('No overrides recorded.')}
          </p>
        )}
      </Card>
    </div>
  );
}

function ToggleRow({
  id,
  label,
  hint,
  checked,
  disabled,
  onChange,
}: {
  id: string;
  label: string;
  hint: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (v: boolean) => void;
}) {
  return (
    <label htmlFor={id} className={cn('flex min-h-11 items-start gap-3 py-2 text-sm', disabled ? 'cursor-not-allowed opacity-70' : 'cursor-pointer')}>
      <input id={id} type="checkbox" className="mt-0.5 size-5 shrink-0 accent-navy-900" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      <span>
        <span className="font-medium">{label}</span>
        <span className="block text-muted">{hint}</span>
      </span>
    </label>
  );
}

/** Per-customer reminder schedule, channel, consent and opt-out. */
export function ReminderSettingsForm({ customer }: { customer: CustomerDetail }) {
  const { path, settings, can } = useOrg();
  const qc = useQueryClient();
  const [useDefault, setUseDefault] = React.useState(customer.reminderOffsets === null);
  const [offsets, setOffsets] = React.useState((customer.reminderOffsets ?? settings?.reminderOffsets ?? [-3, 0, 3, 7]).join(', '));
  const [channel, setChannel] = React.useState<string>(customer.reminderChannel ?? '');
  const [enabled, setEnabled] = React.useState(customer.remindersEnabled);
  const [pausedUntil, setPausedUntil] = React.useState(customer.remindersPausedUntil ?? '');
  const [optedOut, setOptedOut] = React.useState(customer.remindersOptedOut);
  const [consent, setConsent] = React.useState(customer.contactConsent);
  const [email, setEmail] = React.useState(customer.email ?? '');
  const [error, setError] = React.useState<string | null>(null);
  const editable = can('customers.write');
  const parsed = parseOffsets(offsets);

  const save = useMutation({
    mutationFn: (body: object) => api<CustomerDetail>(path(`customers/${customer.id}/reminder-settings`), { method: 'PUT', body }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['customer', customer.id] });
      qc.invalidateQueries({ queryKey: ['reminders'] });
      toast.success(t('Reminder settings saved'));
    },
    onError: (e) => {
      const fe = e instanceof ApiError ? Object.values(e.fieldErrors)[0] : undefined;
      setError(fe ?? errorMessage(e));
    },
  });

  const defaultText = settings ? settings.reminderOffsets.map(offsetLabel).join(', ') : '';
  return (
    <form
      className="flex flex-col gap-4 px-5 pb-5"
      onSubmit={(e) => {
        e.preventDefault();
        setError(null);
        if (!useDefault && !parsed) return setError(t('Enter days like -3, 0, 3, 7 (between -30 and 90)'));
        save.mutate({
          remindersEnabled: enabled,
          remindersPausedUntil: pausedUntil || null,
          reminderOffsets: useDefault ? null : parsed,
          reminderChannel: channel || null,
          optedOut,
          contactConsent: consent,
          email: email.trim() || null,
        });
      }}
    >
      <fieldset disabled={!editable} className="flex flex-col gap-4">
        <label className="flex min-h-11 items-center gap-3 text-sm">
          <input type="checkbox" className="size-5 accent-navy-900" checked={consent} onChange={(e) => setConsent(e.target.checked)} />
          {t('The customer agreed to receive payment reminders')}
        </label>
        <label className="flex min-h-11 items-center gap-3 text-sm">
          <input type="checkbox" className="size-5 accent-navy-900" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
          {t('Send automatic reminders to this customer')}
        </label>
        <label className="flex min-h-11 items-start gap-3 text-sm">
          <input type="checkbox" className="mt-0.5 size-5 accent-navy-900" checked={optedOut} onChange={(e) => setOptedOut(e.target.checked)} />
          <span>
            {t('Customer asked not to be contacted (opt-out)')}
            <span className="block text-muted">{t('Nothing is sent while this is on, even if reminders are enabled.')}</span>
          </span>
        </label>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field id="rem-channel" label={t('Channel')}>
            <Select id="rem-channel" value={channel} onChange={(e) => setChannel(e.target.value)}>
              <option value="">{t('Business default')}{settings ? ` (${tx(REMINDER_CHANNEL_LABELS[settings.reminderChannel])})` : ''}</option>
              {REMINDER_CHANNELS.map((c) => (
                <option key={c} value={c}>{tx(REMINDER_CHANNEL_LABELS[c])}</option>
              ))}
            </Select>
          </Field>
          <Field id="rem-paused" label={t('Pause until')} optional>
            <Input id="rem-paused" type="date" value={pausedUntil} onChange={(e) => setPausedUntil(e.target.value)} />
          </Field>
        </div>
        {channel === 'email' || email ? (
          <Field id="rem-email" label={t('Email')} optional>
            <Input id="rem-email" type="email" autoComplete="off" value={email} onChange={(e) => setEmail(e.target.value)} />
          </Field>
        ) : null}
        <fieldset>
          <legend className="text-sm font-medium">{t('Schedule')}</legend>
          <label className="mt-2 flex min-h-11 items-center gap-3 text-sm">
            <input type="radio" name="rem-schedule" className="size-5 accent-navy-900" checked={useDefault} onChange={() => setUseDefault(true)} />
            <span>{t('Business default')}{defaultText ? <span className="text-muted"> · {defaultText}</span> : null}</span>
          </label>
          <label className="flex min-h-11 items-center gap-3 text-sm">
            <input type="radio" name="rem-schedule" className="size-5 accent-navy-900" checked={!useDefault} onChange={() => setUseDefault(false)} />
            {t('Custom for this customer')}
          </label>
          {!useDefault ? (
            <Field
              id="rem-offsets"
              label={t('Days relative to the due date')}
              hint={parsed ? parsed.map(offsetLabel).join(' · ') : t('Negative = before the due date, 0 = on it, positive = after. Example: -3, 0, 3, 7')}
              className="mt-1"
            >
              <Input id="rem-offsets" value={offsets} onChange={(e) => setOffsets(e.target.value)} aria-invalid={!parsed || undefined} />
            </Field>
          ) : null}
        </fieldset>
      </fieldset>
      {error ? <p role="alert" className="rounded-lg bg-danger-soft px-3 py-2 text-sm text-danger">{error}</p> : null}
      {editable ? (
        <Button type="submit" className="self-start" loading={save.isPending}>
          {t('Save reminder settings')}
        </Button>
      ) : (
        <p className="text-xs text-muted">{t('Your role can’t change reminder settings.')}</p>
      )}
    </form>
  );
}
