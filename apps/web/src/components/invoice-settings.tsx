'use client';

import * as React from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import type { InvoiceSettingsDto } from '@flowledger/contracts';
import { api, ApiError, errorMessage } from '@/lib/api';
import { useOrg } from '@/lib/session';
import { useInvoiceSettings } from './sales';
import { Button } from './ui/button';
import { Field, Input } from './ui/input';
import { Card, CardHeader, ErrorPanel, SkeletonRows } from './ui/misc';
import { t } from '@/lib/i18n/translate';

/** Settings → Invoices & GST. Only roles with settings.manage can edit. */
export function InvoiceSettingsCard() {
  const { path, orgId, can } = useOrg();
  const qc = useQueryClient();
  const q = useInvoiceSettings();
  const editable = can('settings.manage');
  const [gstin, setGstin] = React.useState('');
  const [stateCode, setStateCode] = React.useState('');
  const [invPrefix, setInvPrefix] = React.useState('INV');
  const [cnPrefix, setCnPrefix] = React.useState('CN');
  const [round, setRound] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);
  React.useEffect(() => {
    if (!q.data) return;
    setGstin(q.data.gstin ?? '');
    setStateCode(q.data.gstin ? '' : (q.data.stateCode ?? ''));
    setInvPrefix(q.data.invoicePrefix);
    setCnPrefix(q.data.creditNotePrefix);
    setRound(q.data.roundInvoiceTotals);
  }, [q.data]);
  const save = useMutation({
    mutationFn: (body: object) => api<InvoiceSettingsDto>(path('sales/settings'), { method: 'PATCH', body }),
    onSuccess: (s) => {
      qc.setQueryData(['sales', 'settings', orgId], s);
      toast.success(t('Invoice settings saved'));
    },
    onError: (e) => {
      const fe = e instanceof ApiError ? Object.entries(e.fieldErrors)[0] : undefined;
      setError(fe ? `${fe[0]}: ${fe[1]}` : errorMessage(e));
    },
  });
  if (!can('sales.read')) return null;
  if (q.error) return <Card><ErrorPanel message={errorMessage(q.error)} onRetry={() => q.refetch()} /></Card>;
  if (!q.data) return <Card><SkeletonRows rows={3} /></Card>;

  const onSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const g = gstin.trim().toUpperCase();
    if (g && !/^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(g)) return setError(t('Enter a valid 15-character GSTIN'));
    if (!g && stateCode.trim() && !/^\d{2}$/.test(stateCode.trim())) return setError(t('State code is 2 digits, e.g. 03 for Punjab'));
    if (!/^[A-Z0-9]{1,4}$/i.test(invPrefix.trim()) || !/^[A-Z0-9]{1,4}$/i.test(cnPrefix.trim())) return setError(t('Prefixes are 1 to 4 letters or digits'));
    if (invPrefix.trim().toUpperCase() === cnPrefix.trim().toUpperCase()) return setError(t('Invoice and credit note prefixes must differ'));
    save.mutate({
      gstin: g || null,
      stateCode: g ? null : stateCode.trim() || null,
      invoicePrefix: invPrefix.trim().toUpperCase(),
      creditNotePrefix: cnPrefix.trim().toUpperCase(),
      roundInvoiceTotals: round,
    });
  };

  return (
    <Card>
      <CardHeader
        title={t('Invoices & GST')}
        description={
          q.data.documentType === 'tax_invoice'
            ? t('You issue tax invoices with GST.')
            : t('No GSTIN is set, so sales are issued as Bills of Supply without GST. Add your GSTIN to charge GST.')
        }
      />
      <form onSubmit={onSubmit} noValidate className="flex flex-col gap-4 px-5 pb-5">
        <div className="grid gap-4 sm:grid-cols-2">
          <Field id="inv-gstin" label={t('Your GSTIN')} optional hint={t('Printed on every invoice. Its first two digits are your state.')}>
            <Input id="inv-gstin" maxLength={15} className="uppercase" disabled={!editable} value={gstin} onChange={(e) => setGstin(e.target.value)} />
          </Field>
          {!gstin.trim() ? (
            <Field id="inv-state" label={t('State code')} optional hint={t('Without a GSTIN, used to tell local from inter-state sales.')}>
              <Input id="inv-state" inputMode="numeric" maxLength={2} disabled={!editable} value={stateCode} onChange={(e) => setStateCode(e.target.value)} />
            </Field>
          ) : null}
        </div>
        <div className="grid grid-cols-2 gap-4">
          <Field id="inv-prefix" label={t('Invoice prefix')} hint={`e.g. ${invPrefix.toUpperCase() || 'INV'}/26-27/00001`}>
            <Input id="inv-prefix" maxLength={4} className="uppercase" disabled={!editable} value={invPrefix} onChange={(e) => setInvPrefix(e.target.value)} />
          </Field>
          <Field id="inv-cn-prefix" label={t('Credit note prefix')}>
            <Input id="inv-cn-prefix" maxLength={4} className="uppercase" disabled={!editable} value={cnPrefix} onChange={(e) => setCnPrefix(e.target.value)} />
          </Field>
        </div>
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" className="mt-1" checked={round} disabled={!editable} onChange={(e) => setRound(e.target.checked)} />
          <span>
            {t('Round invoice totals to the nearest rupee')}
            <span className="block text-xs text-muted">{t('The difference is shown as a “Round off” line on the invoice.')}</span>
          </span>
        </label>
        <p className="text-xs text-muted">{t('Invoice numbers restart every financial year (April) and never skip a number.')}</p>
        {error ? (
          <p role="alert" className="rounded-lg bg-danger-soft px-3 py-2 text-sm text-danger">
            {error}
          </p>
        ) : null}
        {editable ? (
          <Button type="submit" className="self-start" loading={save.isPending}>
            {t('Save invoice settings')}
          </Button>
        ) : (
          <p className="text-sm text-muted">{t('Only the owner or an administrator can change these settings.')}</p>
        )}
      </form>
    </Card>
  );
}
