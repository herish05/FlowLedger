'use client';

import * as React from 'react';
import { MailCheck, X } from 'lucide-react';
import { api, errorMessage } from '@/lib/api';
import { t } from '@/lib/i18n/translate';

const DISMISS_KEY = 'fl.verifyBannerDismissed';

/** Small reminder for staff whose email address is not confirmed yet. Dismissed for the browser session. */
export function EmailVerifyBanner({ emailVerified }: { emailVerified: boolean }) {
  const [dismissed, setDismissed] = React.useState(true);
  const [state, setState] = React.useState<'idle' | 'sending' | 'sent' | 'already' | 'error'>('idle');
  const [error, setError] = React.useState('');

  React.useEffect(() => {
    let stored = false;
    try {
      stored = window.sessionStorage.getItem(DISMISS_KEY) === '1';
    } catch {
      /* storage unavailable */
    }
    setDismissed(stored);
  }, []);

  if (emailVerified || dismissed) return null;

  const dismiss = () => {
    try {
      window.sessionStorage.setItem(DISMISS_KEY, '1');
    } catch {
      /* storage unavailable: hide for this page view only */
    }
    setDismissed(true);
  };

  const resend = async () => {
    setState('sending');
    try {
      const r = await api<{ ok: true; alreadyVerified: boolean }>('/auth/verify-email/resend', { method: 'POST' });
      setState(r.alreadyVerified ? 'already' : 'sent');
    } catch (e) {
      setError(errorMessage(e));
      setState('error');
    }
  };

  return (
    <div role="status" className="mb-4 flex items-start gap-3 rounded-xl border border-pending/30 bg-pending-soft px-4 py-3 text-sm">
      <MailCheck className="mt-0.5 size-4 shrink-0 text-pending" aria-hidden />
      <div className="min-w-0 flex-1">
        <p>{t('Please confirm your email address — we sent you a link.')}</p>
        <p className="mt-1">
          {state === 'sent' ? (
            <span className="font-medium">{t('Sent. Check your inbox.')}</span>
          ) : state === 'already' ? (
            <span className="font-medium">{t('Your email address is already confirmed.')}</span>
          ) : (
            <button onClick={resend} disabled={state === 'sending'} className="font-medium underline underline-offset-2 disabled:opacity-60">
              {state === 'sending' ? t('Sending…') : t('Resend')}
            </button>
          )}
          {state === 'error' ? <span className="ml-2 text-danger">{error}</span> : null}
        </p>
      </div>
      <button onClick={dismiss} aria-label={t('Dismiss')} className="-m-1 rounded p-1 hover:bg-black/5">
        <X className="size-4" aria-hidden />
      </button>
    </div>
  );
}
