'use client';

import * as React from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { CreditCard } from 'lucide-react';
import { api, ApiError, errorMessage } from '@/lib/api';
import { dateTime, inr, paiseToInput, rupeesToPaise } from '@/lib/utils';
import { Badge } from './status';
import { Button } from './ui/button';
import { Field, Input } from './ui/input';
import { useLang } from '@/lib/i18n';
import { l, t, tx } from '@/lib/i18n/translate';

export type IntentStatus = 'created' | 'paid' | 'failed' | 'expired';

export interface OnlinePaymentRow {
  id: string;
  amountPaise: number;
  status: IntentStatus;
  createdAt: string;
  paidAt: string | null;
  failureReason: string | null;
  paymentId: string | null;
}

/** Texts the API sends that we can show in the customer's language (the English stays the record). */
const SERVER_TEXTS = [
  l('Your balance goes down only after the payment provider confirms the payment. Never share your UPI PIN with anyone.'),
  l('Declined in the mock checkout'),
  l('Payment failed'),
  l('Nothing is due on this account'),
];
void SERVER_TEXTS;

const STATUS: Record<IntentStatus, { tone: 'pending' | 'positive' | 'danger' | 'neutral'; label: string }> = {
  created: { tone: 'pending', label: l('Waiting for confirmation') },
  paid: { tone: 'positive', label: l('Paid') },
  failed: { tone: 'danger', label: l('Failed') },
  expired: { tone: 'neutral', label: l('Expired') },
};

const INTENT_KEY = (id: string) => `fl.intent.${id}`;

/** Remember which account a checkout belongs to, so the checkout page can link back to it. */
function rememberIntentAccount(intentId: string, customerId: string) {
  try {
    window.sessionStorage.setItem(INTENT_KEY(intentId), customerId);
  } catch {
    /* storage unavailable: the checkout page links to the account list instead */
  }
}

export function intentAccountHref(intentId: string): string {
  try {
    const id = window.sessionStorage.getItem(INTENT_KEY(intentId));
    if (id && /^[0-9a-f-]{36}$/i.test(id)) return `/portal/${id}`;
  } catch {
    /* storage unavailable */
  }
  return '/portal';
}

export function IntentStatusBadge({ status }: { status: IntentStatus }) {
  const s = STATUS[status] ?? STATUS.created;
  return <Badge tone={s.tone}>{tx(s.label)}</Badge>;
}

/** "Pay online": amount defaults to the balance and cannot exceed it. Sends the customer to the provider's checkout. */
export function PayOnlineCard({ customerId, balancePaise }: { customerId: string; balancePaise: number }) {
  const [amount, setAmount] = React.useState(paiseToInput(balancePaise));
  const [error, setError] = React.useState<string | null>(null);
  const [intent, setIntent] = React.useState<{ intentId: string; checkoutUrl: string; note: string; amountPaise: number } | null>(null);
  const { lang } = useLang();
  const [unavailable, setUnavailable] = React.useState(false);

  React.useEffect(() => setAmount(paiseToInput(balancePaise)), [balancePaise]);

  const pay = useMutation({
    mutationFn: (amountPaise: number) =>
      api<{ intentId: string; amountPaise: number; checkoutUrl: string; note: string }>(`/portal/accounts/${customerId}/pay`, {
        method: 'POST',
        body: { amountPaise },
        noRedirect: true,
      }),
    onSuccess: (r) => setIntent(r),
    onError: (e) => {
      if (e instanceof ApiError && (e.code === 'NOT_CONFIGURED' || e.status === 501)) setUnavailable(true);
      else setError(tx(errorMessage(e)));
    },
  });

  if (unavailable) {
    return (
      <section className="rounded-2xl border border-line bg-surface p-5">
        <h2 className="text-base font-semibold">{t('Pay online')}</h2>
        <p className="mt-2 text-sm text-muted">{t('Online payment is not available yet. Please pay the shop directly.')}</p>
      </section>
    );
  }

  if (intent) {
    const translated = tx(intent.note);
    return (
      <section className="rounded-2xl border border-line bg-surface p-5">
        <h2 className="text-base font-semibold">{t('Pay online')}</h2>
        <p className="num mt-2 text-2xl font-semibold">{inr(intent.amountPaise)}</p>
        <div className="mt-3 rounded-lg bg-info-soft px-3 py-2 text-sm text-info">
          <p>{intent.note}</p>
          {lang !== 'en' && translated !== intent.note ? <p className="mt-1">{translated}</p> : null}
        </div>
        <div className="mt-4 flex flex-col gap-2 sm:flex-row">
          <Button size="lg" variant="positive" onClick={() => {
              rememberIntentAccount(intent.intentId, customerId);
              window.location.assign(intent.checkoutUrl);
            }}>
            <CreditCard /> {t('Continue to payment')}
          </Button>
          <Button size="lg" variant="ghost" onClick={() => setIntent(null)}>{t('Change amount')}</Button>
        </div>
      </section>
    );
  }

  return (
    <section className="rounded-2xl border border-line bg-surface p-5">
      <h2 className="text-base font-semibold">{t('Pay online')}</h2>
      <p className="mt-1 text-sm text-muted">{t('Pay by UPI, card or net banking through a secure payment page.')}</p>
      <form
        className="mt-4 flex flex-col gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          setError(null);
          const p = rupeesToPaise(amount);
          if (!p || p <= 0) return setError(t('Enter a valid amount'));
          if (p > balancePaise) return setError(t('You can pay at most {amount}, the amount due', { amount: inr(balancePaise) }));
          pay.mutate(p);
        }}
      >
        <Field id="pay-amount" label={t('Amount (₹)')} hint={t('Up to {amount}', { amount: inr(balancePaise) })}>
          <Input id="pay-amount" inputMode="decimal" autoComplete="off" value={amount} onChange={(e) => setAmount(e.target.value)} className="num" />
        </Field>
        {error ? <p role="alert" className="rounded-lg bg-danger-soft px-3 py-2 text-sm text-danger">{error}</p> : null}
        <Button type="submit" variant="positive" size="lg" loading={pay.isPending}>
          <CreditCard /> {t('Pay online')}
        </Button>
        <p className="text-xs text-muted">{t('Your balance goes down only after the payment provider confirms the payment. Never share your UPI PIN with anyone.')}</p>
      </form>
    </section>
  );
}

export function OnlinePaymentsHistory({ customerId }: { customerId: string }) {
  const q = useQuery({
    queryKey: ['portal', 'online-payments', customerId],
    queryFn: () => api<OnlinePaymentRow[]>(`/portal/accounts/${customerId}/online-payments`, { noRedirect: true }),
    retry: false,
  });
  if (q.isLoading || (q.error instanceof ApiError && (q.error.status === 501 || q.error.status === 404))) return null;
  const rows = q.data ?? [];
  if (!q.error && !rows.length) return null;
  return (
    <section aria-labelledby="online-h">
      <h2 id="online-h" className="mb-2 text-base font-semibold">{t('Online payments')}</h2>
      {q.error ? (
        <p role="alert" className="rounded-lg bg-danger-soft px-3 py-2 text-sm text-danger">{errorMessage(q.error)}</p>
      ) : (
        <ul className="divide-y divide-line rounded-2xl border border-line bg-surface">
          {rows.map((r) => (
            <li key={r.id} className="flex items-center justify-between gap-3 px-4 py-3">
              <div className="min-w-0">
                <p className="num font-medium">{inr(r.amountPaise)}</p>
                <p className="text-xs text-muted">{dateTime(r.paidAt ?? r.createdAt)}</p>
                {r.status === 'failed' && r.failureReason ? <p className="text-xs text-muted">{tx(r.failureReason)}</p> : null}
              </div>
              <IntentStatusBadge status={r.status} />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
