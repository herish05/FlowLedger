'use client';

import * as React from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Copy, Download, FileText, ImageIcon, Paperclip, ScanText, ShieldCheck, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import type { Permission } from '@flowledger/contracts';
import { ApiError, api, errorMessage } from '@/lib/api';
import { downloadFile } from '@/lib/download';
import { useOrg } from '@/lib/session';
import { date as fmtDate, dateTime, inr } from '@/lib/utils';
import { Badge } from './status';
import { Button } from './ui/button';
import { ConfirmDialog, Dialog, DialogContent } from './ui/dialog';
import { t } from '@/lib/i18n/translate';

export type AttachmentEntity = 'sale' | 'purchase' | 'expense' | 'credit_transaction' | 'payment';

/** Same rules as the API (attachments.service.ts): each record type has its own read/write permission. */
export const ATTACHMENT_PERMISSIONS: Record<AttachmentEntity, { read: Permission; write: Permission }> = {
  sale: { read: 'sales.read', write: 'sales.create' },
  purchase: { read: 'payables.read', write: 'payables.create' },
  expense: { read: 'expenses.read', write: 'expenses.create' },
  credit_transaction: { read: 'udhaar.read', write: 'udhaar.create' },
  payment: { read: 'payments.read', write: 'payments.create' },
};

interface AttachmentDto {
  id: string;
  fileName: string;
  contentType: string;
  sizeBytes: number;
  scanStatus: 'not_scanned' | 'clean' | 'infected' | 'error';
  downloadable: boolean;
  createdAt: string;
}

const MAX_BYTES = 5 * 1024 * 1024;
const ACCEPT = 'application/pdf,image/jpeg,image/png,image/webp,.pdf,.jpg,.jpeg,.png,.webp';

const size = (b: number) => (b < 1024 ? `${b} B` : b < 1024 * 1024 ? `${(b / 1024).toFixed(0)} KB` : `${(b / 1024 / 1024).toFixed(1)} MB`);

function uploadError(status: number, fallback: string): string {
  if (status === 413) return t('The file is larger than 5 MB.');
  if (status === 415) return t('Only PDF, JPEG, PNG or WebP files can be attached.');
  if (status === 422) return t('This file looks unsafe and was not saved.');
  return fallback;
}

async function upload(url: string, file: File): Promise<void> {
  const send = () =>
    fetch(url, {
      method: 'POST',
      credentials: 'include',
      headers: {
        'X-Requested-With': 'flowledger',
        'Content-Type': file.type || 'application/octet-stream',
        'X-File-Name': encodeURIComponent(file.name),
      },
      body: file,
    });
  let res = await send();
  if (res.status === 401) {
    const r = await fetch('/api/v1/auth/refresh', { method: 'POST', credentials: 'include', headers: { 'X-Requested-With': 'flowledger' } });
    if (r.ok) res = await send();
  }
  if (!res.ok) {
    let message = `Upload failed (${res.status})`;
    try {
      const body = (await res.json()) as { error?: { message?: string } };
      if (body.error?.message) message = body.error.message;
    } catch {
      /* not JSON */
    }
    throw new ApiError(res.status, 'VALIDATION_FAILED', uploadError(res.status, message));
  }
}

/** Bills, invoices and receipts attached to one record. Shown only if the role may read this record type. */
export function Attachments({ entityType, entityId }: { entityType: AttachmentEntity; entityId: string }) {
  const { can, path, orgId } = useOrg();
  const qc = useQueryClient();
  const rules = ATTACHMENT_PERMISSIONS[entityType];
  const canRead = can(rules.read);
  const canWrite = can(rules.write);
  const inputRef = React.useRef<HTMLInputElement>(null);
  const [removing, setRemoving] = React.useState<AttachmentDto | null>(null);
  const [busy, setBusy] = React.useState<string | null>(null);
  const [reading, setReading] = React.useState<AttachmentDto | null>(null);
  const key = ['attachments', entityType, entityId];

  const q = useQuery({
    queryKey: key,
    queryFn: () => api<AttachmentDto[]>(path(`attachments/${entityType}/${entityId}`)),
    enabled: canRead,
  });

  const add = useMutation({
    mutationFn: (file: File) => upload(`/api/v1/orgs/${orgId}/attachments/${entityType}/${entityId}`, file),
    onSuccess: () => {
      toast.success(t('File attached'));
      void qc.invalidateQueries({ queryKey: key });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const remove = useMutation({
    mutationFn: (id: string) => api(path(`attachments/file/${id}`), { method: 'DELETE' }),
    onSuccess: () => {
      toast.success(t('Attachment removed'));
      setRemoving(null);
      void qc.invalidateQueries({ queryKey: key });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  if (!canRead) return null;

  const onPick = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (file.size > MAX_BYTES) {
      toast.error(t('The file is larger than 5 MB.'));
      return;
    }
    add.mutate(file);
  };

  const download = async (a: AttachmentDto) => {
    setBusy(a.id);
    try {
      await downloadFile(path(`attachments/file/${a.id}`), a.fileName);
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(null);
    }
  };

  const items = q.data ?? [];
  return (
    <section aria-label={t('Attachments')}>
      <div className="mb-2 flex items-center justify-between gap-2">
        <h3 className="flex items-center gap-1.5 text-sm font-semibold">
          <Paperclip className="size-4 text-muted" /> {t('Attachments')}
        </h3>
        {canWrite ? (
          <>
            <input ref={inputRef} type="file" accept={ACCEPT} className="sr-only" onChange={onPick} aria-label={t('Choose a file to attach')} />
            <Button size="sm" variant="secondary" loading={add.isPending} onClick={() => inputRef.current?.click()}>
              {t('Attach bill / photo')}
            </Button>
          </>
        ) : null}
      </div>
      {q.error ? <p role="alert" className="text-sm text-danger">{errorMessage(q.error)}</p> : null}
      {q.isLoading ? <p className="text-sm text-muted">{t('Loading…')}</p> : null}
      {q.data && !items.length ? (
        <p className="text-sm text-muted">{canWrite ? t('No files yet. Attach a bill, receipt or photo (PDF or image, up to 5 MB).') : t('No files attached.')}</p>
      ) : null}
      {items.length ? (
        <ul className="divide-y divide-line rounded-lg border border-line text-sm">
          {items.map((a) => (
            <li key={a.id} className="flex items-center justify-between gap-3 px-3 py-2">
              <span className="flex min-w-0 items-center gap-2">
                {a.contentType === 'application/pdf' ? <FileText className="size-4 shrink-0 text-muted" /> : <ImageIcon className="size-4 shrink-0 text-muted" />}
                <span className="min-w-0">
                  <span className="block truncate font-medium">{a.fileName}</span>
                  <span className="flex flex-wrap items-center gap-2 text-xs text-muted">
                    {size(a.sizeBytes)} · {dateTime(a.createdAt)}
                    {a.scanStatus === 'clean' ? (
                      <Badge tone="positive" icon={<ShieldCheck />}>{t('Scanned clean')}</Badge>
                    ) : a.scanStatus === 'not_scanned' ? (
                      <Badge tone="neutral">{t('Not scanned')}</Badge>
                    ) : (
                      <Badge tone="danger">{t('Failed safety check')}</Badge>
                    )}
                  </span>
                </span>
              </span>
              <span className="flex shrink-0 items-center gap-1">
                {a.downloadable ? (
                  <Button size="sm" variant="ghost" aria-label={t('Download {name}', { name: a.fileName })} loading={busy === a.id} onClick={() => void download(a)}>
                    <Download />
                  </Button>
                ) : null}
                {entityType === 'purchase' && canWrite && a.downloadable ? (
                  <Button size="sm" variant="ghost" onClick={() => setReading(a)}>
                    <ScanText /> {t('Read bill (draft)')}
                  </Button>
                ) : null}
                {canWrite ? (
                  <Button size="sm" variant="ghost" aria-label={t('Remove {name}', { name: a.fileName })} onClick={() => setRemoving(a)}>
                    <Trash2 />
                  </Button>
                ) : null}
              </span>
            </li>
          ))}
        </ul>
      ) : null}
      {reading ? <ReadBillDialog attachment={reading} onClose={() => setReading(null)} /> : null}
      <ConfirmDialog
        open={!!removing}
        onOpenChange={(o) => !o && setRemoving(null)}
        title={t('Remove this attachment?')}
        description={removing ? t('{file} will no longer be shown on this record. It stays in the audit trail.', { file: removing.fileName }) : ''}
        confirmLabel={t('Remove')}
        danger
        loading={remove.isPending}
        onConfirm={() => removing && remove.mutate(removing.id)}
      />
    </section>
  );
}

interface ExtractResult {
  requiresReview: true;
  provider: string;
  confidence: 'high' | 'medium' | 'low';
  draft: {
    supplierId: string | null;
    supplierName: string | null;
    supplierGstin: string | null;
    billNumber: string | null;
    billDate: string | null;
    dueDate: string | null;
    totalPaise: number | null;
    taxPaise: number | null;
    lines: { description: string; hsnCode: string | null; quantity: number | null; unit: string | null; amountPaise: number | null }[];
  };
  warnings: string[];
}

/** OCR of a supplier bill into a DRAFT. Nothing is recorded: the shopkeeper checks it and enters the bill. */
function ReadBillDialog({ attachment, onClose }: { attachment: AttachmentDto; onClose: () => void }) {
  const { path } = useOrg();
  const q = useQuery({
    queryKey: ['bill-extract', attachment.id],
    queryFn: () => api<ExtractResult>(path(`attachments/file/${attachment.id}/extract`), { method: 'POST' }),
    retry: false,
    staleTime: Infinity,
  });
  const notSetUp = q.error instanceof ApiError && q.error.status === 501;
  const d = q.data?.draft;
  const copyText = d
    ? [
        `Supplier: ${d.supplierName ?? '—'}${d.supplierGstin ? ` (GSTIN ${d.supplierGstin})` : ''}`,
        `Bill number: ${d.billNumber ?? '—'}`,
        `Bill date: ${d.billDate ?? '—'}  Due: ${d.dueDate ?? '—'}`,
        ...d.lines.map((l) => `- ${l.description}${l.quantity != null ? ` × ${l.quantity}${l.unit ? ` ${l.unit}` : ''}` : ''}: ${l.amountPaise != null ? inr(l.amountPaise) : '—'}`),
        `Total: ${d.totalPaise != null ? inr(d.totalPaise) : '—'}`,
      ].join('\n')
    : '';
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent wide title={t('Draft — check against the bill')} description={t('Read from {file}. Nothing has been recorded.', { file: attachment.fileName })}>
        {q.isLoading ? <p className="text-sm text-muted">{t('Reading the bill…')}</p> : null}
        {notSetUp ? (
          <p className="rounded-lg bg-canvas p-3 text-sm text-muted">{t('Reading bills automatically is not set up for this installation. Please enter the bill by hand.')}</p>
        ) : q.error ? (
          <p role="alert" className="text-sm text-danger">{errorMessage(q.error)}</p>
        ) : null}
        {d ? (
          <div className="flex flex-col gap-4 text-sm">
            <p>
              <Badge tone={q.data!.confidence === 'high' ? 'positive' : q.data!.confidence === 'medium' ? 'pending' : 'danger'}>
                {q.data!.confidence === 'high' ? t('Clear') : q.data!.confidence === 'medium' ? t('Please check') : t('Unclear')}
              </Badge>
            </p>
            {q.data!.warnings.length ? (
              <ul className="list-disc rounded-lg bg-pending-soft p-3 pl-7 text-pending">
                {q.data!.warnings.map((w) => <li key={w}>{w}</li>)}
              </ul>
            ) : null}
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5">
              <dt className="text-muted">{t('Supplier')}</dt>
              <dd>{d.supplierName ?? '—'} {d.supplierId ? <Badge tone="positive">{t('Matches an existing supplier')}</Badge> : <Badge tone="neutral">{t('New supplier?')}</Badge>}</dd>
              <dt className="text-muted">GSTIN</dt><dd>{d.supplierGstin ?? '—'}</dd>
              <dt className="text-muted">{t('Bill number')}</dt><dd>{d.billNumber ?? '—'}</dd>
              <dt className="text-muted">{t('Bill date')}</dt><dd>{fmtDate(d.billDate)}</dd>
              <dt className="text-muted">{t('Due date')}</dt><dd>{fmtDate(d.dueDate)}</dd>
              <dt className="text-muted">{t('Tax')}</dt><dd className="num">{d.taxPaise != null ? inr(d.taxPaise, { compactWhole: false }) : '—'}</dd>
              <dt className="text-muted">{t('Total')}</dt><dd className="num font-semibold">{d.totalPaise != null ? inr(d.totalPaise, { compactWhole: false }) : '—'}</dd>
            </dl>
            {d.lines.length ? (
              <table className="w-full text-left">
                <thead className="text-xs text-muted"><tr><th className="py-1">{t('Item')}</th><th>{t('Qty')}</th><th className="text-right">{t('Amount')}</th></tr></thead>
                <tbody className="divide-y divide-line">
                  {d.lines.map((l, i) => (
                    <tr key={i}>
                      <td className="py-1.5">{l.description}{l.hsnCode ? <span className="text-xs text-muted"> · HSN {l.hsnCode}</span> : null}</td>
                      <td>{l.quantity ?? '—'} {l.unit ?? ''}</td>
                      <td className="num text-right">{l.amountPaise != null ? inr(l.amountPaise, { compactWhole: false }) : '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : null}
            <div className="flex justify-end">
              <Button
                variant="secondary"
                onClick={() => {
                  void navigator.clipboard.writeText(copyText).then(() => toast.success(t('Draft copied')));
                }}
              >
                <Copy /> {t('Copy draft')}
              </Button>
            </div>
          </div>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
