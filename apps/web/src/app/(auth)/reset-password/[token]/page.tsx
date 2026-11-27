'use client';

import Link from 'next/link';
import * as React from 'react';
import { useParams } from 'next/navigation';
import { CheckCircle2, Clock } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Field, Input } from '@/components/ui/input';
import { api, ApiError, errorMessage } from '@/lib/api';
import { t } from '@/lib/i18n/translate';

export default function ResetPasswordPage() {
  const { token } = useParams<{ token: string }>();
  const [password, setPassword] = React.useState('');
  const [confirm, setConfirm] = React.useState('');
  const [error, setError] = React.useState<string | null>(null);
  const [state, setState] = React.useState<'form' | 'done' | 'expired'>('form');
  const [busy, setBusy] = React.useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (password.length < 10) return setError(t('Use at least 10 characters'));
    if (password !== confirm) return setError(t('The two passwords do not match'));
    setBusy(true);
    try {
      await api('/auth/password-reset/confirm', { method: 'POST', body: { token, password }, noRedirect: true });
      setState('done');
    } catch (err) {
      if (err instanceof ApiError && (err.status === 410 || (err.status === 400 && Boolean(err.fieldErrors.token)))) setState('expired');
      else setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  if (state === 'done') {
    return (
      <>
        <div className="mb-4 flex size-12 items-center justify-center rounded-full bg-positive-soft text-positive"><CheckCircle2 className="size-6" aria-hidden /></div>
        <h1 className="text-2xl font-semibold tracking-tight">{t('Password changed')}</h1>
        <p className="mt-2 text-sm text-muted">{t('For your safety, every device has been signed out. Sign in with your new password.')}</p>
        <Button asChild size="lg" className="mt-6 w-full"><Link href="/login">{t('Sign in')}</Link></Button>
      </>
    );
  }
  if (state === 'expired') {
    return (
      <>
        <div className="mb-4 flex size-12 items-center justify-center rounded-full bg-pending-soft text-pending"><Clock className="size-6" aria-hidden /></div>
        <h1 className="text-2xl font-semibold tracking-tight">{t('This link has expired')}</h1>
        <p className="mt-2 text-sm text-muted">{t('Reset links work once and only for 30 minutes. Ask for a new one.')}</p>
        <Button asChild size="lg" className="mt-6 w-full"><Link href="/forgot-password">{t('Send a new link')}</Link></Button>
      </>
    );
  }
  return (
    <>
      <h1 className="text-2xl font-semibold tracking-tight">{t('Choose a new password')}</h1>
      <p className="mt-1 text-sm text-muted">{t('At least 10 characters. A short sentence is easy to remember and hard to guess.')}</p>
      <form onSubmit={submit} className="mt-8 flex flex-col gap-4" noValidate>
        <Field id="new-password" label={t('New password')}>
          <Input id="new-password" type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} />
        </Field>
        <Field id="confirm-password" label={t('Type it again')}>
          <Input id="confirm-password" type="password" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} />
        </Field>
        {error ? <p role="alert" className="rounded-lg bg-danger-soft px-3 py-2 text-sm text-danger">{error}</p> : null}
        <Button type="submit" size="lg" loading={busy}>{t('Set new password')}</Button>
      </form>
    </>
  );
}
