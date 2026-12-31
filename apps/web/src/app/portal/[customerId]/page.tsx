'use client';

import * as React from 'react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, CheckCircle2, Download, HelpCircle, MessageCircleWarning, Phone, Smartphone } from 'lucide-react';
import { toast } from 'sonner';
import { DISPUTE_REASONS, type PortalEntryDto, type PortalLedgerDto } from '@flowledger/contracts';
import { api, ApiError, errorMessage } from '@/lib/api';
import { downloadFile } from '@/lib/download';
import { cn, date, DISPUTE_REASON_LABELS, inr, METHOD_LABELS } from '@/lib/utils';
import { PortalShell } from '@/components/portal';
import { OnlinePaymentsHistory, PayOnlineCard } from '@/components/online-pay';
import { AckBadge, Badge } from '@/components/status';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Field, Input, Select, Textarea } from '@/components/ui/input';
import { t, tx } from '@/lib/i18n';

type Action = { kind: 'dispute' | 'correction'; entry: PortalEntryDto };

export default function PortalAccountPage() {
  const { customerId } = useParams<{ customerId: string }>();
  const router = useRouter();
  const qc = useQueryClient();
  const key = ['portal', 'account', customerId];
  const q = useQuery({
    queryKey: key,
    queryFn: () => api<PortalLedgerDto>(`/portal/accounts/${customerId}`, { noRedirect: true }),
    retry: false,
  });
  const [action, setAction] = React.useState<Action | null>(null);

  // Signed out (or session expired): back to the phone sign-in.
  React.useEffect(() => {
    if (q.error instanceof ApiError && q.error.status === 401) router.replace('/portal');
  }, [q.error, router]);

  const refresh = () => {
    qc.invalidateQueries({ queryKey: key });
    qc.invalidateQueries({ queryKey: ['portal', 'session'] });
  };
  const confirm = useMutation({
    mutationFn: (entryId: string) => api(`/portal/accounts/${customerId}/entries/${entryId}/acknowledge`, { method: 'POST', noRedirect: true }),
    onSuccess: () => {
      toast.success(t('Thank you. You confirmed this entry.'));
      refresh();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const l = q.data;
  const pending = l?.entries.filter((e) => e.canAcknowledge) ?? [];
  return (
    <PortalShell signedIn onSignedOut={() => router.replace('/portal')}>
      <Link href="/portal" className="mb-3 inline-flex h-10 items-center gap-1.5 text-sm font-medium text-muted hover:text-ink">
        <ArrowLeft className="size-4" /> {t('My accounts')}
      </Link>
      {q.isLoading ? <div className="h-72 animate-skeleton rounded-2xl bg-navy-100/60" role="status" aria-label={t('Loading')} /> : null}
      {q.error && !(q.error instanceof ApiError && q.error.status === 401) ? (
        <p role="alert" className="rounded-lg bg-danger-soft px-3 py-2 text-sm text-danger">
          {q.error instanceof ApiError && q.error.status === 404 ? t('This account is not available. The shop may have turned off the portal.') : errorMessage(q.error)}
        </p>
      ) : null}
      {l ? (
        <div className="flex flex-col gap-5">
          <section className="overflow-hidden rounded-2xl border border-line bg-surface">
            <div className="bg-navy-900 px-5 py-5 text-white">
              <p className="text-sm text-navy-100">{l.account.shopName}</p>
              <p className="mt-0.5 text-sm text-navy-100">{t('Account of {name}', { name: l.account.customerName })}</p>
              <p className="num mt-3 text-3xl font-semibold tracking-tight">{inr(Math.abs(l.account.balancePaise))}</p>
              <p className="text-sm text-navy-100">{l.account.balancePaise < 0 ? t('Advance with the shop') : l.account.balancePaise > 0 ? t('You owe') : t('Nothing due. Thank you!')}</p>
            </div>
            <dl className="grid grid-cols-2 gap-3 px-5 py-4 text-sm">
              <div><dt className="text-muted">{t('Overdue')}</dt><dd className={cn('num font-semibold', l.account.overduePaise > 0 && 'text-danger')}>{inr(l.account.overduePaise)}</dd></div>
              <div><dt className="text-muted">{t('Next due date')}</dt><dd className="font-semibold">{date(l.account.nextDueDate)}</dd></div>
            </dl>
            {l.account.shopPhone ? (
              <a href={`tel:${l.account.shopPhone}`} className="flex items-center gap-2 border-t border-line px-5 py-3 text-sm font-medium text-navy-700">
                <Phone className="size-4" aria-hidden /> {t('Call the shop')}
              </a>
            ) : null}
          </section>

          {l.payOptions ? <PayCard pay={l.payOptions} /> : null}
          {l.account.balancePaise > 0 ? <PayOnlineCard customerId={customerId} balancePaise={l.account.balancePaise} /> : null}

          {pending.length ? (
            <p className="rounded-lg bg-pending-soft px-3 py-2 text-sm text-pending">
              {pending.length === 1 ? t('1 entry needs your confirmation. Check it and confirm, or tell the shop if something is wrong.') : t('{n} entries need your confirmation. Check each one and confirm, or tell the shop if something is wrong.', { n: pending.length })}
            </p>
          ) : null}

          <section aria-labelledby="entries-h">
            <h2 id="entries-h" className="mb-2 text-base font-semibold">{t('Purchases on credit')}</h2>
            {!l.entries.length ? <p className="rounded-2xl border border-line bg-surface p-5 text-sm text-muted">{t('No entries yet.')}</p> : (
              <ul className="flex flex-col gap-3">
                {l.entries.map((e) => (
                  <li key={e.id} className="rounded-2xl border border-line bg-surface p-4">
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <p className="font-medium">{e.description}</p>
                        <p className="text-xs text-muted">
                          {date(e.date)} · {e.reference}{e.invoiceNumber ? ` · ${t('Invoice {n}', { n: e.invoiceNumber })}` : ''}
                          {e.dueDate ? ` · ${t('due {date}', { date: date(e.dueDate) })}` : ''}
                        </p>
                      </div>
                      <div className="text-right">
                        <p className={cn('num font-semibold', e.status === 'reversed' && 'text-muted line-through')}>{inr(e.amountPaise)}</p>
                        {e.status === 'posted' && e.openPaise > 0 && e.openPaise !== e.amountPaise ? <p className="num text-xs text-muted">{t('{amount} left', { amount: inr(e.openPaise) })}</p> : null}
                        {e.status === 'posted' && e.openPaise === 0 ? <p className="text-xs text-positive">{t('Paid')}</p> : null}
                      </div>
                    </div>
                    <div className="mt-2 flex flex-wrap items-center gap-2">
                      {e.status === 'reversed' ? (
                        <span className="text-xs text-muted">{t('Corrected by the shop')}</span>
                      ) : e.ackStatus === 'pending' ? (
                        <Badge tone="pending">{t('Please confirm')}</Badge>
                      ) : (
                        <AckBadge status={e.ackStatus} />
                      )}
                    </div>
                    {e.canAcknowledge || e.canQuery ? (
                      <div className="mt-3 flex flex-wrap gap-2">
                        {e.canAcknowledge ? (
                          <Button size="sm" variant="positive" loading={confirm.isPending && confirm.variables === e.id} onClick={() => confirm.mutate(e.id)}>
                            <CheckCircle2 /> {t('Confirm')}
                          </Button>
                        ) : null}
                        {e.canQuery ? (
                          <>
                            <Button size="sm" variant="secondary" onClick={() => setAction({ kind: 'dispute', entry: e })}><MessageCircleWarning /> {t('Something’s wrong')}</Button>
                            <Button size="sm" variant="ghost" onClick={() => setAction({ kind: 'correction', entry: e })}><HelpCircle /> {t('Ask for a correction')}</Button>
                          </>
                        ) : null}
                      </div>
                    ) : e.status === 'posted' && !e.canQuery ? <p className="mt-2 text-xs text-muted">{t('Your question about this entry is with the shop.')}</p> : null}
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section aria-labelledby="pay-h">
            <h2 id="pay-h" className="mb-2 text-base font-semibold">{t('Payments')}</h2>
            {!l.payments.length ? <p className="rounded-2xl border border-line bg-surface p-5 text-sm text-muted">{t('No payments recorded yet.')}</p> : (
              <ul className="divide-y divide-line rounded-2xl border border-line bg-surface">
                {l.payments.map((p) => (
                  <li key={p.id} className="flex items-center justify-between gap-3 px-4 py-3">
                    <div className="min-w-0">
                      <p className="font-medium">{tx(METHOD_LABELS[p.method] ?? p.method)} · {date(p.date)}</p>
                      <p className="text-xs text-muted">{p.reference}{p.reversed ? ` · ${t('Undone')}` : ''}</p>
                    </div>
                    <div className="flex items-center gap-1">
                      <span className={cn('num font-semibold', p.reversed ? 'text-muted line-through' : 'text-positive')}>{inr(p.amountPaise)}</span>
                      {!p.reversed && p.method !== 'waiver' ? <Button
                        size="sm"
                        variant="ghost"
                        aria-label={t('Download receipt {ref}', { ref: p.reference })}
                        onClick={() => downloadFile(`/portal/accounts/${customerId}/payments/${p.id}/receipt`, `receipt-${p.reference}.pdf`).catch((e) => toast.error(errorMessage(e)))}
                      >
                        <Download /> <span className="hidden sm:inline">{t('Receipt')}</span>
                      </Button> : null}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <OnlinePaymentsHistory customerId={customerId} />

          <section aria-labelledby="stmt-h">
            <h2 id="stmt-h" className="mb-2 text-base font-semibold">{t('Statement')}</h2>
            {!l.rows.length ? <p className="rounded-2xl border border-line bg-surface p-5 text-sm text-muted">{t('Nothing yet.')}</p> : (
              <div className="overflow-hidden rounded-2xl border border-line bg-surface">
                <ul className="divide-y divide-line">
                  {l.rows.map((r) => (
                    <li key={r.id} className="grid grid-cols-[1fr_auto] gap-x-3 px-4 py-2.5 text-sm">
                      <span className="min-w-0">
                        <span className={cn('block truncate', r.reversed && 'text-muted line-through')}>{r.description}</span>
                        <span className="block text-xs text-muted">{date(r.date)} · {r.reference}</span>
                      </span>
                      <span className="text-right">
                        <span className={cn('num block', r.creditPaise ? 'text-positive' : '')}>
                          {r.debitPaise ? `+${inr(r.debitPaise)}` : `−${inr(r.creditPaise)}`}
                        </span>
                        <span className="num block text-xs text-muted">{t('Balance {amount}', { amount: inr(r.balancePaise) })}</span>
                      </span>
                    </li>
                  ))}
                </ul>
                <p className="border-t border-line px-4 py-2 text-xs text-muted">{t('+ adds to what you owe · − reduces it (payments, returns, corrections)')}</p>
              </div>
            )}
          </section>

          <ContactForm customerId={customerId} contact={l.contact} onSaved={refresh} />
        </div>
      ) : null}

      <Dialog open={!!action} onOpenChange={(o) => !o && setAction(null)}>
        {action ? (
          <DialogContent
            title={action.kind === 'dispute' ? t('What is wrong with this entry?') : t('Ask for a correction')}
            description={`${action.entry.description} · ${inr(action.entry.amountPaise)} · ${date(action.entry.date)}`}
          >
            <QueryForm customerId={customerId} action={action} onDone={() => { setAction(null); refresh(); }} />
          </DialogContent>
        ) : null}
      </Dialog>
    </PortalShell>
  );
}

function PayCard({ pay }: { pay: NonNullable<PortalLedgerDto['payOptions']> }) {
  return (
    <section className="rounded-2xl border border-line bg-surface p-5">
      <h2 className="text-base font-semibold">{t('Pay with UPI')}</h2>
      <div className="mt-3 flex flex-col items-center gap-4 sm:flex-row sm:items-start">
        <img src={pay.qrSvgDataUrl} alt={t('UPI QR code to pay the shop')} className="size-40 rounded-lg border border-line bg-white p-2" />
        <div className="flex flex-col gap-3">
          <p className="num text-2xl font-semibold">{inr(pay.amountPaise)}</p>
          <Button asChild variant="positive" size="lg">
            <a href={pay.upiLink}><Smartphone /> {t('Pay in UPI app')}</a>
          </Button>
          <p className="text-sm text-muted">{pay.note}</p>
        </div>
      </div>
    </section>
  );
}

function QueryForm({ customerId, action, onDone }: { customerId: string; action: Action; onDone: () => void }) {
  const [reason, setReason] = React.useState<string>('incorrect_amount');
  const [message, setMessage] = React.useState('');
  const [error, setError] = React.useState<string | null>(null);
  const reasons = DISPUTE_REASONS.filter((r) => r !== 'clarification_requested');
  const send = useMutation({
    mutationFn: () =>
      action.kind === 'dispute'
        ? api(`/portal/accounts/${customerId}/entries/${action.entry.id}/dispute`, { method: 'POST', body: { reason, message }, noRedirect: true })
        : api(`/portal/accounts/${customerId}/entries/${action.entry.id}/correction`, { method: 'POST', body: { message }, noRedirect: true }),
    onSuccess: () => {
      toast.success(t('Sent to the shop. They will look into it.'));
      onDone();
    },
    onError: (e) => setError(errorMessage(e)),
  });
  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        setError(null);
        if (message.trim().length < 3) return setError(t('Write a few words for the shop'));
        send.mutate();
      }}
    >
      {action.kind === 'dispute' ? (
        <Field id="q-reason" label={t('Reason')}>
          <Select id="q-reason" value={reason} onChange={(e) => setReason(e.target.value)}>
            {reasons.map((r) => <option key={r} value={r}>{tx(DISPUTE_REASON_LABELS[r])}</option>)}
          </Select>
        </Field>
      ) : null}
      <Field id="q-message" label={action.kind === 'dispute' ? t('Tell the shop what happened') : t('What should be corrected?')}>
        <Textarea id="q-message" rows={4} maxLength={1000} value={message} onChange={(e) => setMessage(e.target.value)} />
      </Field>
      <p className="text-xs text-muted">
        {action.kind === 'dispute'
          ? t('The entry will be marked as disputed until the shop resolves it. Nothing is deleted.')
          : t('The shop will check the entry and reply. Your question does not count as confirming it.')}
      </p>
      {error ? <p role="alert" className="rounded-lg bg-danger-soft px-3 py-2 text-sm text-danger">{error}</p> : null}
      <Button type="submit" loading={send.isPending}>{t('Send to shop')}</Button>
    </form>
  );
}

function ContactForm({ customerId, contact, onSaved }: { customerId: string; contact: PortalLedgerDto['contact']; onSaved: () => void }) {
  const [email, setEmail] = React.useState(contact.email ?? '');
  const [address, setAddress] = React.useState(contact.address ?? '');
  const [error, setError] = React.useState<string | null>(null);
  const save = useMutation({
    mutationFn: () =>
      api(`/portal/accounts/${customerId}/contact`, { method: 'PATCH', body: { email: email.trim() || null, address: address.trim() || null }, noRedirect: true }),
    onSuccess: () => {
      toast.success(t('Contact details updated'));
      onSaved();
    },
    onError: (e) => {
      const fe = e instanceof ApiError ? e.fieldErrors : {};
      setError(fe.email ? t('Enter a valid email address') : errorMessage(e));
    },
  });
  return (
    <section aria-labelledby="contact-h" className="rounded-2xl border border-line bg-surface p-5">
      <h2 id="contact-h" className="text-base font-semibold">{t('Your contact details')}</h2>
      <p className="mt-1 text-sm text-muted">{t('Your mobile number is how you sign in. Only your shop can change it.')}</p>
      <form
        className="mt-4 flex flex-col gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          setError(null);
          if (email.trim() && !/^\S+@\S+\.\S+$/.test(email.trim())) return setError(t('Enter a valid email address'));
          save.mutate();
        }}
      >
        <Field id="c-email" label={t('Email')} optional>
          <Input id="c-email" type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} />
        </Field>
        <Field id="c-address" label={t('Address')} optional>
          <Textarea id="c-address" rows={2} maxLength={300} value={address} onChange={(e) => setAddress(e.target.value)} />
        </Field>
        {error ? <p role="alert" className="rounded-lg bg-danger-soft px-3 py-2 text-sm text-danger">{error}</p> : null}
        <Button type="submit" variant="secondary" className="self-start" loading={save.isPending}>{t('Save')}</Button>
      </form>
    </section>
  );
}
