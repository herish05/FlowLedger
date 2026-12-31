'use client';

import * as React from 'react';
import Link from 'next/link';
import { Suspense } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Download, Plus, ReceiptText, RotateCcw, Search } from 'lucide-react';
import { toast } from 'sonner';
import type { CreditNoteDto, Paginated, SaleDto } from '@flowledger/contracts';
import { api, errorMessage } from '@/lib/api';
import { downloadFile } from '@/lib/download';
import { useOrg } from '@/lib/session';
import { cn, date, inr, SALE_MODE_LABELS, SETTLEMENT_LABELS } from '@/lib/utils';
import { useListParams } from '@/lib/use-list-params';
import { useDebounced } from '@/components/customer-picker';
import { SALE_STATUS_OPTIONS, SaleDetail, SaleStatusBadge } from '@/components/sales';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Input, Select } from '@/components/ui/input';
import { Card, EmptyState, ErrorPanel, NoAccess, PageHeader, Pagination, Segmented, SkeletonRows } from '@/components/ui/misc';
import { t, tx } from '@/lib/i18n/translate';

const DEFAULTS = { tab: 'invoices', status: '', mode: '', from: '', to: '', search: '', open: '' };

function SalesView() {
  const { can, path } = useOrg();
  const [p, setP] = useListParams(DEFAULTS);
  // Same key as SaleDetail, so this shares its request; used only for the dialog title.
  const openSale = useQuery({ queryKey: ['sales', 'detail', p.open], queryFn: () => api<SaleDto>(path(`sales/${p.open}`)), enabled: !!p.open });
  const title = openSale.data?.invoiceNumber ?? t('Invoice');
  return (
    <div>
      <PageHeader
        title={t('Sales & invoices')}
        description={t('Every sale gets a numbered invoice. Returns are recorded as credit notes; invoices are never edited.')}
        actions={
          can('sales.create') ? (
            <Button asChild>
              <Link href="/sales/new">
                <Plus /> {t('New sale')}
              </Link>
            </Button>
          ) : undefined
        }
      />
      <div className="mb-3">
        <Segmented
          label={t('Show')}
          value={p.tab as 'invoices' | 'credit-notes'}
          onChange={(v) => setP({ tab: v })}
          options={[
            { value: 'invoices', label: t('Invoices') },
            { value: 'credit-notes', label: t('Credit notes') },
          ]}
        />
      </div>
      {p.tab === 'credit-notes' ? (
        <CreditNotesList page={p.page} onPage={(page) => setP({ page })} onOpenSale={(id) => setP({ open: id, page: p.page })} />
      ) : (
        <InvoicesList p={p} setP={setP} />
      )}
      <Dialog open={!!p.open} onOpenChange={(o) => !o && setP({ open: '', page: p.page })}>
        <DialogContent wide title={title} description={t('Invoice details')}>
          {p.open ? <SaleDetail saleId={p.open} /> : null}
        </DialogContent>
      </Dialog>
    </div>
  );
}

type Params = typeof DEFAULTS & { page: number };

function InvoicesList({ p, setP }: { p: Params; setP: (patch: Partial<Params>) => void }) {
  const { path, can } = useOrg();
  const [search, setSearch] = React.useState(p.search);
  const [exporting, setExporting] = React.useState(false);
  const debounced = useDebounced(search, 300);
  React.useEffect(() => {
    if (debounced !== p.search) setP({ search: debounced });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [debounced]);
  const filters = { paymentStatus: p.status, paymentMode: p.mode, from: p.from, to: p.to, search: p.search };
  const q = useQuery({
    queryKey: ['sales', 'list', filters, p.page],
    queryFn: () => api<Paginated<SaleDto>>(path('sales'), { query: { ...filters, page: p.page, pageSize: 25 } }),
    placeholderData: (prev) => prev,
  });
  const filtered = !!(p.status || p.mode || p.from || p.to || p.search);
  const exportCsv = async () => {
    setExporting(true);
    try {
      await downloadFile(path('sales/export'), 'sales.csv', filters);
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setExporting(false);
    }
  };
  return (
    <Card>
      <div className="flex flex-col gap-3 border-b border-line p-4">
        <Segmented label={t('Payment status')} value={p.status as '' | 'paid'} onChange={(v) => setP({ status: v })} options={SALE_STATUS_OPTIONS} />
        <div className="grid gap-2 sm:grid-cols-[1fr_10rem_9.5rem_9.5rem_auto]">
          <div className="relative">
            <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-subtle" aria-hidden />
            <Input aria-label={t('Search invoices')} placeholder={t('Invoice no. or customer')} className="h-10 pl-9" value={search} onChange={(e) => setSearch(e.target.value)} />
          </div>
          <Select aria-label={t('Payment mode')} className="h-10" value={p.mode} onChange={(e) => setP({ mode: e.target.value })}>
            <option value="">{t('All payment modes')}</option>
            {Object.entries(SALE_MODE_LABELS).map(([k, v]) => (
              <option key={k} value={k}>
                {tx(v)}
              </option>
            ))}
          </Select>
          <Input aria-label={t('From date')} type="date" className="h-10" value={p.from} max={p.to || undefined} onChange={(e) => setP({ from: e.target.value })} />
          <Input aria-label={t('To date')} type="date" className="h-10" value={p.to} min={p.from || undefined} onChange={(e) => setP({ to: e.target.value })} />
          <Button variant="secondary" size="sm" className="h-10" loading={exporting} onClick={exportCsv}>
            <Download /> CSV
          </Button>
        </div>
      </div>
      {q.error ? <ErrorPanel message={errorMessage(q.error)} onRetry={() => q.refetch()} /> : null}
      {q.isLoading ? <SkeletonRows /> : null}
      {q.data && !q.data.items.length ? (
        <EmptyState
          icon={<ReceiptText className="size-5" />}
          title={filtered ? t('No invoices match') : t('No sales yet')}
          description={filtered ? t('Try another filter.') : t('Record a cash or credit sale to issue your first invoice.')}
          action={
            can('sales.create') && !filtered ? (
              <Button asChild>
                <Link href="/sales/new">{t('New sale')}</Link>
              </Button>
            ) : undefined
          }
        />
      ) : null}
      {q.data?.items.length ? (
        <>
          <ul className="divide-y divide-line">
            {q.data.items.map((s) => (
              <li key={s.id}>
                <button onClick={() => setP({ open: s.id, page: p.page })} className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left hover:bg-navy-50/40 sm:px-5">
                  <span className="min-w-0">
                    <span className="block truncate font-medium">{s.customerName ?? s.buyerName ?? t('Walk-in customer')}</span>
                    <span className="block truncate text-xs text-muted">
                      {s.invoiceNumber} · {date(s.saleDate)} · {tx(SALE_MODE_LABELS[s.paymentMode])}
                      {s.dueDate && s.paymentMode === 'credit' ? ` · ${t('due {date}', { date: date(s.dueDate) })}` : ''}
                    </span>
                  </span>
                  <span className="flex shrink-0 flex-col items-end gap-1">
                    <span className="num font-semibold">{inr(s.totalPaise)}</span>
                    {s.paymentMode === 'credit' && s.outstandingPaise > 0 && s.outstandingPaise !== s.totalPaise ? (
                      <span className="num text-xs text-muted">{t('{amount} still owed', { amount: inr(s.outstandingPaise) })}</span>
                    ) : null}
                    <SaleStatusBadge status={s.paymentStatus} />
                  </span>
                </button>
              </li>
            ))}
          </ul>
          <Pagination page={q.data.page} pageSize={q.data.pageSize} total={q.data.total} onPage={(page) => setP({ page })} />
        </>
      ) : null}
    </Card>
  );
}

function CreditNotesList({ page, onPage, onOpenSale }: { page: number; onPage: (p: number) => void; onOpenSale: (id: string) => void }) {
  const { path } = useOrg();
  const q = useQuery({
    queryKey: ['sales', 'credit-notes', page],
    queryFn: () => api<Paginated<CreditNoteDto>>(path('credit-notes'), { query: { page, pageSize: 25 } }),
    placeholderData: (prev) => prev,
  });
  return (
    <Card>
      {q.error ? <ErrorPanel message={errorMessage(q.error)} onRetry={() => q.refetch()} /> : null}
      {q.isLoading ? <SkeletonRows /> : null}
      {q.data && !q.data.items.length ? (
        <EmptyState icon={<RotateCcw className="size-5" />} title={t('No credit notes yet')} description={t('Open an invoice and choose “Return items” to record a return.')} />
      ) : null}
      {q.data?.items.length ? (
        <>
          <ul className="divide-y divide-line">
            {q.data.items.map((n) => (
              <li key={n.id}>
                <button onClick={() => onOpenSale(n.saleId)} className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left hover:bg-navy-50/40 sm:px-5">
                  <span className="min-w-0">
                    <span className="block truncate font-medium">{n.customerName ?? t('Walk-in customer')}</span>
                    <span className="block truncate text-xs text-muted">
                      {t('{note} against {invoice}', { note: n.noteNumber, invoice: n.invoiceNumber })} · {date(n.noteDate)} · {n.reason}
                    </span>
                  </span>
                  <span className="flex shrink-0 flex-col items-end gap-1">
                    <span className="num font-semibold text-pending">−{inr(n.totalPaise)}</span>
                    <span className={cn('text-xs text-muted')}>{SETTLEMENT_LABELS[n.settlement]}</span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
          <Pagination page={q.data.page} pageSize={q.data.pageSize} total={q.data.total} onPage={onPage} />
        </>
      ) : null}
    </Card>
  );
}

export default function SalesPage() {
  const { can } = useOrg();
  if (!can('sales.read')) return <NoAccess />;
  return (
    <Suspense>
      <SalesView />
    </Suspense>
  );
}
