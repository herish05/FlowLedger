'use client';

import * as React from 'react';
import Link from 'next/link';
import { Suspense } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { MessageCircleWarning } from 'lucide-react';
import { toast } from 'sonner';
import type { DisputeDto, Paginated } from '@flowledger/contracts';
import { api, errorMessage } from '@/lib/api';
import { useOrg } from '@/lib/session';
import { cn, dateTime, DISPUTE_REASON_LABELS, disputeSubject, inr, rupeesToPaise } from '@/lib/utils';
import { useListParams } from '@/lib/use-list-params';
import { DisputeBadge } from '@/components/status';
import { Button } from '@/components/ui/button';
import { ConfirmDialog, Dialog, DialogContent } from '@/components/ui/dialog';
import { Field, Input, Textarea } from '@/components/ui/input';
import { Card, EmptyState, ErrorPanel, PageHeader, Pagination, Segmented, SkeletonRows } from '@/components/ui/misc';
import { t, tx } from '@/lib/i18n/translate';

type StatusFilter = '' | 'open' | 'under_review' | 'resolved_upheld' | 'resolved_corrected';

function DisputesList() {
  const { path } = useOrg();
  const [p, setP] = useListParams({ status: '', customerId: '', open: '' });
  const q = useQuery({
    queryKey: ['disputes', 'list', p.status, p.customerId, p.page],
    queryFn: () => api<Paginated<DisputeDto>>(path('disputes'), { query: { status: p.status, customerId: p.customerId, page: p.page, pageSize: 25 } }),
    placeholderData: (prev) => prev,
  });
  return (
    <div>
      <PageHeader title={t('Disputes & queries')} description={t('Customers’ disputes and questions about entries. Nothing is changed until you resolve it.')} />
      <Card>
        <div className="flex flex-col gap-2 border-b border-line p-4 sm:flex-row sm:items-center">
          <Segmented<StatusFilter>
            label={t('Dispute status')}
            value={p.status as StatusFilter}
            onChange={(v) => setP({ status: v })}
            options={[
              { value: '', label: t('All') },
              { value: 'open', label: t('Open') },
              { value: 'under_review', label: t('Under review') },
              { value: 'resolved_corrected', label: t('Corrected') },
              { value: 'resolved_upheld', label: t('Kept') },
            ]}
          />
          {p.customerId ? (
            <Button size="sm" variant="ghost" onClick={() => setP({ customerId: '' })}>{t('Showing one customer · clear')}</Button>
          ) : null}
        </div>
        {q.error ? <ErrorPanel message={errorMessage(q.error)} onRetry={() => q.refetch()} /> : null}
        {q.isLoading ? <SkeletonRows /> : null}
        {q.data && !q.data.items.length ? (
          <EmptyState icon={<MessageCircleWarning className="size-5" />} title={t('Nothing to review')} description={t('When a customer disputes an entry or asks a question from their link, it appears here.')} />
        ) : null}
        {q.data?.items.length ? (
          <>
            <ul className="divide-y divide-line">
              {q.data.items.map((d) => (
                <li key={d.id}>
                  <button onClick={() => setP({ open: d.id, page: p.page })} className="flex w-full items-start justify-between gap-3 px-4 py-3 text-left hover:bg-navy-50/40 sm:px-5">
                    <span className="min-w-0">
                      <span className="block font-medium">{d.customerName} · {DISPUTE_REASON_LABELS[d.reason]}</span>
                      <span className="block truncate text-sm text-muted">{d.messages[0]?.message}</span>
                      <span className="block text-xs text-subtle">{disputeSubject(d)} · {dateTime(d.createdAt)} · {t('raised by {name}', { name: tx(d.raisedBy) })}</span>
                    </span>
                    <DisputeBadge status={d.status} />
                  </button>
                </li>
              ))}
            </ul>
            <Pagination page={q.data.page} pageSize={q.data.pageSize} total={q.data.total} onPage={(page) => setP({ page })} />
          </>
        ) : null}
      </Card>
      <Dialog open={!!p.open} onOpenChange={(o) => !o && setP({ open: '', page: p.page })}>
        {p.open ? <DisputeDetail id={p.open} /> : null}
      </Dialog>
    </div>
  );
}

function DisputeDetail({ id }: { id: string }) {
  const { path, can } = useOrg();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['disputes', id], queryFn: () => api<DisputeDto>(path(`disputes/${id}`)) });
  const [message, setMessage] = React.useState('');
  const [resolution, setResolution] = React.useState<'upheld' | 'corrected' | null>(null);
  const [note, setNote] = React.useState('');
  const [amount, setAmount] = React.useState('');
  const [desc, setDesc] = React.useState('');
  const [confirm, setConfirm] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const invalidate = () => {
    for (const k of [['disputes'], ['udhaar'], ['customer'], ['customers'], ['dashboard']]) qc.invalidateQueries({ queryKey: k });
  };
  const comment = useMutation({
    mutationFn: () => api<DisputeDto>(path(`disputes/${id}/messages`), { method: 'POST', body: { message } }),
    onSuccess: () => { setMessage(''); invalidate(); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const resolve = useMutation({
    mutationFn: (body: object) => api<DisputeDto>(path(`disputes/${id}/resolve`), { method: 'POST', body }),
    onSuccess: () => { toast.success(t('Dispute resolved')); setConfirm(false); setResolution(null); invalidate(); },
    onError: (e) => { setConfirm(false); setError(errorMessage(e)); },
  });
  const d = q.data;
  const isOpen = d && (d.status === 'open' || d.status === 'under_review');
  const replacementPaise = amount.trim() ? rupeesToPaise(amount) : null;

  return (
    <DialogContent wide title={d ? `${tx(DISPUTE_REASON_LABELS[d.reason])} · ${d.creditReference ?? (d.statementNumber ? t('Statement {number}', { number: d.statementNumber }) : t('Query'))}` : t('Dispute')} description={d ? `${d.customerName} · ${d.creditTransactionId && d.amountPaise !== null ? t('entry of {amount}', { amount: inr(d.amountPaise) }) : t('about the whole statement')}` : undefined}>
      {!d ? <SkeletonRows rows={3} /> : (
        <div className="flex flex-col gap-4">
          <div className="flex items-center justify-between">
            <DisputeBadge status={d.status} />
            {d.creditTransactionId ? (
              <Link href={`/udhaar/${d.creditTransactionId}`} className="text-sm font-medium text-navy-700 hover:underline">{t('Open entry')}</Link>
            ) : d.statementId ? (
              <Link href={`/statements?open=${d.statementId}`} className="text-sm font-medium text-navy-700 hover:underline">{t('Open statement')}</Link>
            ) : null}
          </div>
          <ol className="flex flex-col gap-3" aria-label={t('Conversation')}>
            {d.messages.map((m) => (
              <li key={m.id} className={cn('max-w-[85%] rounded-2xl px-4 py-2.5 text-sm', m.authorType === 'customer' ? 'self-start bg-navy-50' : m.authorType === 'system' ? 'self-center bg-canvas text-muted' : 'self-end bg-navy-900 text-white')}>
                <p className="text-xs font-medium opacity-75">{m.authorType === 'customer' ? `${m.authorName ?? t('Customer')} (${t('customer')})` : m.authorType === 'system' ? 'FlowLedger' : m.authorName ?? t('Staff')}</p>
                <p className="mt-0.5 whitespace-pre-wrap">{m.message}</p>
                <p className="mt-1 text-[11px] opacity-60">{dateTime(m.createdAt)}</p>
              </li>
            ))}
          </ol>
          {d.resolutionNote ? <p className="rounded-lg bg-navy-50 px-3 py-2 text-sm">{t('Resolution: {note}', { note: d.resolutionNote })}</p> : null}
          {isOpen && can('disputes.comment') ? (
            <form className="flex flex-col gap-2" onSubmit={(e) => { e.preventDefault(); if (message.trim()) comment.mutate(); }}>
              <label htmlFor="dispute-msg" className="text-sm font-medium">{t('Add a note')}</label>
              <Textarea id="dispute-msg" className="min-h-16" value={message} onChange={(e) => setMessage(e.target.value)} placeholder={t('What did you check? What did the customer say?')} />
              <Button type="submit" variant="secondary" size="sm" className="self-end" loading={comment.isPending} disabled={!message.trim()}>{t('Add note')}</Button>
            </form>
          ) : null}
          {isOpen && can('disputes.resolve') ? (
            <div className="border-t border-line pt-4">
              <p className="text-sm font-semibold">{t('Resolve')}</p>
              <div className="mt-2 grid gap-2 sm:grid-cols-2">
                <button type="button" aria-pressed={resolution === 'upheld'} onClick={() => setResolution('upheld')}
                  className={cn('rounded-xl border p-3 text-left text-sm', resolution === 'upheld' ? 'border-navy-900 bg-navy-50' : 'border-line')}>
                  <span className="font-medium">{d.creditTransactionId ? t('Keep the entry') : t('Answer and close')}</span>
                  <span className="block text-muted">{d.creditTransactionId ? t('The entry was correct. It stays as recorded and still shows as disputed.') : t('The statement is correct. Your note closes the query; nothing in the ledger changes.')}</span>
                </button>
                {can('udhaar.correct') && d.creditTransactionId ? (
                  <button type="button" aria-pressed={resolution === 'corrected'} onClick={() => setResolution('corrected')}
                    className={cn('rounded-xl border p-3 text-left text-sm', resolution === 'corrected' ? 'border-navy-900 bg-navy-50' : 'border-line')}>
                    <span className="font-medium">{t('Correct the entry')}</span>
                    <span className="block text-muted">{t('Reverse it (kept on record) and optionally add the right amount.')}</span>
                  </button>
                ) : null}
              </div>
              {resolution ? (
                <form className="mt-3 flex flex-col gap-3" onSubmit={(e) => {
                  e.preventDefault();
                  setError(null);
                  if (note.trim().length < 3) return setError(t('Explain the resolution'));
                  if (resolution === 'corrected' && amount.trim() && !replacementPaise) return setError(t('Enter a valid correct amount'));
                  setConfirm(true);
                }}>
                  <Field id="res-note" label={t('Resolution note (visible in the audit log)')}>
                    <Textarea id="res-note" value={note} onChange={(e) => setNote(e.target.value)} />
                  </Field>
                  {resolution === 'corrected' ? (
                    <div className="grid gap-3 sm:grid-cols-[10rem_1fr]">
                      <Field id="res-amount" label={t('Correct amount')} optional>
                        <Input id="res-amount" inputMode="decimal" placeholder="₹" className="num" value={amount} onChange={(e) => setAmount(e.target.value)} />
                      </Field>
                      <Field id="res-desc" label={t('Description')}>
                        <Input id="res-desc" value={desc} onChange={(e) => setDesc(e.target.value)} placeholder={t('Grocery (corrected)')} />
                      </Field>
                    </div>
                  ) : null}
                  {error ? <p role="alert" className="text-sm text-danger">{error}</p> : null}
                  <Button type="submit">{t('Review')}</Button>
                </form>
              ) : null}
            </div>
          ) : null}
          <ConfirmDialog
            open={confirm}
            onOpenChange={setConfirm}
            title={resolution === 'corrected' ? t('Correct this entry?') : d.creditTransactionId ? t('Keep the entry as recorded?') : t('Close this query?')}
            description={resolution === 'corrected'
              ? replacementPaise ? t('{entry} will be reversed and replaced with {amount}.', { entry: disputeSubject(d), amount: inr(replacementPaise) }) : t('{entry} will be reversed.', { entry: disputeSubject(d) })
              : d.creditTransactionId
                ? t('{entry} stays as recorded. The dispute is closed.', { entry: disputeSubject(d) })
                : t('{entry} stays as generated. The query is closed.', { entry: disputeSubject(d) })}
            confirmLabel={resolution === 'corrected' ? t('Correct entry') : d.creditTransactionId ? t('Keep entry') : t('Close query')}
            danger={resolution === 'corrected'}
            loading={resolve.isPending}
            onConfirm={() => resolve.mutate({
              resolution,
              note: note.trim(),
              replacement: resolution === 'corrected' && replacementPaise ? { amountPaise: replacementPaise, description: desc.trim() || 'Corrected entry' } : undefined,
            })}
          />
        </div>
      )}
      {q.error ? <ErrorPanel message={errorMessage(q.error)} /> : null}
    </DialogContent>
  );
}

export default function DisputesPage() {
  return <Suspense><DisputesList /></Suspense>;
}
