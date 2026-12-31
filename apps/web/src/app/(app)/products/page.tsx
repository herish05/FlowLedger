'use client';

import * as React from 'react';
import { Suspense } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Archive, ArchiveRestore, Package, Pencil, Plus, Search } from 'lucide-react';
import { toast } from 'sonner';
import type { Paginated, ProductDto } from '@flowledger/contracts';
import { api, ApiError, errorMessage } from '@/lib/api';
import { useOrg } from '@/lib/session';
import { cn, GST_RATE_OPTIONS, gstRateLabel, inr, paiseToInput, rupeesToPaise } from '@/lib/utils';
import { useListParams } from '@/lib/use-list-params';
import { useDebounced } from '@/components/customer-picker';
import { useInvoiceSettings } from '@/components/sales';
import { Badge } from '@/components/status';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Field, Input, Select } from '@/components/ui/input';
import { Card, EmptyState, ErrorPanel, NoAccess, PageHeader, Pagination, SkeletonRows } from '@/components/ui/misc';
import { t } from '@/lib/i18n/translate';

function ProductsView() {
  const { path, can } = useOrg();
  const qc = useQueryClient();
  const [p, setP] = useListParams({ search: '', archived: '' });
  const [search, setSearch] = React.useState(p.search);
  const [editing, setEditing] = React.useState<ProductDto | 'new' | null>(null);
  const debounced = useDebounced(search, 300);
  React.useEffect(() => {
    if (debounced !== p.search) setP({ search: debounced });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [debounced]);
  const q = useQuery({
    queryKey: ['products', 'list', p.search, p.archived, p.page],
    queryFn: () =>
      api<Paginated<ProductDto>>(path('products'), { query: { search: p.search, includeArchived: p.archived === '1' ? 'true' : undefined, page: p.page, pageSize: 25 } }),
    placeholderData: (prev) => prev,
  });
  const archive = useMutation({
    mutationFn: (x: { id: string; archived: boolean }) => api<ProductDto>(path(`products/${x.id}`), { method: 'PATCH', body: { archived: x.archived } }),
    onSuccess: (r) => {
      toast.success(r.archived ? t('{name} archived', { name: r.name }) : t('{name} restored', { name: r.name }));
      qc.invalidateQueries({ queryKey: ['products'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const canWrite = can('products.write');
  return (
    <div>
      <PageHeader
        title={t('Products')}
        description={t('Your price list. Changing a price never changes invoices already issued.')}
        actions={
          canWrite ? (
            <Button onClick={() => setEditing('new')}>
              <Plus /> {t('Add product')}
            </Button>
          ) : undefined
        }
      />
      <Card>
        <div className="flex flex-col gap-3 border-b border-line p-4 sm:flex-row sm:items-center">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-subtle" aria-hidden />
            <Input aria-label={t('Search products')} placeholder={t('Name or SKU')} className="h-10 pl-9" value={search} onChange={(e) => setSearch(e.target.value)} />
          </div>
          <label className="flex items-center gap-2 text-sm text-muted">
            <input type="checkbox" checked={p.archived === '1'} onChange={(e) => setP({ archived: e.target.checked ? '1' : '' })} /> {t('Show archived')}
          </label>
        </div>
        {q.error ? <ErrorPanel message={errorMessage(q.error)} onRetry={() => q.refetch()} /> : null}
        {q.isLoading ? <SkeletonRows /> : null}
        {q.data && !q.data.items.length ? (
          <EmptyState
            icon={<Package className="size-5" />}
            title={p.search ? t('No products match') : t('No products yet')}
            description={p.search ? t('Try another name.') : t('Add the items you sell most often so billing is one tap.')}
            action={canWrite && !p.search ? <Button onClick={() => setEditing('new')}>{t('Add product')}</Button> : undefined}
          />
        ) : null}
        {q.data?.items.length ? (
          <>
            <ul className="divide-y divide-line">
              {q.data.items.map((x) => (
                <li key={x.id} className="flex items-center justify-between gap-3 px-4 py-3 sm:px-5">
                  <span className="min-w-0">
                    <span className={cn('block truncate font-medium', x.archived && 'text-muted')}>{x.name}</span>
                    <span className="block truncate text-xs text-muted">
                      {[x.sku, x.hsnCode ? `HSN ${x.hsnCode}` : null, t('per {unit}', { unit: x.unit }), `GST ${gstRateLabel(x.gstRateBp)}${x.gstRateBp ? ` ${x.priceIncludesTax ? t('incl.') : t('extra')}` : ''}`]
                        .filter(Boolean)
                        .join(' · ')}
                    </span>
                  </span>
                  <span className="flex shrink-0 items-center gap-2">
                    <span className="flex flex-col items-end">
                      <span className="num font-semibold">{inr(x.salePricePaise, { compactWhole: false })}</span>
                      {x.costPricePaise !== null ? <span className="num text-xs text-muted">{t('cost {amount}', { amount: inr(x.costPricePaise, { compactWhole: false }) })}</span> : null}
                    </span>
                    {x.archived ? <Badge tone="neutral">{t('Archived')}</Badge> : null}
                    {canWrite ? (
                      <>
                        <Button size="sm" variant="ghost" aria-label={t('Edit {name}', { name: x.name })} onClick={() => setEditing(x)}>
                          <Pencil />
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          aria-label={x.archived ? t('Restore {name}', { name: x.name }) : t('Archive {name}', { name: x.name })}
                          onClick={() => archive.mutate({ id: x.id, archived: !x.archived })}
                        >
                          {x.archived ? <ArchiveRestore /> : <Archive />}
                        </Button>
                      </>
                    ) : null}
                  </span>
                </li>
              ))}
            </ul>
            <Pagination page={q.data.page} pageSize={q.data.pageSize} total={q.data.total} onPage={(page) => setP({ page })} />
          </>
        ) : null}
      </Card>
      <Dialog open={!!editing} onOpenChange={(o) => !o && setEditing(null)}>
        <DialogContent title={editing === 'new' ? t('Add product') : t('Edit product')}>
          {editing ? <ProductForm product={editing === 'new' ? null : editing} onDone={() => setEditing(null)} /> : null}
        </DialogContent>
      </Dialog>
    </div>
  );
}

function ProductForm({ product, onDone }: { product: ProductDto | null; onDone: () => void }) {
  const { path } = useOrg();
  const qc = useQueryClient();
  const settings = useInvoiceSettings();
  const gstRegistered = settings.data?.documentType === 'tax_invoice';
  const [name, setName] = React.useState(product?.name ?? '');
  const [sku, setSku] = React.useState(product?.sku ?? '');
  const [hsn, setHsn] = React.useState(product?.hsnCode ?? '');
  const [unit, setUnit] = React.useState(product?.unit ?? 'pcs');
  const [price, setPrice] = React.useState(product ? paiseToInput(product.salePricePaise) : '');
  const [incl, setIncl] = React.useState(product?.priceIncludesTax ?? true);
  const [rate, setRate] = React.useState(product?.gstRateBp ?? 0);
  const [cost, setCost] = React.useState(product?.costPricePaise != null ? paiseToInput(product.costPricePaise) : '');
  const [error, setError] = React.useState<string | null>(null);
  const save = useMutation({
    mutationFn: (body: object) =>
      product ? api<ProductDto>(path(`products/${product.id}`), { method: 'PATCH', body }) : api<ProductDto>(path('products'), { method: 'POST', body }),
    onSuccess: (r) => {
      toast.success(product ? t('{name} updated', { name: r.name }) : t('{name} added', { name: r.name }));
      qc.invalidateQueries({ queryKey: ['products'] });
      onDone();
    },
    onError: (e) => {
      const fe = e instanceof ApiError ? Object.entries(e.fieldErrors)[0] : undefined;
      setError(fe ? `${fe[0]}: ${fe[1]}` : errorMessage(e));
    },
  });
  const onSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const pricePaise = rupeesToPaise(price);
    const costPaise = cost.trim() ? rupeesToPaise(cost) : null;
    if (!name.trim()) return setError(t('Enter a name'));
    if (pricePaise === null) return setError(t('Enter a selling price like 45 or 45.50'));
    if (cost.trim() && costPaise === null) return setError(t('Enter a cost price like 30 or 30.50'));
    if (hsn.trim() && !/^\d{4,8}$/.test(hsn.trim())) return setError(t('HSN/SAC code is 4 to 8 digits'));
    save.mutate({
      name: name.trim(),
      sku: sku.trim() || undefined,
      hsnCode: hsn.trim() || undefined,
      unit: unit.trim() || 'pcs',
      salePricePaise: pricePaise,
      priceIncludesTax: incl,
      gstRateBp: rate,
      costPricePaise: costPaise,
    });
  };
  return (
    <form onSubmit={onSubmit} noValidate className="flex flex-col gap-4">
      <Field id="p-name" label={t('Name')}>
        <Input id="p-name" maxLength={120} value={name} onChange={(e) => setName(e.target.value)} autoFocus />
      </Field>
      <div className="grid grid-cols-2 gap-3">
        <Field id="p-price" label={t('Selling price ₹')}>
          <Input id="p-price" inputMode="decimal" className="num" value={price} onChange={(e) => setPrice(e.target.value)} />
        </Field>
        <Field id="p-unit" label={t('Unit')} hint="pcs, kg, L, box…">
          <Input id="p-unit" maxLength={20} value={unit} onChange={(e) => setUnit(e.target.value)} />
        </Field>
      </div>
      <div className="grid grid-cols-2 gap-3">
        <Field id="p-rate" label={t('GST rate')} hint={gstRegistered ? undefined : t('Only charged once you add a GSTIN.')}>
          <Select id="p-rate" value={rate} onChange={(e) => setRate(Number(e.target.value))}>
            {GST_RATE_OPTIONS.map((r) => (
              <option key={r} value={r}>
                {gstRateLabel(r)}
              </option>
            ))}
          </Select>
        </Field>
        <Field id="p-hsn" label="HSN / SAC" optional>
          <Input id="p-hsn" inputMode="numeric" maxLength={8} value={hsn} onChange={(e) => setHsn(e.target.value)} />
        </Field>
      </div>
      {rate ? (
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={incl} onChange={(e) => setIncl(e.target.checked)} /> {t('Price includes GST (MRP)')}
        </label>
      ) : null}
      <div className="grid grid-cols-2 gap-3">
        <Field id="p-sku" label={t('SKU / code')} optional>
          <Input id="p-sku" maxLength={40} value={sku} onChange={(e) => setSku(e.target.value)} />
        </Field>
        <Field id="p-cost" label={t('Cost price ₹')} optional>
          <Input id="p-cost" inputMode="decimal" className="num" value={cost} onChange={(e) => setCost(e.target.value)} />
        </Field>
      </div>
      <p className="text-xs text-muted">{t('The cost price is only used to estimate gross profit in Analytics. Customers never see it.')}</p>
      {error ? (
        <p role="alert" className="rounded-lg bg-danger-soft px-3 py-2 text-sm text-danger">
          {error}
        </p>
      ) : null}
      <Button type="submit" loading={save.isPending}>
        {product ? t('Save changes') : t('Add product')}
      </Button>
    </form>
  );
}

export default function ProductsPage() {
  const { can } = useOrg();
  if (!can('products.read')) return <NoAccess />;
  return (
    <Suspense>
      <ProductsView />
    </Suspense>
  );
}
