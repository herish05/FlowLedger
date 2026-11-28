'use client';

import * as React from 'react';
import Link from 'next/link';
import { useQueryClient } from '@tanstack/react-query';
import { ChevronRight, ShieldCheck, Store } from 'lucide-react';
import type { PortalSessionDto } from '@flowledger/contracts';
import { api, ApiError, errorMessage } from '@/lib/api';
import { cn, date, inr } from '@/lib/utils';
import { PortalShell, usePortalSession } from '@/components/portal';
import { Button } from '@/components/ui/button';
import { Field, Input } from '@/components/ui/input';
import { t } from '@/lib/i18n';

export default function PortalHome() {
  const qc = useQueryClient();
  const s = usePortalSession();
  const signedOut = s.error instanceof ApiError && s.error.status === 401;
  return (
    <PortalShell signedIn={!!s.data} onSignedOut={() => qc.setQueryData(['portal', 'session'], null)}>
      {s.isLoading ? <div className="h-64 animate-skeleton rounded-2xl bg-navy-100/60" role="status" aria-label={t('Loading')} /> : null}
      {signedOut || s.data === null ? <SignIn onSignedIn={(session) => qc.setQueryData(['portal', 'session'], session)} /> : null}
      {s.error && !signedOut ? <p role="alert" className="rounded-lg bg-danger-soft px-3 py-2 text-sm text-danger">{errorMessage(s.error)}</p> : null}
      {s.data ? <Accounts session={s.data} /> : null}
    </PortalShell>
  );
}

function SignIn({ onSignedIn }: { onSignedIn: (s: PortalSessionDto) => void }) {
  const [step, setStep] = React.useState<'phone' | 'code'>('phone');
  const [phone, setPhone] = React.useState('');
  const [code, setCode] = React.useState('');
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [wait, setWait] = React.useState(0);

  React.useEffect(() => {
    if (wait <= 0) return;
    const t = setTimeout(() => setWait((w) => w - 1), 1000);
    return () => clearTimeout(t);
  }, [wait]);

  const digits = phone.replace(/\D/g, '').slice(-10);
  const requestCode = async () => {
    setError(null);
    if (!/^[6-9]\d{9}$/.test(digits)) return setError(t('Enter your 10-digit mobile number'));
    setBusy(true);
    try {
      await api('/portal/auth/request-otp', { method: 'POST', body: { phone: digits }, noRedirect: true });
      setStep('code');
      setCode('');
      setWait(30);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  const verify = async () => {
    setError(null);
    if (!/^\d{6}$/.test(code)) return setError(t('Enter the 6-digit code'));
    setBusy(true);
    try {
      onSignedIn(await api<PortalSessionDto>('/portal/auth/verify', { method: 'POST', body: { phone: digits, code }, noRedirect: true }));
    } catch (e) {
      setError(errorMessage(e));
      setCode('');
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="rounded-2xl border border-line bg-surface p-5">
      <div className="mb-4 flex size-12 items-center justify-center rounded-full bg-navy-50 text-navy-700"><ShieldCheck className="size-6" aria-hidden /></div>
      <h1 className="text-xl font-semibold tracking-tight">{t('See your account with your shop')}</h1>
      <p className="mt-1 text-sm text-muted">{t('Check what you owe, confirm entries and download receipts. No password needed.')}</p>
      {step === 'phone' ? (
        <form className="mt-6 flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); void requestCode(); }} noValidate>
          <Field id="portal-phone" label={t('Mobile number')} hint={t('The number your shop has for you. We’ll send a 6-digit code by SMS.')}>
            <div className="flex">
              <span className="inline-flex h-11 items-center rounded-l-lg border border-r-0 border-line bg-canvas px-3 text-[15px] text-muted">+91</span>
              <Input id="portal-phone" type="tel" inputMode="numeric" autoComplete="tel-national" className="num rounded-l-none" placeholder="98765 43210" maxLength={14} value={phone} onChange={(e) => setPhone(e.target.value)} />
            </div>
          </Field>
          {error ? <p role="alert" className="rounded-lg bg-danger-soft px-3 py-2 text-sm text-danger">{error}</p> : null}
          <Button type="submit" size="lg" loading={busy}>{t('Send code')}</Button>
        </form>
      ) : (
        <form className="mt-6 flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); void verify(); }} noValidate>
          <p className="text-sm">
            {t('If your shop uses FlowLedger with this number, a code was sent to')} <span className="num font-medium">+91 {digits.slice(0, 5)} {digits.slice(5)}</span>.
          </p>
          <Field id="portal-code" label={t('6-digit code')}>
            <Input id="portal-code" inputMode="numeric" autoComplete="one-time-code" autoFocus className="num text-lg tracking-[0.3em]" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))} />
          </Field>
          {error ? <p role="alert" className="rounded-lg bg-danger-soft px-3 py-2 text-sm text-danger">{error}</p> : null}
          <Button type="submit" size="lg" loading={busy}>{t('Continue')}</Button>
          <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
            <button type="button" className="font-medium text-navy-700 disabled:text-subtle" disabled={wait > 0 || busy} onClick={() => void requestCode()}>
              {wait > 0 ? t('Send again in {s}s', { s: wait }) : t('Send the code again')}
            </button>
            <button type="button" className="text-muted hover:text-ink" onClick={() => { setStep('phone'); setError(null); }}>{t('Change number')}</button>
          </div>
        </form>
      )}
      <p className="mt-6 text-xs text-muted">{t('Never share this code. Your shop and FlowLedger will never ask for your UPI PIN, card PIN or bank password.')}</p>
    </section>
  );
}

function Accounts({ session }: { session: PortalSessionDto }) {
  return (
    <div>
      <h1 className="text-xl font-semibold tracking-tight">{t('Your accounts')}</h1>
      <p className="mt-1 text-sm text-muted">{t('Signed in as')} <span className="num">{session.phone}</span></p>
      <Link href="/portal/trust" className="mt-4 flex items-center gap-3 rounded-2xl border border-navy-100 bg-navy-50 p-4 hover:border-navy-200">
        <ShieldCheck className="size-6 shrink-0 text-navy-700" aria-hidden />
        <span className="min-w-0 flex-1">
          <span className="block font-semibold">{t('My Trust Profile')}</span>
          <span className="block text-xs text-muted">{t('See your repayment record, share it with a shop, or correct a mistake. Not a CIBIL score.')}</span>
        </span>
        <ChevronRight className="size-4 text-subtle" aria-hidden />
      </Link>
      {!session.accounts.length ? (
        <div className="mt-5 rounded-2xl border border-line bg-surface p-6 text-center text-sm text-muted">
          {t('No shop is sharing an account with this number right now.')}
        </div>
      ) : (
        <ul className="mt-5 flex flex-col gap-3">
          {session.accounts.map((a) => (
            <li key={a.customerId}>
              <Link href={`/portal/${a.customerId}`} className="flex items-center gap-4 rounded-2xl border border-line bg-surface p-4 hover:border-navy-200">
                <span className="flex size-11 shrink-0 items-center justify-center rounded-full bg-navy-50 text-navy-700"><Store className="size-5" aria-hidden /></span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-semibold">{a.shopName}</span>
                  <span className="block text-xs text-muted">
                    {a.overduePaise > 0 ? <span className="font-medium text-danger">{t('{amount} overdue', { amount: inr(a.overduePaise) })} · </span> : null}
                    {a.nextDueDate ? t('Next due {date}', { date: date(a.nextDueDate) }) : a.balancePaise > 0 ? t('No due date') : t('Nothing due')}
                    {a.pendingAcknowledgements ? <span className="text-pending"> · {t('{n} to confirm', { n: a.pendingAcknowledgements })}</span> : null}
                  </span>
                </span>
                <span className="text-right">
                  <span className={cn('num block font-semibold', a.balancePaise < 0 && 'text-positive')}>{inr(Math.abs(a.balancePaise))}</span>
                  <span className="block text-xs text-muted">{a.balancePaise < 0 ? t('advance') : a.balancePaise > 0 ? t('you owe') : t('settled')}</span>
                </span>
                <ChevronRight className="size-4 text-subtle" aria-hidden />
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
