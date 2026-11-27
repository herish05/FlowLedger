'use client';

import Link from 'next/link';
import * as React from 'react';
import { Suspense } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { useQueryClient } from '@tanstack/react-query';
import { ShieldCheck } from 'lucide-react';
import { z } from 'zod';
import type { LoginResponse, MfaChallengeResponse, SessionResponse } from '@flowledger/contracts';
import { Button } from '@/components/ui/button';
import { Field, Input } from '@/components/ui/input';
import { api, errorMessage } from '@/lib/api';
import { l, t, tx } from '@/lib/i18n/translate';

const schema = z.object({
  email: z.email(l('Enter a valid email')),
  password: z.string().min(1, l('Enter your password')),
});
type Values = z.infer<typeof schema>;

function safeNext(next: string | null): string {
  return next && next.startsWith('/') && !next.startsWith('//') ? next : '/';
}

function LoginForm() {
  const router = useRouter();
  const params = useSearchParams();
  const qc = useQueryClient();
  const [challenge, setChallenge] = React.useState<MfaChallengeResponse | null>(null);
  const form = useForm<Values>({ resolver: zodResolver(schema), defaultValues: { email: '', password: '' } });

  const finish = (session: SessionResponse) => {
    qc.setQueryData(['session'], session);
    router.replace(safeNext(params.get('next')));
  };

  const onSubmit = form.handleSubmit(async (values) => {
    try {
      const res = await api<LoginResponse>('/auth/login', { method: 'POST', body: values, noRedirect: true });
      if ('mfaRequired' in res) setChallenge(res);
      else finish(res);
    } catch (e) {
      form.setError('root', { message: errorMessage(e) });
    }
  });

  if (challenge) return <MfaStep challenge={challenge} onDone={finish} onRestart={() => { setChallenge(null); form.reset({ email: form.getValues('email'), password: '' }); }} />;

  const { errors, isSubmitting } = form.formState;
  return (
    <>
      <h1 className="text-2xl font-semibold tracking-tight">{t('Sign in')}</h1>
      <p className="mt-1 text-sm text-muted">{t('Welcome back. Let’s check today’s udhaar.')}</p>
      <form onSubmit={onSubmit} className="mt-8 flex flex-col gap-4" noValidate>
        <Field id="email" label={t('Email')} error={tx(errors.email?.message) || undefined}>
          <Input id="email" type="email" autoComplete="email" aria-invalid={!!errors.email} {...form.register('email')} />
        </Field>
        <Field id="password" label={t('Password')} error={tx(errors.password?.message) || undefined}>
          <Input id="password" type="password" autoComplete="current-password" aria-invalid={!!errors.password} {...form.register('password')} />
        </Field>
        <Link href="/forgot-password" className="-mt-2 self-end text-sm font-medium text-navy-700 hover:underline">
          {t('Forgot password?')}
        </Link>
        {errors.root ? (
          <p role="alert" className="rounded-lg bg-danger-soft px-3 py-2 text-sm text-danger">
            {tx(errors.root.message)}
          </p>
        ) : null}
        <Button type="submit" size="lg" loading={isSubmitting}>
          {t('Sign in')}
        </Button>
      </form>
      <p className="mt-6 text-sm text-muted">
        {t('New to FlowLedger?')}{' '}
        <Link href="/register" className="font-medium text-navy-700 hover:underline">
          {t('Create your business account')}
        </Link>
      </p>
    </>
  );
}

function MfaStep({ challenge, onDone, onRestart }: { challenge: MfaChallengeResponse; onDone: (s: SessionResponse) => void; onRestart: () => void }) {
  const [useRecovery, setUseRecovery] = React.useState(false);
  const [value, setValue] = React.useState('');
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [expired, setExpired] = React.useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const v = value.trim();
    if (!useRecovery && !/^\d{6}$/.test(v)) return setError(t('Enter the 6-digit code from your authenticator app'));
    if (useRecovery && v.replace(/[^a-z0-9]/gi, '').length < 8) return setError(t('Enter one of your recovery codes'));
    setBusy(true);
    try {
      const body = useRecovery ? { challengeToken: challenge.challengeToken, recoveryCode: v } : { challengeToken: challenge.challengeToken, code: v };
      onDone(await api<SessionResponse>('/auth/login/mfa', { method: 'POST', body, noRedirect: true }));
    } catch (err) {
      const msg = errorMessage(err);
      setError(msg);
      if (/expired|sign in again|password again/i.test(msg)) setExpired(true);
      setValue('');
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <div className="mb-4 flex size-12 items-center justify-center rounded-full bg-navy-50 text-navy-700">
        <ShieldCheck className="size-6" aria-hidden />
      </div>
      <h1 className="text-2xl font-semibold tracking-tight">{t('Two-step verification')}</h1>
      <p className="mt-1 text-sm text-muted">
        {useRecovery ? t('Enter one of the recovery codes you saved. Each code works once.') : t('Open your authenticator app and enter the 6-digit code for FlowLedger.')}
      </p>
      <form onSubmit={submit} className="mt-6 flex flex-col gap-4" noValidate>
        <Field id="mfa-code" label={useRecovery ? t('Recovery code') : t('Code')}>
          <Input
            id="mfa-code"
            autoFocus
            autoComplete="one-time-code"
            inputMode={useRecovery ? 'text' : 'numeric'}
            maxLength={useRecovery ? 20 : 6}
            placeholder={useRecovery ? 'abcd-efgh-jkmn' : '123456'}
            className="num text-lg tracking-widest"
            value={value}
            disabled={expired}
            onChange={(e) => setValue(useRecovery ? e.target.value : e.target.value.replace(/\D/g, ''))}
          />
        </Field>
        {error ? <p role="alert" className="rounded-lg bg-danger-soft px-3 py-2 text-sm text-danger">{error}</p> : null}
        {expired ? (
          <Button type="button" size="lg" onClick={onRestart}>{t('Enter password again')}</Button>
        ) : (
          <Button type="submit" size="lg" loading={busy}>{t('Verify and sign in')}</Button>
        )}
      </form>
      <div className="mt-5 flex flex-col items-start gap-2 text-sm">
        <button type="button" className="font-medium text-navy-700 hover:underline" onClick={() => { setUseRecovery(!useRecovery); setValue(''); setError(null); }}>
          {useRecovery ? t('Use the authenticator app instead') : t('Lost your phone? Use a recovery code')}
        </button>
        <button type="button" className="text-muted hover:text-ink" onClick={onRestart}>{t('Back to sign in')}</button>
      </div>
    </>
  );
}

export default function LoginPage() {
  return (
    <Suspense>
      <LoginForm />
    </Suspense>
  );
}
