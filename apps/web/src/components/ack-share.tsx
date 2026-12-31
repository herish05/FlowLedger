'use client';

import * as React from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Check, Copy, Link2, Link2Off, MessageCircle, QrCode, Share2 } from 'lucide-react';
import { toast } from 'sonner';
import type { AckLinkResponse } from '@flowledger/contracts';
import { api, errorMessage } from '@/lib/api';
import { useOrg } from '@/lib/session';
import { dateTime } from '@/lib/utils';
import { Button } from './ui/button';
import { t } from '@/lib/i18n/translate';

/** Create a secure acknowledgement link and share it via WhatsApp, the native share sheet or copy. */
export function AckShare({ entryId, customerPhone }: { entryId: string; customerPhone: string | null }) {
  const { path, can } = useOrg();
  const qc = useQueryClient();
  const [link, setLink] = React.useState<AckLinkResponse | null>(null);
  const [copied, setCopied] = React.useState(false);
  const [showQr, setShowQr] = React.useState(true);
  const revoke = useMutation({
    mutationFn: () => api<{ revoked: number }>(path(`udhaar/${entryId}/ack/revoke`), { method: 'POST' }),
    onSuccess: (r) => {
      setLink(null);
      toast.success(r.revoked ? t('Link disabled. It can no longer be used.') : t('No active link to disable'));
      qc.invalidateQueries({ queryKey: ['udhaar', entryId] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const create = useMutation({
    mutationFn: () => api<AckLinkResponse>(path(`udhaar/${entryId}/ack/link`), { method: 'POST' }),
    onSuccess: (l) => {
      setLink(l);
      qc.invalidateQueries({ queryKey: ['udhaar', entryId] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  if (!can('acknowledgements.send')) return null;

  if (!link) {
    return (
      <Button className="w-full" onClick={() => create.mutate()} loading={create.isPending}>
        <Link2 /> {t('Share acknowledgement link')}
      </Button>
    );
  }

  const waNumber = customerPhone ? customerPhone.replace(/^\+/, '') : '';
  const waHref = `https://wa.me/${waNumber}?text=${encodeURIComponent(link.shareText)}`;
  const canNativeShare = typeof navigator !== 'undefined' && typeof navigator.share === 'function';

  return (
    <div className="rounded-xl border border-line p-3 text-left">
      <p className="text-sm font-medium">{t('Secure link ready')}</p>
      <p className="mt-0.5 text-xs text-muted">{t('Works once for a response · expires {when} · creating a new link disables this one', { when: dateTime(link.expiresAt) })}</p>
      {showQr ? (
        <figure className="mt-3 flex flex-col items-center rounded-lg border border-line bg-white p-3">
          {/* eslint-disable-next-line @next/next/no-img-element -- inline SVG data URL from the API */}
          <img src={link.qrSvgDataUrl} alt={t('QR code for the acknowledgement link')} width={200} height={200} className="size-48" />
          <figcaption className="mt-2 text-center text-xs text-muted">{t('At the counter: the customer scans this with their phone camera, checks the entry and confirms it themselves.')}</figcaption>
        </figure>
      ) : null}
      <div className="mt-3 grid gap-2 sm:grid-cols-3">
        <Button asChild variant="positive">
          <a href={waHref} target="_blank" rel="noopener noreferrer">
            <MessageCircle /> {t('WhatsApp')}
          </a>
        </Button>
        <Button
          variant="secondary"
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(link.url);
              setCopied(true);
              toast.success(t('Link copied'));
              setTimeout(() => setCopied(false), 2000);
            } catch {
              toast.error(t('Could not copy. Long-press the link to copy it.'));
            }
          }}
        >
          {copied ? <Check /> : <Copy />} {t('Copy link')}
        </Button>
        {canNativeShare ? (
          <Button
            variant="secondary"
            onClick={() => navigator.share({ text: link.shareText }).catch(() => undefined)}
          >
            <Share2 /> {t('Share')}
          </Button>
        ) : null}
      </div>
      <p className="mt-2 truncate text-xs text-subtle" title={link.url}>
        {link.url}
      </p>
      <div className="mt-2 flex flex-wrap gap-2">
        <Button size="sm" variant="ghost" onClick={() => setShowQr((v) => !v)} aria-pressed={showQr}>
          <QrCode /> {showQr ? t('Hide QR code') : t('Show QR code')}
        </Button>
        <Button size="sm" variant="ghost" loading={revoke.isPending} onClick={() => revoke.mutate()}>
          <Link2Off /> {t('Disable link')}
        </Button>
      </div>
    </div>
  );
}
