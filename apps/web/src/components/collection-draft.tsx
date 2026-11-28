'use client';

import * as React from 'react';
import { useMutation } from '@tanstack/react-query';
import { Copy, MessageCircle, RefreshCw } from 'lucide-react';
import { toast } from 'sonner';
import type { CollectionDraftDto } from '@flowledger/contracts';
import { api, errorMessage } from '@/lib/api';
import { useOrg } from '@/lib/session';
import { Button } from './ui/button';
import { Field, Select, Textarea } from './ui/input';
import { l, t, tx } from '@/lib/i18n/translate';

type Language = 'en' | 'hi' | 'pa';
type Tone = 'friendly' | 'firm';

const LANGS: { value: Language; label: string }[] = [
  { value: 'en', label: l('English') },
  { value: 'hi', label: 'हिन्दी (Hindi)' },
  { value: 'pa', label: 'ਪੰਜਾਬੀ (Punjabi)' },
];

/** wa.me needs the number with country code and no "+". */
const waLink = (phone: string, text: string) => `https://wa.me/${phone.replace(/\D/g, '')}?text=${encodeURIComponent(text)}`;

/**
 * A reminder draft built from the ledger. The shopkeeper reviews and edits it, then sends it themselves.
 */
export function CollectionDraft({ customerId, phone, defaultLanguage }: { customerId: string; phone: string | null; defaultLanguage?: Language }) {
  const { path } = useOrg();
  const [language, setLanguage] = React.useState<Language>(defaultLanguage ?? 'en');
  const [tone, setTone] = React.useState<Tone>('friendly');
  const [draft, setDraft] = React.useState<CollectionDraftDto | null>(null);
  const [text, setText] = React.useState('');
  const [error, setError] = React.useState<string | null>(null);

  const make = useMutation({
    mutationFn: () => api<CollectionDraftDto>(path('assistant/collection-draft'), { method: 'POST', body: { customerId, language, tone } }),
    onSuccess: (d) => {
      setDraft(d);
      setText(d.message);
      setError(null);
    },
    onError: (e) => {
      setDraft(null);
      setError(errorMessage(e));
    },
  });

  // Draft on open and whenever the language or tone changes.
  const { mutate } = make;
  React.useEffect(() => {
    mutate();
  }, [language, tone, mutate]);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      toast.success(t('Message copied'));
    } catch {
      toast.error(t('Could not copy. Select the text and copy it.'));
    }
  };

  return (
    <div className="flex flex-col gap-4">
      <p className="rounded-lg bg-pending-soft px-3 py-2 text-sm text-pending">
        {t('Review before sending. FlowLedger does not send this automatically.')}
      </p>
      <div className="grid grid-cols-2 gap-3">
        <Field id="draft-lang" label={t('Language')}>
          <Select id="draft-lang" value={language} onChange={(e) => setLanguage(e.target.value as Language)}>
            {LANGS.map((l) => <option key={l.value} value={l.value}>{tx(l.label)}</option>)}
          </Select>
        </Field>
        <Field id="draft-tone" label={t('Tone')}>
          <Select id="draft-tone" value={tone} onChange={(e) => setTone(e.target.value as Tone)}>
            <option value="friendly">{t('Friendly')}</option>
            <option value="firm">{t('Firm (polite, with a date)')}</option>
          </Select>
        </Field>
      </div>
      {error ? <p role="alert" className="rounded-lg bg-danger-soft px-3 py-2 text-sm text-danger">{error}</p> : null}
      {draft ? (
        <>
          <Field id="draft-text" label={t('Message')} hint={t('Edit anything you like. Only facts from your ledger are filled in.')}>
            <Textarea id="draft-text" rows={6} value={text} onChange={(e) => setText(e.target.value)} />
          </Field>
          {draft.facts.length ? (
            <p className="text-xs text-muted">Based on: {draft.facts.map((f) => `${f.label} ${f.value}`).join(' · ')}</p>
          ) : null}
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="secondary" onClick={copy}><Copy /> {t('Copy')}</Button>
            {draft.canSend && phone ? (
              <Button asChild variant="positive">
                <a href={waLink(phone, text)} target="_blank" rel="noopener noreferrer"><MessageCircle /> {t('Open in WhatsApp')}</a>
              </Button>
            ) : null}
            <Button type="button" variant="ghost" onClick={() => make.mutate()} loading={make.isPending}><RefreshCw /> {t('Reset text')}</Button>
          </div>
          {!draft.canSend ? (
            <p className="text-sm text-muted">Sending from here is off: {draft.cannotSendReason}. You can still copy the message.</p>
          ) : null}
        </>
      ) : make.isPending ? <p className="text-sm text-muted">{t('Preparing a draft…')}</p> : null}
    </div>
  );
}
