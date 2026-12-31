'use client';

import * as React from 'react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Archive, ArrowLeft, BadgePercent, CalendarClock, Download, Gauge, Lock, MessageSquareText, MoreHorizontal, Pencil, Phone, Plus, Undo2, Wallet } from 'lucide-react';
import { toast } from 'sonner';
import type {
  CustomerDetail,
  DisputeDto,
  NotificationLogDto,
  Paginated,
  PaymentDto,
  PromiseDto,
  StatementResponse,
} from '@flowledger/contracts';
import { api, errorMessage } from '@/lib/api';
import { DiscountForm, RefundForm, UndoDialog, undoTargetOf, type UndoTarget } from '@/components/corrections';
import { useOrg } from '@/lib/session';
import { cn, date, dateTime, DISPUTE_REASON_LABELS, disputeSubject, inr, METHOD_LABELS } from '@/lib/utils';
import { CreditLimitsForm, CustomerForm } from '@/components/customer-forms';
import { CreditTab, ReminderSettingsForm, UtilizationBadge } from '@/components/customer-credit';
import { GenerateStatementForm, StatementDetail, StatementsList } from '@/components/statements';
import { useQuickActions } from '@/components/quick-actions';
import { CollectionDraft } from '@/components/collection-draft';
import { downloadFile } from '@/lib/download';
import { AckBadge, Badge, DisputeBadge, PromiseBadge, VerificationBadge } from '@/components/status';
import { Button } from '@/components/ui/button';
import { ConfirmDialog, Dialog, DialogContent } from '@/components/ui/dialog';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown';
import { Card, CardHeader, EmptyState, ErrorPanel, Skeleton, SkeletonRows } from '@/components/ui/misc';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { CustomerTrustTab } from '@/components/trust';
import { t, tx } from '@/lib/i18n/translate';

export default function CustomerPage() {
  const { id } = useParams<{ id: string }>();
  const { path, can } = useOrg();
  const router = useRouter();
  const qc = useQueryClient();
  const { openUdhaar, openPayment, openPromise } = useQuickActions();
  const [edit, setEdit] = React.useState(false);
  const [limits, setLimits] = React.useState(false);
  const [archive, setArchive] = React.useState(false);
  const [money, setMoney] = React.useState<'discount' | 'refund' | null>(null);
  const [drafting, setDrafting] = React.useState(false);
  const q = useQuery({ queryKey: ['customer', id], queryFn: () => api<CustomerDetail>(path(`customers/${id}`)) });
  const archiveM = useMutation({
    mutationFn: () => api(path(`customers/${id}/archive`), { method: 'POST' }),
    onSuccess: () => {
      toast.success(t('Customer archived'));
      qc.invalidateQueries({ queryKey: ['customers'] });
      router.push('/customers');
    },
    onError: (e) => {
      setArchive(false);
      toast.error(errorMessage(e));
    },
  });

  if (q.error) return <ErrorPanel message={errorMessage(q.error)} onRetry={() => q.refetch()} />;
  const c = q.data;
  if (!c) return <Skeleton className="h-64" />;

  const canArchive = can('customers.write') && c.balancePaise === 0 && c.totals.unappliedPaise === 0;

  return (
    <div>
      <Link href="/customers" className="mb-3 inline-flex h-10 items-center gap-1.5 text-sm font-medium text-muted hover:text-ink">
        <ArrowLeft className="size-4" /> {t('Customers')}
      </Link>

      <Card className="p-5">
        <div className="flex flex-col gap-5 md:flex-row md:items-start md:justify-between">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-2xl font-semibold tracking-tight">{c.name}</h1>
              <VerificationBadge level={c.verificationLevel} />
            </div>
            <p className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted">
              {c.phone ? (
                <a href={`tel:${c.phone}`} className="inline-flex items-center gap-1 hover:text-ink">
                  <Phone className="size-3.5" aria-hidden /> {c.phone}
                </a>
              ) : (
                <span>{t('No phone number')}</span>
              )}
              {c.customerReference ? <span>{t('Code {code}', { code: c.customerReference })}</span> : null}
              {c.customerType === 'business' ? <span>{t('Business')}</span> : null}
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            {can('udhaar.create') ? (
              <Button onClick={() => openUdhaar(c.id)}>
                <Plus /> {t('Add udhaar')}
              </Button>
            ) : null}
            {can('payments.create') ? (
              <Button variant="positive" onClick={() => openPayment(c.id)}>
                <Wallet /> {t('Record payment')}
              </Button>
            ) : null}
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="secondary" size="icon" aria-label={t('More actions')}>
                  <MoreHorizontal />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent>
                {c.balancePaise > 0 ? (
                  <DropdownMenuItem onSelect={() => setDrafting(true)}>
                    <MessageSquareText /> {t('Draft reminder')}
                  </DropdownMenuItem>
                ) : null}
                {can('promises.write') ? (
                  <DropdownMenuItem onSelect={() => openPromise(c.id)}>
                    <CalendarClock /> {t('Add payment promise')}
                  </DropdownMenuItem>
                ) : null}
                {can('payments.waive') && c.balancePaise > 0 ? (
                  <DropdownMenuItem onSelect={() => setMoney('discount')}>
                    <BadgePercent /> {t('Give discount')}
                  </DropdownMenuItem>
                ) : null}
                {can('payments.correct') && c.balancePaise < 0 ? (
                  <DropdownMenuItem onSelect={() => setMoney('refund')}>
                    <Undo2 /> {t('Return advance')}
                  </DropdownMenuItem>
                ) : null}
                {can('customers.write') ? (
                  <DropdownMenuItem onSelect={() => setEdit(true)}>
                    <Pencil /> {t('Edit details')}
                  </DropdownMenuItem>
                ) : null}
                {can('customers.manage_credit') ? (
                  <DropdownMenuItem onSelect={() => setLimits(true)}>
                    <Gauge /> {t('Credit limits')}
                  </DropdownMenuItem>
                ) : null}
                {can('customers.write') ? (
                  <DropdownMenuItem disabled={!canArchive} onSelect={() => setArchive(true)}>
                    <Archive /> {canArchive ? t('Archive customer') : t('Archive (needs zero balance)')}
                  </DropdownMenuItem>
                ) : null}
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>

        <div className="mt-6 grid grid-cols-2 gap-x-6 gap-y-5 border-t border-line pt-5 md:grid-cols-4">
          <div>
            <p className="text-[13px] font-medium text-muted">{c.balancePaise < 0 ? t('Advance held') : t('Outstanding')}</p>
            <p className={cn('num mt-1 text-3xl font-semibold tracking-tight', c.balancePaise < 0 && 'text-positive')}>
              {inr(Math.abs(c.balancePaise))}
            </p>
          </div>
          <div>
            <p className="text-[13px] font-medium text-muted">{t('Overdue')}</p>
            <p className={cn('num mt-1 text-xl font-semibold', c.overduePaise > 0 ? 'text-danger' : 'text-ink')}>{inr(c.overduePaise)}</p>
            {c.totals.oldestOverdueDays > 0 ? <p className="text-xs text-danger">{t('oldest {n} days late', { n: c.totals.oldestOverdueDays })}</p> : null}
          </div>
          <div>
            <p className="text-[13px] font-medium text-muted">{t('Credit limit')}</p>
            <p className="num mt-1 text-xl font-semibold">{!c.creditEnabled ? t('Credit off') : c.creditLimitPaise === null ? t('No limit') : inr(c.creditLimitPaise)}</p>
            {c.creditEnabled && c.utilization.percent !== null ? <div className="mt-1"><UtilizationBadge u={c.utilization} /></div> : null}
            {c.availableCreditPaise !== null ? (
              <p className={cn('num text-xs', c.availableCreditPaise < 0 ? 'text-danger' : 'text-muted')}>
                {c.availableCreditPaise < 0 ? t('{amount} over limit', { amount: inr(-c.availableCreditPaise) }) : t('{amount} available', { amount: inr(c.availableCreditPaise) })}
              </p>
            ) : null}
          </div>
          <div>
            <p className="text-[13px] font-medium text-muted">{t('Next promise')}</p>
            {c.nextPromise ? (
              <>
                <p className="num mt-1 text-xl font-semibold">{inr(c.nextPromise.promisedAmountPaise)}</p>
                <p className="text-xs text-muted">by {date(c.nextPromise.promisedDate)}</p>
              </>
            ) : (
              <p className="mt-1 text-sm text-muted">{t('None')}</p>
            )}
          </div>
        </div>

        <dl className="mt-5 flex flex-wrap gap-x-6 gap-y-2 text-sm text-muted">
          <div>{t('Total udhaar')} <span className="num font-medium text-ink">{inr(c.totals.totalUdhaarPaise + c.totals.openingBalancePaise)}</span></div>
          <div>{t('Total paid')} <span className="num font-medium text-ink">{inr(c.totals.totalPaymentsPaise)}</span></div>
          <div>{t('Last payment')} <span className="font-medium text-ink">{date(c.lastPaymentDate)}</span></div>
          {c.pendingAcknowledgements ? <div><span className="font-medium text-pending">{c.pendingAcknowledgements}</span> {t('not acknowledged')}</div> : null}
          {c.openDisputes ? <div><span className="font-medium text-danger">{t('Open disputes: {n}', { n: c.openDisputes })}</span></div> : null}
        </dl>
      </Card>

      <Tabs defaultValue="statement" className="mt-6">
        <TabsList>
          <TabsTrigger value="statement">{t('Statement')}</TabsTrigger>
          {can('payments.read') ? <TabsTrigger value="payments">{t('Payments')}</TabsTrigger> : null}
          {can('promises.read') ? <TabsTrigger value="promises">{t('Promises')}</TabsTrigger> : null}
          {can('disputes.read') ? <TabsTrigger value="disputes">{t('Disputes')}</TabsTrigger> : null}
          <TabsTrigger value="credit">{t('Credit')}</TabsTrigger>
          <TabsTrigger value="trust">{t('Trust profile')}</TabsTrigger>
          {can('udhaar.read') ? <TabsTrigger value="statements">{t('Statements')}</TabsTrigger> : null}
          <TabsTrigger value="reminders">{t('Reminders')}</TabsTrigger>
          <TabsTrigger value="insights">{t('Insights')}</TabsTrigger>
        </TabsList>
        <TabsContent value="statement" className="mt-4">
          {can('udhaar.read') ? <Statement customerId={c.id} /> : <p className="text-sm text-muted">{t('Your role cannot view the statement.')}</p>}
        </TabsContent>
        <TabsContent value="payments" className="mt-4"><Payments customerId={c.id} /></TabsContent>
        <TabsContent value="promises" className="mt-4"><Promises customerId={c.id} /></TabsContent>
        <TabsContent value="disputes" className="mt-4"><Disputes customerId={c.id} /></TabsContent>
        <TabsContent value="trust" className="mt-4"><CustomerTrustTab customerId={c.id} /></TabsContent>
        <TabsContent value="credit" className="mt-4"><CreditTab customer={c} onEditLimits={() => setLimits(true)} /></TabsContent>
        <TabsContent value="statements" className="mt-4"><CustomerStatements customer={c} /></TabsContent>
        <TabsContent value="reminders" className="mt-4"><Reminders customer={c} /></TabsContent>
        <TabsContent value="insights" className="mt-4"><Insights c={c} /></TabsContent>
      </Tabs>

      <Dialog open={!!money} onOpenChange={(o) => !o && setMoney(null)}>
        {money === 'discount' ? (
          <DialogContent title={t('Give discount')} description={t('Give up part of the balance. It is not counted as money received.')}>
            <DiscountForm customer={c} onDone={() => setMoney(null)} />
          </DialogContent>
        ) : money === 'refund' ? (
          <DialogContent title={t('Return advance')} description={c.name}>
            <RefundForm customer={c} onDone={() => setMoney(null)} />
          </DialogContent>
        ) : null}
      </Dialog>
      <Dialog open={drafting} onOpenChange={setDrafting}>
        <DialogContent title={t('Reminder for {name}', { name: c.name })} description={t('A polite message using the figures in your ledger.')}>
          {drafting ? <CollectionDraft customerId={c.id} phone={c.phone} defaultLanguage={c.preferredLanguage} /> : null}
        </DialogContent>
      </Dialog>
      <Dialog open={edit} onOpenChange={setEdit}>
        <DialogContent title={t('Edit customer')}>{edit ? <CustomerForm existing={c} onSaved={() => setEdit(false)} /> : null}</DialogContent>
      </Dialog>
      <Dialog open={limits} onOpenChange={setLimits}>
        <DialogContent title={`${t('Credit limits')} · ${c.name}`}>{limits ? <CreditLimitsForm customer={c} onSaved={() => setLimits(false)} /> : null}</DialogContent>
      </Dialog>
      <ConfirmDialog
        open={archive}
        onOpenChange={setArchive}
        title={t('Archive {name}?', { name: c.name })}
        description={t('They will be hidden from your customer list. Their history stays in your records.')}
        confirmLabel={t('Archive')}
        loading={archiveM.isPending}
        onConfirm={() => archiveM.mutate()}
      />
    </div>
  );
}

function Statement({ customerId }: { customerId: string }) {
  const { path } = useOrg();
  const q = useQuery({ queryKey: ['customer', customerId, 'statement'], queryFn: () => api<StatementResponse>(path(`customers/${customerId}/statement`)) });
  if (q.error) return <ErrorPanel message={errorMessage(q.error)} />;
  if (!q.data) return <Card><SkeletonRows /></Card>;
  const rows = [...q.data.rows].reverse();
  if (!rows.length) return <Card><EmptyState title={t('No entries yet')} description={t('Udhaar and payments for this customer will appear here.')} /></Card>;
  const href = (r: StatementResponse['rows'][number]) => (r.source === 'payment' ? null : `/udhaar/${r.id}`);
  return (
    <Card>
      <table className="hidden w-full text-sm md:table">
        <caption className="sr-only">{t('Account statement, newest first')}</caption>
        <thead>
          <tr className="border-b border-line text-left text-xs font-medium tracking-wide text-muted uppercase">
            <th className="px-5 py-2.5 font-medium">{t('Date')}</th>
            <th className="px-3 py-2.5 font-medium">{t('Description')}</th>
            <th className="px-3 py-2.5 text-right font-medium">{t('Udhaar (debit)')}</th>
            <th className="px-3 py-2.5 text-right font-medium">{t('Paid / reversed (credit)')}</th>
            <th className="px-5 py-2.5 text-right font-medium">{t('Balance')}</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-line">
          {rows.map((r) => (
            <tr key={r.id} className={r.reversed ? 'text-muted' : ''}>
              <td className="px-5 py-3 whitespace-nowrap text-muted">{date(r.date)}</td>
              <td className="px-3 py-3">
                <div className="flex flex-wrap items-center gap-2">
                  {href(r) ? (
                    <Link href={href(r)!} className={cn('font-medium hover:underline', r.reversed && 'line-through')}>{r.description}</Link>
                  ) : (
                    <span className="font-medium">{r.description}</span>
                  )}
                  {r.reversed ? <Badge tone="neutral">{t('Reversed')}</Badge> : null}
                  {r.kind === 'udhaar' && !r.reversed && r.ackStatus ? <AckBadge status={r.ackStatus} /> : null}
                </div>
                <span className="text-xs text-subtle">{r.reference}</span>
              </td>
              <td className="num px-3 py-3 text-right">{r.debitPaise ? inr(r.debitPaise) : ''}</td>
              <td className="num px-3 py-3 text-right text-positive">{r.creditPaise ? inr(r.creditPaise) : ''}</td>
              <td className="num px-5 py-3 text-right font-medium text-ink">{inr(r.balancePaise)}</td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr className="border-t-2 border-line text-sm font-semibold">
            <td className="px-5 py-3" colSpan={2}>{t('Closing balance')}</td>
            <td className="num px-3 py-3 text-right">{inr(q.data.totals.openingBalancePaise + q.data.totals.totalUdhaarPaise)}</td>
            <td className="num px-3 py-3 text-right text-positive">{inr(q.data.totals.totalPaymentsPaise + q.data.totals.totalReversalsPaise)}</td>
            <td className="num px-5 py-3 text-right">{inr(q.data.totals.closingBalancePaise)}</td>
          </tr>
        </tfoot>
      </table>
      <ul className="divide-y divide-line md:hidden">
        {rows.map((r) => (
          <li key={r.id} className="px-4 py-3">
            <div className="flex justify-between gap-3">
              <div className="min-w-0">
                <p className={cn('truncate font-medium', r.reversed && 'text-muted line-through')}>{r.description}</p>
                <p className="text-xs text-subtle">{date(r.date)} · {r.reference}</p>
              </div>
              <div className="text-right">
                <p className={cn('num font-semibold', r.creditPaise ? 'text-positive' : '')}>
                  {r.debitPaise ? `+${inr(r.debitPaise)}` : `−${inr(r.creditPaise)}`}
                </p>
                <p className="num text-xs text-muted">{t('Balance {amount}', { amount: inr(r.balancePaise) })}</p>
              </div>
            </div>
            {r.reversed ? <div className="mt-1.5"><Badge tone="neutral">{t('Reversed')}</Badge></div> : r.kind === 'udhaar' && r.ackStatus ? <div className="mt-1.5"><AckBadge status={r.ackStatus} /></div> : null}
          </li>
        ))}
      </ul>
    </Card>
  );
}

function Payments({ customerId }: { customerId: string }) {
  const { path, can } = useOrg();
  const [undo, setUndo] = React.useState<UndoTarget | null>(null);
  const q = useQuery({ queryKey: ['payments', 'customer', customerId], queryFn: () => api<Paginated<PaymentDto>>(path('payments'), { query: { customerId, includeAdjustments: true, pageSize: 100 } }) });
  if (q.error) return <ErrorPanel message={errorMessage(q.error)} />;
  if (!q.data) return <Card><SkeletonRows rows={3} /></Card>;
  if (!q.data.items.length) return <Card><EmptyState title={t('No payments yet')} /></Card>;
  return (
    <Card>
      <ul className="divide-y divide-line">
        {q.data.items.map((p) => (
          <li key={p.id} className="px-5 py-3">
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="font-medium">{tx(METHOD_LABELS[p.method])} · {p.reference}</p>
                <p className="text-xs text-muted">{date(p.paymentDate)}{p.externalReference ? ` · ${p.externalReference}` : ''}</p>
              </div>
              <div className="flex items-center gap-1">
                <p className={cn('num font-semibold', p.reversal ? 'text-muted line-through' : 'text-positive')}>{inr(p.amountPaise)}</p>
                {!p.reversal && p.method !== 'waiver' && p.method !== 'credit_note' ? (
                  <Button
                    variant="ghost"
                    size="sm"
                    aria-label={t('Download receipt {ref}', { ref: p.reference })}
                    onClick={() => downloadFile(path(`payments/${p.id}/receipt`), `receipt-${p.reference}.pdf`).catch((e) => toast.error(errorMessage(e)))}
                  >
                    <Download />
                  </Button>
                ) : null}
                {!p.reversal && p.method !== 'credit_note' && can('payments.correct') ? (
                  <Button variant="ghost" size="sm" aria-label={t('Undo {ref}', { ref: p.reference })} onClick={() => setUndo(undoTargetOf(p))}>
                    <Undo2 />
                  </Button>
                ) : null}
              </div>
            </div>
            {p.reversal ? <p className="mt-1 text-xs text-muted">{t('Undone')}: {p.reversal.reason}</p> : null}
            {p.allocations.length ? (
              <p className="mt-1 text-xs text-muted">
                {t('Applied to')}:{' '}
                {p.allocations.map((a, i) => (
                  <span key={a.id} className={a.voidedAt ? 'line-through' : ''}>
                    {i ? ', ' : ''}
                    {a.creditReference} ({inr(a.amountPaise)})
                  </span>
                ))}
              </p>
            ) : null}
            {p.unappliedPaise ? <p className="num mt-1 text-xs text-info">{t('{amount} held as advance', { amount: inr(p.unappliedPaise) })}</p> : null}
          </li>
        ))}
      </ul>
      <UndoDialog target={undo} onClose={() => setUndo(null)} />
    </Card>
  );
}

function Promises({ customerId }: { customerId: string }) {
  const { path, can } = useOrg();
  const { openPromise } = useQuickActions();
  const q = useQuery({ queryKey: ['promises', 'customer', customerId], queryFn: () => api<Paginated<PromiseDto>>(path('promises'), { query: { customerId, pageSize: 100 } }) });
  if (q.error) return <ErrorPanel message={errorMessage(q.error)} />;
  if (!q.data) return <Card><SkeletonRows rows={3} /></Card>;
  if (!q.data.items.length)
    return (
      <Card>
        <EmptyState
          title={t('No payment promises')}
          description={t('When the customer says “I’ll pay by Friday”, record it here and FlowLedger tracks it.')}
          action={can('promises.write') ? <Button onClick={() => openPromise(customerId)}>{t('Add promise')}</Button> : undefined}
        />
      </Card>
    );
  return (
    <Card>
      <ul className="divide-y divide-line">
        {[...q.data.items].reverse().map((p) => (
          <li key={p.id} className="flex items-center justify-between gap-3 px-5 py-3">
            <div>
              <p className="num font-medium">{inr(p.promisedAmountPaise)} by {date(p.promisedDate)}</p>
              <p className="num text-xs text-muted">{t('Paid towards it: {amount}', { amount: inr(p.paidTowardsPaise) })}{p.notes ? ` · ${p.notes}` : ''}</p>
            </div>
            <PromiseBadge status={p.status} />
          </li>
        ))}
      </ul>
    </Card>
  );
}

function Disputes({ customerId }: { customerId: string }) {
  const { path } = useOrg();
  const q = useQuery({ queryKey: ['disputes', 'customer', customerId], queryFn: () => api<Paginated<DisputeDto>>(path('disputes'), { query: { customerId, pageSize: 100 } }) });
  if (q.error) return <ErrorPanel message={errorMessage(q.error)} />;
  if (!q.data) return <Card><SkeletonRows rows={2} /></Card>;
  if (!q.data.items.length) return <Card><EmptyState title={t('No disputes or questions')} /></Card>;
  return (
    <Card>
      <ul className="divide-y divide-line">
        {q.data.items.map((d) => (
          <li key={d.id}>
            <Link href={`/disputes?open=${d.id}`} className="flex items-center justify-between gap-3 px-5 py-3 hover:bg-navy-50/40">
              <div className="min-w-0">
                <p className="font-medium">{DISPUTE_REASON_LABELS[d.reason]} · {disputeSubject(d)}</p>
                <p className="truncate text-xs text-muted">{d.messages[0]?.message}</p>
              </div>
              <DisputeBadge status={d.status} />
            </Link>
          </li>
        ))}
      </ul>
    </Card>
  );
}

function CustomerStatements({ customer }: { customer: CustomerDetail }) {
  const { can } = useOrg();
  const [open, setOpen] = React.useState<string | null>(null);
  const [generating, setGenerating] = React.useState(false);
  return (
    <Card>
      <CardHeader
        title={t('Statements')}
        description={t('Saved account statements you can download or share with the customer.')}
        action={can('customers.write') ? <Button size="sm" onClick={() => setGenerating(true)}><Plus /> {t('Generate')}</Button> : undefined}
      />
      <div className="border-t border-line">
        <StatementsList customerId={customer.id} onOpen={setOpen} />
      </div>
      <Dialog open={generating} onOpenChange={setGenerating}>
        <DialogContent title={t('Statement for {name}', { name: customer.name })} description={t('Opening balance, every entry in the period and the closing balance.')}>
          {generating ? (
            <GenerateStatementForm
              customer={{ id: customer.id, name: customer.name, phone: customer.phone, balancePaise: customer.balancePaise }}
              onCreated={(s) => {
                setGenerating(false);
                setOpen(s.id);
              }}
            />
          ) : null}
        </DialogContent>
      </Dialog>
      <Dialog open={!!open} onOpenChange={(o) => !o && setOpen(null)}>
        {open ? <StatementDetail id={open} /> : null}
      </Dialog>
    </Card>
  );
}

function Reminders({ customer }: { customer: CustomerDetail }) {
  const { path } = useOrg();
  const q = useQuery({ queryKey: ['customer', customer.id, 'notifications'], queryFn: () => api<NotificationLogDto[]>(path(`customers/${customer.id}/notifications`)) });
  return (
    <div className="flex flex-col gap-4">
    <Card>
      <CardHeader title={t('Reminder settings')} description={t('Schedule, channel and consent for this customer.')} />
      <ReminderSettingsForm key={`${customer.id}-${customer.remindersOptedOut}-${customer.reminderChannel}-${(customer.reminderOffsets ?? []).join(',')}`} customer={customer} />
    </Card>
    <Card>
      <div className="border-b border-line px-5 py-3 text-sm text-muted">
        {customer.remindersOptedOut
          ? t('The customer opted out. No reminders are sent.')
          : !customer.phone && !customer.email
          ? t('No phone number — reminders can’t be sent.')
          : !customer.contactConsent
            ? t('The customer hasn’t agreed to reminders. Edit their details once they agree.')
            : !customer.remindersEnabled
              ? t('Automatic reminders are turned off for this customer.')
              : customer.remindersPausedUntil
                ? t('Reminders paused until {date}.', { date: date(customer.remindersPausedUntil) })
                : t('Polite reminders are sent before and after the due date, outside quiet hours, and stop once paid.')}
      </div>
      {q.error ? <ErrorPanel message={errorMessage(q.error)} /> : null}
      {!q.data ? <SkeletonRows rows={2} /> : null}
      {q.data && !q.data.length ? <p className="px-5 py-6 text-sm text-muted">{t('No messages sent yet.')}</p> : null}
      {q.data?.length ? (
        <ul className="divide-y divide-line">
          {q.data.map((n) => (
            <li key={n.id} className="px-5 py-3 text-sm">
              <div className="flex items-center justify-between gap-3">
                <span className="text-xs font-medium tracking-wide text-muted uppercase">{n.channel} · {n.templateKey}</span>
                <Badge tone={n.status === 'sent' || n.status === 'delivered' ? 'positive' : n.status === 'failed' ? 'danger' : n.status === 'queued' ? 'info' : 'neutral'}>{n.status}</Badge>
              </div>
              <p className="mt-1">{n.body}</p>
              <p className="mt-0.5 text-xs text-muted">{dateTime(n.sentAt ?? n.createdAt)}{n.error ? ` · ${n.error}` : ''}</p>
            </li>
          ))}
        </ul>
      ) : null}
    </Card>
    </div>
  );
}

function Insights({ c }: { c: CustomerDetail }) {
  const b = c.behaviour;
  return (
    <Card className="p-5">
      <p className="flex items-center gap-2 text-sm text-muted">
        <Lock className="size-4" aria-hidden /> {t('Private to your business. Not a credit score.')}
      </p>
      <dl className="mt-4 grid grid-cols-2 gap-4 sm:grid-cols-4">
        <div>
          <dt className="text-xs text-muted">{t('Average delay')}</dt>
          <dd className="num mt-1 text-xl font-semibold">{b.averageDelayDays === null ? '—' : t('{n} days', { n: b.averageDelayDays })}</dd>
        </div>
        <div>
          <dt className="text-xs text-muted">{t('Paid on time / late')}</dt>
          <dd className="num mt-1 text-xl font-semibold">{b.onTimeSettlements} / {b.lateSettlements}</dd>
        </div>
        <div>
          <dt className="text-xs text-muted">{t('Acknowledged entries')}</dt>
          <dd className="num mt-1 text-xl font-semibold">{b.acknowledgedCount}</dd>
        </div>
        <div>
          <dt className="text-xs text-muted">{t('Promises kept / missed')}</dt>
          <dd className="num mt-1 text-xl font-semibold">{b.promisesFulfilled} / {b.promisesMissed}</dd>
        </div>
      </dl>
      <ul className="mt-5 list-disc space-y-1 pl-5 text-sm">
        {b.explanations.map((e) => (
          <li key={e}>{e}</li>
        ))}
      </ul>
      <p className="mt-4 text-xs text-muted">{t('A late payment is not a sign of bad intent. Use these facts to plan follow-ups, not to judge.')}</p>
    </Card>
  );
}
