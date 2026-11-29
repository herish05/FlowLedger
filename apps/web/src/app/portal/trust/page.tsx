'use client';

import * as React from 'react';
import Link from 'next/link';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Copy, MessageCircle, ShieldCheck } from 'lucide-react';
import { toast } from 'sonner';
import type { TrustEntryEvidenceDto, TrustProfileDto, TrustShareDto } from '@flowledger/contracts';
import { api, ApiError, errorMessage } from '@/lib/api';
import { DISPUTE_REASON_LABELS, dateTime } from '@/lib/utils';
import { PortalShell, usePortalSession } from '@/components/portal';
import { EvidenceTable, LANG_OPTIONS, TrustDisclaimer, TrustProfileView } from '@/components/trust';
import { Badge } from '@/components/status';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Field, Input, Select, Textarea } from '@/components/ui/input';
import { Segmented } from '@/components/ui/misc';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { l, t, tx } from '@/lib/i18n/translate';
import { useLang } from '@/lib/i18n';

interface PortalTrust {
  customerName: string;
  profile: TrustProfileDto;
  accounts: { customerId: string; shopName: string; profile: TrustProfileDto }[];
  entries: TrustEntryEvidenceDto[];
  howItWorks: string[];
}

const DISPUTE_REASONS = ['incorrect_amount', 'wrong_transaction', 'duplicate', 'already_paid', 'incorrect_date', 'incorrect_overdue', 'other'] as const;
const REASON_HELP: Record<string, string> = {
  incorrect_amount: l('The amount is wrong'),
  wrong_transaction: l('I do not recognise this'),
  duplicate: l('It was entered twice'),
  already_paid: l('I paid, but it is not recorded'),
  incorrect_date: l('The due date is wrong'),
  incorrect_overdue: l('It is wrongly shown as overdue'),
  other: l('Something else'),
};
/** Fixed texts the server sends in English; listed here so they are translated for display. */
const SERVER_TEXTS = [
  l('Only entries you confirmed, or that you paid, can count. Entries a shop recorded that you have not confirmed are shown but never counted against you.'),
  l('Anything you dispute stops counting until the shop resolves it.'),
  l('"Late" means paid after the agreed due date plus the shop\'s grace period.'),
  l('Recent months matter most; delays older than one year no longer count.'),
  l('A missed payment promise is never treated as proof that you owe money.'),
  l('I agree to share my FlowLedger TrustScore summary: my score and band, the five factors behind it, on-time payment %, average delay, number of completed and confirmed entries, totals of credit taken and repaid, current outstanding and overdue totals, length of history and number of disputes. Shop names, individual transactions, my phone number and address are NOT shared. I can revoke this at any time. This is not a CIBIL or credit bureau score.'),
];
void SERVER_TEXTS;

export default function PortalTrustPage() {
  const qc = useQueryClient();
  const session = usePortalSession();
  const { lang, setLang } = useLang();
  const q = useQuery({
    queryKey: ['portal', 'trust', lang],
    queryFn: () => api<PortalTrust>('/portal/trust', { query: { lang }, noRedirect: true }),
    retry: false,
  });
  const signedOut = (q.error instanceof ApiError && q.error.status === 401) || session.data === null;
  const [disputing, setDisputing] = React.useState<{ customerId: string; entry: TrustEntryEvidenceDto | null } | null>(null);

  return (
    <PortalShell signedIn={!signedOut} onSignedOut={() => qc.setQueryData(['portal', 'session'], null)}>
      <Link href="/portal" className="mb-3 inline-flex h-10 items-center gap-1.5 text-sm font-medium text-muted hover:text-ink">
        <ArrowLeft className="size-4" aria-hidden /> {t('My accounts')}
      </Link>
      {signedOut ? (
        <p className="rounded-2xl border border-line bg-surface p-6 text-sm">
          <Link className="font-medium text-navy-700 underline" href="/portal">{t('Please sign in with your phone number to see your Trust Profile.')}</Link>
        </p>
      ) : null}
      {q.error && !signedOut ? <p role="alert" className="rounded-lg bg-danger-soft px-3 py-2 text-sm text-danger">{errorMessage(q.error)}</p> : null}
      {q.isLoading ? <div className="h-64 animate-skeleton rounded-2xl bg-navy-100/60" role="status" aria-label={t('Loading')} /> : null}
      {q.data ? (
        <div className="flex flex-col gap-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h1 className="text-xl font-semibold tracking-tight">{t('My Trust Profile')}</h1>
            <Segmented value={lang} onChange={setLang} options={LANG_OPTIONS} label={t('Language')} />
          </div>
          <Tabs defaultValue="profile">
            <TabsList>
              <TabsTrigger value="profile">{t('Profile')}</TabsTrigger>
              <TabsTrigger value="share">{t('Sharing')}</TabsTrigger>
              <TabsTrigger value="views">{t('Who viewed')}</TabsTrigger>
              <TabsTrigger value="disputes">{t('Disputes')}</TabsTrigger>
            </TabsList>
            <TabsContent value="profile" className="mt-4 flex flex-col gap-5">
              <section className="rounded-2xl border border-line bg-surface p-5">
                <TrustProfileView p={q.data.profile} />
              </section>
              <section className="rounded-2xl border border-line bg-surface p-5">
                <h2 className="mb-2 text-base font-semibold">{t('How it works')}</h2>
                <ul className="flex list-disc flex-col gap-1.5 pl-5 text-sm">
                  {q.data.howItWorks.map((h) => <li key={h}>{tx(h)}</li>)}
                </ul>
              </section>
              {q.data.accounts.length ? (
                <section>
                  <h2 className="mb-2 text-base font-semibold">{t('By shop')}</h2>
                  <ul className="flex flex-col gap-2">
                    {q.data.accounts.map((a) => (
                      <li key={a.customerId} className="flex items-center justify-between gap-3 rounded-2xl border border-line bg-surface p-4">
                        <span>
                          <span className="block font-semibold">{a.shopName}</span>
                          <span className="block text-sm text-muted">{a.profile.score === null ? t('Not enough history yet') : `${a.profile.score} · ${a.profile.bandLabel}`}</span>
                        </span>
                        <Button size="sm" variant="secondary" onClick={() => setDisputing({ customerId: a.customerId, entry: null })}>{t('Not my account')}</Button>
                      </li>
                    ))}
                  </ul>
                </section>
              ) : null}
              <section>
                <h2 className="mb-2 text-base font-semibold">{t('My repayment history')}</h2>
                <p className="mb-2 text-sm text-muted">{t('Each entry shows how sure we are it is correct, and whether it counts.')}</p>
                <EvidenceTable
                  entries={q.data.entries}
                  showShop
                  action={(e) => {
                    const acct = q.data!.accounts.find((a) => a.shopName === e.shopName);
                    return e.evidence !== 'disputed' && e.evidence !== 'corrected_or_reversed' && acct ? (
                      <Button size="sm" variant="ghost" onClick={() => setDisputing({ customerId: acct.customerId, entry: e })}>
                        {t('Report a problem')}
                      </Button>
                    ) : null;
                  }}
                />
              </section>
            </TabsContent>
            <TabsContent value="share" className="mt-4"><Sharing /></TabsContent>
            <TabsContent value="views" className="mt-4"><AccessHistory /></TabsContent>
            <TabsContent value="disputes" className="mt-4"><Corrections /></TabsContent>
          </Tabs>
        </div>
      ) : null}
      {disputing ? <DisputeDialog target={disputing} onClose={() => setDisputing(null)} /> : null}
    </PortalShell>
  );
}

function DisputeDialog({ target, onClose }: { target: { customerId: string; entry: TrustEntryEvidenceDto | null }; onClose: () => void }) {
  const qc = useQueryClient();
  const wholeAccount = !target.entry;
  const [reason, setReason] = React.useState<string>(wholeAccount ? 'wrong_customer' : 'incorrect_amount');
  const [message, setMessage] = React.useState('');
  const [ref, setRef] = React.useState('');
  const send = useMutation({
    mutationFn: () =>
      api<{ message: string }>(`/portal/trust/accounts/${target.customerId}/disputes`, {
        method: 'POST',
        noRedirect: true,
        body: { reason, entryId: target.entry?.id, message: message.trim(), evidenceReference: ref.trim() || undefined },
      }),
    onSuccess: (r) => {
      toast.success(r.message);
      void qc.invalidateQueries({ queryKey: ['portal'] });
      onClose();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        title={wholeAccount ? t('This account is not mine') : t('Report a problem with this entry')}
        description={target.entry ? `${target.entry.reference} · ${target.entry.shopName ?? ''}` : t('The shop will check who this account belongs to.')}
      >
        <form
          className="flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (message.trim().length >= 3) send.mutate();
          }}
        >
          {wholeAccount ? null : (
            <Field id="tr-reason" label={t('What is wrong?')}>
              <Select id="tr-reason" value={reason} onChange={(e) => setReason(e.target.value)}>
                {DISPUTE_REASONS.map((r) => <option key={r} value={r}>{tx(REASON_HELP[r])}</option>)}
              </Select>
            </Field>
          )}
          <Field id="tr-msg" label={t('Tell the shop what happened')}>
            <Textarea id="tr-msg" value={message} onChange={(e) => setMessage(e.target.value)} rows={3} maxLength={1000} />
          </Field>
          <Field id="tr-ref" label={t('Proof reference')} optional hint={t('For example a UPI / UTR number or receipt number.')}>
            <Input id="tr-ref" value={ref} onChange={(e) => setRef(e.target.value)} maxLength={120} />
          </Field>
          <p className="text-sm text-muted">{t('While this is open, the entry does not count in your profile. Nothing is deleted: if the shop agrees, it records a correction.')}</p>
          <Button type="submit" loading={send.isPending} disabled={message.trim().length < 3}>{t('Send to the shop')}</Button>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function Sharing() {
  const qc = useQueryClient();
  const { lang } = useLang();
  const shares = useQuery({ queryKey: ['portal', 'trust-shares'], queryFn: () => api<TrustShareDto[]>('/portal/trust/shares', { noRedirect: true }) });
  const [mode, setMode] = React.useState<'business' | 'link'>('business');
  const [code, setCode] = React.useState('');
  const [days, setDays] = React.useState('7');
  const [agree, setAgree] = React.useState(false);
  const [created, setCreated] = React.useState<TrustShareDto | null>(null);
  const cleanCode = code.trim().toUpperCase();
  const preview = useQuery({
    queryKey: ['portal', 'trust-preview', cleanCode],
    queryFn: () => api<{ businessName: string; city: string | null; consentText: string }>('/portal/trust/share-preview', { query: { code: cleanCode }, noRedirect: true }),
    enabled: mode === 'business' && /^[A-Z0-9]{8}$/.test(cleanCode),
    retry: false,
  });
  const n = Number(days);
  const daysValid = Number.isInteger(n) && n >= 1 && n <= 30;
  const create = useMutation({
    mutationFn: () =>
      api<TrustShareDto>('/portal/trust/shares', {
        method: 'POST',
        noRedirect: true,
        body: { target: mode === 'business' ? { type: 'business', code: cleanCode } : { type: 'link' }, expiresInDays: n, consent: true },
      }),
    onSuccess: (s) => {
      setCreated(s);
      setAgree(false);
      setCode('');
      void qc.invalidateQueries({ queryKey: ['portal', 'trust-shares'] });
      toast.success(mode === 'business' ? t('Shared with {name}', { name: s.recipientName ?? '' }) : t('Link created'));
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const revoke = useMutation({
    mutationFn: (id: string) => api(`/portal/trust/shares/${id}/revoke`, { method: 'POST', noRedirect: true }),
    onSuccess: () => {
      toast.success(t('Sharing stopped'));
      void qc.invalidateQueries({ queryKey: ['portal', 'trust-shares'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const consentText = mode === 'business' ? preview.data?.consentText : shares.data?.[0]?.consentText;
  const canCreate = agree && daysValid && (mode === 'link' || !!preview.data);
  return (
    <div className="flex flex-col gap-5">
      <section className="flex flex-col gap-4 rounded-2xl border border-line bg-surface p-5">
        <h2 className="text-base font-semibold">{t('Share my profile')}</h2>
        <p className="text-sm text-muted">{t('Only you decide who sees your profile. You can stop sharing at any time.')}</p>
        <Segmented
          value={mode}
          onChange={(v) => { setMode(v); setCreated(null); }}
          options={[{ value: 'business', label: t('With a shop') }, { value: 'link', label: t('Share a link') }]}
          label={t('How to share')}
        />
        {mode === 'business' ? (
          <Field id="tr-code" label={t("Shop's 8-character code")} hint={t('Ask the shop for their FlowLedger share code.')}>
            <Input id="tr-code" value={code} onChange={(e) => setCode(e.target.value)} maxLength={8} className="uppercase tracking-widest" autoCapitalize="characters" />
          </Field>
        ) : null}
        {mode === 'business' && preview.error ? <p className="text-sm text-danger">{t('No shop has this code. Check it and try again.')}</p> : null}
        {mode === 'business' && preview.data ? (
          <p className="rounded-lg bg-canvas p-3 text-sm">{t('You are sharing with')} <strong>{preview.data.businessName}</strong>{preview.data.city ? `, ${preview.data.city}` : ''}.</p>
        ) : null}
        <Field id="tr-days" label={t('For how many days?')} hint={t('1 to 30 days')}>
          <Input id="tr-days" inputMode="numeric" value={days} onChange={(e) => setDays(e.target.value)} className="w-24" />
        </Field>
        <div className="rounded-lg border border-line p-3 text-sm">
          <p className="mb-1 font-medium">{t('What will be shared')}</p>
          <p className="text-muted">
            {consentText
              ? tx(consentText)
              : t('Your score and band, the five factors, on-time payment %, average delay, number of completed and confirmed entries, totals of credit and repayments, current outstanding and overdue totals, length of history and number of disputes. Shop names, individual transactions, your phone number and address are NOT shared.')}
          </p>
          <p className="mt-1 text-xs text-subtle">
            {lang !== 'en' ? t('The English wording of this consent is the official record.') : null}
          </p>
        </div>
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" className="mt-1 size-4" checked={agree} onChange={(e) => setAgree(e.target.checked)} />
          <span>{t('I agree to share this. I understand it is not a CIBIL or credit bureau score.')}</span>
        </label>
        <Button loading={create.isPending} disabled={!canCreate} onClick={() => create.mutate()}>
          <ShieldCheck /> {mode === 'business' ? t('Share with this shop') : t('Create link')}
        </Button>
        {created?.url ? (
          <div className="flex flex-col gap-2 rounded-lg bg-canvas p-3 text-sm">
            <p className="font-medium">{t('Your link (valid until {date})', { date: dateTime(created.expiresAt) })}</p>
            <p className="break-all text-muted">{created.url}</p>
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="secondary" onClick={() => void navigator.clipboard.writeText(created.url!).then(() => toast.success(t('Link copied')))}>
                <Copy /> {t('Copy')}
              </Button>
              <Button size="sm" variant="secondary" asChild>
                <a href={`https://wa.me/?text=${encodeURIComponent(`My FlowLedger repayment profile: ${created.url}`)}`} target="_blank" rel="noreferrer">
                  <MessageCircle /> WhatsApp
                </a>
              </Button>
            </div>
          </div>
        ) : null}
      </section>
      <section>
        <h2 className="mb-2 text-base font-semibold">{t('Sharing permissions')}</h2>
        {shares.error ? <p className="text-sm text-danger">{errorMessage(shares.error)}</p> : null}
        {shares.data && !shares.data.length ? <p className="text-sm text-muted">{t('You have not shared your profile.')}</p> : null}
        <ul className="flex flex-col gap-2">
          {shares.data?.map((s) => (
            <li key={s.id} className="flex items-center justify-between gap-3 rounded-2xl border border-line bg-surface p-4 text-sm">
              <span>
                <span className="block font-semibold">{s.target === 'business' ? (s.recipientName ?? t('A shop')) : t('Link')}</span>
                <span className="block text-muted">
                  {t('Shared {from} · until {to} · viewed {n} times', { from: dateTime(s.consentedAt), to: dateTime(s.expiresAt), n: s.accessCount })}
                </span>
              </span>
              <span className="flex shrink-0 items-center gap-2">
                <Badge tone={s.status === 'active' ? 'positive' : 'neutral'}>{s.status === 'active' ? t('Active') : s.status === 'expired' ? t('Expired') : t('Stopped')}</Badge>
                {s.status === 'active' ? (
                  <Button size="sm" variant="secondary" loading={revoke.isPending && revoke.variables === s.id} onClick={() => revoke.mutate(s.id)}>{t('Stop sharing')}</Button>
                ) : null}
              </span>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}

function AccessHistory() {
  const q = useQuery({
    queryKey: ['portal', 'trust-access'],
    queryFn: () => api<{ shareId: string; accessedAt: string; via: string; viewer: string }[]>('/portal/trust/access-history', { noRedirect: true }),
  });
  if (q.error) return <p className="text-sm text-danger">{errorMessage(q.error)}</p>;
  if (!q.data) return <p className="text-sm text-muted">{t('Loading…')}</p>;
  if (!q.data.length) return <p className="text-sm text-muted">{t('Nobody has viewed your shared profile.')}</p>;
  return (
    <ul className="divide-y divide-line rounded-2xl border border-line bg-surface text-sm">
      {q.data.map((a, i) => (
        <li key={`${a.shareId}-${i}`} className="flex items-center justify-between px-4 py-3">
          <span className="font-medium">{tx(a.viewer)}</span>
          <span className="text-muted">{dateTime(a.accessedAt)}</span>
        </li>
      ))}
    </ul>
  );
}

interface Correction {
  shopName: string;
  disputeId: string;
  reason: string;
  status: string;
  entryReference: string | null;
  createdAt: string;
  resolvedAt: string | null;
  messages: { from: string; message: string; at: string }[];
}

const STATUS: Record<string, { label: string; tone: 'pending' | 'positive' | 'neutral' | 'info' }> = {
  open: { label: l('Waiting for the shop'), tone: 'pending' },
  under_review: { label: l('Shop is checking'), tone: 'info' },
  resolved_corrected: { label: l('Corrected'), tone: 'positive' },
  resolved_upheld: { label: l('Shop kept the entry'), tone: 'neutral' },
  withdrawn: { label: l('Withdrawn'), tone: 'neutral' },
};

function Corrections() {
  const q = useQuery({ queryKey: ['portal', 'trust-corrections'], queryFn: () => api<Correction[]>('/portal/trust/corrections', { noRedirect: true }) });
  if (q.error) return <p className="text-sm text-danger">{errorMessage(q.error)}</p>;
  if (!q.data) return <p className="text-sm text-muted">{t('Loading…')}</p>;
  if (!q.data.length) return <p className="text-sm text-muted">{t('You have not raised any disputes.')}</p>;
  return (
    <div className="flex flex-col gap-3">
      <TrustDisclaimer text={t('Records are never deleted. When a shop agrees with you, it records a correction, and the history stays visible here.')} />
      <ul className="flex flex-col gap-3">
        {q.data.map((c) => (
          <li key={c.disputeId} className="rounded-2xl border border-line bg-surface p-4 text-sm">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-semibold">{c.shopName}{c.entryReference ? ` · ${c.entryReference}` : ` · ${t('whole account')}`}</span>
              <Badge tone={STATUS[c.status]?.tone ?? 'neutral'}>{tx(STATUS[c.status]?.label ?? c.status)}</Badge>
            </div>
            <p className="mt-1 text-muted">{tx(DISPUTE_REASON_LABELS[c.reason] ?? c.reason)} · {dateTime(c.createdAt)}</p>
            <ul className="mt-2 flex flex-col gap-1.5">
              {c.messages.map((m, i) => (
                <li key={i} className={m.from === 'You' ? '' : 'rounded-lg bg-canvas p-2'}>
                  <span className="font-medium">{m.from === 'You' ? t('You') : t('Shop')}:</span> {m.message}
                </li>
              ))}
            </ul>
          </li>
        ))}
      </ul>
    </div>
  );
}
