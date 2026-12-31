'use client';

import * as React from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, KeyRound, MessageCircleWarning, PenLine, ShieldCheck, Undo2, UserCheck } from 'lucide-react';
import { toast } from 'sonner';
import {
  DISPUTE_REASONS,
  type AuditLogDto,
  type DisputeDto,
  type Paginated,
  type PaymentDto,
  type UdhaarDto,
} from '@flowledger/contracts';
import { api, errorMessage } from '@/lib/api';
import { UndoDialog } from '@/components/corrections';
import { useOrg } from '@/lib/session';
import { date, dateTime, DISPUTE_REASON_LABELS, inr, METHOD_LABELS, rupeesToPaise } from '@/lib/utils';
import { AckShare } from '@/components/ack-share';
import { usePickedCustomer } from '@/components/customer-picker';
import { AckBadge, ackMethodLabel, Badge, EntryStatusBadge } from '@/components/status';
import { Button } from '@/components/ui/button';
import { ConfirmDialog, Dialog, DialogContent } from '@/components/ui/dialog';
import { Field, Input, Select, Textarea } from '@/components/ui/input';
import { Card, CardHeader, ErrorPanel, Skeleton } from '@/components/ui/misc';
import { Attachments } from '@/components/attachments';
import { l, t, tx } from '@/lib/i18n/translate';

const KIND_LABELS: Record<UdhaarDto['kind'], string> = {
  udhaar: l('Udhaar'),
  opening_balance: l('Opening balance'),
  reversal: l('Correction'),
  payment_reversal: l('Payment undone'),
  refund: l('Advance returned'),
};

export default function UdhaarDetailPage() {
  const { id } = useParams<{ id: string }>();
  const { path, can, today, settings } = useOrg();
  const [undoing, setUndoing] = React.useState(false);
  const q = useQuery({ queryKey: ['udhaar', id], queryFn: () => api<UdhaarDto>(path(`udhaar/${id}`)) });
  const e = q.data;
  const customer = usePickedCustomer(e?.customerId);
  const payments = useQuery({
    queryKey: ['payments', 'for-entry', e?.customerId],
    queryFn: () => api<Paginated<PaymentDto>>(path('payments'), { query: { customerId: e!.customerId, includeAdjustments: true, pageSize: 100 } }),
    enabled: !!e && can('payments.read'),
  });
  const audit = useQuery({
    queryKey: ['audit', id],
    queryFn: () => api<Paginated<AuditLogDto>>(path('audit'), { query: { entityId: id, pageSize: 50 } }),
    enabled: can('audit.read'),
  });

  if (q.error) return <ErrorPanel message={errorMessage(q.error)} onRetry={() => q.refetch()} />;
  if (!e) return <Skeleton className="h-80" />;

  const allocations =
    payments.data?.items.flatMap((p) => p.allocations.filter((a) => a.creditTransactionId === e.id).map((a) => ({ ...a, payment: p }))) ?? [];
  const isDebit = e.kind === 'udhaar' || e.kind === 'opening_balance';
  const active = isDebit && e.status === 'posted';
  const methodLabel = ackMethodLabel(e.ackMethod);

  return (
    <div>
      <Link href="/udhaar" className="mb-3 inline-flex h-10 items-center gap-1.5 text-sm font-medium text-muted hover:text-ink">
        <ArrowLeft className="size-4" /> {t('Udhaar ledger')}
      </Link>
      <div className="grid gap-6 lg:grid-cols-[1.5fr_1fr]">
        <div className="flex flex-col gap-6">
          <Card className="p-5">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <p className="text-sm text-muted">
                  {tx(KIND_LABELS[e.kind])} · {e.reference}
                </p>
                <p className={`num mt-1 text-4xl font-semibold tracking-tight ${e.status === 'reversed' ? 'text-muted line-through' : ''}`}>
                  {e.kind === 'reversal' ? '−' : ''}
                  {inr(e.amountPaise)}
                </p>
                <Link href={`/customers/${e.customerId}`} className="mt-1 inline-block font-medium text-navy-700 hover:underline">
                  {e.customerName}
                </Link>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {isDebit ? <EntryStatusBadge status={e.status} openPaise={e.openPaise} dueDate={e.dueDate} today={today} /> : null}
                {e.kind === 'udhaar' ? <AckBadge status={e.ackStatus} /> : null}
              </div>
            </div>
            <dl className="mt-5 grid grid-cols-2 gap-x-6 gap-y-4 text-sm sm:grid-cols-3">
              <Item label={t('Description')} value={e.description} wide />
              <Item label={t('Date')} value={date(e.transactionDate)} />
              <Item label={t('Expected payment')} value={e.dueDate ? date(e.dueDate) : t('Not set')} />
              {isDebit ? <Item label={t('Paid so far')} value={<span className="num">{inr(e.allocatedPaise)}</span>} /> : null}
              {isDebit ? <Item label={t('Still open')} value={<span className="num font-semibold">{inr(e.openPaise)}</span>} /> : null}
              {e.invoiceNumber ? <Item label={t('Bill no.')} value={e.invoiceNumber} /> : null}
              {e.notes ? <Item label={t('Notes')} value={e.notes} wide /> : null}
            </dl>
            {e.status === 'reversed' && e.reversedById ? (
              <p className="mt-4 rounded-lg bg-navy-50 px-3 py-2 text-sm">
                {t('This entry was corrected and is kept for the record.')}{' '}
                <Link className="font-medium text-navy-700 hover:underline" href={`/udhaar/${e.reversedById}`}>
                  {t('View the correction')}
                </Link>
              </p>
            ) : null}
            {e.reversesId ? (
              <p className="mt-4 rounded-lg bg-navy-50 px-3 py-2 text-sm">
                {t('Reverses:')}{' '}
                <Link className="font-medium text-navy-700 hover:underline" href={`/udhaar/${e.reversesId}`}>
                  {t('the original entry')}
                </Link>
                .
              </p>
            ) : null}
            {e.creditOverride ? (
              <div className="mt-4 rounded-lg border border-pending/25 bg-pending-soft px-3 py-2 text-sm text-pending">
                <p className="font-medium">{t('Recorded over the credit limit')}</p>
                <p>{t('Reason: {reason}', { reason: e.creditOverride.reason })}</p>
              </div>
            ) : null}
          </Card>

          {e.items.length ? (
            <Card>
              <CardHeader title={t('Items')} />
              <table className="w-full text-sm">
                <tbody className="divide-y divide-line">
                  {e.items.map((it, i) => (
                    <tr key={i}>
                      <td className="px-5 py-2.5">{it.name}</td>
                      <td className="num px-3 py-2.5 text-muted">× {it.quantity}{it.unit ? ` ${it.unit}` : ''}</td>
                      <td className="num px-5 py-2.5 text-right">{inr(it.amountPaise)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </Card>
          ) : null}

          {isDebit && can('payments.read') ? (
            <Card>
              <CardHeader title={t('Payments applied')} />
              {allocations.length === 0 ? (
                <p className="px-5 pb-5 text-sm text-muted">{t('No payments applied to this entry yet.')}</p>
              ) : (
                <ul className="divide-y divide-line">
                  {allocations.map((a) => (
                    <li key={a.id} className="flex items-center justify-between gap-3 px-5 py-3 text-sm">
                      <span>
                        <span className="font-medium">{a.payment.reference}</span>{' '}
                        <span className="text-muted">· {tx(METHOD_LABELS[a.payment.method])} · {date(a.payment.paymentDate)}</span>
                        {a.voidedAt ? <span className="block text-xs text-muted">{t('Released: {reason}', { reason: a.voidReason ?? '' })}</span> : null}
                      </span>
                      <span className={`num ${a.voidedAt ? 'text-muted line-through' : 'font-medium'}`}>{inr(a.amountPaise)}</span>
                    </li>
                  ))}
                </ul>
              )}
            </Card>
          ) : null}

          <Card className="p-5">
            <Attachments entityType="credit_transaction" entityId={e.id} />
          </Card>

          {audit.data && audit.data.items.length ? (
            <Card>
              <CardHeader title={t('History')} />
              <ol className="space-y-3 px-5 pb-5">
                {audit.data.items.map((a) => (
                  <li key={a.id} className="text-sm">
                    <p>{a.summary}</p>
                    <p className="text-xs text-muted">
                      {a.actorName ?? t('Unknown')} · {dateTime(a.createdAt)}
                    </p>
                  </li>
                ))}
              </ol>
            </Card>
          ) : null}
        </div>

        <div className="flex flex-col gap-6">
          {e.kind === 'udhaar' ? (
            <Card className="p-5">
              <h2 className="font-semibold">{t('Customer acknowledgement')}</h2>
              <div className="mt-2"><AckBadge status={e.ackStatus} /></div>
              {methodLabel && e.ackStatus === 'acknowledged' ? (
                <p className="mt-2 flex items-start gap-2 text-sm text-muted">
                  <ShieldCheck className="mt-0.5 size-4 shrink-0 text-positive" aria-hidden />
                  {methodLabel} on {dateTime(e.acknowledgedAt)}
                </p>
              ) : null}
              {e.ackStatus === 'pending' ? (
                <p className="mt-2 text-sm text-muted">{t('The customer hasn’t confirmed this entry yet. Share a secure link, or confirm with them in person.')}</p>
              ) : null}
              {e.ackStatus === 'disputed' ? (
                <p className="mt-2 text-sm text-muted">
                  {t('The customer disputed this entry.')}{' '}
                  <Link href={`/disputes?customerId=${e.customerId}`} className="font-medium text-navy-700 hover:underline">
                    {t('Review the dispute')}
                  </Link>
                </p>
              ) : null}
              {e.ackStatus === 'clarification_requested' ? (
                <p className="mt-2 text-sm text-muted">
                  {t('The customer asked a question. It is not an acknowledgement.')}{' '}
                  <Link href={`/disputes?customerId=${e.customerId}`} className="font-medium text-navy-700 hover:underline">
                    {t('Answer the question')}
                  </Link>
                </p>
              ) : null}
              {active && (e.ackStatus === 'pending' || e.ackStatus === 'clarification_requested') ? (
                <div className="mt-4 flex flex-col gap-2">
                  <AckShare entryId={e.id} customerPhone={customer.data?.phone ?? null} />
                  {can('acknowledgements.send') && settings?.messageChannels.includes('sms') ? <OtpAction entry={e} phone={customer.data?.phone ?? null} /> : null}
                  {can('acknowledgements.staff_record') ? <StaffAckAction entry={e} /> : null}
                </div>
              ) : null}
            </Card>
          ) : null}

          {e.kind === 'refund' && e.status === 'posted' && can('payments.correct') ? (
            <Card className="p-5">
              <h2 className="font-semibold">{t('Something wrong?')}</h2>
              <p className="mt-1 text-sm text-muted">{t('If this money was not really given back, undo it. The record stays in the history.')}</p>
              <Button className="mt-4" variant="secondary" onClick={() => setUndoing(true)}>
                <Undo2 /> {t('Undo')}
              </Button>
              <UndoDialog
                target={undoing ? { kind: 'refund', id: e.id, reference: e.reference, amountPaise: e.amountPaise, party: e.customerName } : null}
                onClose={() => setUndoing(false)}
              />
            </Card>
          ) : null}

          {active && (can('udhaar.correct') || can('disputes.comment')) ? (
            <Card className="p-5">
              <h2 className="font-semibold">{t('Something wrong?')}</h2>
              <p className="mt-1 text-sm text-muted">{t('Entries are never edited or deleted. Corrections reverse the original and keep it on record.')}</p>
              <div className="mt-4 flex flex-col gap-2">
                {can('udhaar.correct') ? <CorrectAction entry={e} /> : null}
                {can('disputes.comment') ? <DisputeAction entry={e} /> : null}
              </div>
            </Card>
          ) : null}
        </div>
      </div>
    </div>
  );
}

function Item({ label, value, wide }: { label: string; value: React.ReactNode; wide?: boolean }) {
  return (
    <div className={wide ? 'col-span-2 sm:col-span-3' : ''}>
      <dt className="text-xs font-medium text-muted">{label}</dt>
      <dd className="mt-0.5 text-ink">{value}</dd>
    </div>
  );
}

function useInvalidateEntry(entry: UdhaarDto) {
  const qc = useQueryClient();
  return () => {
    for (const k of [['udhaar'], ['customers'], ['customer', entry.customerId], ['dashboard'], ['payments'], ['disputes'], ['audit']]) {
      qc.invalidateQueries({ queryKey: k });
    }
  };
}

function OtpAction({ entry, phone }: { entry: UdhaarDto; phone: string | null }) {
  const { path } = useOrg();
  const invalidate = useInvalidateEntry(entry);
  const [open, setOpen] = React.useState(false);
  const [sent, setSent] = React.useState<{ ackId: string; sentTo: string; expiresAt: string } | null>(null);
  const [code, setCode] = React.useState('');
  const [error, setError] = React.useState<string | null>(null);
  const send = useMutation({
    mutationFn: () => api<{ ackId: string; sentTo: string; expiresAt: string }>(path(`udhaar/${entry.id}/ack/otp`), { method: 'POST' }),
    onSuccess: (s) => {
      setSent(s);
      setError(null);
    },
    onError: (e) => setError(errorMessage(e)),
  });
  const verify = useMutation({
    mutationFn: () => api<UdhaarDto>(path(`udhaar/${entry.id}/ack/otp/${sent!.ackId}/verify`), { method: 'POST', body: { code } }),
    onSuccess: () => {
      toast.success(t('Confirmed with OTP'));
      invalidate();
      setOpen(false);
    },
    onError: (e) => setError(errorMessage(e)),
  });
  return (
    <>
      <Button
        variant="secondary"
        disabled={!phone}
        title={phone ? undefined : t('Add a mobile number to the customer first')}
        onClick={() => {
          setOpen(true);
          setSent(null);
          setCode('');
          setError(null);
        }}
      >
        <KeyRound /> {t('Confirm with OTP')}
      </Button>
      {!phone ? <p className="text-xs text-muted">{t('OTP needs the customer’s mobile number.')}</p> : null}
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent title={t('Confirm with a one-time code')} description={t('We text a 6-digit code to the customer. They read it back to you.')}>
          {!sent ? (
            <div className="flex flex-col gap-3">
              <p className="text-sm">{t('Send a code to {phone}?', { phone: phone ?? '' })}</p>
              {error ? <p role="alert" className="text-sm text-danger">{error}</p> : null}
              <Button onClick={() => send.mutate()} loading={send.isPending}>{t('Send code')}</Button>
            </div>
          ) : (
            <form
              className="flex flex-col gap-3"
              onSubmit={(ev) => {
                ev.preventDefault();
                if (!/^\d{6}$/.test(code)) return setError(t('Enter the 6-digit code'));
                verify.mutate();
              }}
            >
              <p className="text-sm text-muted">{t('Code sent to {to}. It expires in 10 minutes.', { to: sent.sentTo })}</p>
              <Field id="otp-code" label={t('Code from the customer')} error={error ?? undefined}>
                <Input
                  id="otp-code"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  maxLength={6}
                  className="num text-center text-2xl tracking-[0.4em]"
                  value={code}
                  onChange={(ev) => setCode(ev.target.value.replace(/\D/g, ''))}
                  autoFocus
                />
              </Field>
              <Button type="submit" loading={verify.isPending}>{t('Verify')}</Button>
              <Button type="button" variant="ghost" onClick={() => send.mutate()} loading={send.isPending}>{t('Send a new code')}</Button>
            </form>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}

function StaffAckAction({ entry }: { entry: UdhaarDto }) {
  const { path } = useOrg();
  const invalidate = useInvalidateEntry(entry);
  const [open, setOpen] = React.useState(false);
  const [note, setNote] = React.useState('');
  const [error, setError] = React.useState<string | null>(null);
  const m = useMutation({
    mutationFn: () => api<UdhaarDto>(path(`udhaar/${entry.id}/ack/staff`), { method: 'POST', body: { note } }),
    onSuccess: () => {
      toast.success(t('Acknowledgement recorded'));
      invalidate();
      setOpen(false);
    },
    onError: (e) => setError(errorMessage(e)),
  });
  return (
    <>
      <Button variant="ghost" onClick={() => setOpen(true)}>
        <UserCheck /> {t('Customer confirmed in person')}
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent title={t('Record in-person confirmation')} description={t('This is labelled as staff-recorded, which is weaker than a link or OTP confirmation.')}>
          <form
            className="flex flex-col gap-3"
            onSubmit={(ev) => {
              ev.preventDefault();
              if (note.trim().length < 3) return setError(t('Describe how the customer confirmed'));
              m.mutate();
            }}
          >
            <Field id="staff-note" label={t('How did the customer confirm?')} error={error ?? undefined}>
              <Textarea id="staff-note" placeholder={t('e.g. Checked the bill with me at the counter')} value={note} onChange={(ev) => setNote(ev.target.value)} />
            </Field>
            <Button type="submit" loading={m.isPending}>{t('Save')}</Button>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}

function CorrectAction({ entry }: { entry: UdhaarDto }) {
  const { path } = useOrg();
  const invalidate = useInvalidateEntry(entry);
  const [open, setOpen] = React.useState(false);
  const [confirm, setConfirm] = React.useState(false);
  const [reason, setReason] = React.useState('');
  const [replace, setReplace] = React.useState(true);
  const [amount, setAmount] = React.useState('');
  const [desc, setDesc] = React.useState(entry.description);
  const [error, setError] = React.useState<string | null>(null);
  const m = useMutation({
    mutationFn: (body: object) =>
      api<{ original: UdhaarDto; reversal: UdhaarDto; replacement: UdhaarDto | null }>(path(`udhaar/${entry.id}/correct`), { method: 'POST', body }),
    onSuccess: (r) => {
      toast.success(r.replacement ? t('Corrected. New entry {ref}', { ref: r.replacement.reference }) : t('Entry reversed'));
      invalidate();
      setConfirm(false);
      setOpen(false);
    },
    onError: (e) => {
      setConfirm(false);
      setError(errorMessage(e));
    },
  });
  const replacementPaise = replace ? rupeesToPaise(amount) : null;
  const body = () => ({
    reason: reason.trim(),
    replacement: replace && replacementPaise ? { amountPaise: replacementPaise, description: desc.trim() || entry.description } : undefined,
  });
  return (
    <>
      <Button variant="secondary" onClick={() => setOpen(true)}>
        <PenLine /> {t('Correct this entry')}
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent title={t('Correct {entry}', { entry: entry.reference })} description={t('The original stays on record. A reversal cancels it, and you can add the right entry in its place.')}>
          <form
            className="flex flex-col gap-4"
            onSubmit={(ev) => {
              ev.preventDefault();
              setError(null);
              if (reason.trim().length < 3) return setError(t('Explain what was wrong'));
              if (replace && !replacementPaise) return setError(t('Enter the correct amount, or untick “Replace with the correct amount”'));
              setConfirm(true);
            }}
          >
            <Field id="corr-reason" label={t('What was wrong?')}>
              <Textarea id="corr-reason" value={reason} onChange={(ev) => setReason(ev.target.value)} placeholder={t('e.g. Typed ₹9,000 instead of ₹900')} />
            </Field>
            <label className="flex min-h-11 items-center gap-3 text-sm">
              <input type="checkbox" className="size-5 accent-navy-900" checked={replace} onChange={(ev) => setReplace(ev.target.checked)} />
              {t('Replace with the correct amount')}
            </label>
            {replace ? (
              <div className="grid gap-3 sm:grid-cols-[10rem_1fr]">
                <Field id="corr-amount" label={t('Correct amount')}>
                  <Input id="corr-amount" inputMode="decimal" placeholder="₹" className="num" value={amount} onChange={(ev) => setAmount(ev.target.value)} />
                </Field>
                <Field id="corr-desc" label={t('Description')}>
                  <Input id="corr-desc" value={desc} onChange={(ev) => setDesc(ev.target.value)} />
                </Field>
              </div>
            ) : null}
            {entry.allocatedPaise > 0 ? (
              <p className="rounded-lg bg-info-soft px-3 py-2 text-sm text-info">
                {t('{amount} already paid against this entry will be moved to the customer’s other open entries (or kept as an advance).', { amount: inr(entry.allocatedPaise) })}
              </p>
            ) : null}
            {error ? <p role="alert" className="text-sm text-danger">{error}</p> : null}
            <Button type="submit">{t('Review correction')}</Button>
          </form>
        </DialogContent>
      </Dialog>
      <ConfirmDialog
        open={confirm}
        onOpenChange={setConfirm}
        title={t('Confirm correction')}
        description={replace && replacementPaise ? t('{ref} ({amount}) will be reversed and replaced with {newAmount}. This is recorded in the audit log.', { ref: entry.reference, amount: inr(entry.amountPaise), newAmount: inr(replacementPaise) }) : t('{ref} ({amount}) will be reversed. This is recorded in the audit log.', { ref: entry.reference, amount: inr(entry.amountPaise) })}
        confirmLabel={t('Correct entry')}
        danger
        loading={m.isPending}
        onConfirm={() => m.mutate(body())}
      />
    </>
  );
}

function DisputeAction({ entry }: { entry: UdhaarDto }) {
  const { path } = useOrg();
  const invalidate = useInvalidateEntry(entry);
  const [open, setOpen] = React.useState(false);
  const [reason, setReason] = React.useState<string>('incorrect_amount');
  const [message, setMessage] = React.useState('');
  const [error, setError] = React.useState<string | null>(null);
  const m = useMutation({
    mutationFn: () => api<DisputeDto>(path('disputes'), { method: 'POST', body: { creditTransactionId: entry.id, reason, message } }),
    onSuccess: () => {
      toast.success(t('Dispute recorded'));
      invalidate();
      setOpen(false);
    },
    onError: (e) => setError(errorMessage(e)),
  });
  return (
    <>
      <Button variant="ghost" onClick={() => setOpen(true)}>
        <MessageCircleWarning /> {t('Customer disputes this')}
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent title={t('Record a customer dispute')} description={t('Use this when the customer raises a problem in person or by phone.')}>
          <form
            className="flex flex-col gap-3"
            onSubmit={(ev) => {
              ev.preventDefault();
              if (message.trim().length < 3) return setError(t('Describe what the customer said'));
              m.mutate();
            }}
          >
            <Field id="disp-reason" label={t('Reason')}>
              <Select id="disp-reason" value={reason} onChange={(ev) => setReason(ev.target.value)}>
                {DISPUTE_REASONS.map((r) => (
                  <option key={r} value={r}>{DISPUTE_REASON_LABELS[r]}</option>
                ))}
              </Select>
            </Field>
            <Field id="disp-msg" label={t('What did the customer say?')} error={error ?? undefined}>
              <Textarea id="disp-msg" value={message} onChange={(ev) => setMessage(ev.target.value)} />
            </Field>
            <Badge tone="info">{t('The entry will show as disputed until resolved.')}</Badge>
            <Button type="submit" loading={m.isPending}>{t('Record dispute')}</Button>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
