'use client';

import * as React from 'react';
import Link from 'next/link';
import { Suspense } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { BellOff, BellRing, CalendarClock, MessageCircle, RotateCcw, XCircle } from 'lucide-react';
import { toast } from 'sonner';
import type { NotificationLogDto, Paginated, ReminderToSendDto, UpcomingReminderDto } from '@flowledger/contracts';
import { api, errorMessage } from '@/lib/api';
import { useOrg } from '@/lib/session';
import { date, dateTime, inr, offsetLabel, REMINDER_CHANNEL_LABELS, whatsAppLink } from '@/lib/utils';
import { useListParams } from '@/lib/use-list-params';
import { Badge } from '@/components/status';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/dialog';
import { Card, CardHeader, EmptyState, ErrorPanel, NoAccess, PageHeader, Pagination, Segmented, SkeletonRows } from '@/components/ui/misc';
import { l, t, tx } from '@/lib/i18n/translate';

type StatusFilter = '' | 'queued' | 'sent' | 'delivered' | 'failed' | 'cancelled';

const STATUS_TONE: Record<NotificationLogDto['status'], 'positive' | 'pending' | 'danger' | 'neutral' | 'info'> = {
  queued: 'info',
  sent: 'positive',
  delivered: 'positive',
  failed: 'danger',
  cancelled: 'neutral',
  skipped: 'neutral',
};
const STATUS_LABEL: Record<NotificationLogDto['status'], string> = {
  queued: l('Queued'),
  sent: l('Sent'),
  delivered: l('Delivered'),
  failed: l('Failed'),
  cancelled: l('Cancelled'),
  skipped: l('Skipped'),
};

/** Rule keys: "before_due_3", "on_due", "overdue_7" (see rulesFromOffsets). */
function ruleLabel(ruleKey: string | null): string | null {
  if (!ruleKey) return null;
  if (ruleKey === 'on_due') return offsetLabel(0);
  const before = /^before_due_(\d+)$/.exec(ruleKey);
  if (before) return offsetLabel(-Number(before[1]));
  const after = /^overdue_(\d+)$/.exec(ruleKey);
  if (after) return offsetLabel(Number(after[1]));
  return ruleKey.replace(/_/g, ' ');
}

/**
 * Reminders the shopkeeper sends from their own WhatsApp: free, from a number the customer knows, and with
 * nothing to set up. Shown for customers whose channel is not connected for automatic sending.
 */
function SendToday() {
  const { path, can } = useOrg();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['reminders', 'to-send'], queryFn: () => api<{ items: ReminderToSendDto[] }>(path('reminders/to-send')) });
  const opened = useMutation({
    mutationFn: (customerId: string) => api(path(`reminders/to-send/${customerId}/opened`), { method: 'POST' }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['reminders'] }),
    onError: (e) => toast.error(errorMessage(e)),
  });
  if (!q.data?.items.length) return null;
  return (
    <Card className="mb-6">
      <CardHeader title={t('Send today')} description={t('Tap to open the message in your WhatsApp. You check it and press send yourself.')} />
      <ul className="divide-y divide-line border-t border-line">
        {q.data.items.map((r) => (
          <li key={r.customerId} className="flex items-center justify-between gap-3 px-4 py-3 sm:px-5">
            <div className="min-w-0">
              <Link href={`/customers/${r.customerId}`} className="block truncate font-medium hover:underline">{r.customerName}</Link>
              <p className="num text-sm text-muted">{inr(r.dueAmountPaise)}</p>
            </div>
            {can('acknowledgements.send') ? (
              <Button asChild variant="positive" size="sm">
                <a href={whatsAppLink(r.phone, r.message)} target="_blank" rel="noopener noreferrer" onClick={() => opened.mutate(r.customerId)}>
                  <MessageCircle /> {t('WhatsApp')}
                </a>
              </Button>
            ) : null}
          </li>
        ))}
      </ul>
    </Card>
  );
}

function RemindersView() {
  const { path, can, settings, orgId } = useOrg();
  const qc = useQueryClient();
  const [p, setP] = useListParams({ status: '' });
  const [confirmPause, setConfirmPause] = React.useState(false);

  const list = useQuery({
    queryKey: ['reminders', 'list', p.status, p.page],
    queryFn: () => api<Paginated<NotificationLogDto>>(path('reminders'), { query: { status: p.status, page: p.page, pageSize: 25 } }),
    placeholderData: (prev) => prev,
  });
  const upcoming = useQuery({
    queryKey: ['reminders', 'upcoming'],
    queryFn: () => api<{ remindersEnabled: boolean; items: UpcomingReminderDto[] }>(path('reminders/upcoming'), { query: { days: 14 } }),
  });
  const invalidate = () => {
    qc.invalidateQueries({ queryKey: ['reminders'] });
    qc.invalidateQueries({ queryKey: ['org', orgId] });
  };
  const pause = useMutation({
    mutationFn: (paused: boolean) =>
      api<{ remindersEnabled: boolean; cancelled: number }>(path(paused ? 'reminders/pause' : 'reminders/resume'), { method: 'POST' }),
    onSuccess: (r) => {
      setConfirmPause(false);
      toast.success(r.remindersEnabled ? t('Reminders resumed') : (r.cancelled ? t('Reminders paused · {n} pending cancelled', { n: r.cancelled }) : t('Reminders paused')));
      invalidate();
    },
    onError: (e) => {
      setConfirmPause(false);
      toast.error(errorMessage(e));
    },
  });
  const act = useMutation({
    mutationFn: ({ id, action }: { id: string; action: 'cancel' | 'retry' }) => api<NotificationLogDto>(path(`reminders/${id}/${action}`), { method: 'POST' }),
    onSuccess: (_r, v) => {
      toast.success(v.action === 'cancel' ? t('Reminder cancelled') : t('Reminder queued to try again'));
      invalidate();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  if (!can('customers.read')) return <NoAccess />;
  const enabled = upcoming.data?.remindersEnabled ?? settings?.remindersEnabled ?? true;
  const manage = can('reminders.manage');

  return (
    <div>
      <PageHeader
        title={t('Reminders')}
        description={t('Polite payment reminders to customers who agreed to receive them. They stop automatically once the balance is paid.')}
        actions={
          manage ? (
            enabled ? (
              <Button variant="secondary" onClick={() => setConfirmPause(true)}>
                <BellOff /> {t('Pause all reminders')}
              </Button>
            ) : (
              <Button loading={pause.isPending} onClick={() => pause.mutate(false)}>
                <BellRing /> {t('Resume reminders')}
              </Button>
            )
          ) : null
        }
      />

      {!enabled ? (
        <p role="status" className="mb-4 flex items-start gap-2 rounded-xl border border-pending/25 bg-pending-soft px-4 py-3 text-sm text-pending">
          <BellOff className="mt-0.5 size-4 shrink-0" aria-hidden /> {t('Reminders are paused for your business. Nothing will be sent until you resume them.')}
        </p>
      ) : null}

      {enabled ? <SendToday /> : null}

      <div className="grid grid-cols-[minmax(0,1fr)] gap-6 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <Card>
          <div className="overflow-x-auto border-b border-line p-4">
            <Segmented<StatusFilter>
              label={t('Reminder status')}
              value={p.status as StatusFilter}
              onChange={(v) => setP({ status: v })}
              options={[
                { value: '', label: t('All') },
                { value: 'queued', label: t('Queued') },
                { value: 'sent', label: t('Sent') },
                { value: 'delivered', label: t('Delivered') },
                { value: 'failed', label: t('Failed') },
                { value: 'cancelled', label: t('Cancelled') },
              ]}
            />
          </div>
          {list.error ? <ErrorPanel message={errorMessage(list.error)} onRetry={() => list.refetch()} /> : null}
          {list.isLoading ? <SkeletonRows /> : null}
          {list.data && !list.data.items.length ? (
            <EmptyState
              icon={<BellRing className="size-5" />}
              title={p.status ? t('No reminders with this status') : t('No reminders yet')}
              description={t('Reminders appear here when a customer with a due date and consent reaches one of your reminder days.')}
            />
          ) : null}
          {list.data?.items.length ? (
            <>
              <ul className="divide-y divide-line">
                {list.data.items.map((n) => (
                  <li key={n.id} className="px-4 py-3 text-sm sm:px-5">
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <p className="font-medium">
                          {n.customerId ? (
                            <Link href={`/customers/${n.customerId}`} className="hover:underline">{n.customerName ?? t('Customer')}</Link>
                          ) : (
                            n.customerName ?? t('Customer')
                          )}
                        </p>
                        <p className="text-xs text-subtle">
                          {tx(REMINDER_CHANNEL_LABELS[n.channel] ?? n.channel)}
                          {n.recipientMasked ? ` · ${n.recipientMasked}` : ''}
                          {ruleLabel(n.ruleKey) ? ` · ${ruleLabel(n.ruleKey)}` : ''}
                        </p>
                      </div>
                      {n.sentByShop ? <Badge tone="info">{t('Sent by you')}</Badge> : <Badge tone={STATUS_TONE[n.status]}>{tx(STATUS_LABEL[n.status])}</Badge>}
                    </div>
                    <p className="mt-1.5 break-words text-ink/90">{n.body}</p>
                    <p className="mt-1 text-xs text-muted">
                      {n.sentByShop
                        ? t('Opened in your WhatsApp {date}', { date: dateTime(n.sentAt!) })
                        : n.deliveredAt
                          ? t('Delivered {date}', { date: dateTime(n.deliveredAt) })
                          : n.sentAt
                            ? t('Sent {date}', { date: dateTime(n.sentAt) })
                            : t('Created {date}', { date: dateTime(n.createdAt) })}
                      {n.attempts > 1 ? ` · ${t('{n} attempts', { n: n.attempts })}` : ''}
                      {n.error ? ` · ${tx(n.error)}` : ''}
                    </p>
                    {manage && (n.status === 'queued' || n.status === 'failed') ? (
                      <div className="mt-2 flex gap-2">
                        {n.status === 'failed' && n.attempts < 5 ? (
                          <Button size="sm" variant="secondary" loading={act.isPending && act.variables?.id === n.id && act.variables.action === 'retry'} onClick={() => act.mutate({ id: n.id, action: 'retry' })}>
                            <RotateCcw /> {t('Retry')}
                          </Button>
                        ) : null}
                        <Button size="sm" variant="ghost" loading={act.isPending && act.variables?.id === n.id && act.variables.action === 'cancel'} onClick={() => act.mutate({ id: n.id, action: 'cancel' })}>
                          <XCircle /> {t('Cancel')}
                        </Button>
                      </div>
                    ) : null}
                  </li>
                ))}
              </ul>
              <Pagination page={list.data.page} pageSize={list.data.pageSize} total={list.data.total} onPage={(page) => setP({ page })} />
            </>
          ) : null}
        </Card>

        <Card className="self-start">
          <CardHeader
            title={t('Coming up (next 14 days)')}
            description={t('If nothing is paid before then. Customers without consent, opted out, or paused are left out.')}
          />
          {upcoming.error ? <ErrorPanel message={errorMessage(upcoming.error)} /> : null}
          {!upcoming.data && !upcoming.error ? <SkeletonRows rows={3} /> : null}
          {upcoming.data && !upcoming.data.items.length ? (
            <p className="flex items-center gap-2 px-5 pb-5 text-sm text-muted">
              <CalendarClock className="size-4" aria-hidden /> {t('Nothing scheduled.')}
            </p>
          ) : null}
          {upcoming.data?.items.length ? (
            <ul className="divide-y divide-line border-t border-line">
              {upcoming.data.items.map((u) => (
                <li key={`${u.customerId}-${u.date}-${u.ruleKey}`} className="px-5 py-2.5 text-sm">
                  <div className="flex justify-between gap-3">
                    <Link href={`/customers/${u.customerId}`} className="min-w-0 truncate font-medium hover:underline">{u.customerName}</Link>
                    <span className="num shrink-0">{inr(u.dueAmountPaise)}</span>
                  </div>
                  <p className="text-xs text-muted">
                    {date(u.date)} · {tx(REMINDER_CHANNEL_LABELS[u.channel])}
                    {ruleLabel(u.ruleKey) ? ` · ${ruleLabel(u.ruleKey)}` : ''}
                  </p>
                </li>
              ))}
            </ul>
          ) : null}
          <p className="border-t border-line px-5 py-3 text-xs text-muted">
            {t('Change the reminder days for all customers in Settings, or for one customer on their Reminders tab.')}{' '}
            <Link href="/settings" className="font-medium text-navy-700 hover:underline">{t('Settings')}</Link>
          </p>
        </Card>
      </div>

      <ConfirmDialog
        open={confirmPause}
        onOpenChange={setConfirmPause}
        title={t('Pause all reminders?')}
        description={t('Nothing will be sent to any customer until you resume. Reminders waiting to be sent are cancelled.')}
        confirmLabel={t('Pause reminders')}
        loading={pause.isPending}
        onConfirm={() => pause.mutate(true)}
      />
    </div>
  );
}

export default function RemindersPage() {
  return (
    <Suspense>
      <RemindersView />
    </Suspense>
  );
}
