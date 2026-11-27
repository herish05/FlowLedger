'use client';

import * as React from 'react';
import { useParams } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, Clock, HelpCircle, Link2Off, MessageCircleWarning, Phone } from 'lucide-react';
import { DISPUTE_REASONS, type PublicAckView } from '@flowledger/contracts';
import { api, ApiError, errorMessage } from '@/lib/api';
import { cn, date, dateTime, DISPUTE_REASON_LABELS, inr } from '@/lib/utils';
import { LanguageSwitcher } from '@/components/language-switcher';
import { Logo } from '@/components/logo';
import { Button } from '@/components/ui/button';
import { Field, Select, Textarea } from '@/components/ui/input';
import { l, t, tx } from '@/lib/i18n/translate';

type Mode = 'idle' | 'dispute' | 'clarify';

/** Fixed server messages, listed so they can be shown translated. */
const SERVER_TEXTS = [
  l('Thank you. You have confirmed this entry.'),
  l('Your dispute has been sent to the shop. The entry is marked as disputed.'),
  l('Your question has been sent to the shop.'),
  l('A query about this entry is already open with the shop'),
  l('A response has already been recorded for this link'),
  l('The customer has stopped sharing this profile'),
  l('This entry no longer needs a response'),
  l('This link has been replaced by a newer one from the shop'),
  l('This link has been withdrawn by the shop'),
  l('This link has expired. Ask the shop for a new one.'),
  l('This shared profile link has expired'),
];
void SERVER_TEXTS;

export default function AckPage() {
  const { token } = useParams<{ token: string }>();
  const qc = useQueryClient();
  const [mode, setMode] = React.useState<Mode>('idle');
  const [reason, setReason] = React.useState<string>('incorrect_amount');
  const [message, setMessage] = React.useState('');
  const [error, setError] = React.useState<string | null>(null);
  const [done, setDone] = React.useState<string | null>(null);

  const q = useQuery({
    queryKey: ['ack', token],
    queryFn: () => api<PublicAckView>(`/public/ack/${token}`, { noRedirect: true }),
    retry: false,
  });
  const act = useMutation({
    mutationFn: (body: object) => api<{ ackStatus: string; message: string }>(`/public/ack/${token}`, { method: 'POST', body, noRedirect: true }),
    onSuccess: (r) => {
      setDone(r.message);
      setMode('idle');
      qc.invalidateQueries({ queryKey: ['ack', token] });
    },
    onError: (e) => setError(errorMessage(e)),
  });

  return (
    <div className="min-h-dvh bg-canvas">
      <header className="flex h-14 items-center justify-between border-b border-line bg-surface px-4">
        <Logo />
        <LanguageSwitcher compact />
      </header>
      <main className="mx-auto w-full max-w-md px-4 py-6">
        {q.isLoading ? <div className="h-80 animate-skeleton rounded-2xl bg-navy-100/60" role="status" aria-label={t('Loading')} /> : null}
        {q.error ? <LinkProblem error={q.error} /> : null}
        {q.data ? (
          <>
            <section className="overflow-hidden rounded-2xl border border-line bg-surface">
              <div className="bg-navy-900 px-5 py-5 text-white">
                <p className="text-sm text-navy-100">{t('{shop} recorded on your account', { shop: q.data.shopName })}</p>
                <p className="num mt-1 text-4xl font-semibold tracking-tight">{inr(q.data.amountPaise)}</p>
                <p className="mt-1 text-sm text-navy-100">
                  {q.data.description} · {date(q.data.transactionDate)}
                </p>
              </div>
              <dl className="divide-y divide-line text-sm">
                <Row label={t('For')} value={q.data.customerName} />
                <Row label={t('Reference')} value={q.data.reference} />
                <Row label={t('Recorded by the shop')} value={dateTime(q.data.recordedAt)} />
                {q.data.dueDate ? <Row label={t('Expected payment')} value={date(q.data.dueDate)} /> : null}
                {q.data.paymentTermsDays !== null ? (
                  <Row label={t('Payment terms')} value={q.data.paymentTermsDays === 0 ? t('Pay on purchase') : t('{n} days', { n: q.data.paymentTermsDays })} />
                ) : null}
                <Row label={t('Balance before this entry')} value={<span className="num">{inr(q.data.previousBalancePaise)}</span>} />
                <Row label={t('Your balance now')} value={<span className="num font-semibold">{inr(q.data.currentBalancePaise)}</span>} />
              </dl>
              {q.data.items.length ? (
                <div className="border-t border-line px-5 py-4">
                  <p className="mb-2 text-xs font-medium tracking-wide text-muted uppercase">{t('Items')}</p>
                  <ul className="space-y-1.5 text-sm">
                    {q.data.items.map((it, i) => (
                      <li key={i} className="flex justify-between gap-3">
                        <span>{it.name} <span className="text-muted">× {it.quantity}{it.unit ? ` ${it.unit}` : ''}</span></span>
                        <span className="num">{inr(it.amountPaise)}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
            </section>

            {done ? (
              <p role="status" className="mt-4 flex items-start gap-2 rounded-xl bg-positive-soft px-4 py-3 text-sm text-positive">
                <CheckCircle2 className="mt-0.5 size-4 shrink-0" aria-hidden /> {tx(done)}
              </p>
            ) : null}

            <StatusLine view={q.data} />

            {q.data.actionAvailable ? (
              <section className="mt-5">
                {mode === 'idle' ? (
                  <div className="flex flex-col gap-2">
                    <Button size="lg" variant="positive" loading={act.isPending} onClick={() => { setError(null); act.mutate({ action: 'confirm' }); }}>
                      <CheckCircle2 /> {t('Yes, this is correct')}
                    </Button>
                    <p className="text-center text-xs text-muted">{t('By confirming, you agree this entry is correct.')}</p>
                    <div className="mt-2 grid grid-cols-2 gap-2">
                      <Button variant="secondary" onClick={() => { setMode('dispute'); setError(null); }}>
                        <MessageCircleWarning /> {t('Something’s wrong')}
                      </Button>
                      <Button variant="secondary" onClick={() => { setMode('clarify'); setError(null); }}>
                        <HelpCircle /> {t('Ask a question')}
                      </Button>
                    </div>
                  </div>
                ) : (
                  <form
                    className="flex flex-col gap-3 rounded-2xl border border-line bg-surface p-4"
                    onSubmit={(e) => {
                      e.preventDefault();
                      setError(null);
                      if (message.trim().length < 3) return setError(t('Please write a short message for the shop'));
                      act.mutate(mode === 'dispute' ? { action: 'dispute', reason, message: message.trim() } : { action: 'clarify', message: message.trim() });
                    }}
                  >
                    <p className="font-semibold">{mode === 'dispute' ? t('Tell the shop what’s wrong') : t('Ask the shop a question')}</p>
                    {mode === 'dispute' ? (
                      <Field id="ack-reason" label={t('What’s the problem?')}>
                        <Select id="ack-reason" value={reason} onChange={(e) => setReason(e.target.value)}>
                          {DISPUTE_REASONS.filter((r) => r !== 'clarification_requested').map((r) => (
                            <option key={r} value={r}>{tx(DISPUTE_REASON_LABELS[r])}</option>
                          ))}
                        </Select>
                      </Field>
                    ) : null}
                    <Field id="ack-message" label={t('Message')} error={error ?? undefined}>
                      <Textarea id="ack-message" maxLength={1000} value={message} onChange={(e) => setMessage(e.target.value)}
                        placeholder={mode === 'dispute' ? t('e.g. I bought items worth ₹500 only') : t('e.g. Which items were included?')} />
                    </Field>
                    <Button type="submit" loading={act.isPending}>{mode === 'dispute' ? t('Send dispute') : t('Send question')}</Button>
                    <Button type="button" variant="ghost" onClick={() => setMode('idle')}>{t('Back')}</Button>
                  </form>
                )}
                {error && mode === 'idle' ? <p role="alert" className="mt-3 text-sm text-danger">{error}</p> : null}
              </section>
            ) : null}

            {q.data.shopPhone ? (
              <a href={`tel:${q.data.shopPhone}`} className="mt-5 flex h-11 items-center justify-center gap-2 rounded-lg border border-line bg-surface text-sm font-medium">
                <Phone className="size-4" aria-hidden /> {t('Call {shop}', { shop: q.data.shopName })}
              </a>
            ) : null}

            <p className="mt-8 text-center text-xs text-muted">
              {t('This page was shared with you by {shop}. Only people with this link can see it. Link valid until {date}.', { shop: q.data.shopName, date: date(q.data.expiresAt.slice(0, 10)) })}
            </p>
          </>
        ) : null}
      </main>
    </div>
  );
}

function Row({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="flex justify-between gap-4 px-5 py-3">
      <dt className="text-muted">{label}</dt>
      <dd className="text-right">{value}</dd>
    </div>
  );
}

function StatusLine({ view }: { view: PublicAckView }) {
  if (view.entryStatus === 'reversed') {
    return <Notice tone="neutral" icon={<Link2Off />} text={t('The shop has cancelled or corrected this entry. You don’t need to do anything.')} />;
  }
  if (view.ackStatus === 'acknowledged') return <Notice tone="positive" icon={<CheckCircle2 />} text={t('You confirmed this entry. Thank you.')} />;
  if (view.ackStatus === 'disputed') return <Notice tone="danger" icon={<MessageCircleWarning />} text={t('You disputed this entry. The shop will review it.')} />;
  if (view.ackStatus === 'clarification_requested') {
    return <Notice tone="pending" icon={<HelpCircle />} text={t('You asked the shop a question. This entry is not confirmed until you confirm it.')} />;
  }
  if (!view.actionAvailable) return <Notice tone="pending" icon={<Clock />} text={t('A response for this link has already been sent.')} />;
  return null;
}

function Notice({ tone, icon, text }: { tone: 'positive' | 'danger' | 'pending' | 'neutral'; icon: React.ReactNode; text: string }) {
  const cls = { positive: 'bg-positive-soft text-positive', danger: 'bg-danger-soft text-danger', pending: 'bg-pending-soft text-pending', neutral: 'bg-navy-50 text-muted' }[tone];
  return <p className={cn('mt-4 flex items-start gap-2 rounded-xl px-4 py-3 text-sm [&_svg]:mt-0.5 [&_svg]:size-4 [&_svg]:shrink-0', cls)}>{icon}{text}</p>;
}

function LinkProblem({ error }: { error: unknown }) {
  const status = error instanceof ApiError ? error.status : 0;
  const title = status === 404 ? t('This link isn’t valid') : status === 410 ? t('This link can’t be used any more') : t('Something went wrong');
  const body =
    status === 404
      ? t('Check that you opened the full link the shop sent you.')
      : status === 410
        ? tx(errorMessage(error))
        : t('Please try again in a moment.');
  return (
    <div className="rounded-2xl border border-line bg-surface p-6 text-center">
      <Link2Off className="mx-auto size-8 text-subtle" aria-hidden />
      <p className="mt-3 font-semibold">{title}</p>
      <p className="mt-1 text-sm text-muted">{body}</p>
      <p className="mt-3 text-sm text-muted">{t('If you have questions about your account, please contact the shop directly.')}</p>
    </div>
  );
}
