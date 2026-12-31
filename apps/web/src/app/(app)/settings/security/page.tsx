'use client';

import * as React from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Copy, Download, KeyRound, LogOut, ShieldCheck, ShieldOff } from 'lucide-react';
import { toast } from 'sonner';
import type { MfaSetupResponse, MfaStatusDto, SecurityEventDto } from '@flowledger/contracts';
import { api, errorMessage } from '@/lib/api';
import { dateTime } from '@/lib/utils';
import { Badge } from '@/components/status';
import { Button } from '@/components/ui/button';
import { ConfirmDialog, Dialog, DialogContent } from '@/components/ui/dialog';
import { Field, Input } from '@/components/ui/input';
import { Card, CardHeader, ErrorPanel, PageHeader, SkeletonRows } from '@/components/ui/misc';
import { l, t, tx } from '@/lib/i18n/translate';

const EVENT_LABELS: Record<string, string> = {
  password_reset_requested: l('Password reset link requested'),
  password_reset_completed: l('Password reset'),
  password_changed: l('Password changed'),
  mfa_enabled: l('Two-step verification turned on'),
  mfa_disabled: l('Two-step verification turned off'),
  mfa_recovery_codes_regenerated: l('New recovery codes created'),
  mfa_login_failed: l('Wrong verification code entered'),
  login_with_mfa: l('Signed in with authenticator code'),
  login_with_recovery_code: l('Signed in with a recovery code'),
};

const codeInput = (v: string) => v.replace(/\D/g, '').slice(0, 6);

export default function SecurityPage() {
  return (
    <div className="max-w-3xl">
      <Link href="/settings" className="mb-3 inline-flex h-10 items-center gap-1.5 text-sm font-medium text-muted hover:text-ink">
        <ArrowLeft className="size-4" /> {t('Settings')}
      </Link>
      <PageHeader title={t('Account security')} description={t('Your sign-in, for every business you work with.')} />
      <div className="flex flex-col gap-6">
        <TwoStep />
        <ChangePassword />
        <SignOutEverywhere />
        <Events />
      </div>
    </div>
  );
}

function TwoStep() {
  const qc = useQueryClient();
  const status = useQuery({ queryKey: ['mfa'], queryFn: () => api<MfaStatusDto>('/auth/mfa') });
  const [setup, setSetup] = React.useState<MfaSetupResponse | null>(null);
  const [codes, setCodes] = React.useState<string[] | null>(null);
  const [disabling, setDisabling] = React.useState(false);
  const [regen, setRegen] = React.useState(false);

  const start = useMutation({
    mutationFn: () => api<MfaSetupResponse>('/auth/mfa/setup', { method: 'POST' }),
    onSuccess: setSetup,
    onError: (e) => toast.error(errorMessage(e)),
  });
  const refresh = () => {
    qc.invalidateQueries({ queryKey: ['mfa'] });
    qc.invalidateQueries({ queryKey: ['security-events'] });
    qc.invalidateQueries({ queryKey: ['session'] });
  };

  if (status.error) return <Card><ErrorPanel message={errorMessage(status.error)} onRetry={() => status.refetch()} /></Card>;
  const s = status.data;
  return (
    <Card>
      <CardHeader
        title={t('Two-step verification')}
        description={t('After your password, enter a code from an authenticator app (Google Authenticator, Microsoft Authenticator, Authy…). A stolen password alone is then not enough.')}
        action={s ? (s.enabled ? <Badge tone="positive" icon={<ShieldCheck aria-hidden />}>On</Badge> : <Badge tone="neutral">{t('Off')}</Badge>) : null}
      />
      <div className="px-5 pb-5">
        {!s ? <SkeletonRows rows={1} /> : s.enabled ? (
          <div className="flex flex-col gap-3">
            <p className="text-sm text-muted">
              {t('On since {date}.', { date: dateTime(s.enabledAt) })} <span className={s.recoveryCodesRemaining <= 3 ? 'font-medium text-pending' : ''}>{s.recoveryCodesRemaining === 1 ? t('1 recovery code left.') : t('{n} recovery codes left.', { n: s.recoveryCodesRemaining })}</span>
            </p>
            <div className="flex flex-wrap gap-2">
              <Button variant="secondary" onClick={() => setRegen(true)}><KeyRound /> {t('New recovery codes')}</Button>
              <Button variant="secondary" onClick={() => setDisabling(true)}><ShieldOff /> {t('Turn off')}</Button>
            </div>
          </div>
        ) : (
          <Button onClick={() => start.mutate()} loading={start.isPending}><ShieldCheck /> {t('Set up two-step verification')}</Button>
        )}
      </div>

      <Dialog open={!!setup} onOpenChange={(o) => !o && setSetup(null)}>
        {setup ? (
          <DialogContent title={t('Set up your authenticator')} description={t('Scan the QR code with your authenticator app, then enter the 6-digit code it shows.')}>
            <SetupForm setup={setup} onEnabled={(c) => { setSetup(null); setCodes(c); refresh(); }} />
          </DialogContent>
        ) : null}
      </Dialog>
      <Dialog open={!!codes} onOpenChange={() => undefined}>
        {codes ? (
          <DialogContent title={t('Save your recovery codes')} description={t('If you lose your phone, each code lets you sign in once. They are shown only now.')} onInteractOutside={(e) => e.preventDefault()} onEscapeKeyDown={(e) => e.preventDefault()}>
            <RecoveryCodes codes={codes} onDone={() => setCodes(null)} />
          </DialogContent>
        ) : null}
      </Dialog>
      <Dialog open={disabling} onOpenChange={setDisabling}>
        {disabling ? (
          <DialogContent title={t('Turn off two-step verification?')} description={t('Your account will be protected by your password only.')}>
            <DisableForm onDone={() => { setDisabling(false); refresh(); toast.success(t('Two-step verification is off')); }} />
          </DialogContent>
        ) : null}
      </Dialog>
      <Dialog open={regen} onOpenChange={setRegen}>
        {regen ? (
          <DialogContent title={t('Create new recovery codes')} description={t('Your old codes stop working. Enter a code from your authenticator app to continue.')}>
            <RegenerateForm onDone={(c) => { setRegen(false); setCodes(c); refresh(); }} />
          </DialogContent>
        ) : null}
      </Dialog>
    </Card>
  );
}

function SetupForm({ setup, onEnabled }: { setup: MfaSetupResponse; onEnabled: (codes: string[]) => void }) {
  const [code, setCode] = React.useState('');
  const [error, setError] = React.useState<string | null>(null);
  const enable = useMutation({
    mutationFn: () => api<{ recoveryCodes: string[] }>('/auth/mfa/enable', { method: 'POST', body: { code } }),
    onSuccess: (r) => onEnabled(r.recoveryCodes),
    onError: (e) => setError(errorMessage(e)),
  });
  const grouped = setup.secret.replace(/(.{4})/g, '$1 ').trim();
  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        setError(null);
        if (code.length !== 6) return setError(t('Enter the 6-digit code'));
        enable.mutate();
      }}
    >
      <img src={setup.qrSvgDataUrl} alt={t('QR code for your authenticator app')} className="mx-auto size-48 rounded-lg border border-line bg-white p-2" />
      <div className="text-center text-sm">
        <p className="text-muted">{t('Can’t scan? Type this key into the app:')}</p>
        <p className="num mt-1 font-mono text-[15px] font-semibold break-all text-ink" data-testid="mfa-secret">{grouped}</p>
      </div>
      <Field id="setup-code" label={t('6-digit code from the app')}>
        <Input id="setup-code" inputMode="numeric" autoComplete="one-time-code" className="num text-lg tracking-widest" value={code} onChange={(e) => setCode(codeInput(e.target.value))} />
      </Field>
      {error ? <p role="alert" className="rounded-lg bg-danger-soft px-3 py-2 text-sm text-danger">{error}</p> : null}
      <Button type="submit" loading={enable.isPending}>{t('Turn on')}</Button>
    </form>
  );
}

function RecoveryCodes({ codes, onDone }: { codes: string[]; onDone: () => void }) {
  const [saved, setSaved] = React.useState(false);
  const text = `FlowLedger recovery codes (each works once)\n\n${codes.join('\n')}\n`;
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      toast.success(t('Copied'));
    } catch {
      toast.error(t('Copy failed. Write them down instead.'));
    }
  };
  const download = () => {
    const href = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
    const a = document.createElement('a');
    a.href = href;
    a.download = 'flowledger-recovery-codes.txt';
    a.click();
    setTimeout(() => URL.revokeObjectURL(href), 5000);
  };
  return (
    <div className="flex flex-col gap-4">
      <ul className="grid grid-cols-2 gap-2 rounded-lg border border-line bg-canvas p-3 font-mono text-[15px]" data-testid="recovery-codes">
        {codes.map((c) => <li key={c} className="num">{c}</li>)}
      </ul>
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="secondary" onClick={copy}><Copy /> {t('Copy')}</Button>
        <Button type="button" variant="secondary" onClick={download}><Download /> {t('Download .txt')}</Button>
      </div>
      <label className="flex min-h-11 items-center gap-3 text-sm">
        <input type="checkbox" className="size-5 accent-navy-900" checked={saved} onChange={(e) => setSaved(e.target.checked)} />
        {t('I have saved these codes somewhere safe')}
      </label>
      <Button type="button" disabled={!saved} onClick={onDone}>{t('Done')}</Button>
    </div>
  );
}

function DisableForm({ onDone }: { onDone: () => void }) {
  const [password, setPassword] = React.useState('');
  const [code, setCode] = React.useState('');
  const [error, setError] = React.useState<string | null>(null);
  const m = useMutation({
    mutationFn: () => api('/auth/mfa/disable', { method: 'POST', body: { password, code } }),
    onSuccess: onDone,
    onError: (e) => setError(errorMessage(e)),
  });
  return (
    <form className="flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); setError(null); if (!password || code.length !== 6) return setError(t('Enter your password and a 6-digit code')); m.mutate(); }}>
      <Field id="off-password" label={t('Password')}><Input id="off-password" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} /></Field>
      <Field id="off-code" label={t('Code from your authenticator app')}><Input id="off-code" inputMode="numeric" className="num tracking-widest" value={code} onChange={(e) => setCode(codeInput(e.target.value))} /></Field>
      {error ? <p role="alert" className="rounded-lg bg-danger-soft px-3 py-2 text-sm text-danger">{error}</p> : null}
      <Button type="submit" variant="danger" loading={m.isPending}>{t('Turn off')}</Button>
    </form>
  );
}

function RegenerateForm({ onDone }: { onDone: (codes: string[]) => void }) {
  const [code, setCode] = React.useState('');
  const [error, setError] = React.useState<string | null>(null);
  const m = useMutation({
    mutationFn: () => api<{ recoveryCodes: string[] }>('/auth/mfa/recovery-codes', { method: 'POST', body: { code } }),
    onSuccess: (r) => onDone(r.recoveryCodes),
    onError: (e) => setError(errorMessage(e)),
  });
  return (
    <form className="flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); setError(null); if (code.length !== 6) return setError(t('Enter the 6-digit code')); m.mutate(); }}>
      <Field id="regen-code" label={t('Code from your authenticator app')}><Input id="regen-code" inputMode="numeric" className="num tracking-widest" value={code} onChange={(e) => setCode(codeInput(e.target.value))} /></Field>
      {error ? <p role="alert" className="rounded-lg bg-danger-soft px-3 py-2 text-sm text-danger">{error}</p> : null}
      <Button type="submit" loading={m.isPending}>{t('Create new codes')}</Button>
    </form>
  );
}

function ChangePassword() {
  const qc = useQueryClient();
  const [current, setCurrent] = React.useState('');
  const [next, setNext] = React.useState('');
  const [confirm, setConfirm] = React.useState('');
  const [error, setError] = React.useState<string | null>(null);
  const m = useMutation({
    mutationFn: () => api('/auth/password', { method: 'POST', body: { currentPassword: current, newPassword: next } }),
    onSuccess: () => {
      setCurrent('');
      setNext('');
      setConfirm('');
      qc.invalidateQueries({ queryKey: ['security-events'] });
      toast.success(t('Password changed. Other devices were signed out.'));
    },
    onError: (e) => setError(errorMessage(e)),
  });
  return (
    <Card>
      <CardHeader title={t('Password')} description={t('Changing it signs out your other devices. This one stays signed in.')} />
      <form
        className="grid gap-3 px-5 pb-5 sm:max-w-sm"
        onSubmit={(e) => {
          e.preventDefault();
          setError(null);
          if (!current) return setError(t('Enter your current password'));
          if (next.length < 10) return setError(t('Use at least 10 characters for the new password'));
          if (next !== confirm) return setError(t('The new passwords do not match'));
          m.mutate();
        }}
      >
        <Field id="cur-pass" label={t('Current password')}><Input id="cur-pass" type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} /></Field>
        <Field id="new-pass" label={t('New password')} hint={t('At least 10 characters')}><Input id="new-pass" type="password" autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} /></Field>
        <Field id="new-pass2" label={t('Type the new password again')}><Input id="new-pass2" type="password" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} /></Field>
        {error ? <p role="alert" className="rounded-lg bg-danger-soft px-3 py-2 text-sm text-danger">{error}</p> : null}
        <Button type="submit" className="justify-self-start" loading={m.isPending}>{t('Change password')}</Button>
      </form>
    </Card>
  );
}

function SignOutEverywhere() {
  const router = useRouter();
  const qc = useQueryClient();
  const [confirm, setConfirm] = React.useState(false);
  const m = useMutation({
    mutationFn: () => api('/auth/sessions/revoke-all', { method: 'POST' }),
    onSuccess: () => {
      qc.clear();
      router.replace('/login');
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  return (
    <Card>
      <CardHeader title={t('Devices')} description={t('Lost a phone? Sign out every device at once.')} />
      <div className="px-5 pb-5">
        <Button variant="secondary" onClick={() => setConfirm(true)}><LogOut /> {t('Sign out everywhere')}</Button>
      </div>
      <ConfirmDialog open={confirm} onOpenChange={setConfirm} title={t('Sign out on all devices?')} description={t('Every session, including this one, ends immediately.')} confirmLabel={t('Sign out everywhere')} danger loading={m.isPending} onConfirm={() => m.mutate()} />
    </Card>
  );
}

function Events() {
  const q = useQuery({ queryKey: ['security-events'], queryFn: () => api<SecurityEventDto[]>('/auth/security-events') });
  return (
    <Card>
      <CardHeader title={t('Recent security activity')} description={t('If you don’t recognise something here, change your password.')} />
      {q.error ? <ErrorPanel message={errorMessage(q.error)} /> : null}
      {!q.data ? <SkeletonRows rows={2} /> : q.data.length ? (
        <ul className="divide-y divide-line border-t border-line">
          {q.data.map((e, i) => (
            <li key={`${e.createdAt}-${i}`} className="flex flex-col px-5 py-3 text-sm sm:flex-row sm:items-center sm:justify-between">
              <span className={e.event === 'mfa_login_failed' ? 'font-medium text-danger' : 'font-medium'}>{tx(EVENT_LABELS[e.event] ?? e.event.replace(/_/g, ' '))}</span>
              <span className="text-xs text-muted">{dateTime(e.createdAt)}{e.userAgent ? ` · ${shortAgent(e.userAgent)}` : ''}</span>
            </li>
          ))}
        </ul>
      ) : <p className="px-5 pb-5 text-sm text-muted">{t('Nothing yet.')}</p>}
    </Card>
  );
}

function shortAgent(ua: string): string {
  const browser = /Edg\//.test(ua) ? 'Edge' : /Chrome\//.test(ua) ? 'Chrome' : /Firefox\//.test(ua) ? 'Firefox' : /Safari\//.test(ua) ? 'Safari' : 'Browser';
  const os = /Android/.test(ua) ? 'Android' : /iPhone|iPad/.test(ua) ? 'iOS' : /Windows/.test(ua) ? 'Windows' : /Mac OS/.test(ua) ? 'macOS' : /Linux/.test(ua) ? 'Linux' : '';
  return os ? `${browser} on ${os}` : browser;
}

