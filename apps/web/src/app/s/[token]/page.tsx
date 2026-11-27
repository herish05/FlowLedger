'use client';

import * as React from 'react';
import { useParams } from 'next/navigation';
import { useMutation, useQuery } from '@tanstack/react-query';
import { CheckCircle2, Download, HelpCircle, Link2Off, MessageCircleWarning, Phone } from 'lucide-react';
import { DISPUTE_REASONS, type PublicStatementView } from '@flowledger/contracts';
import { api, ApiError, errorMessage } from '@/lib/api';
import { date, dateTime, DISPUTE_REASON_LABELS, inr } from '@/lib/utils';
import { LanguageSwitcher } from '@/components/language-switcher';
import { Logo } from '@/components/logo';
import { StatementRows, StatementSummary } from '@/components/statements';
import { Button } from '@/components/ui/button';
import { Field, Select, Textarea } from '@/components/ui/input';
import { t, tx } from '@/lib/i18n/translate';

type Query = { kind: 'clarify' } | { kind: 'dispute'; rowId: string; label: string };

export default function PublicStatementPage() {
  const { token } = useParams<{ token: string }>();
  const [query, setQuery] = React.useState<Query | null>(null);
  const [reason, setReason] = React.useState<string>('incorrect_amount');
  const [message, setMessage] = React.useState('');
  const [error, setError] = React.useState<string | null>(null);
  const [done, setDone] = React.useState<string | null>(null);
  const formRef = React.useRef<HTMLFormElement>(null);

  const q = useQuery({
    queryKey: ['public-statement', token],
    queryFn: () => api<PublicStatementView>(`/public/statements/${token}`, { noRedirect: true }),
    retry: false,
  });
  const send = useMutation({
    mutationFn: (body: object) => api<{ message: string }>(`/public/statements/${token}/query`, { method: 'POST', body, noRedirect: true }),
    onSuccess: (r) => {
      setDone(r.message);
      setQuery(null);
      setMessage('');
    },
    onError: (e) => setError(errorMessage(e)),
  });

  const open = (next: Query) => {
    setQuery(next);
    setError(null);
    setDone(null);
    setTimeout(() => formRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' }), 0);
  };

  const v = q.data;
  return (
    <div className="min-h-dvh bg-canvas">
      <header className="flex h-14 items-center justify-between border-b border-line bg-surface px-4">
        <Logo />
        <LanguageSwitcher compact />
      </header>
      <main className="mx-auto w-full max-w-2xl px-4 py-6">
        {q.isLoading ? <div className="h-96 animate-skeleton rounded-2xl bg-navy-100/60" role="status" aria-label={t('Loading')} /> : null}
        {q.error ? <LinkProblem error={q.error} /> : null}
        {v ? (
          <>
            <section className="overflow-hidden rounded-2xl border border-line bg-surface">
              <div className="bg-navy-900 px-5 py-5 text-white">
                <p className="text-sm text-navy-100">{t('Account statement from {shop}', { shop: v.shopName })}</p>
                <p className="mt-1 text-sm text-navy-100">
                  {v.customerName} · {date(v.periodStart)} – {date(v.periodEnd)}
                </p>
                <p className="mt-3 text-xs text-navy-100">{t('Balance on {date}', { date: date(v.periodEnd) })}</p>
                <p className="num text-4xl font-semibold tracking-tight">{inr(v.closingPaise)}</p>
              </div>
              <div className="flex flex-col gap-4 p-4 sm:p-5">
                <StatementSummary s={v} />
                <StatementRows
                  rows={v.rows}
                  renderAction={(r) =>
                    r.kind === 'udhaar' || r.kind === 'opening_balance' ? (
                      <button
                        type="button"
                        onClick={() => open({ kind: 'dispute', rowId: r.id, label: `${r.reference} · ${inr(r.debitPaise)}` })}
                        className="mt-1 inline-flex min-h-8 items-center gap-1 text-xs font-medium text-navy-700 hover:underline"
                      >
                        <MessageCircleWarning className="size-3.5" aria-hidden /> {t('Something’s wrong with this entry')}
                      </button>
                    ) : null
                  }
                />
                <p className="text-xs text-muted">
                  {v.statementNumber} · {t('generated {date}. Debit adds to what you owe; credit (payments, returns, corrections) reduces it.', { date: dateTime(v.generatedAt) })}
                </p>
              </div>
            </section>

            <div className="mt-4 grid gap-2 sm:grid-cols-2">
              <Button asChild variant="secondary" size="lg">
                <a href={`/api/v1/public/statements/${encodeURIComponent(token)}/pdf`} download={`${v.statementNumber}.pdf`}>
                  <Download /> {t('Download PDF')}
                </a>
              </Button>
              <Button variant="secondary" size="lg" onClick={() => open({ kind: 'clarify' })}>
                <HelpCircle /> {t('Ask the shop a question')}
              </Button>
            </div>

            {done ? (
              <p role="status" className="mt-4 flex items-start gap-2 rounded-xl bg-positive-soft px-4 py-3 text-sm text-positive">
                <CheckCircle2 className="mt-0.5 size-4 shrink-0" aria-hidden /> {tx(done)}
              </p>
            ) : null}

            {query ? (
              <form
                ref={formRef}
                className="mt-4 flex flex-col gap-3 rounded-2xl border border-line bg-surface p-4"
                onSubmit={(e) => {
                  e.preventDefault();
                  setError(null);
                  if (message.trim().length < 3) return setError(t('Please write a short message for the shop'));
                  send.mutate(
                    query.kind === 'dispute'
                      ? { kind: 'dispute', creditTransactionId: query.rowId, reason, message: message.trim() }
                      : { kind: 'clarify', message: message.trim() },
                  );
                }}
              >
                <p className="font-semibold">{query.kind === 'dispute' ? t('What’s wrong with {item}?', { item: query.label }) : t('Ask the shop about this statement')}</p>
                {query.kind === 'dispute' ? (
                  <Field id="stm-reason" label={t('Problem')}>
                    <Select id="stm-reason" value={reason} onChange={(e) => setReason(e.target.value)}>
                      {DISPUTE_REASONS.filter((r) => r !== 'clarification_requested').map((r) => (
                        <option key={r} value={r}>{tx(DISPUTE_REASON_LABELS[r])}</option>
                      ))}
                    </Select>
                  </Field>
                ) : null}
                <Field id="stm-message" label={t('Message')} error={error ?? undefined}>
                  <Textarea
                    id="stm-message"
                    maxLength={1000}
                    value={message}
                    onChange={(e) => setMessage(e.target.value)}
                    placeholder={query.kind === 'dispute' ? t('e.g. I paid ₹500 on the 12th') : t('e.g. Which items were in the entry on the 5th?')}
                  />
                </Field>
                <Button type="submit" loading={send.isPending}>{t('Send to the shop')}</Button>
                <Button type="button" variant="ghost" onClick={() => setQuery(null)}>{t('Cancel')}</Button>
              </form>
            ) : null}

            {v.shopPhone ? (
              <a href={`tel:${v.shopPhone}`} className="mt-4 flex h-11 items-center justify-center gap-2 rounded-lg border border-line bg-surface text-sm font-medium">
                <Phone className="size-4" aria-hidden /> {t('Call {shop}', { shop: v.shopName })}
              </a>
            ) : null}

            <p className="mt-8 text-center text-xs text-muted">
              {t('Shared with you by {shop}. Only people with this link can see it. Valid until {date}. Viewing this statement does not mean you agree with it.', { shop: `${v.shopName}${v.shopAddress ? `, ${v.shopAddress}` : ''}`, date: dateTime(v.expiresAt) })}
            </p>
          </>
        ) : null}
      </main>
    </div>
  );
}

function LinkProblem({ error }: { error: unknown }) {
  const status = error instanceof ApiError ? error.status : 0;
  const title = status === 404 ? t('This link isn’t valid') : status === 410 ? t('This link has expired or was disabled') : t('Something went wrong');
  const body =
    status === 404
      ? t('Check that you opened the full link the shop sent you.')
      : status === 410
        ? t('Ask the shop to send you a new statement link.')
        : t('Please try again in a moment.');
  return (
    <div className="rounded-2xl border border-line bg-surface p-6 text-center">
      <Link2Off className="mx-auto size-8 text-subtle" aria-hidden />
      <p className="mt-3 font-semibold">{title}</p>
      <p className="mt-1 text-sm text-muted">{body}</p>
    </div>
  );
}
