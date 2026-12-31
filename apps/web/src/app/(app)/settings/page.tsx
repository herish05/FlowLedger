'use client';

import * as React from 'react';
import Link from 'next/link';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ShieldCheck, UserPlus } from 'lucide-react';
import { toast } from 'sonner';
import { REMINDER_CHANNELS, ROLE_LABELS, type MemberDto, type OrgSettings, type Role } from '@flowledger/contracts';
import { api, ApiError, errorMessage } from '@/lib/api';
import { useOrg } from '@/lib/session';
import { cn, offsetLabel, parseOffsets, REMINDER_CHANNEL_LABELS } from '@/lib/utils';
import { Badge } from '@/components/status';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Field, Input, Select } from '@/components/ui/input';
import { Card, CardHeader, ErrorPanel, PageHeader, SkeletonRows } from '@/components/ui/misc';
import { InvoiceSettingsCard } from '@/components/invoice-settings';
import { HelpSafetyCard, PlanCard, SupportAccessCard } from '@/components/platform-settings';
import { TrustSettingsCard } from '@/components/trust';
import { LanguageSwitcher } from '@/components/language-switcher';
import { l, t, tx } from '@/lib/i18n/translate';

const POLICY_OPTIONS: { value: OrgSettings['creditPolicyMode']; title: string; body: string }[] = [
  { value: 'warn', title: l('Warn only'), body: l('Show a warning when a limit is crossed, but let staff record the entry. The warning is saved with it.') },
  { value: 'require_override', title: l('Require approval'), body: l('Only managers and owners can go over a limit, and they must give a reason.') },
  { value: 'block', title: l('Block'), body: l('Entries that cross a limit cannot be recorded by anyone.') },
];

const UPI_RE = /^[A-Za-z0-9._-]{2,200}@[A-Za-z][A-Za-z0-9]{1,63}$/;

const STAFF_ROLES: Role[] = ['admin', 'manager', 'accountant', 'cashier', 'collection_executive', 'viewer'];

const toHHMM = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const fromHHMM = (s: string) => {
  const [h, m] = s.split(':').map(Number);
  return (h ?? 0) * 60 + (m ?? 0);
};

export default function SettingsPage() {
  const { can } = useOrg();
  return (
    <div className="max-w-3xl">
      <PageHeader title={t('Settings')} />
      <div className="flex flex-col gap-6">
        <Card>
          <CardHeader title={t('Language')} description={t('Choose the language for FlowLedger on this device. Names and entries stay as they were typed.')} />
          <div className="border-t border-line px-5 py-4">
            <LanguageSwitcher />
          </div>
        </Card>
        {can('settings.manage') ? <BusinessSettings /> : <ReadOnlyBusiness />}
        <InvoiceSettingsCard />
        <TrustSettingsCard />
        {can('team.manage') ? <Team /> : null}
        {can('team.manage') ? <SupportAccessCard /> : null}
        {can('settings.manage') ? <PlanCard /> : null}
        <Security />
        <HelpSafetyCard />
      </div>
    </div>
  );
}

function ReadOnlyBusiness() {
  const { settings, membership } = useOrg();
  return (
    <Card>
      <CardHeader title={t('Business')} description={t('Only the owner or an administrator can change these settings.')} />
      <dl className="grid gap-3 px-5 pb-5 text-sm sm:grid-cols-2">
        <div><dt className="text-muted">{t('Name')}</dt><dd className="font-medium">{membership.orgName}</dd></div>
        <div><dt className="text-muted">{t('Your role')}</dt><dd className="font-medium">{tx(ROLE_LABELS[membership.role])}</dd></div>
        {settings ? <div><dt className="text-muted">{t('Timezone')}</dt><dd className="font-medium">{settings.timezone}</dd></div> : null}
      </dl>
    </Card>
  );
}

function BusinessSettings() {
  const { orgId, settings } = useOrg();
  const qc = useQueryClient();
  const [mode, setMode] = React.useState<OrgSettings['creditPolicyMode']>('warn');
  const [reminders, setReminders] = React.useState(true);
  const [quietStart, setQuietStart] = React.useState('21:00');
  const [quietEnd, setQuietEnd] = React.useState('09:00');
  const [address, setAddress] = React.useState('');
  const [phone, setPhone] = React.useState('');
  const [warnPct, setWarnPct] = React.useState('70');
  const [nearPct, setNearPct] = React.useState('90');
  const [offsets, setOffsets] = React.useState('-3, 0, 3, 7');
  const [minGap, setMinGap] = React.useState('2');
  const [channel, setChannel] = React.useState<OrgSettings['reminderChannel']>('sms');
  const [monthly, setMonthly] = React.useState(false);
  const [portal, setPortal] = React.useState(true);
  const [upi, setUpi] = React.useState('');
  const [error, setError] = React.useState<string | null>(null);
  React.useEffect(() => {
    if (!settings) return;
    setMode(settings.creditPolicyMode);
    setReminders(settings.remindersEnabled);
    setQuietStart(toHHMM(settings.quietHoursStart));
    setQuietEnd(toHHMM(settings.quietHoursEnd));
    setAddress(settings.address ?? '');
    setPhone(settings.phone ?? '');
    setWarnPct(String(settings.creditWarnPct));
    setNearPct(String(settings.creditNearPct));
    setOffsets(settings.reminderOffsets.join(', '));
    setMinGap(String(settings.reminderMinGapDays));
    setChannel(settings.reminderChannel);
    setMonthly(settings.monthlyStatementsEnabled);
    setPortal(settings.portalEnabled);
    setUpi(settings.upiVpa ?? '');
  }, [settings]);
  const parsedOffsets = parseOffsets(offsets);
  const save = useMutation({
    mutationFn: (body: object) => api<OrgSettings>(`/orgs/${orgId}`, { method: 'PATCH', body }),
    onSuccess: (s) => {
      qc.setQueryData(['org', orgId], s);
      qc.invalidateQueries({ queryKey: ['reminders'] });
      toast.success(t('Settings saved'));
    },
    onError: (e) => {
      const fe = e instanceof ApiError ? Object.entries(e.fieldErrors)[0] : undefined;
      setError(fe ? `${fe[0]}: ${fe[1]}` : errorMessage(e));
    },
  });
  if (!settings) return <Card><SkeletonRows rows={3} /></Card>;
  const onSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const w = Number(warnPct);
    const n = Number(nearPct);
    if (!Number.isInteger(w) || w < 1 || w > 98) return setError(t('“Approaching” must be a whole number between 1 and 98'));
    if (!Number.isInteger(n) || n < 2 || n > 99 || n <= w) return setError(t('“Near limit” must be higher than “approaching” and at most 99'));
    if (!parsedOffsets) return setError(t('Reminder days must look like -3, 0, 3, 7 (between -30 and 90)'));
    if (parsedOffsets.length > 10) return setError(t('At most 10 reminder days'));
    const gap = Number(minGap);
    if (!Number.isInteger(gap) || gap < 1 || gap > 30) return setError(t('Minimum gap must be 1–30 days'));
    const ph = phone.replace(/\s+/g, '');
    const vpa = upi.trim();
    if (vpa && !UPI_RE.test(vpa)) return setError(t('UPI ID should look like name@bank (for example guptastore@okhdfcbank)'));
    save.mutate({
      creditPolicyMode: mode,
      remindersEnabled: reminders,
      quietHoursStart: fromHHMM(quietStart),
      quietHoursEnd: fromHHMM(quietEnd),
      address: address.trim() || null,
      phone: ph || null,
      creditWarnPct: w,
      creditNearPct: n,
      reminderOffsets: parsedOffsets,
      reminderMinGapDays: gap,
      reminderChannel: channel,
      monthlyStatementsEnabled: monthly,
      portalEnabled: portal,
      upiVpa: vpa || null,
    });
  };
  return (
    <Card>
      <CardHeader title={settings.name} description={`${settings.city ? `${settings.city} · ` : ''}${settings.timezone}`} />
      <form className="flex flex-col gap-6 px-5 pb-5" onSubmit={onSubmit} noValidate>
        <fieldset className="flex flex-col gap-3">
          <legend className="text-sm font-semibold">{t('Business details')}</legend>
          <p className="-mt-1 text-xs text-muted">{t('Shown on statements and customer links.')}</p>
          <Field id="biz-address" label={t('Address')} optional>
            <Input id="biz-address" maxLength={300} value={address} onChange={(e) => setAddress(e.target.value)} />
          </Field>
          <Field id="biz-phone" label={t('Shop phone')} optional hint={t('Customers can tap to call you from their link.')}>
            <Input id="biz-phone" type="tel" inputMode="tel" maxLength={16} value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="98765 43210" />
          </Field>
        </fieldset>
        <fieldset>
          <legend className="text-sm font-semibold">{t('When a customer goes over their credit limit')}</legend>
          <div className="mt-2 grid gap-2 sm:grid-cols-3">
            {POLICY_OPTIONS.map((o) => (
              <label key={o.value} className={cn('cursor-pointer rounded-xl border p-3 text-sm', mode === o.value ? 'border-navy-900 bg-navy-50' : 'border-line')}>
                <input type="radio" name="policy" className="sr-only" checked={mode === o.value} onChange={() => setMode(o.value)} />
                <span className="font-medium">{tx(o.title)}</span>
                <span className="mt-1 block text-muted">{tx(o.body)}</span>
              </label>
            ))}
          </div>
        </fieldset>
        <fieldset>
          <legend className="text-sm font-semibold">{t('Credit limit warnings')}</legend>
          <div className="mt-2 grid max-w-sm grid-cols-2 gap-3">
            <Field id="warn-pct" label={t('Approaching at (%)')}>
              <Input id="warn-pct" inputMode="numeric" className="num" value={warnPct} onChange={(e) => setWarnPct(e.target.value)} />
            </Field>
            <Field id="near-pct" label={t('Near limit at (%)')}>
              <Input id="near-pct" inputMode="numeric" className="num" value={nearPct} onChange={(e) => setNearPct(e.target.value)} />
            </Field>
          </div>
          <p className="mt-1.5 text-xs text-muted">{t('Staff see these warnings while recording udhaar. Reaching 100% follows the rule above.')}</p>
        </fieldset>
        <fieldset>
          <legend className="text-sm font-semibold">{t('Payment reminders')}</legend>
          <label className="mt-2 flex min-h-11 items-center gap-3 text-sm">
            <input type="checkbox" className="size-5 accent-navy-900" checked={reminders} onChange={(e) => setReminders(e.target.checked)} />
            {t('Send polite automatic reminders to customers who agreed to receive them')}
          </label>
          <div className="mt-2 grid gap-3 sm:grid-cols-2">
            <Field
              id="rem-days"
              label={t('Reminder days (relative to due date)')}
              hint={parsedOffsets ? parsedOffsets.map(offsetLabel).join(' · ') : t('Negative = before, 0 = on the due date, positive = after')}
            >
              <Input id="rem-days" value={offsets} onChange={(e) => setOffsets(e.target.value)} aria-invalid={!parsedOffsets || undefined} />
            </Field>
            <Field id="rem-gap" label={t('Minimum days between reminders')}>
              <Input id="rem-gap" inputMode="numeric" className="num" value={minGap} onChange={(e) => setMinGap(e.target.value)} />
            </Field>
            <Field id="rem-channel-default" label={t('Default channel')}>
              <Select id="rem-channel-default" value={channel} onChange={(e) => setChannel(e.target.value as OrgSettings['reminderChannel'])}>
                {REMINDER_CHANNELS.map((c) => <option key={c} value={c}>{tx(REMINDER_CHANNEL_LABELS[c])}</option>)}
              </Select>
            </Field>
          </div>
          <div className="mt-3 grid max-w-sm grid-cols-2 gap-3">
            <Field id="quiet-start" label={t('Quiet hours from')}>
              <Input id="quiet-start" type="time" value={quietStart} onChange={(e) => setQuietStart(e.target.value)} />
            </Field>
            <Field id="quiet-end" label={t('until')}>
              <Input id="quiet-end" type="time" value={quietEnd} onChange={(e) => setQuietEnd(e.target.value)} />
            </Field>
          </div>
          <p className="mt-1.5 text-xs text-muted">{t('No reminders are sent during quiet hours. Customers can have their own schedule on their Reminders tab.')}</p>
        </fieldset>
        <fieldset>
          <legend className="text-sm font-semibold">{t('Monthly statements')}</legend>
          <label className="mt-2 flex min-h-11 items-start gap-3 text-sm">
            <input type="checkbox" className="mt-0.5 size-5 accent-navy-900" checked={monthly} onChange={(e) => setMonthly(e.target.checked)} />
            <span>
              {t('Generate a statement for every customer with activity at the start of each month')}
              <span className="block text-muted">{t('Statements are saved for you to review and share; they are not sent automatically.')}</span>
            </span>
          </label>
        </fieldset>
        <fieldset>
          <legend className="text-sm font-semibold">{t('Customer portal')}</legend>
          <label className="mt-2 flex min-h-11 items-start gap-3 text-sm">
            <input type="checkbox" className="mt-0.5 size-5 accent-navy-900" checked={portal} onChange={(e) => setPortal(e.target.checked)} />
            <span>
              {t('Let customers see their account with you')}
              <span className="block text-muted">
                {t('Customers sign in at /portal with a code sent to the phone number you saved for them. They can confirm or question entries, see payments and download receipts.')}
              </span>
            </span>
          </label>
          <Field id="upi-vpa" label={t('UPI ID for customer payments')} optional className="mt-3 max-w-sm" hint={t('Shown in the portal as a pay link and QR. You still record payments yourself: nothing is marked paid automatically.')}>
            <Input id="upi-vpa" autoCapitalize="none" autoCorrect="off" spellCheck={false} placeholder="guptastore@okhdfcbank" value={upi} onChange={(e) => setUpi(e.target.value)} aria-invalid={(!!upi.trim() && !UPI_RE.test(upi.trim())) || undefined} />
          </Field>
        </fieldset>
        {error ? <p role="alert" className="rounded-lg bg-danger-soft px-3 py-2 text-sm text-danger">{error}</p> : null}
        <Button type="submit" className="self-start" loading={save.isPending}>{t('Save settings')}</Button>
      </form>
    </Card>
  );
}

function Team() {
  const { orgId, user } = useOrg();
  const qc = useQueryClient();
  const [adding, setAdding] = React.useState(false);
  const q = useQuery({ queryKey: ['members', orgId], queryFn: () => api<MemberDto[]>(`/orgs/${orgId}/members`) });
  const update = useMutation({
    mutationFn: ({ userId, body }: { userId: string; body: object }) => api<MemberDto[]>(`/orgs/${orgId}/members/${userId}`, { method: 'PATCH', body }),
    onSuccess: (m) => {
      qc.setQueryData(['members', orgId], m);
      toast.success(t('Access updated'));
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  return (
    <Card>
      <CardHeader title={t('Team')} description={t('Each role only sees and does what it needs.')} action={<Button size="sm" onClick={() => setAdding(true)}><UserPlus /> {t('Add member')}</Button>} />
      {q.error ? <ErrorPanel message={errorMessage(q.error)} /> : null}
      {!q.data ? <SkeletonRows rows={2} /> : (
        <ul className="divide-y divide-line">
          {q.data.map((m) => {
            const editable = m.role !== 'owner' && m.userId !== user.id;
            return (
              <li key={m.userId} className="flex flex-col gap-2 px-5 py-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="min-w-0">
                  <p className="font-medium">{m.name} {m.userId === user.id ? <span className="text-xs text-muted">({t('you')})</span> : null}</p>
                  <p className="truncate text-xs text-muted">{m.email}</p>
                </div>
                <div className="flex items-center gap-2">
                  {m.status === 'disabled' ? <Badge tone="neutral">{t('Disabled')}</Badge> : null}
                  {editable ? (
                    <>
                      <label className="sr-only" htmlFor={`role-${m.userId}`}>{t('Role for {name}', { name: m.name })}</label>
                      <Select id={`role-${m.userId}`} className="h-9 w-48" value={m.role} onChange={(e) => update.mutate({ userId: m.userId, body: { role: e.target.value } })}>
                        {STAFF_ROLES.map((r) => <option key={r} value={r}>{tx(ROLE_LABELS[r])}</option>)}
                      </Select>
                      <Button size="sm" variant="secondary" onClick={() => update.mutate({ userId: m.userId, body: { status: m.status === 'active' ? 'disabled' : 'active' } })}>
                        {m.status === 'active' ? t('Disable') : t('Enable')}
                      </Button>
                    </>
                  ) : (
                    <Badge tone="info">{tx(ROLE_LABELS[m.role])}</Badge>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
      <Dialog open={adding} onOpenChange={setAdding}>
        <DialogContent title={t('Add team member')} description={t('Share the temporary password with them in person.')}>
          {adding ? <AddMember onDone={() => setAdding(false)} /> : null}
        </DialogContent>
      </Dialog>
    </Card>
  );
}

function AddMember({ onDone }: { onDone: () => void }) {
  const { orgId } = useOrg();
  const qc = useQueryClient();
  const [v, setV] = React.useState({ name: '', email: '', role: 'cashier' as Role, temporaryPassword: '' });
  const [error, setError] = React.useState<string | null>(null);
  const add = useMutation({
    mutationFn: () => api<MemberDto[]>(`/orgs/${orgId}/members`, { method: 'POST', body: v }),
    onSuccess: (m) => {
      qc.setQueryData(['members', orgId], m);
      toast.success(t('{name} added', { name: v.name }));
      onDone();
    },
    onError: (e) => setError(errorMessage(e)),
  });
  return (
    <form className="flex flex-col gap-4" onSubmit={(e) => {
      e.preventDefault();
      setError(null);
      if (v.name.trim().length < 2) return setError(t('Enter their name'));
      if (!/^\S+@\S+\.\S+$/.test(v.email)) return setError(t('Enter a valid email'));
      if (v.temporaryPassword.length < 10) return setError(t('Temporary password needs at least 10 characters'));
      add.mutate();
    }}>
      <Field id="m-name" label={t('Name')}><Input id="m-name" value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} /></Field>
      <Field id="m-email" label={t('Email')}><Input id="m-email" type="email" value={v.email} onChange={(e) => setV({ ...v, email: e.target.value })} /></Field>
      <Field id="m-role" label={t('Role')}>
        <Select id="m-role" value={v.role} onChange={(e) => setV({ ...v, role: e.target.value as Role })}>
          {STAFF_ROLES.map((r) => <option key={r} value={r}>{tx(ROLE_LABELS[r])}</option>)}
        </Select>
      </Field>
      <Field id="m-pass" label={t('Temporary password')} hint={t('At least 10 characters.')}>
        <Input id="m-pass" type="text" autoComplete="new-password" value={v.temporaryPassword} onChange={(e) => setV({ ...v, temporaryPassword: e.target.value })} />
      </Field>
      {error ? <p role="alert" className="text-sm text-danger">{error}</p> : null}
      <Button type="submit" loading={add.isPending}>{t('Add member')}</Button>
    </form>
  );
}

function Security() {
  const { user } = useOrg();
  return (
    <Card>
      <CardHeader
        title={t('Account security')}
        description={t('Password, two-step verification, recent sign-in activity and signing out every device.')}
        action={user.mfaEnabled ? <Badge tone="positive" icon={<ShieldCheck aria-hidden />}>{t('2-step on')}</Badge> : <Badge tone="pending">{t('2-step off')}</Badge>}
      />
      <div className="px-5 pb-5">
        <Button asChild variant="secondary"><Link href="/settings/security"><ShieldCheck /> {t('Manage account security')}</Link></Button>
      </div>
    </Card>
  );
}
