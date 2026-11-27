'use client';

import Link from 'next/link';
import * as React from 'react';
import { MailCheck } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Field, Input } from '@/components/ui/input';
import { api, errorMessage } from '@/lib/api';
import { t } from '@/lib/i18n/translate';

export default function ForgotPasswordPage() {
  const [email, setEmail] = React.useState('');
  const [sent, setSent] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!/^\S+@\S+\.\S+$/.test(email.trim())) return setError(t('Enter a valid email'));
    setBusy(true);
    try {
      await api('/auth/password-reset/request', { method: 'POST', body: { email: email.trim() }, noRedirect: true });
      setSent(true);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  if (sent) {
    return (
      <>
        <div className="mb-4 flex size-12 items-center justify-center rounded-full bg-positive-soft text-positive">
          <MailCheck className="size-6" aria-hidden />
        </div>
        <h1 className="text-2xl font-semibold tracking-tight">{t('Check your email')}</h1>
        <p className="mt-2 text-sm text-muted">
          {t('If an account exists for {email}, we have sent a link to reset the password. The link works for 30 minutes.', { email: email.trim() })}
        </p>
        <p className="mt-3 text-sm text-muted">{t('Didn’t get it? Check spam, or try again in a few minutes.')}</p>
        <Link href="/login" className="mt-6 inline-block text-sm font-medium text-navy-700 hover:underline">{t('Back to sign in')}</Link>
      </>
    );
  }

  return (
    <>
      <h1 className="text-2xl font-semibold tracking-tight">{t('Forgot your password?')}</h1>
      <p className="mt-1 text-sm text-muted">{t('Enter your email and we’ll send you a link to set a new one.')}</p>
      <form onSubmit={submit} className="mt-8 flex flex-col gap-4" noValidate>
        <Field id="email" label={t('Email')}>
          <Input id="email" type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} />
        </Field>
        {error ? <p role="alert" className="rounded-lg bg-danger-soft px-3 py-2 text-sm text-danger">{error}</p> : null}
        <Button type="submit" size="lg" loading={busy}>{t('Send reset link')}</Button>
      </form>
      <Link href="/login" className="mt-6 inline-block text-sm font-medium text-navy-700 hover:underline">{t('Back to sign in')}</Link>
    </>
  );
}
