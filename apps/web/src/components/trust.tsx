'use client';

import * as React from 'react';
import Link from 'next/link';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowDownRight, ArrowUpRight, Copy, Info, Minus, ShieldAlert } from 'lucide-react';
import { toast } from 'sonner';
import type { OrgSettings, TrustEntryEvidenceDto, TrustProfileDto } from '@flowledger/contracts';
import { api, errorMessage } from '@/lib/api';
import { useOrg } from '@/lib/session';
import { cn, date, dateTime, inr } from '@/lib/utils';
import { Badge } from './status';
import { Button } from './ui/button';
import { Field, Input } from './ui/input';
import { Card, CardHeader, ErrorPanel, Segmented, SkeletonRows } from './ui/misc';
import { l, t, tx } from '@/lib/i18n/translate';
import { useLang } from '@/lib/i18n';

export type TrustLang = 'en' | 'hi' | 'pa';
export const LANG_OPTIONS: { value: TrustLang; label: string }[] = [
  { value: 'en', label: l('English') },
  { value: 'hi', label: 'हिन्दी' },
  { value: 'pa', label: 'ਪੰਜਾਬੀ' },
];

/** Fixed texts the server sends in English; listed so they can be shown translated. */
const SERVER_TEXTS = [
  l('FlowLedger TrustScore is an informational repayment profile based only on records kept in FlowLedger. It is not a CIBIL score or any credit bureau score, it does not affect your CIBIL score, and it does not guarantee future repayment or credit approval.'),
  l('Weighted factors: paying on time 40%, regular repayments 20%, overdue amount now 20%, keeping promises 5%, length of history 15%. Only customer-acknowledged or payment-verified entries count; disputed, reversed and unconfirmed entries never count. Late = after due date + grace. Delays older than 365 days are ignored; 183-365 days count half. No score below 3 qualifying events or 60 days of history.'),
  l('Corrected or reversed by the shop: not counted.'),
  l('Under dispute: not counted until the dispute is resolved.'),
  l('Recorded by the shop but not confirmed by the customer: shown, never counted against anyone.'),
  l('No agreed due date: punctuality cannot be judged.'),
  l('Settled by a return: neutral.'),
  l('Older than 12 months: no longer counted.'),
  l('Between 6 and 12 months old: counted at half weight.'),
  l('An informational tool to support your own decision. It does not approve credit or guarantee repayment.'),
  l('History is shorter than 60 days.'),
];
void SERVER_TEXTS;

const BAND_TONE: Record<NonNullable<TrustProfileDto['band']>, string> = {
  excellent: 'text-positive',
  good: 'text-positive',
  fair: 'text-pending',
  needs_attention: 'text-danger',
};

export const EVIDENCE: Record<TrustEntryEvidenceDto['evidence'], { label: string; tone: 'neutral' | 'positive' | 'info' | 'danger' | 'pending' }> = {
  recorded_by_business: { label: l('Recorded by shop'), tone: 'neutral' },
  customer_acknowledged: { label: l('Customer confirmed'), tone: 'positive' },
  payment_verified: { label: l('Paid'), tone: 'info' },
  disputed: { label: l('Disputed'), tone: 'danger' },
  corrected_or_reversed: { label: l('Corrected'), tone: 'pending' },
};

const OUTCOME: Record<TrustEntryEvidenceDto['outcome'], string> = {
  on_time: l('Paid on time'),
  late: l('Paid late'),
  open_not_due: l('Not due yet'),
  open_overdue: l('Overdue'),
  not_applicable: '—',
};

export function TrustDisclaimer({ text, className }: { text: string; className?: string }) {
  return (
    <p className={cn('flex gap-2 rounded-lg bg-info-soft p-3 text-sm text-info', className)}>
      <Info className="mt-0.5 size-4 shrink-0" aria-hidden />
      <span>{tx(text)}</span>
    </p>
  );
}

function ScoreBlock({ p }: { p: TrustProfileDto }) {
  if (p.score === null) {
    return (
      <div className="rounded-xl border border-line p-4">
        <p className="text-lg font-semibold">{t('No score yet')}</p>
        <p className="mt-1 text-sm text-muted">{tx(p.insufficientReason)}</p>
      </div>
    );
  }
  return (
    <div className="flex items-center gap-4 rounded-xl border border-line p-4">
      <div className="relative grid size-20 shrink-0 place-items-center" aria-hidden>
        <svg viewBox="0 0 36 36" className="size-20 -rotate-90">
          <circle cx="18" cy="18" r="15.9" fill="none" stroke="var(--color-line)" strokeWidth="3" />
          <circle cx="18" cy="18" r="15.9" fill="none" stroke="currentColor" strokeWidth="3" strokeDasharray={`${p.score} 100`} className={p.band ? BAND_TONE[p.band] : ''} />
        </svg>
        <span className="num absolute text-xl font-bold">{p.score}</span>
      </div>
      <div>
        <p className="text-sm text-muted">{t('TrustScore (out of 100)')}</p>
        <p className={cn('text-2xl font-semibold', p.band ? BAND_TONE[p.band] : '')}>{p.bandLabel}</p>
        <p className="sr-only">{t('Score {n} out of 100', { n: p.score })}</p>
      </div>
    </div>
  );
}

function FactorList({ p }: { p: TrustProfileDto }) {
  return (
    <ul className="flex flex-col gap-3">
      {p.factors.map((f) => {
        const pct = Math.round(f.value * 100);
        const Icon = f.direction === 'positive' ? ArrowUpRight : f.direction === 'needs_improvement' ? ArrowDownRight : Minus;
        return (
          <li key={f.key} className="rounded-lg border border-line p-3">
            <div className="flex items-center justify-between gap-2">
              <p className="flex items-center gap-1.5 font-medium">
                <Icon className={cn('size-4', f.direction === 'positive' ? 'text-positive' : f.direction === 'needs_improvement' ? 'text-danger' : 'text-muted')} aria-hidden />
                {f.name}
              </p>
              <span className="text-xs text-muted">{t('{n}% of score', { n: f.weightPct })}</span>
            </div>
            <div className="mt-2 h-2 rounded-full bg-navy-50" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} aria-label={f.name}>
              <div className={cn('h-full rounded-full', f.direction === 'positive' ? 'bg-positive' : f.direction === 'needs_improvement' ? 'bg-danger' : 'bg-pending')} style={{ width: `${pct}%` }} />
            </div>
            <p className="mt-2 text-sm">{f.explanation}</p>
            <p className="mt-1 text-sm text-muted">{f.howToImprove}</p>
          </li>
        );
      })}
    </ul>
  );
}

function MetricsGrid({ p }: { p: TrustProfileDto }) {
  const m = p.metrics;
  const months = Math.round(m.historyDays / 30);
  const items: [string, string][] = [
    [t('Paid on time'), m.onTimePct === null ? '—' : `${m.onTimePct}%`],
    [t('Average delay'), m.averageDelayDays === null ? '—' : t('{n} days', { n: m.averageDelayDays })],
    [t('Outstanding'), inr(m.outstandingPaise)],
    [t('Overdue (confirmed)'), inr(m.overduePaise)],
    [t('Credit taken'), inr(m.totalCreditPaise)],
    [t('Repaid'), inr(m.totalRepaidPaise)],
    [t('Confirmed entries'), String(m.acknowledgedEntries)],
    [t('Completed entries'), String(m.completedEntries)],
    [t('Promises kept / missed'), `${m.promisesFulfilled} / ${m.promisesMissed}`],
    [t('History'), months < 1 ? t('Less than a month') : months === 1 ? t('1 month') : t('{n} months', { n: months })],
    [t('Disputed entries'), String(m.disputedEntries)],
  ];
  return (
    <div>
      <dl className="grid grid-cols-2 gap-x-4 gap-y-3 text-sm sm:grid-cols-3">
        {items.map(([k, v]) => (
          <div key={k}>
            <dt className="text-muted">{k}</dt>
            <dd className="num font-semibold">{v}</dd>
          </div>
        ))}
      </dl>
      {m.unconfirmedOverduePaise > 0 ? (
        <p className="mt-3 rounded-lg bg-canvas p-3 text-sm text-muted">
          {t('{amount} overdue is not confirmed by the customer — not counted.', { amount: inr(m.unconfirmedOverduePaise) })}
        </p>
      ) : null}
    </div>
  );
}

function TrendChart({ p }: { p: TrustProfileDto }) {
  const data = p.metrics.monthly;
  const max = Math.max(1, ...data.flatMap((m) => [m.creditPaise, m.repaidPaise]));
  const w = 24;
  return (
    <figure>
      <figcaption className="mb-2 flex flex-wrap items-center gap-3 text-xs text-muted">
        <span>{t('Last 12 months')}</span>
        <span className="flex items-center gap-1"><span className="inline-block size-2.5 rounded-sm bg-navy-700" />{t('Credit taken')}</span>
        <span className="flex items-center gap-1"><span className="inline-block size-2.5 rounded-sm bg-positive" />{t('Repaid')}</span>
      </figcaption>
      <svg viewBox={`0 0 ${data.length * w} 80`} className="h-24 w-full" role="img" aria-label={t('Monthly credit taken and repaid for the last 12 months')}>
        {data.map((m, i) => {
          const c = (m.creditPaise / max) * 70;
          const r = (m.repaidPaise / max) * 70;
          return (
            <g key={m.month}>
              <rect x={i * w + 3} y={75 - c} width={8} height={c} className="fill-navy-700" rx={1} />
              <rect x={i * w + 12} y={75 - r} width={8} height={r} className="fill-positive" rx={1} />
            </g>
          );
        })}
      </svg>
      <table className="sr-only">
        <tbody>
          {data.map((m) => (
            <tr key={m.month}><td>{m.month}</td><td>{inr(m.creditPaise)}</td><td>{inr(m.repaidPaise)}</td></tr>
          ))}
        </tbody>
      </table>
    </figure>
  );
}

/** Full profile rendering (shop, portal and shared links). */
export function TrustProfileView({ p, compact = false }: { p: TrustProfileDto; compact?: boolean }) {
  return (
    <div className="flex flex-col gap-5">
      <ScoreBlock p={p} />
      <TrustDisclaimer text={p.disclaimer} />
      <section>
        <h3 className="mb-2 text-sm font-semibold">{t('What shapes this profile')}</h3>
        <FactorList p={p} />
      </section>
      <section>
        <h3 className="mb-2 text-sm font-semibold">{t('Repayment summary')}</h3>
        <MetricsGrid p={p} />
      </section>
      {compact ? null : <TrendChart p={p} />}
      <p className="text-xs text-muted">
        {t('Methodology {v} · calculated {date}', { v: p.methodologyVersion, date: dateTime(p.calculatedAt) })}
        {p.methodology ? <span className="block">{tx(p.methodology)}</span> : null}
      </p>
    </div>
  );
}

export function EvidenceTable({ entries, showShop = false, action }: { entries: TrustEntryEvidenceDto[]; showShop?: boolean; action?: (e: TrustEntryEvidenceDto) => React.ReactNode }) {
  if (!entries.length) return <p className="text-sm text-muted">{t('No entries yet.')}</p>;
  return (
    <ul className="divide-y divide-line rounded-lg border border-line text-sm">
      {entries.map((e) => (
        <li key={e.id} className="flex flex-col gap-1 px-3 py-2.5 sm:flex-row sm:items-start sm:justify-between">
          <div className="min-w-0">
            <p className="font-medium">
              {e.reference} · <span className="num">{inr(e.amountPaise)}</span>
              {showShop && e.shopName ? <span className="font-normal text-muted"> · {e.shopName}</span> : null}
            </p>
            <p className="text-xs text-muted">
              {date(e.date)}{e.dueDate ? ` · ${t('due {date}', { date: date(e.dueDate) })}` : ''} · {tx(OUTCOME[e.outcome])}
              {e.delayDays ? ` (${t('{n} days after due date', { n: e.delayDays })})` : ''}
            </p>
            {e.note ? <p className="text-xs text-muted">{tx(e.note)}</p> : null}
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-1.5">
            <Badge tone={EVIDENCE[e.evidence].tone}>{tx(EVIDENCE[e.evidence].label)}</Badge>
            <Badge tone={e.counted ? 'info' : 'neutral'}>{e.counted ? (e.weight < 1 ? t('Counted (half)') : t('Counted')) : t('Not counted')}</Badge>
            {action?.(e)}
          </div>
        </li>
      ))}
    </ul>
  );
}

// ------------------------------------------------------------------ shop: customer tab

interface CustomerTrustResponse {
  profile: TrustProfileDto;
  entries: TrustEntryEvidenceDto[];
  graceDays: number;
  scope: string;
  sharedWithYou: { shareId: string; sharedAt: string; expiresAt: string }[];
  notice: string;
}

export function CustomerTrustTab({ customerId }: { customerId: string }) {
  const { path, can } = useOrg();
  const { lang, setLang } = useLang();
  const q = useQuery({
    queryKey: ['trust', customerId, lang],
    queryFn: () => api<CustomerTrustResponse>(path(`customers/${customerId}/trust`), { query: { lang } }),
  });
  if (q.error) return <ErrorPanel message={errorMessage(q.error)} onRetry={() => q.refetch()} />;
  if (!q.data) return <SkeletonRows rows={5} />;
  const r = q.data;
  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-muted">
          {t('From this shop’s records only · grace period {n} days', { n: r.graceDays })}
        </p>
        <Segmented value={lang} onChange={setLang} options={LANG_OPTIONS} label={t('Language')} />
      </div>
      <p className="flex gap-2 rounded-lg bg-pending-soft p-3 text-sm text-pending">
        <ShieldAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
        {tx(r.notice)}
      </p>
      <TrustProfileView p={r.profile} />
      {r.sharedWithYou.length && can('customers.manage_credit') ? (
        <section>
          <h3 className="mb-2 text-sm font-semibold">{t('Shared with you by this customer')}</h3>
          <ul className="flex flex-col gap-2 text-sm">
            {r.sharedWithYou.map((s) => (
              <li key={s.shareId} className="flex items-center justify-between rounded-lg border border-line px-3 py-2">
                <span>{t('Shared {from} · until {to}', { from: dateTime(s.sharedAt), to: dateTime(s.expiresAt) })}</span>
                <Link className="font-medium text-navy-700 underline" href={`/trust/shared?open=${s.shareId}`}>{t('View')}</Link>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      <section>
        <h3 className="mb-2 text-sm font-semibold">{t('Entries and how they count')}</h3>
        <EvidenceTable entries={r.entries} />
      </section>
    </div>
  );
}

// ------------------------------------------------------------------ shop: settings card

export function TrustSettingsCard() {
  const { orgId, settings, can } = useOrg();
  const qc = useQueryClient();
  const [grace, setGrace] = React.useState('');
  React.useEffect(() => {
    if (settings) setGrace(String(settings.trustGraceDays ?? 3));
  }, [settings]);
  const save = useMutation({
    mutationFn: (days: number) => api<OrgSettings>(`/orgs/${orgId}`, { method: 'PATCH', body: { trustGraceDays: days } }),
    onSuccess: (s) => {
      qc.setQueryData(['org', orgId], s);
      void qc.invalidateQueries({ queryKey: ['trust'] });
      toast.success(t('Grace period saved'));
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  if (!settings) return null;
  const editable = can('settings.manage');
  const n = Number(grace);
  const valid = Number.isInteger(n) && n >= 0 && n <= 15;
  return (
    <Card>
      <CardHeader title={t('TrustScore')} description={t('A transparent repayment profile built from your records. It is not a CIBIL or credit bureau score.')} />
      <div className="flex flex-col gap-4 px-5 pb-5 text-sm">
        <form
          className="flex flex-wrap items-end gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (valid) save.mutate(n);
          }}
        >
          <Field id="trust-grace" label={t('Grace period (days)')} hint={t('Payments made this many days after the due date still count as on time (0–15).')} error={grace && !valid ? t('Enter 0 to 15') : undefined}>
            <Input id="trust-grace" inputMode="numeric" value={grace} onChange={(e) => setGrace(e.target.value)} disabled={!editable} className="w-28" />
          </Field>
          {editable ? <Button type="submit" loading={save.isPending} disabled={!valid}>{t('Save')}</Button> : null}
        </form>
        {settings.trustShareCode ? (
          <div className="rounded-lg bg-canvas p-3">
            <p className="text-muted">{t('Your business share code')}</p>
            <p className="mt-1 flex items-center gap-2">
              <span className="num text-xl font-bold tracking-widest">{settings.trustShareCode}</span>
              <Button
                size="sm"
                variant="ghost"
                aria-label={t('Copy share code')}
                onClick={() => void navigator.clipboard.writeText(settings.trustShareCode!).then(() => toast.success(t('Code copied')))}
              >
                <Copy />
              </Button>
            </p>
            <p className="mt-1 text-muted">{t('Customers can enter this code in their FlowLedger portal to share their repayment profile with you.')}</p>
          </div>
        ) : null}
      </div>
    </Card>
  );
}
