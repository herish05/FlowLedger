'use client';

import * as React from 'react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Archive, ArrowLeft, FileText, MoreHorizontal, Pencil, Phone, Wallet } from 'lucide-react';
import { toast } from 'sonner';
import type { BillDto, Paginated, SupplierDetail, SupplierPaymentDto, SupplierStatementRow } from '@flowledger/contracts';
import { api, errorMessage } from '@/lib/api';
import { useOrg } from '@/lib/session';
import { cn, date, inr } from '@/lib/utils';
import { BillDetailDialog, BillStatusBadge, SupplierPaymentRow } from '@/components/bill-detail';
import { SupplierForm, useInvalidateMoneyOut } from '@/components/money-out-forms';
import { useQuickActions } from '@/components/quick-actions';
import { Badge } from '@/components/status';
import { Button } from '@/components/ui/button';
import { ConfirmDialog, Dialog, DialogContent } from '@/components/ui/dialog';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown';
import { Card, EmptyState, ErrorPanel, NoAccess, Skeleton, SkeletonRows } from '@/components/ui/misc';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { t } from '@/lib/i18n/translate';

export default function SupplierPage() {
  const { can } = useOrg();
  if (!can('suppliers.read')) return <NoAccess />;
  return <SupplierProfile />;
}

function SupplierProfile() {
  const { id } = useParams<{ id: string }>();
  const { path, can } = useOrg();
  const router = useRouter();
  const invalidate = useInvalidateMoneyOut();
  const { openBill, openSupplierPayment } = useQuickActions();
  const [edit, setEdit] = React.useState(false);
  const [archive, setArchive] = React.useState(false);
  const [billId, setBillId] = React.useState<string | null>(null);
  const q = useQuery({ queryKey: ['supplier', id], queryFn: () => api<SupplierDetail>(path(`suppliers/${id}`)) });
  const archiveM = useMutation({
    mutationFn: () => api(path(`suppliers/${id}/archive`), { method: 'POST' }),
    onSuccess: () => {
      toast.success(t('Supplier archived'));
      invalidate();
      router.push('/suppliers');
    },
    onError: (e) => {
      setArchive(false);
      toast.error(errorMessage(e));
    },
  });

  if (q.error) return <ErrorPanel message={errorMessage(q.error)} onRetry={() => q.refetch()} />;
  const s = q.data;
  if (!s) return <Skeleton className="h-64" />;
  const canArchive = can('suppliers.write') && s.payablePaise === 0;

  return (
    <div>
      <Link href="/suppliers" className="mb-3 inline-flex h-10 items-center gap-1.5 text-sm font-medium text-muted hover:text-ink">
        <ArrowLeft className="size-4" /> {t('Suppliers')}
      </Link>
      <Card className="p-5">
        <div className="flex flex-col gap-5 md:flex-row md:items-start md:justify-between">
          <div className="min-w-0">
            <h1 className="text-2xl font-semibold tracking-tight">{s.name}</h1>
            <p className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted">
              {s.phone ? (
                <a href={`tel:${s.phone}`} className="inline-flex items-center gap-1 hover:text-ink">
                  <Phone className="size-3.5" aria-hidden /> {s.phone}
                </a>
              ) : (
                <span>{t('No phone number')}</span>
              )}
              {s.gstin ? <span>GSTIN {s.gstin}</span> : null}
              {s.paymentTermsDays != null ? <span>{t('Pays in {n} days', { n: s.paymentTermsDays })}</span> : null}
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            {can('payables.create') ? (
              <>
                <Button onClick={() => openBill(s.id)}>
                  <FileText /> {t('Record bill')}
                </Button>
                <Button variant="secondary" onClick={() => openSupplierPayment(s.id)}>
                  <Wallet /> {t('Pay supplier')}
                </Button>
              </>
            ) : null}
            {can('suppliers.write') ? (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="secondary" size="icon" aria-label={t('More actions')}>
                    <MoreHorizontal />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent>
                  <DropdownMenuItem onSelect={() => setEdit(true)}>
                    <Pencil /> {t('Edit details')}
                  </DropdownMenuItem>
                  <DropdownMenuItem disabled={!canArchive} onSelect={() => setArchive(true)}>
                    <Archive /> {canArchive ? t('Archive supplier') : t('Archive (needs zero balance)')}
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            ) : null}
          </div>
        </div>

        <div className="mt-6 grid grid-cols-2 gap-x-6 gap-y-5 border-t border-line pt-5 md:grid-cols-4">
          <div>
            <p className="text-[13px] font-medium text-muted">{s.payablePaise < 0 ? t('Advance paid') : t('You owe')}</p>
            <p className={cn('num mt-1 text-3xl font-semibold tracking-tight', s.payablePaise < 0 && 'text-positive')}>{inr(Math.abs(s.payablePaise))}</p>
          </div>
          <div>
            <p className="text-[13px] font-medium text-muted">{t('Overdue')}</p>
            <p className={cn('num mt-1 text-xl font-semibold', s.overduePaise > 0 ? 'text-danger' : 'text-ink')}>{inr(s.overduePaise)}</p>
          </div>
          <div>
            <p className="text-[13px] font-medium text-muted">{t('Next due')}</p>
            {s.nextDue ? (
              <>
                <p className="num mt-1 text-xl font-semibold">{inr(s.nextDue.openPaise)}</p>
                <p className="text-xs text-muted">on {date(s.nextDue.dueDate)}</p>
              </>
            ) : (
              <p className="mt-1 text-sm text-muted">{t('Nothing scheduled')}</p>
            )}
          </div>
          <div>
            <p className="text-[13px] font-medium text-muted">{t('Open bills')}</p>
            <p className="num mt-1 text-xl font-semibold">{s.totals.openBills}</p>
          </div>
        </div>
        <dl className="mt-5 flex flex-wrap gap-x-6 gap-y-2 text-sm text-muted">
          <div>{t('Total billed')} <span className="num font-medium text-ink">{inr(s.totals.totalBilledPaise)}</span></div>
          <div>{t('Total paid')} <span className="num font-medium text-ink">{inr(s.totals.totalPaidPaise)}</span></div>
          {s.totals.totalReversedPaise ? <div>{t('Reversed')} <span className="num font-medium text-ink">{inr(s.totals.totalReversedPaise)}</span></div> : null}
          {s.totals.unappliedPaise ? <div>{t('Unapplied advance')} <span className="num font-medium text-info">{inr(s.totals.unappliedPaise)}</span></div> : null}
        </dl>
        {s.address || s.notes ? <p className="mt-3 text-sm text-muted">{[s.address, s.notes].filter(Boolean).join(' · ')}</p> : null}
      </Card>

      <Tabs defaultValue="statement" className="mt-6">
        <TabsList>
          <TabsTrigger value="statement">{t('Statement')}</TabsTrigger>
          <TabsTrigger value="bills">{t('Bills')}</TabsTrigger>
          <TabsTrigger value="payments">{t('Payments')}</TabsTrigger>
        </TabsList>
        <TabsContent value="statement" className="mt-4">
          {can('payables.read') ? <Statement supplierId={s.id} onOpenBill={setBillId} /> : <p className="text-sm text-muted">{t('Your role cannot view the statement.')}</p>}
        </TabsContent>
        <TabsContent value="bills" className="mt-4"><Bills supplierId={s.id} onOpen={setBillId} /></TabsContent>
        <TabsContent value="payments" className="mt-4"><Payments supplierId={s.id} /></TabsContent>
      </Tabs>

      <BillDetailDialog billId={billId} onClose={() => setBillId(null)} />
      <Dialog open={edit} onOpenChange={setEdit}>
        <DialogContent title={t('Edit supplier')}>{edit ? <SupplierForm existing={s} onSaved={() => setEdit(false)} /> : null}</DialogContent>
      </Dialog>
      <ConfirmDialog
        open={archive}
        onOpenChange={setArchive}
        title={t('Archive {name}?', { name: s.name })}
        description={t('They will be hidden from your supplier list. Their bills and payments stay in your records.')}
        confirmLabel={t('Archive')}
        loading={archiveM.isPending}
        onConfirm={() => archiveM.mutate()}
      />
    </div>
  );
}

function Statement({ supplierId, onOpenBill }: { supplierId: string; onOpenBill: (id: string) => void }) {
  const { path } = useOrg();
  const q = useQuery({
    queryKey: ['supplier', supplierId, 'statement'],
    queryFn: () => api<{ rows: SupplierStatementRow[]; closingBalancePaise: number }>(path(`suppliers/${supplierId}/statement`)),
  });
  if (q.error) return <ErrorPanel message={errorMessage(q.error)} />;
  if (!q.data) return <Card><SkeletonRows /></Card>;
  const rows = [...q.data.rows].reverse();
  if (!rows.length) return <Card><EmptyState title={t('No bills or payments yet')} description={t('Bills you record and payments you make will appear here.')} /></Card>;
  const label = (r: SupplierStatementRow) => (
    <span className="flex flex-wrap items-center gap-2">
      {r.kind === 'payment' || r.kind === 'payment_reversal' ? (
        <span className={cn('font-medium', r.reversed && 'text-muted line-through')}>{r.description}</span>
      ) : (
        <button onClick={() => onOpenBill(r.id)} className={cn('text-left font-medium hover:underline', r.reversed && 'text-muted line-through')}>
          {r.description}
        </button>
      )}
      {r.reversed ? <Badge tone="neutral">{t('Reversed')}</Badge> : null}
    </span>
  );
  return (
    <Card>
      <table className="hidden w-full text-sm md:table">
        <caption className="sr-only">{t('Supplier statement, newest first')}</caption>
        <thead>
          <tr className="border-b border-line text-left text-xs font-medium tracking-wide text-muted uppercase">
            <th className="px-5 py-2.5 font-medium">{t('Date')}</th>
            <th className="px-3 py-2.5 font-medium">{t('Description')}</th>
            <th className="px-3 py-2.5 text-right font-medium">{t('Billed')}</th>
            <th className="px-3 py-2.5 text-right font-medium">{t('Paid / reversed')}</th>
            <th className="px-5 py-2.5 text-right font-medium">{t('You owe')}</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-line">
          {rows.map((r) => (
            <tr key={r.id} className={r.reversed ? 'text-muted' : ''}>
              <td className="px-5 py-3 whitespace-nowrap text-muted">{date(r.date)}</td>
              <td className="px-3 py-3">
                {label(r)}
                <span className="text-xs text-subtle">{r.reference}</span>
              </td>
              <td className="num px-3 py-3 text-right">{r.billedPaise ? inr(r.billedPaise) : ''}</td>
              <td className="num px-3 py-3 text-right text-positive">{r.paidPaise ? inr(r.paidPaise) : ''}</td>
              <td className="num px-5 py-3 text-right font-medium text-ink">{inr(r.balancePaise)}</td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr className="border-t-2 border-line font-semibold">
            <td className="px-5 py-3" colSpan={4}>{t('Closing balance')}</td>
            <td className="num px-5 py-3 text-right">{inr(q.data.closingBalancePaise)}</td>
          </tr>
        </tfoot>
      </table>
      <ul className="divide-y divide-line md:hidden">
        {rows.map((r) => (
          <li key={r.id} className="px-4 py-3">
            <div className="flex justify-between gap-3">
              <div className="min-w-0">
                {label(r)}
                <p className="text-xs text-subtle">{date(r.date)} · {r.reference}</p>
              </div>
              <div className="text-right">
                <p className={cn('num font-semibold', r.paidPaise ? 'text-positive' : '')}>
                  {r.billedPaise ? `+${inr(r.billedPaise)}` : `−${inr(r.paidPaise)}`}
                </p>
                <p className="num text-xs text-muted">{t('You owe')} {inr(r.balancePaise)}</p>
              </div>
            </div>
          </li>
        ))}
      </ul>
    </Card>
  );
}

function Bills({ supplierId, onOpen }: { supplierId: string; onOpen: (id: string) => void }) {
  const { path, today } = useOrg();
  const q = useQuery({
    queryKey: ['payables', 'bills', 'supplier', supplierId],
    queryFn: () => api<Paginated<BillDto>>(path('payables/bills'), { query: { supplierId, pageSize: 100 } }),
  });
  if (q.error) return <ErrorPanel message={errorMessage(q.error)} />;
  if (!q.data) return <Card><SkeletonRows rows={3} /></Card>;
  if (!q.data.items.length) return <Card><EmptyState title={t('No bills yet')} /></Card>;
  return (
    <Card>
      <ul className="divide-y divide-line">
        {q.data.items.map((b) => (
          <li key={b.id}>
            <button onClick={() => onOpen(b.id)} className="flex w-full items-center justify-between gap-3 px-5 py-3 text-left hover:bg-navy-50/40">
              <span className="min-w-0">
                <span className={cn('block truncate font-medium', b.status === 'reversed' && 'text-muted line-through')}>
                  {b.billNumber ? t('Bill {n}', { n: b.billNumber }) : b.description}
                </span>
                <span className="block text-xs text-muted">
                  {b.reference} · {date(b.billDate)}{b.dueDate ? ` · ${t('due {date}', { date: date(b.dueDate) })}` : ''}
                </span>
              </span>
              <span className="flex flex-col items-end gap-1">
                <span className="num font-semibold">{inr(b.amountPaise)}</span>
                <BillStatusBadge bill={b} today={today} />
              </span>
            </button>
          </li>
        ))}
      </ul>
    </Card>
  );
}

function Payments({ supplierId }: { supplierId: string }) {
  const { path } = useOrg();
  const q = useQuery({
    queryKey: ['payables', 'payments', 'supplier', supplierId],
    queryFn: () => api<Paginated<SupplierPaymentDto>>(path('payables/payments'), { query: { supplierId, pageSize: 100 } }),
  });
  if (q.error) return <ErrorPanel message={errorMessage(q.error)} />;
  if (!q.data) return <Card><SkeletonRows rows={3} /></Card>;
  if (!q.data.items.length) return <Card><EmptyState title={t('No payments yet')} /></Card>;
  return (
    <Card>
      <ul className="divide-y divide-line">
        {q.data.items.map((p) => <SupplierPaymentRow key={p.id} p={p} />)}
      </ul>
    </Card>
  );
}
