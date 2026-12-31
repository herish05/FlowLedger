'use client';

import * as React from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, CheckCircle2, Keyboard, Mic, MicOff, Plus, RotateCcw, Wallet } from 'lucide-react';
import { toast } from 'sonner';
import { VOICE_LANGUAGES, type CreateUdhaarResponse, type VoiceSessionDto } from '@flowledger/contracts';
import { api, ApiError, errorMessage } from '@/lib/api';
import { useOrg } from '@/lib/session';
import { cn, date, inr, paiseToInput, rupeesToPaise } from '@/lib/utils';
import { AckShare } from './ack-share';
import { CustomerPicker, type PickedCustomer } from './customer-picker';
import { Badge } from './status';
import { Button } from './ui/button';
import { Field, Input, Select, Textarea } from './ui/input';
import { t } from '@/lib/i18n/translate';

type Lang = (typeof VOICE_LANGUAGES)[number];

const LANG_LABELS: Record<Lang, string> = { 'pa-IN': 'ਪੰਜਾਬੀ · Punjabi', 'hi-IN': 'हिन्दी · Hindi', 'en-IN': 'English' };
const EXAMPLES: Record<Lang, string> = {
  'pa-IN': 'ਰਾਹੁਲ ਸ਼ਰਮਾ ਦੇ ਖਾਤੇ ਵਿੱਚ 850 ਰੁਪਏ ਦਾ ਉਧਾਰ ਪਾ ਦੇ',
  'hi-IN': 'राहुल शर्मा के खाते में साढ़े आठ सौ रुपये उधार लिख दो',
  'en-IN': 'Add 850 rupees credit to Rahul Sharma',
};
const LANG_KEY = 'fl.voiceLang';

// Minimal typing for the Web Speech API (not in TypeScript's DOM lib).
interface SpeechRecognitionLike {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  maxAlternatives: number;
  onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }> }) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
}
type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

function getRecognition(): SpeechRecognitionCtor | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as { SpeechRecognition?: SpeechRecognitionCtor; webkitSpeechRecognition?: SpeechRecognitionCtor };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

function storedLang(): Lang {
  try {
    const v = window.localStorage.getItem(LANG_KEY);
    if (v && (VOICE_LANGUAGES as readonly string[]).includes(v)) return v as Lang;
  } catch {
    /* storage unavailable */
  }
  return 'pa-IN';
}

/**
 * Voice udhaar entry. Speech is recognised on the device (browser speech recognition) or typed;
 * no audio is uploaded or stored. The server only parses text into a draft, and nothing is recorded
 * until the shopkeeper reviews the draft and presses "Confirm & record".
 */
export function VoiceEntry({ onDone, onOpenPayment }: { onDone: () => void; onOpenPayment: (customerId: string | null) => void }) {
  const { path } = useOrg();
  const [lang, setLang] = React.useState<Lang>('pa-IN');
  const [transcript, setTranscript] = React.useState('');
  const [interim, setInterim] = React.useState('');
  const [listening, setListening] = React.useState(false);
  const [typed, setTyped] = React.useState(false);
  const [micError, setMicError] = React.useState<string | null>(null);
  const [session, setSession] = React.useState<VoiceSessionDto | null>(null);
  const [supported, setSupported] = React.useState(false);
  const recRef = React.useRef<SpeechRecognitionLike | null>(null);

  React.useEffect(() => {
    setLang(storedLang());
    const ok = !!getRecognition();
    setSupported(ok);
    if (!ok) setTyped(true);
    return () => recRef.current?.abort();
  }, []);

  const chooseLang = (l: Lang) => {
    setLang(l);
    try {
      window.localStorage.setItem(LANG_KEY, l);
    } catch {
      /* ignore */
    }
  };

  const parse = useMutation({
    mutationFn: (body: { transcript: string; source: 'device_stt' | 'typed' }) =>
      api<VoiceSessionDto>(path('voice/parse'), { method: 'POST', body: { ...body, language: lang } }),
    onSuccess: setSession,
    onError: (e) => toast.error(errorMessage(e)),
  });

  const start = () => {
    const Ctor = getRecognition();
    if (!Ctor) return;
    setMicError(null);
    setTranscript('');
    setInterim('');
    const rec = new Ctor();
    rec.lang = lang;
    rec.interimResults = true;
    rec.continuous = false;
    rec.maxAlternatives = 1;
    let finalText = '';
    rec.onresult = (e) => {
      let live = '';
      finalText = '';
      for (let i = 0; i < e.results.length; i++) {
        const r = e.results[i]!;
        if (r.isFinal) finalText += r[0]!.transcript;
        else live += r[0]!.transcript;
      }
      setTranscript(finalText.trim());
      setInterim(live);
    };
    rec.onerror = (e) => {
      setMicError(
        e.error === 'not-allowed' || e.error === 'service-not-allowed'
          ? t('Microphone permission was denied. Allow it in your browser settings, or type the entry instead.')
          : e.error === 'no-speech'
            ? t('Nothing was heard. Tap the mic and speak again.')
            : e.error === 'language-not-supported'
              ? t('This browser cannot recognise this language. Type the entry instead.')
              : t('Voice input stopped ({error}). You can type the entry instead.', { error: e.error }),
      );
    };
    rec.onend = () => {
      setListening(false);
      setInterim('');
      recRef.current = null;
      const text = finalText.trim();
      if (text) parse.mutate({ transcript: text, source: 'device_stt' });
    };
    recRef.current = rec;
    try {
      rec.start();
      setListening(true);
    } catch {
      setMicError(t('Could not start the microphone. Type the entry instead.'));
      setTyped(true);
    }
  };
  const stop = () => recRef.current?.stop();

  if (session) {
    return (
      <VoiceReview
        session={session}
        onRestart={() => {
          setSession(null);
          setTranscript('');
        }}
        onDone={onDone}
        onOpenPayment={onOpenPayment}
      />
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <Field id="voice-lang" label={t('Language')}>
        <Select id="voice-lang" value={lang} onChange={(e) => chooseLang(e.target.value as Lang)} disabled={listening}>
          {VOICE_LANGUAGES.map((l) => (
            <option key={l} value={l}>{LANG_LABELS[l]}</option>
          ))}
        </Select>
      </Field>

      {!typed ? (
        <div className="flex flex-col items-center gap-3 py-2 text-center">
          <button
            type="button"
            onClick={listening ? stop : start}
            disabled={parse.isPending}
            aria-pressed={listening}
            aria-label={listening ? t('Stop listening') : t('Start speaking')}
            className={cn(
              'flex size-20 items-center justify-center rounded-full text-white shadow-lg transition-colors disabled:opacity-50',
              listening ? 'animate-pulse bg-danger' : 'bg-navy-900 hover:bg-navy-800',
            )}
          >
            {listening ? <MicOff className="size-9" aria-hidden /> : <Mic className="size-9" aria-hidden />}
          </button>
          <p className="text-sm font-medium" aria-live="polite">
            {parse.isPending ? t('Reading your entry…') : listening ? t('Listening… speak now') : t('Tap the mic and speak')}
          </p>
          <p className="max-w-sm text-sm text-muted">
            {t('For example:')} <span lang={lang} className="text-ink">“{EXAMPLES[lang]}”</span>
          </p>
          {transcript || interim ? (
            <p lang={lang} className="w-full rounded-lg bg-navy-50 px-3 py-2 text-left text-sm" aria-live="polite">
              {transcript} <span className="text-muted">{interim}</span>
            </p>
          ) : null}
          {micError ? <p role="alert" className="text-sm text-danger">{micError}</p> : null}
          <button type="button" onClick={() => setTyped(true)} className="inline-flex min-h-10 items-center gap-1.5 text-sm font-medium text-navy-700">
            <Keyboard className="size-4" aria-hidden /> {t('Type instead')}
          </button>
        </div>
      ) : (
        <form
          className="flex flex-col gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (transcript.trim()) parse.mutate({ transcript: transcript.trim(), source: 'typed' });
          }}
        >
          <Field
            id="voice-text"
            label={t('What should be recorded?')}
            hint={supported ? undefined : t('Voice input isn’t available in this browser. You can use your phone keyboard’s mic button to dictate here.')}
          >
            <Textarea id="voice-text" lang={lang} maxLength={500} value={transcript} onChange={(e) => setTranscript(e.target.value)} placeholder={EXAMPLES[lang]} autoFocus />
          </Field>
          <Button type="submit" loading={parse.isPending} disabled={!transcript.trim()}>
            {t('Read entry')}
          </Button>
          {supported ? (
            <button type="button" onClick={() => setTyped(false)} className="inline-flex min-h-10 items-center justify-center gap-1.5 text-sm font-medium text-navy-700">
              <Mic className="size-4" aria-hidden /> {t('Use the microphone')}
            </button>
          ) : null}
        </form>
      )}

      <p className="text-center text-xs text-muted">
        {t('Speech is recognised by your device. No audio is uploaded or saved. Nothing is recorded until you check and confirm.')}
      </p>
    </div>
  );
}

function VoiceReview({
  session,
  onRestart,
  onDone,
  onOpenPayment,
}: {
  session: VoiceSessionDto;
  onRestart: () => void;
  onDone: () => void;
  onOpenPayment: (customerId: string | null) => void;
}) {
  const { path } = useOrg();
  const qc = useQueryClient();
  const d = session.draft;
  const [customerId, setCustomerId] = React.useState<string | null>(d.selectedCustomerId);
  const [other, setOther] = React.useState<PickedCustomer | null>(null);
  const [amount, setAmount] = React.useState(d.amountPaise !== null ? paiseToInput(d.amountPaise) : '');
  const [description, setDescription] = React.useState(d.description || '');
  const [dueDate, setDueDate] = React.useState(d.dueDate ?? '');
  const [overrideReason, setOverrideReason] = React.useState('');
  const [needsReason, setNeedsReason] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [result, setResult] = React.useState<(CreateUdhaarResponse & { replayed: boolean }) | null>(null);
  const amountPaise = rupeesToPaise(amount);
  const chosenId = customerId === '__other' ? (other?.id ?? null) : customerId;
  const chosenName = customerId === '__other' ? other?.name : d.customerMatches.find((m) => m.id === customerId)?.name;
  const chosenPhone = customerId === '__other' ? (other?.phone ?? null) : null;

  const invalidate = () => {
    for (const k of [['udhaar'], ['customers'], ['dashboard'], ['customer']]) qc.invalidateQueries({ queryKey: k });
  };
  const confirm = useMutation({
    mutationFn: () =>
      api<CreateUdhaarResponse & { replayed: boolean }>(path(`voice/${session.id}/confirm`), {
        method: 'POST',
        body: {
          customerId: chosenId,
          amountPaise,
          description: description.trim(),
          dueDate: dueDate || undefined,
          overrideReason: overrideReason.trim() || undefined,
        },
      }),
    onSuccess: (r) => {
      setResult(r);
      invalidate();
    },
    onError: (e) => {
      if (e instanceof ApiError && e.code === 'CREDIT_LIMIT_OVERRIDE_REQUIRED') setNeedsReason(true);
      setError(errorMessage(e));
    },
  });
  const discard = useMutation({
    mutationFn: () => api<VoiceSessionDto>(path(`voice/${session.id}/cancel`), { method: 'POST' }),
    onSettled: onRestart,
  });

  if (result) {
    return (
      <div className="flex flex-col items-center text-center">
        <div className="flex size-14 items-center justify-center rounded-full bg-positive-soft text-positive">
          <CheckCircle2 className="size-8" aria-hidden />
        </div>
        <p className="mt-3 text-lg font-semibold">{t('Udhaar recorded')}</p>
        <p className="num mt-1 text-3xl font-semibold tracking-tight">{inr(result.entry.amountPaise)}</p>
        <p className="mt-1 text-sm text-muted">{result.entry.customerName} · {result.entry.reference}</p>
        <p className="num mt-3 rounded-lg bg-navy-50 px-3 py-2 text-sm">
          {t('New balance:')} <strong>{inr(result.balanceAfterPaise)}</strong>
          {result.entry.dueDate ? <> · {t('due {date}', { date: date(result.entry.dueDate) })}</> : null}
        </p>
        <p className="mt-3 flex items-center gap-1.5 text-xs text-pending">
          <AlertTriangle className="size-3.5" aria-hidden /> {t('Not yet acknowledged by the customer')}
        </p>
        <div className="mt-5 w-full">
          <AckShare entryId={result.entry.id} customerPhone={chosenPhone} />
        </div>
        <div className="mt-3 flex w-full flex-col gap-2 sm:flex-row">
          <Button variant="secondary" className="flex-1" onClick={onRestart}>
            <Plus /> {t('Speak another')}
          </Button>
          <Button variant="ghost" className="flex-1" onClick={onDone}>{t('Done')}</Button>
        </div>
      </div>
    );
  }

  if (d.transactionType === 'payment') {
    return (
      <div className="flex flex-col gap-4">
        <Heard session={session} />
        <p className="rounded-lg bg-info-soft px-3 py-2 text-sm text-info">
          {t('This sounds like a payment received, not udhaar. Record it as a payment instead.')}{d.amountPaise ? ` (${inr(d.amountPaise)})` : ''}
        </p>
        <Button
          variant="positive"
          onClick={() => {
            discard.mutate();
            onOpenPayment(d.selectedCustomerId);
          }}
        >
          <Wallet /> {t('Record payment')}
        </Button>
        <Button variant="ghost" onClick={() => discard.mutate()}>
          <RotateCcw /> {t('Speak again')}
        </Button>
      </div>
    );
  }

  return (
    <form
      className="flex flex-col gap-4"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        setError(null);
        if (!chosenId) return setError(t('Choose the customer'));
        if (!amountPaise || amountPaise <= 0) return setError(t('Enter the amount, like 850 or 850.50'));
        if (!description.trim()) return setError(t('Add a short description'));
        if (needsReason && !overrideReason.trim()) return setError(t('Give a reason for going over the limit'));
        confirm.mutate();
      }}
    >
      <Heard session={session} />

      {d.prompts.length || d.issues.length ? (
        <ul className="flex flex-col gap-1 rounded-lg bg-pending-soft px-3 py-2 text-sm text-pending" role="status">
          {(d.prompts.length ? d.prompts : d.issues).map((p) => (
            <li key={p} className="flex items-start gap-2">
              <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden /> {p}
            </li>
          ))}
        </ul>
      ) : null}

      <fieldset>
        <legend className="mb-1.5 text-sm font-medium">{t('Customer')}</legend>
        {d.customerMatches.length ? (
          <div className="flex flex-col gap-2">
            {d.customerMatches.map((m) => (
              <label
                key={m.id}
                className={cn('flex min-h-12 cursor-pointer items-center justify-between gap-3 rounded-xl border px-3 py-2 text-sm', customerId === m.id ? 'border-navy-900 bg-navy-50' : 'border-line')}
              >
                <span className="flex items-center gap-3">
                  <input type="radio" name="voice-customer" className="size-5 accent-navy-900" checked={customerId === m.id} onChange={() => setCustomerId(m.id)} />
                  <span className="font-medium">{m.name}</span>
                </span>
                <span className="num text-muted">{t('Balance {amount}', { amount: inr(m.balancePaise) })}</span>
              </label>
            ))}
          </div>
        ) : (
          <p className="text-sm text-muted">{d.customerQuery ? t('No customer matches “{query}”.', { query: d.customerQuery }) : t('No customer name was heard.')}</p>
        )}
        <label className={cn('mt-2 flex min-h-12 cursor-pointer items-center gap-3 rounded-xl border px-3 py-2 text-sm', customerId === '__other' ? 'border-navy-900 bg-navy-50' : 'border-line')}>
          <input type="radio" name="voice-customer" className="size-5 accent-navy-900" checked={customerId === '__other'} onChange={() => setCustomerId('__other')} />
          <span className="font-medium">{d.customerMatches.length ? t('Someone else') : t('Choose a customer')}</span>
        </label>
        {customerId === '__other' ? (
          <div className="mt-2">
            <CustomerPicker id="voice-other" value={other} onChange={setOther} autoFocus />
          </div>
        ) : null}
        {d.requiresCustomerSelection && customerId === null ? (
          <p className="mt-1.5 text-xs text-pending">{t('More than one customer could match, or the match wasn’t clear. Please choose.')}</p>
        ) : null}
      </fieldset>

      {d.amountCandidates.length > 1 ? (
        <fieldset>
          <legend className="mb-1.5 text-sm font-medium">{t('Which amount did you mean?')}</legend>
          <div className="flex flex-wrap gap-2">
            {d.amountCandidates.map((c) => {
              const active = amountPaise === c;
              return (
                <button
                  key={c}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setAmount(paiseToInput(c))}
                  className={cn('num h-10 rounded-full border px-4 text-sm font-medium', active ? 'border-navy-900 bg-navy-900 text-white' : 'border-line bg-surface hover:bg-navy-50')}
                >
                  {inr(c)}
                </button>
              );
            })}
          </div>
        </fieldset>
      ) : null}

      <Field id="voice-amount" label={t('Amount')}>
        <div className="relative">
          <span className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-lg font-semibold text-subtle">₹</span>
          <Input id="voice-amount" inputMode="decimal" className="num h-12 pl-8 text-xl font-semibold" value={amount} onChange={(e) => setAmount(e.target.value)} />
        </div>
      </Field>
      <Field id="voice-desc" label={t('Description')}>
        <Input id="voice-desc" maxLength={200} value={description} onChange={(e) => setDescription(e.target.value)} placeholder={t('e.g. Grocery purchase')} />
      </Field>
      <Field id="voice-due" label={t('Expected payment')} optional>
        <Input id="voice-due" type="date" value={dueDate} onChange={(e) => setDueDate(e.target.value)} />
      </Field>
      {needsReason ? (
        <Field id="voice-override" label={t('Reason to go over the limit')} hint={t('This is saved in the audit log.')}>
          <Input id="voice-override" value={overrideReason} onChange={(e) => setOverrideReason(e.target.value)} />
        </Field>
      ) : null}

      {error ? <p role="alert" className="rounded-lg bg-danger-soft px-3 py-2 text-sm text-danger">{error}</p> : null}

      <Button type="submit" size="lg" loading={confirm.isPending}>
        {amountPaise && chosenName ? t('Confirm & record {amount} for {name}', { amount: inr(amountPaise), name: chosenName }) : t('Confirm & record')}
      </Button>
      <Button type="button" variant="ghost" loading={discard.isPending} onClick={() => discard.mutate()}>
        <RotateCcw /> {t('Discard and speak again')}
      </Button>
    </form>
  );
}

function Heard({ session }: { session: VoiceSessionDto }) {
  const d = session.draft;
  const tone = d.confidence === 'high' ? 'positive' : d.confidence === 'medium' ? 'pending' : 'danger';
  return (
    <div className="rounded-xl border border-line p-3">
      <div className="flex items-center justify-between gap-2">
        <p className="text-xs font-medium tracking-wide text-muted uppercase">{t('You said')}</p>
        <Badge tone={tone}>{d.confidence === 'high' ? t('Clear') : d.confidence === 'medium' ? t('Please check') : t('Unclear')}</Badge>
      </div>
      <p lang={session.language} className="mt-1 text-[15px]">“{session.transcript}”</p>
      {d.items.length ? (
        <p className="mt-1 text-xs text-muted">{t('Items heard:')} {d.items.map((i) => `${i.name} ${i.quantity}${i.unit ? ` ${i.unit}` : ''}`).join(', ')}</p>
      ) : null}
    </div>
  );
}
