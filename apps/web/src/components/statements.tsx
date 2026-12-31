'use client';

import * as React from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, Check, Copy, Download, FileText, Link2, Link2Off, MessageCircle, Plus, ShieldCheck } from 'lucide-react';
import { toast } from 'sonner';
import type { Paginated, StatementDto, StatementShareResponse, StatementSummaryDto } from '@flowledger/contracts';
import { previousMonth } from '@flowledger/domain';
import { api, ApiError, errorMessage } from '@/lib/api';
import { useOrg } from '@/lib/session';
import { cn, date, dateTime, inr, REMINDER_CHANNEL_LABELS } from '@/lib/utils';
import { CustomerPicker, type PickedCustomer } from './customer-picker';
import { Badge } from './status';
import { Button } from './ui/button';
import { DialogContent } from './ui/dialog';
import { Field, Input, Select } from './ui/input';
import { EmptyState, ErrorPanel, Pagination, SkeletonRows } from './ui/misc';
import { t, tx } from '@/lib/i18n/translate';

/** Statement list, optionally for one customer. Clicking a row calls onOpen. */
export function StatementsList({
  customerId,
  page = 1,
  onPage,
  onOpen,
  emptyAction,
}: {
  customerId?: string;
  page?: number;
  onPage?: (p: number) => void;
  onOpen: (id: string) => void;
  emptyAction?: React.ReactNode;
}) {
  const { path } = useOrg();
  const q = useQuery({
    queryKey: ['statements', 'list', customerId ?? '', page],
    queryFn: () => api<Paginated<StatementSummaryDto>>(path('statements'), { query: { customerId, page, pageSize: 25 } }),
    placeholderData: (prev) => prev,
  });
  if (q.error) return <ErrorPanel message={errorMessage(q.error)} onRetry={() => q.refetch()} />;
  if (!q.data) return <SkeletonRows rows={3} />;
  if (!q.data.items.length) {
    return (
      <EmptyState
        icon={<FileText className="size-5" />}
        title={t('No statements yet')}
        description={t('Generate a statement for any period. Monthly statements are created automatically on the 1st when turned on in Settings.')}
        action={emptyAction}
      />
    );
  }
  return (
    <>
      <ul className="divide-y divide-line">
        {q.data.items.map((s) => (
          <li key={s.id}>
            <button onClick={() => onOpen(s.id)} className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left hover:bg-navy-50/40 sm:px-5">
              <span className="min-w-0">
                <span className="block font-medium">
                  {customerId ? '' : `${s.customerName} · `}
                  {date(s.periodStart)} – {date(s.periodEnd)}
                </span>
                <span className="block text-xs text-subtle">
                  {s.statementNumber} · {s.generationType === 'monthly' ? t('Monthly (automatic)') : t('Generated manually')} · {dateTime(s.generatedAt)}
                </span>
              </span>
              <span className="text-right">
                <span className="num block font-semibold">{inr(s.closingPaise)}</span>
                <span className="block text-xs text-muted">{t('closing')}</span>
              </span>
            </button>
          </li>
        ))}
      </ul>
      {onPage ? <Pagination page={q.data.page} pageSize={q.data.pageSize} total={q.data.total} onPage={onPage} /> : null}
    </>
  );
}

/** Pick a customer (unless fixed) and a period, then generate a statement snapshot. */
export function GenerateStatementForm({ customer: fixed, onCreated }: { customer?: PickedCustomer; onCreated: (s: StatementDto) => void }) {
  const { path, today } = useOrg();
  const qc = useQueryClient();
  const prev = previousMonth(today);
  const [customer, setCustomer] = React.useState<PickedCustomer | null>(fixed ?? null);
  const [start, setStart] = React.useState<string>(prev.start);
  const [end, setEnd] = React.useState<string>(prev.end);
  const [error, setError] = React.useState<string | null>(null);
  const presets = [
    { label: t('Last month'), start: prev.start, end: prev.end },
    { label: t('This month so far'), start: `${today.slice(0, 7)}-01`, end: today },
  ];
  const create = useMutation({
    mutationFn: () => api<StatementDto>(path(`customers/${customer!.id}/statements`), { method: 'POST', body: { periodStart: start, periodEnd: end } }),
    onSuccess: (s) => {
      qc.invalidateQueries({ queryKey: ['statements'] });
      toast.success(t('Statement {n} generated', { n: s.statementNumber }));
      onCreated(s);
    },
    onError: (e) => {
      const fe = e instanceof ApiError ? Object.values(e.fieldErrors)[0] : undefined;
      setError(fe ?? errorMessage(e));
    },
  });
  return (
    <form
      className="flex flex-col gap-4"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        setError(null);
        if (!customer) return setError(t('Choose a customer'));
        if (!start || !end) return setError(t('Choose the period'));
        if (start > end) return setError(t('The start date must be on or before the end date'));
        if (end > today) return setError(t('The period cannot end in the future'));
        create.mutate();
      }}
    >
      {!fixed ? (
        <Field id="stm-customer" label={t('Customer')}>
          <CustomerPicker id="stm-customer" value={customer} onChange={setCustomer} autoFocus />
        </Field>
      ) : null}
      <div className="flex flex-wrap gap-2" role="group" aria-label={t('Quick periods')}>
        {presets.map((p) => {
          const active = p.start === start && p.end === end;
          return (
            <button
              key={p.label}
              type="button"
              aria-pressed={active}
              onClick={() => {
                setStart(p.start);
                setEnd(p.end);
              }}
              className={cn('h-10 rounded-full border px-4 text-sm font-medium', active ? 'border-navy-900 bg-navy-900 text-white' : 'border-line bg-surface hover:bg-navy-50')}
            >
              {p.label}
            </button>
          );
        })}
      </div>
      <div className="grid grid-cols-2 gap-3">
        <Field id="stm-start" label={t('From')}>
          <Input id="stm-start" type="date" max={today} value={start} onChange={(e) => setStart(e.target.value)} />
        </Field>
        <Field id="stm-end" label="To">
          <Input id="stm-end" type="date" max={today} value={end} onChange={(e) => setEnd(e.target.value)} />
        </Field>
      </div>
      <p className="text-xs text-muted">{t('The statement is saved exactly as generated, so it can be reproduced later. It is not an acknowledgement by the customer.')}</p>
      {error ? <p role="alert" className="rounded-lg bg-danger-soft px-3 py-2 text-sm text-danger">{error}</p> : null}
      <Button type="submit" loading={create.isPending}>
        <Plus /> {t('Generate statement')}
      </Button>
    </form>
  );
}

/** Full statement with PDF download, sharing and link revocation. Render inside a <Dialog>. */
export function StatementDetail({ id }: { id: string }) {
  const { path, orgId, can } = useOrg();
  const q = useQuery({ queryKey: ['statements', id], queryFn: () => api<StatementDto>(path(`statements/${id}`)) });
  const s = q.data;
  return (
    <DialogContent wide title={s ? `${t('Statement')} ${s.statementNumber}` : t('Statement')} description={s ? `${s.customerName} · ${date(s.periodStart)} – ${date(s.periodEnd)}` : undefined}>
      {q.error ? <ErrorPanel message={errorMessage(q.error)} /> : null}
      {!s ? (
        q.error ? null : <SkeletonRows rows={4} />
      ) : (
        <div className="flex flex-col gap-5">
          {s.matchesCurrentLedger ? (
            <p className="flex items-start gap-2 rounded-lg bg-positive-soft px-3 py-2 text-sm text-positive">
              <ShieldCheck className="mt-0.5 size-4 shrink-0" aria-hidden /> {t('Matches your current ledger for this period.')}
            </p>
          ) : (
            <p role="status" className="flex items-start gap-2 rounded-lg bg-pending-soft px-3 py-2 text-sm text-pending">
              <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
              {t('Entries were added or changed in this period after the statement was generated (back-dated). This saved copy is unchanged; generate a new statement to include them.')}
            </p>
          )}
          <StatementSummary s={s} />
          <StatementRows rows={s.rows} />
          <p className="text-xs text-muted">
            {t('Generated {when}', { when: dateTime(s.generatedAt) })}
            {s.generatedByName ? ` · ${s.generatedByName}` : ` · ${t('automatic')}`} · {t('fingerprint')} {s.contentHash.slice(0, 16)}
          </p>
          <div className="flex flex-col gap-3 border-t border-line pt-4">
            <Button asChild variant="secondary">
              <a href={`/api/v1/orgs/${orgId}/statements/${s.id}/pdf`} download={`${s.statementNumber}.pdf`}>
                <Download /> {t('Download PDF')}
              </a>
            </Button>
            {can('customers.write') ? <ShareStatement statement={s} /> : null}
          </div>
        </div>
      )}
    </DialogContent>
  );
}

export function StatementSummary({
  s,
}: {
  s: { openingPaise: number; udhaarPaise: number; paymentsPaise: number; adjustmentsPaise: number; closingPaise: number };
}) {
  const rows: [string, number, string?][] = [
    [t('Opening balance'), s.openingPaise],
    [t('Purchases on credit (udhaar)'), s.udhaarPaise, '+'],
    [t('Payments received'), s.paymentsPaise, '−'],
    [t('Returns and adjustments'), s.adjustmentsPaise, '−'],
  ];
  return (
    <dl className="rounded-xl border border-line text-sm">
      {rows.map(([label, v, sign]) => (
        <div key={label} className="flex justify-between gap-3 border-b border-line px-4 py-2.5">
          <dt className="text-muted">{label}</dt>
          <dd className="num">{sign && v ? `${sign} ` : ''}{inr(v)}</dd>
        </div>
      ))}
      <div className="flex justify-between gap-3 px-4 py-3 font-semibold">
        <dt>{t('Closing balance')}</dt>
        <dd className="num text-lg">{inr(s.closingPaise)}</dd>
      </div>
    </dl>
  );
}

export function StatementRows({
  rows,
  renderAction,
}: {
  rows: StatementDto['rows'];
  renderAction?: (r: StatementDto['rows'][number]) => React.ReactNode;
}) {
  if (!rows.length) return <p className="rounded-xl border border-line px-4 py-6 text-center text-sm text-muted">{t('No transactions in this period.')}</p>;
  return (
    <div className="overflow-hidden rounded-xl border border-line">
      <table className="hidden w-full text-sm sm:table">
        <caption className="sr-only">{t('Transactions in this period, oldest first')}</caption>
        <thead>
          <tr className="border-b border-line bg-canvas text-left text-xs font-medium tracking-wide text-muted uppercase">
            <th className="px-3 py-2 font-medium">{t('Date')}</th>
            <th className="px-3 py-2 font-medium">{t('Description')}</th>
            <th className="px-3 py-2 text-right font-medium">{t('Debit')}</th>
            <th className="px-3 py-2 text-right font-medium">{t('Credit')}</th>
            <th className="px-3 py-2 text-right font-medium">{t('Balance')}</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-line">
          {rows.map((r) => (
            <tr key={r.id}>
              <td className="px-3 py-2.5 whitespace-nowrap text-muted">{date(r.date)}</td>
              <td className="px-3 py-2.5">
                <span className="font-medium">{r.description}</span>
                <span className="block text-xs text-subtle">{r.reference}</span>
                {renderAction ? renderAction(r) : null}
              </td>
              <td className="num px-3 py-2.5 text-right">{r.debitPaise ? inr(r.debitPaise) : ''}</td>
              <td className="num px-3 py-2.5 text-right text-positive">{r.creditPaise ? inr(r.creditPaise) : ''}</td>
              <td className="num px-3 py-2.5 text-right font-medium">{inr(r.balancePaise)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <ul className="divide-y divide-line sm:hidden">
        {rows.map((r) => (
          <li key={r.id} className="px-4 py-3">
            <div className="flex justify-between gap-3">
              <div className="min-w-0">
                <p className="font-medium">{r.description}</p>
                <p className="text-xs text-subtle">{date(r.date)} · {r.reference}</p>
              </div>
              <div className="text-right">
                <p className={cn('num font-semibold', r.creditPaise ? 'text-positive' : '')}>
                  {r.debitPaise ? `+${inr(r.debitPaise)}` : `−${inr(r.creditPaise)}`}
                </p>
                <p className="num text-xs text-muted">{t('Balance {amount}', { amount: inr(r.balancePaise) })}</p>
              </div>
            </div>
            {renderAction ? renderAction(r) : null}
          </li>
        ))}
      </ul>
    </div>
  );
}

function ShareStatement({ statement }: { statement: StatementDto }) {
  const { path, settings } = useOrg();
  const canSend = (c: 'sms' | 'whatsapp' | 'email') => settings?.messageChannels.includes(c) ?? false;
  const [channel, setChannel] = React.useState<'link' | 'sms' | 'whatsapp' | 'email'>('link');
  const [days, setDays] = React.useState('30');
  const [result, setResult] = React.useState<StatementShareResponse | null>(null);
  const [copied, setCopied] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const share = useMutation({
    mutationFn: () => api<StatementShareResponse>(path(`statements/${statement.id}/share`), { method: 'POST', body: { channel, expiresInDays: Number(days) } }),
    onSuccess: (r) => {
      setResult(r);
      if (r.sent?.status === 'sent') toast.success(t('Sent by {channel}', { channel: tx(REMINDER_CHANNEL_LABELS[channel]) }));
      else if (r.sent?.status === 'failed') toast.error(t('Link created, but sending failed: {error}', { error: r.sent.error ?? '—' }));
    },
    onError: (e) => setError(errorMessage(e)),
  });
  const revoke = useMutation({
    mutationFn: () => api<{ revoked: number }>(path(`statements/${statement.id}/revoke-links`), { method: 'POST' }),
    onSuccess: (r) => {
      setResult(null);
      toast.success(r.revoked ? t('Links disabled: {n}', { n: r.revoked }) : t('No active links to disable'));
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const shareText = result
    ? `Your account statement ${statement.statementNumber} (${date(statement.periodStart)} – ${date(statement.periodEnd)}) from ${statement.business.name}: ${result.url}`
    : '';
  return (
    <div className="rounded-xl border border-line p-3">
      <p className="text-sm font-medium">{t('Share with the customer')}</p>
      <p className="mt-0.5 text-xs text-muted">{t('The customer gets a private link to view and download the statement, and can raise a query about any entry.')}</p>
      <form
        className="mt-3 grid gap-3 sm:grid-cols-[1fr_8rem_auto] sm:items-end"
        onSubmit={(e) => {
          e.preventDefault();
          setError(null);
          share.mutate();
        }}
      >
        <Field id="stm-channel" label={t('How')}>
          <Select id="stm-channel" value={channel} onChange={(e) => setChannel(e.target.value as typeof channel)}>
            <option value="link">{t('Just create a link')}</option>
            {canSend('whatsapp') ? <option value="whatsapp">{t('Send by WhatsApp')}</option> : null}
            {canSend('sms') ? <option value="sms">{t('Send by SMS')}</option> : null}
            {canSend('email') ? <option value="email">{t('Send by email')}</option> : null}
          </Select>
        </Field>
        <Field id="stm-days" label={t('Valid for')}>
          <Select id="stm-days" value={days} onChange={(e) => setDays(e.target.value)}>
            {[7, 15, 30, 60, 90].map((d) => (
              <option key={d} value={d}>{t('{n} days', { n: d })}</option>
            ))}
          </Select>
        </Field>
        <Button type="submit" loading={share.isPending}>
          <Link2 /> {channel === 'link' ? t('Create link') : t('Send')}
        </Button>
      </form>
      {error ? <p role="alert" className="mt-2 text-sm text-danger">{error}</p> : null}
      {result ? (
        <div className="mt-3 rounded-lg bg-canvas p-3">
          <p className="text-xs text-muted">{t('Valid until {when}', { when: dateTime(result.expiresAt) })}</p>
          {result.sent ? (
            <p className="mt-1 text-sm">
              {result.sent.status === 'sent' ? (
                <Badge tone="positive">{t('Sent by {channel}', { channel: tx(REMINDER_CHANNEL_LABELS[result.sent.channel]) })}</Badge>
              ) : (
                <Badge tone="danger">{t('Sending failed')}{result.sent.error ? `: ${result.sent.error}` : ''}</Badge>
              )}
            </p>
          ) : null}
          <p className="mt-1 truncate text-xs text-subtle" title={result.url}>{result.url}</p>
          <div className="mt-2 grid gap-2 sm:grid-cols-2">
            <Button asChild variant="positive" size="sm">
              <a href={`https://wa.me/?text=${encodeURIComponent(shareText)}`} target="_blank" rel="noopener noreferrer">
                <MessageCircle /> WhatsApp
              </a>
            </Button>
            <Button
              size="sm"
              variant="secondary"
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(result.url);
                  setCopied(true);
                  setTimeout(() => setCopied(false), 2000);
                } catch {
                  toast.error(t('Could not copy. Long-press the link to copy it.'));
                }
              }}
            >
              {copied ? <Check /> : <Copy />} {t('Copy link')}
            </Button>
          </div>
        </div>
      ) : null}
      <Button size="sm" variant="ghost" className="mt-2" loading={revoke.isPending} onClick={() => revoke.mutate()}>
        <Link2Off /> {t('Disable all links for this statement')}
      </Button>
    </div>
  );
}
