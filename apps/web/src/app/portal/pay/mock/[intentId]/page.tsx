'use client';

import * as React from 'react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, CheckCircle2, FlaskConical, XCircle } from 'lucide-react';
import { api, ApiError, errorMessage } from '@/lib/api';
import { inr } from '@/lib/utils';
import { PortalShell } from '@/components/portal';
import { intentAccountHref, IntentStatusBadge, type IntentStatus } from '@/components/online-pay';
import { Button } from '@/components/ui/button';
import { t, tx } from '@/lib/i18n/translate';

interface IntentDto {
  intentId: string;
  status: IntentStatus;
  amountPaise: number;
  failureReason: string | null;
}

/**
 * Development-only stand-in for a payment provider's hosted checkout (PAYMENT_PROVIDER=mock).
 * The API refuses these calls in production; nothing here moves real money.
 */
export default function MockCheckoutPage() {
  const { intentId } = useParams<{ intentId: string }>();
  const router = useRouter();
  const [sending, setSending] = React.useState<'success' | 'fail' | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [backHref, setBackHref] = React.useState('/portal');
  React.useEffect(() => setBackHref(intentAccountHref(intentId)), [intentId]);

  const q = useQuery({
    queryKey: ['portal', 'intent', intentId],
    queryFn: () => api<IntentDto>(`/portal/payments/${intentId}`, { noRedirect: true }),
    retry: false,
    // Poll until the provider's confirmation (the webhook) has settled the payment.
    refetchInterval: (query) => (query.state.data && query.state.data.status !== 'created' ? false : sending ? 1000 : false),
  });

  React.useEffect(() => {
    if (q.error instanceof ApiError && q.error.status === 401) router.replace('/portal');
  }, [q.error, router]);

  const complete = async (outcome: 'success' | 'fail') => {
    setError(null);
    setSending(outcome);
    try {
      await api(`/portal/pay/mock/${intentId}/${outcome}`, { method: 'POST', noRedirect: true });
      await q.refetch();
    } catch (e) {
      setError(errorMessage(e));
      setSending(null);
    }
  };

  const intent = q.data;
  const settled = intent && intent.status !== 'created';
  return (
    <PortalShell signedIn onSignedOut={() => router.replace('/portal')}>
      <Link href={backHref} className="mb-3 inline-flex h-10 items-center gap-1.5 text-sm font-medium text-muted hover:text-ink">
        <ArrowLeft className="size-4" /> {backHref === '/portal' ? t('My accounts') : t('Back to my account')}
      </Link>

      <div role="note" className="mb-4 flex items-start gap-2 rounded-xl border-2 border-dashed border-pending bg-pending-soft px-4 py-3 text-sm text-pending">
        <FlaskConical className="mt-0.5 size-4 shrink-0" aria-hidden />
        <div>
          <p className="font-semibold uppercase tracking-wide">{t('Test checkout — no real money moves')}</p>
          <p className="mt-0.5">{t('This page stands in for the payment provider while FlowLedger is being tested.')}</p>
        </div>
      </div>

      {q.isLoading ? <div className="h-48 animate-skeleton rounded-2xl bg-navy-100/60" role="status" aria-label={t('Loading')} /> : null}
      {q.error && !(q.error instanceof ApiError && q.error.status === 401) ? (
        <p role="alert" className="rounded-lg bg-danger-soft px-3 py-2 text-sm text-danger">{errorMessage(q.error)}</p>
      ) : null}

      {intent ? (
        <section className="rounded-2xl border border-line bg-surface p-5">
          <div className="flex items-start justify-between gap-3">
            <div>
              <p className="text-sm text-muted">{t('Amount')}</p>
              <p className="num text-3xl font-semibold tracking-tight">{inr(intent.amountPaise)}</p>
            </div>
            <IntentStatusBadge status={intent.status} />
          </div>

          {intent.status === 'paid' ? (
            <div className="mt-4 flex items-start gap-2 rounded-lg bg-positive-soft px-3 py-3 text-sm text-positive">
              <CheckCircle2 className="mt-0.5 size-4 shrink-0" aria-hidden />
              <p>{t('Payment confirmed. Your balance has been updated.')}</p>
            </div>
          ) : intent.status === 'failed' ? (
            <div className="mt-4 flex items-start gap-2 rounded-lg bg-danger-soft px-3 py-3 text-sm text-danger">
              <XCircle className="mt-0.5 size-4 shrink-0" aria-hidden />
              <p>{t('The payment did not go through. Nothing was taken from your balance.')}{intent.failureReason ? ` ${tx(intent.failureReason)}` : ''}</p>
            </div>
          ) : intent.status === 'expired' ? (
            <p className="mt-4 rounded-lg bg-navy-50 px-3 py-3 text-sm text-muted">{t('This payment has expired. Start a new one from your account.')}</p>
          ) : sending ? (
            <p role="status" className="mt-4 text-sm text-muted">{t('Waiting for the payment provider to confirm…')}</p>
          ) : (
            <div className="mt-5 flex flex-col gap-2 sm:flex-row">
              <Button size="lg" variant="positive" onClick={() => complete('success')}>{t('Pay (test)')}</Button>
              <Button size="lg" variant="secondary" onClick={() => complete('fail')}>{t('Fail (test)')}</Button>
            </div>
          )}
          {error ? <p role="alert" className="mt-3 rounded-lg bg-danger-soft px-3 py-2 text-sm text-danger">{error}</p> : null}
        </section>
      ) : null}

      {settled || q.error ? (
        <Button asChild variant="secondary" className="mt-4 w-full">
          <Link href={backHref}>{t('Back to my account')}</Link>
        </Button>
      ) : null}
    </PortalShell>
  );
}
