'use client';

import Link from 'next/link';
import * as React from 'react';
import { useParams } from 'next/navigation';
import { CheckCircle2, Clock, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { api, ApiError, errorMessage } from '@/lib/api';
import { useSession } from '@/lib/session';
import { t } from '@/lib/i18n/translate';

type State = 'checking' | 'done' | 'expired' | 'error';

export default function VerifyEmailPage() {
  const { token } = useParams<{ token: string }>();
  const session = useSession();
  const signedIn = Boolean(session.data);
  const [state, setState] = React.useState<State>('checking');
  const [error, setError] = React.useState('');
  const [resend, setResend] = React.useState<'idle' | 'sending' | 'sent' | 'already' | 'error'>('idle');
  const [resendError, setResendError] = React.useState('');
  const started = React.useRef(false);

  const verify = React.useCallback(async () => {
    setState('checking');
    try {
      await api('/auth/verify-email', { method: 'POST', body: { token }, noRedirect: true });
      setState('done');
    } catch (err) {
      if (err instanceof ApiError && (err.status === 410 || (err.status === 400 && Boolean(err.fieldErrors.token)))) setState('expired');
      else {
        setError(errorMessage(err));
        setState('error');
      }
    }
  }, [token]);

  React.useEffect(() => {
    // Tokens are single-use: never send the same one twice (React strict mode runs effects twice).
    if (started.current) return;
    started.current = true;
    void verify();
  }, [verify]);

  const sendNew = async () => {
    setResend('sending');
    try {
      const r = await api<{ ok: true; alreadyVerified: boolean }>('/auth/verify-email/resend', { method: 'POST', noRedirect: true });
      setResend(r.alreadyVerified ? 'already' : 'sent');
    } catch (err) {
      setResendError(errorMessage(err));
      setResend('error');
    }
  };

  if (state === 'checking') {
    return (
      <div role="status" className="flex items-center gap-3 text-sm text-muted">
        <Loader2 className="size-5 animate-spin" aria-hidden />
        {t('Confirming your email address…')}
      </div>
    );
  }
  if (state === 'done') {
    return (
      <>
        <div className="mb-4 flex size-12 items-center justify-center rounded-full bg-positive-soft text-positive"><CheckCircle2 className="size-6" aria-hidden /></div>
        <h1 className="text-2xl font-semibold tracking-tight">{t('Email address confirmed')}</h1>
        <p className="mt-2 text-sm text-muted">{t('Thank you. Your FlowLedger account is fully set up.')}</p>
        <Button asChild size="lg" className="mt-6 w-full">
          <Link href={signedIn ? '/' : '/login'}>{signedIn ? t('Go to dashboard') : t('Sign in')}</Link>
        </Button>
      </>
    );
  }
  if (state === 'expired') {
    return (
      <>
        <div className="mb-4 flex size-12 items-center justify-center rounded-full bg-pending-soft text-pending"><Clock className="size-6" aria-hidden /></div>
        <h1 className="text-2xl font-semibold tracking-tight">{t('This link has expired or was already used')}</h1>
        <p className="mt-2 text-sm text-muted">
          {signedIn ? t('Confirmation links work once and only for 24 hours. Ask for a new one.') : t('Confirmation links work once and only for 24 hours. Sign in to ask for a new one.')}
        </p>
        {signedIn ? (
          resend === 'sent' ? (
            <p className="mt-6 rounded-lg bg-positive-soft px-4 py-3 text-sm font-medium text-positive">{t('A new link is on its way. Check your inbox.')}</p>
          ) : resend === 'already' ? (
            <>
              <p className="mt-6 rounded-lg bg-positive-soft px-4 py-3 text-sm font-medium text-positive">{t('Your email address is already confirmed.')}</p>
              <Button asChild size="lg" className="mt-3 w-full"><Link href="/">{t('Go to dashboard')}</Link></Button>
            </>
          ) : (
            <>
              <Button size="lg" className="mt-6 w-full" loading={resend === 'sending'} onClick={sendNew}>{t('Send a new link')}</Button>
              {resend === 'error' ? <p className="mt-2 text-sm text-danger">{resendError}</p> : null}
            </>
          )
        ) : (
          <Button asChild size="lg" className="mt-6 w-full"><Link href="/login">{t('Sign in')}</Link></Button>
        )}
      </>
    );
  }
  return (
    <>
      <h1 className="text-2xl font-semibold tracking-tight">{t('We couldn’t confirm your email address')}</h1>
      <p className="mt-2 text-sm text-muted">{error}</p>
      <Button size="lg" className="mt-6 w-full" onClick={() => void verify()}>{t('Try again')}</Button>
    </>
  );
}
