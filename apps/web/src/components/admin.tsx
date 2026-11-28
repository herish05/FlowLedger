'use client';

import * as React from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import type {
  AbuseReportDto,
  AdminHealthDto,
  AdminOrgDto,
  AdminUserDto,
  FeatureFlagDto,
  Paginated,
  PlanDto,
  ReceivablesAgingDto,
  SupportGrantDto,
} from '@flowledger/contracts';
import { api, errorMessage } from '@/lib/api';
import { cn, dateTime, inr } from '@/lib/utils';
import { Badge } from './status';
import { Button } from './ui/button';
import { Dialog, DialogContent } from './ui/dialog';
import { Field, Input, Select, Textarea } from './ui/input';
import { Card, CardHeader, EmptyState, ErrorPanel, Segmented, SkeletonRows, Stat } from './ui/misc';

export type AdminRole = 'support' | 'superadmin';
const A = (p: string) => `/admin/${p}`;

function useDebounced<T>(v: T, ms = 300) {
  const [d, setD] = React.useState(v);
  React.useEffect(() => {
    const t = setTimeout(() => setD(v), ms);
    return () => clearTimeout(t);
  }, [v, ms]);
  return d;
}

/** A small dialog asking for the reason that goes into the platform audit log. */
function ReasonDialog({
  title,
  description,
  confirmLabel,
  danger,
  onConfirm,
  onClose,
  loading,
  children,
  minLength = 5,
}: {
  title: string;
  description?: string;
  confirmLabel: string;
  danger?: boolean;
  onConfirm: (reason: string) => void;
  onClose: () => void;
  loading?: boolean;
  children?: React.ReactNode;
  minLength?: number;
}) {
  const [reason, setReason] = React.useState('');
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent title={title} description={description}>
        <form
          className="flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (reason.trim().length >= minLength) onConfirm(reason.trim());
          }}
        >
          {children}
          <Field id="adm-reason" label="Reason" hint="Recorded in the platform audit log.">
            <Textarea id="adm-reason" rows={3} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} />
          </Field>
          <Button type="submit" variant={danger ? 'danger' : 'primary'} loading={loading} disabled={reason.trim().length < minLength}>
            {confirmLabel}
          </Button>
        </form>
      </DialogContent>
    </Dialog>
  );
}

// ------------------------------------------------------------------ overview

interface Usage {
  totals: { organizations: number; activeOrganizations: number; organizationsActiveLast30Days: number; customers: number; users: number; usersWithMfa: number };
  days: { date: string; newOrganizations: number; newUsers: number; entries: number; payments: number; sales: number }[];
}

export function AdminOverview() {
  const usage = useQuery({ queryKey: ['admin', 'usage'], queryFn: () => api<Usage>(A('usage'), { query: { days: 30 } }) });
  const health = useQuery({ queryKey: ['admin', 'health'], queryFn: () => api<AdminHealthDto>(A('health')) });
  const u = usage.data;
  const max = Math.max(1, ...(u?.days.map((d) => d.entries + d.payments + d.sales) ?? [1]));
  return (
    <div className="flex flex-col gap-5">
      {usage.error ? <ErrorPanel message={errorMessage(usage.error)} /> : null}
      {u ? (
        <Card className="grid grid-cols-2 gap-4 p-5 sm:grid-cols-3">
          <Stat label="Businesses" value={u.totals.organizations} sub={`${u.totals.activeOrganizations} active`} />
          <Stat label="Active in 30 days" value={u.totals.organizationsActiveLast30Days} />
          <Stat label="Customers (count)" value={u.totals.customers} />
          <Stat label="Users" value={u.totals.users} sub={`${u.totals.usersWithMfa} with two-step`} />
        </Card>
      ) : <SkeletonRows rows={2} />}
      {u ? (
        <Card>
          <CardHeader title="Activity, last 30 days" description="Records created per day (entries + payments + sales). Counts only — no amounts." />
          <figure className="px-5 pb-5">
            <svg viewBox={`0 0 ${u.days.length * 12} 80`} className="h-28 w-full" role="img" aria-label="Records created per day">
              {u.days.map((d, i) => {
                const h = ((d.entries + d.payments + d.sales) / max) * 70;
                return <rect key={d.date} x={i * 12 + 2} y={75 - h} width={8} height={h} rx={1} className="fill-navy-700"><title>{`${d.date}: ${d.entries + d.payments + d.sales}`}</title></rect>;
              })}
            </svg>
            <table className="sr-only"><tbody>{u.days.map((d) => <tr key={d.date}><td>{d.date}</td><td>{d.entries + d.payments + d.sales}</td></tr>)}</tbody></table>
          </figure>
        </Card>
      ) : null}
      <Card>
        <CardHeader title="System health" />
        {health.error ? <ErrorPanel message={errorMessage(health.error)} /> : null}
        {health.data ? (
          <dl className="grid grid-cols-2 gap-3 px-5 pb-5 text-sm sm:grid-cols-3">
            <div><dt className="text-muted">Status</dt><dd><Badge tone={health.data.status === 'ok' ? 'positive' : 'danger'}>{health.data.status}</Badge></dd></div>
            <div><dt className="text-muted">Database</dt><dd className="font-medium">{health.data.database.ok ? `OK · ${health.data.database.latencyMs} ms` : 'Down'}</dd></div>
            <div><dt className="text-muted">Migrations</dt><dd className="font-medium">{health.data.migrations.applied || '—'}</dd></div>
            <div><dt className="text-muted">Messaging</dt><dd className="font-medium">{health.data.integrations.messaging}</dd></div>
            <div><dt className="text-muted">Speech</dt><dd className="font-medium">{health.data.integrations.speech}</dd></div>
            <div><dt className="text-muted">Assistant</dt><dd className="font-medium">{health.data.integrations.assistant}</dd></div>
            <div><dt className="text-muted">MFA key</dt><dd className="font-medium">{health.data.integrations.mfaKeyConfigured ? 'Configured' : 'Not set'}</dd></div>
            <div><dt className="text-muted">Webhook secret</dt><dd className="font-medium">{health.data.integrations.webhookSecretConfigured ? 'Configured' : 'Not set'}</dd></div>
            <div><dt className="text-muted">Uptime</dt><dd className="font-medium">{Math.round(health.data.uptimeSeconds / 60)} min · {health.data.nodeVersion}</dd></div>
          </dl>
        ) : null}
      </Card>
    </div>
  );
}

// ------------------------------------------------------------------ businesses

export function AdminBusinesses({ role }: { role: AdminRole }) {
  const qc = useQueryClient();
  const [search, setSearch] = React.useState('');
  const s = useDebounced(search);
  const q = useQuery({ queryKey: ['admin', 'orgs', s], queryFn: () => api<Paginated<AdminOrgDto>>(A('orgs'), { query: { search: s, pageSize: 50 } }) });
  const plans = useQuery({ queryKey: ['admin', 'plans'], queryFn: () => api<PlanDto[]>(A('plans')) });
  const [action, setAction] = React.useState<{ kind: 'status' | 'plan' | 'support'; org: AdminOrgDto } | null>(null);
  const [planCode, setPlanCode] = React.useState('starter');
  const [planStatus, setPlanStatus] = React.useState('active');
  const [periodEnd, setPeriodEnd] = React.useState('');
  const [hours, setHours] = React.useState('4');
  const done = (msg: string) => {
    toast.success(msg);
    setAction(null);
    void qc.invalidateQueries({ queryKey: ['admin'] });
  };
  const status = useMutation({
    mutationFn: ({ org, reason }: { org: AdminOrgDto; reason: string }) =>
      api(A(`orgs/${org.orgId}/status`), { method: 'POST', body: { status: org.status === 'suspended' ? 'active' : 'suspended', reason } }),
    onSuccess: () => done('Business updated'),
    onError: (e) => toast.error(errorMessage(e)),
  });
  const plan = useMutation({
    mutationFn: ({ org, reason }: { org: AdminOrgDto; reason: string }) =>
      api(A(`orgs/${org.orgId}/subscription`), { method: 'PUT', body: { planCode, status: planStatus, currentPeriodEnd: periodEnd || null, reason } }),
    onSuccess: () => done('Plan changed'),
    onError: (e) => toast.error(errorMessage(e)),
  });
  const support = useMutation({
    mutationFn: ({ org, reason }: { org: AdminOrgDto; reason: string }) => api(A('support-access'), { method: 'POST', body: { orgId: org.orgId, reason, hours: Number(hours) } }),
    onSuccess: () => done('Request sent to the business owner'),
    onError: (e) => toast.error(errorMessage(e)),
  });
  return (
    <div className="flex flex-col gap-4">
      <Input placeholder="Search businesses by name" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search businesses" />
      {q.error ? <ErrorPanel message={errorMessage(q.error)} /> : null}
      {!q.data ? <SkeletonRows rows={5} /> : (
        <Card>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[720px] text-left text-sm">
              <thead className="text-xs text-muted">
                <tr><th className="px-4 py-2">Business</th><th>Status</th><th>Plan</th><th className="text-right">Members</th><th className="text-right">Customers</th><th className="text-right">Entries 30d</th><th>Last activity</th><th className="px-4" /></tr>
              </thead>
              <tbody className="divide-y divide-line">
                {q.data.items.map((o) => (
                  <tr key={o.orgId}>
                    <td className="px-4 py-2.5"><span className="font-medium">{o.name}</span>{o.city ? <span className="block text-xs text-muted">{o.city}</span> : null}</td>
                    <td><Badge tone={o.status === 'active' ? 'positive' : 'danger'}>{o.status}</Badge></td>
                    <td>{o.planCode ?? '—'}{o.subscriptionStatus ? <span className="block text-xs text-muted">{o.subscriptionStatus}</span> : null}</td>
                    <td className="num text-right">{o.members}</td>
                    <td className="num text-right">{o.customers}</td>
                    <td className="num text-right">{o.entriesLast30Days}</td>
                    <td className="text-xs text-muted">{dateTime(o.lastActivityAt)}</td>
                    <td className="px-4">
                      <div className="flex justify-end gap-1">
                        <Button size="sm" variant="ghost" onClick={() => setAction({ kind: 'support', org: o })}>Request access</Button>
                        {role === 'superadmin' ? (
                          <>
                            <Button size="sm" variant="ghost" onClick={() => setAction({ kind: 'plan', org: o })}>Plan</Button>
                            <Button size="sm" variant="ghost" onClick={() => setAction({ kind: 'status', org: o })}>{o.status === 'suspended' ? 'Reactivate' : 'Suspend'}</Button>
                          </>
                        ) : null}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {!q.data.items.length ? <EmptyState title="No businesses match" /> : null}
        </Card>
      )}
      {action?.kind === 'status' ? (
        <ReasonDialog
          title={action.org.status === 'suspended' ? `Reactivate ${action.org.name}?` : `Suspend ${action.org.name}?`}
          description={action.org.status === 'suspended' ? 'Staff can use the business again.' : 'Every staff member is locked out until it is reactivated. The owner sees this in their audit log.'}
          confirmLabel={action.org.status === 'suspended' ? 'Reactivate' : 'Suspend'}
          danger={action.org.status !== 'suspended'}
          loading={status.isPending}
          onClose={() => setAction(null)}
          onConfirm={(reason) => status.mutate({ org: action.org, reason })}
        />
      ) : null}
      {action?.kind === 'plan' ? (
        <ReasonDialog title={`Plan for ${action.org.name}`} confirmLabel="Change plan" loading={plan.isPending} onClose={() => setAction(null)} onConfirm={(reason) => plan.mutate({ org: action.org, reason })}>
          <Field id="adm-plan" label="Plan">
            <Select id="adm-plan" value={planCode} onChange={(e) => setPlanCode(e.target.value)}>
              {plans.data?.map((p) => <option key={p.code} value={p.code}>{p.name} · {p.monthlyPricePaise ? `${inr(p.monthlyPricePaise)}/month` : 'Free'}</option>)}
            </Select>
          </Field>
          <Field id="adm-pstatus" label="Status">
            <Select id="adm-pstatus" value={planStatus} onChange={(e) => setPlanStatus(e.target.value)}>
              {['trial', 'active', 'past_due', 'cancelled'].map((x) => <option key={x} value={x}>{x.replace('_', ' ')}</option>)}
            </Select>
          </Field>
          <Field id="adm-pend" label="Paid until" optional>
            <Input id="adm-pend" type="date" value={periodEnd} onChange={(e) => setPeriodEnd(e.target.value)} />
          </Field>
        </ReasonDialog>
      ) : null}
      {action?.kind === 'support' ? (
        <ReasonDialog
          title={`Ask ${action.org.name} for access`}
          description="The business owner must approve. Access is read-only, time-limited, and every view is recorded in their audit log."
          confirmLabel="Send request"
          minLength={10}
          loading={support.isPending}
          onClose={() => setAction(null)}
          onConfirm={(reason) => support.mutate({ org: action.org, reason })}
        >
          <Field id="adm-hours" label="Hours needed" hint="1 to 72">
            <Input id="adm-hours" inputMode="numeric" value={hours} onChange={(e) => setHours(e.target.value)} className="w-24" />
          </Field>
        </ReasonDialog>
      ) : null}
    </div>
  );
}

// ------------------------------------------------------------------ users

export function AdminUsers({ role }: { role: AdminRole }) {
  const qc = useQueryClient();
  const [search, setSearch] = React.useState('');
  const s = useDebounced(search);
  const q = useQuery({ queryKey: ['admin', 'users', s], queryFn: () => api<Paginated<AdminUserDto>>(A('users'), { query: { search: s, pageSize: 50 } }) });
  const [target, setTarget] = React.useState<AdminUserDto | null>(null);
  const change = useMutation({
    mutationFn: ({ u, reason }: { u: AdminUserDto; reason: string }) =>
      api(A(`users/${u.userId}/status`), { method: 'POST', body: { status: u.status === 'active' ? 'disabled' : 'active', reason } }),
    onSuccess: () => {
      toast.success('User updated');
      setTarget(null);
      void qc.invalidateQueries({ queryKey: ['admin', 'users'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  return (
    <div className="flex flex-col gap-4">
      <Input placeholder="Search by name or email" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search users" />
      {q.error ? <ErrorPanel message={errorMessage(q.error)} /> : null}
      {!q.data ? <SkeletonRows rows={5} /> : (
        <Card>
          <ul className="divide-y divide-line">
            {q.data.items.map((u) => (
              <li key={u.userId} className="flex flex-col gap-2 px-4 py-3 text-sm sm:flex-row sm:items-center sm:justify-between">
                <div className="min-w-0">
                  <p className="font-medium">{u.name} <span className="font-normal text-muted">· {u.email}</span></p>
                  <p className="text-xs text-muted">
                    {u.memberships.map((m) => `${m.orgName} (${m.role})`).join(', ') || 'No businesses'} · last sign-in {dateTime(u.lastLoginAt)}
                  </p>
                </div>
                <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                  <Badge tone={u.status === 'active' ? 'positive' : 'danger'}>{u.status}</Badge>
                  <Badge tone={u.mfaEnabled ? 'info' : 'neutral'}>{u.mfaEnabled ? 'Two-step on' : 'No two-step'}</Badge>
                  {u.platformRole ? <Badge tone="pending">Platform {u.platformRole}</Badge> : null}
                  {role === 'superadmin' && !u.platformRole ? (
                    <Button size="sm" variant="ghost" onClick={() => setTarget(u)}>{u.status === 'active' ? 'Disable' : 'Enable'}</Button>
                  ) : null}
                </div>
              </li>
            ))}
          </ul>
        </Card>
      )}
      {target ? (
        <ReasonDialog
          title={target.status === 'active' ? `Disable ${target.name}?` : `Enable ${target.name}?`}
          description={target.status === 'active' ? 'They are signed out everywhere immediately.' : 'They can sign in again.'}
          confirmLabel={target.status === 'active' ? 'Disable' : 'Enable'}
          danger={target.status === 'active'}
          loading={change.isPending}
          onClose={() => setTarget(null)}
          onConfirm={(reason) => change.mutate({ u: target, reason })}
        />
      ) : null}
    </div>
  );
}

// ------------------------------------------------------------------ support access

const GRANT_TONE: Record<SupportGrantDto['status'], 'pending' | 'positive' | 'neutral'> = { requested: 'pending', approved: 'positive', denied: 'neutral', revoked: 'neutral', expired: 'neutral' };

export function AdminSupport() {
  const q = useQuery({ queryKey: ['admin', 'grants'], queryFn: () => api<SupportGrantDto[]>(A('support-access')) });
  const [open, setOpen] = React.useState<SupportGrantDto | null>(null);
  return (
    <div className="flex flex-col gap-4">
      <p className="text-sm text-muted">Request access from the Businesses list. The owner approves it in their own Settings.</p>
      {q.error ? <ErrorPanel message={errorMessage(q.error)} /> : null}
      {!q.data ? <SkeletonRows rows={3} /> : !q.data.length ? <EmptyState title="No support requests yet" /> : (
        <Card>
          <ul className="divide-y divide-line">
            {q.data.map((g) => (
              <li key={g.id} className="flex flex-col gap-2 px-4 py-3 text-sm sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <p className="font-medium">{g.orgName}</p>
                  <p className="text-xs text-muted">{g.reason} · {g.requestedHours}h · asked {dateTime(g.createdAt)}{g.expiresAt ? ` · until ${dateTime(g.expiresAt)}` : ''}</p>
                </div>
                <div className="flex items-center gap-2">
                  <Badge tone={GRANT_TONE[g.status]}>{g.status}</Badge>
                  {g.status === 'approved' ? <Button size="sm" onClick={() => setOpen(g)}>Open read-only view</Button> : null}
                </div>
              </li>
            ))}
          </ul>
        </Card>
      )}
      {open ? <SupportView grant={open} onClose={() => setOpen(null)} /> : null}
    </div>
  );
}

function SupportView({ grant, onClose }: { grant: SupportGrantDto; onClose: () => void }) {
  const q = useQuery({
    queryKey: ['admin', 'support-view', grant.id],
    queryFn: () => api<{ receivables: ReceivablesAgingDto; recentActivity: { action: string; summary: string; createdAt: string }[] }>(A(`support-access/${grant.id}/overview`)),
    retry: false,
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent wide title={grant.orgName ?? 'Business'} description={`Access until ${dateTime(grant.expiresAt)}`}>
        <p className="mb-4 rounded-lg bg-pending-soft p-3 text-sm font-medium text-pending">Read-only. Every view is recorded in the business&apos;s audit log.</p>
        {q.error ? <ErrorPanel message={errorMessage(q.error)} /> : null}
        {q.isLoading ? <SkeletonRows rows={4} /> : null}
        {q.data ? (
          <div className="flex flex-col gap-5 text-sm">
            <section>
              <h3 className="mb-2 font-semibold">Receivables ({inr(q.data.receivables.totals.totalPaise)} across {q.data.receivables.totals.customersWithBalance} customers)</h3>
              <ul className="divide-y divide-line rounded-lg border border-line">
                {q.data.receivables.customers.slice(0, 30).map((c) => (
                  <li key={c.customerId} className="flex justify-between gap-3 px-3 py-2">
                    <span>{c.customerName}</span>
                    <span className="num">{inr(c.totalPaise)}</span>
                  </li>
                ))}
              </ul>
            </section>
            <section>
              <h3 className="mb-2 font-semibold">Recent activity</h3>
              <ul className="flex flex-col gap-1.5">
                {q.data.recentActivity.map((a, i) => (
                  <li key={i}><span className="text-muted">{dateTime(a.createdAt)}</span> · {a.summary}</li>
                ))}
              </ul>
            </section>
          </div>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

// ------------------------------------------------------------------ abuse reports

export function AdminAbuse() {
  const qc = useQueryClient();
  const [status, setStatus] = React.useState<'open' | 'reviewing' | 'resolved' | 'dismissed'>('open');
  const q = useQuery({ queryKey: ['admin', 'abuse', status], queryFn: () => api<AbuseReportDto[]>(A('abuse-reports'), { query: { status } }) });
  const [target, setTarget] = React.useState<{ r: AbuseReportDto; next: 'reviewing' | 'resolved' | 'dismissed' } | null>(null);
  const act = useMutation({
    mutationFn: ({ id, next, note }: { id: string; next: string; note: string }) => api(A(`abuse-reports/${id}`), { method: 'POST', body: { status: next, note } }),
    onSuccess: () => {
      toast.success('Report updated');
      setTarget(null);
      void qc.invalidateQueries({ queryKey: ['admin', 'abuse'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  return (
    <div className="flex flex-col gap-4">
      <Segmented
        value={status}
        onChange={setStatus}
        options={[{ value: 'open', label: 'Open' }, { value: 'reviewing', label: 'Reviewing' }, { value: 'resolved', label: 'Resolved' }, { value: 'dismissed', label: 'Dismissed' }]}
        label="Status"
      />
      {q.error ? <ErrorPanel message={errorMessage(q.error)} /> : null}
      {!q.data ? <SkeletonRows rows={3} /> : !q.data.length ? <EmptyState title="Nothing here" /> : (
        <Card>
          <ul className="divide-y divide-line">
            {q.data.map((r) => (
              <li key={r.id} className="flex flex-col gap-2 px-4 py-3 text-sm">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-medium">{r.category.replace('_', ' ')} · {r.orgName ?? 'No business named'}</span>
                  <span className="text-xs text-muted">From a {r.reporterType} · {dateTime(r.createdAt)}</span>
                </div>
                <p>{r.description}</p>
                {r.resolutionNote ? <p className="text-muted">Note: {r.resolutionNote}</p> : null}
                {status === 'open' || status === 'reviewing' ? (
                  <div className="flex gap-2">
                    {status === 'open' ? <Button size="sm" variant="secondary" onClick={() => setTarget({ r, next: 'reviewing' })}>Start review</Button> : null}
                    <Button size="sm" variant="secondary" onClick={() => setTarget({ r, next: 'resolved' })}>Resolve</Button>
                    <Button size="sm" variant="ghost" onClick={() => setTarget({ r, next: 'dismissed' })}>Dismiss</Button>
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
        </Card>
      )}
      {target ? (
        <ReasonDialog
          title={`${target.next === 'reviewing' ? 'Review' : target.next === 'resolved' ? 'Resolve' : 'Dismiss'} this report`}
          confirmLabel="Save"
          minLength={3}
          loading={act.isPending}
          onClose={() => setTarget(null)}
          onConfirm={(note) => act.mutate({ id: target.r.id, next: target.next, note })}
        />
      ) : null}
    </div>
  );
}

// ------------------------------------------------------------------ feature flags

export function AdminFlags({ role }: { role: AdminRole }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['admin', 'flags'], queryFn: () => api<FeatureFlagDto[]>(A('feature-flags')) });
  const [edit, setEdit] = React.useState<{ key: string; description: string; enabledGlobally: boolean; orgIds: string } | null>(null);
  const save = useMutation({
    mutationFn: (f: NonNullable<typeof edit>) =>
      api(A(`feature-flags/${f.key}`), {
        method: 'PUT',
        body: { description: f.description, enabledGlobally: f.enabledGlobally, enabledOrgIds: f.orgIds.split(/[\s,]+/).filter(Boolean) },
      }),
    onSuccess: () => {
      toast.success('Flag saved');
      setEdit(null);
      void qc.invalidateQueries({ queryKey: ['admin', 'flags'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  return (
    <div className="flex flex-col gap-4">
      {role === 'superadmin' ? (
        <div><Button size="sm" onClick={() => setEdit({ key: '', description: '', enabledGlobally: false, orgIds: '' })}>New flag</Button></div>
      ) : null}
      {q.error ? <ErrorPanel message={errorMessage(q.error)} /> : null}
      {!q.data ? <SkeletonRows rows={3} /> : !q.data.length ? <EmptyState title="No feature flags" /> : (
        <Card>
          <ul className="divide-y divide-line">
            {q.data.map((f) => (
              <li key={f.key} className="flex items-center justify-between gap-3 px-4 py-3 text-sm">
                <div>
                  <p className="font-mono font-medium">{f.key}</p>
                  <p className="text-muted">{f.description}</p>
                  <p className="text-xs text-muted">{f.enabledGlobally ? 'On for everyone' : `Pilot: ${f.enabledOrgIds.length} business${f.enabledOrgIds.length === 1 ? '' : 'es'}`} · updated {dateTime(f.updatedAt)}</p>
                </div>
                {role === 'superadmin' ? (
                  <Button size="sm" variant="ghost" onClick={() => setEdit({ key: f.key, description: f.description, enabledGlobally: f.enabledGlobally, orgIds: f.enabledOrgIds.join(', ') })}>Edit</Button>
                ) : null}
              </li>
            ))}
          </ul>
        </Card>
      )}
      {edit ? (
        <Dialog open onOpenChange={(o) => !o && setEdit(null)}>
          <DialogContent title={edit.key ? `Flag ${edit.key}` : 'New flag'}>
            <form className="flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); save.mutate(edit); }}>
              <Field id="ff-key" label="Key" hint="lowercase letters, digits, . - _">
                <Input id="ff-key" value={edit.key} onChange={(e) => setEdit({ ...edit, key: e.target.value })} />
              </Field>
              <Field id="ff-desc" label="Description">
                <Input id="ff-desc" value={edit.description} onChange={(e) => setEdit({ ...edit, description: e.target.value })} />
              </Field>
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" className="size-4" checked={edit.enabledGlobally} onChange={(e) => setEdit({ ...edit, enabledGlobally: e.target.checked })} /> On for every business
              </label>
              <Field id="ff-orgs" label="Pilot business IDs" optional hint="Comma-separated">
                <Textarea id="ff-orgs" rows={2} value={edit.orgIds} onChange={(e) => setEdit({ ...edit, orgIds: e.target.value })} />
              </Field>
              <Button type="submit" loading={save.isPending} disabled={!/^[a-z][a-z0-9_.-]{2,60}$/.test(edit.key) || edit.description.trim().length < 3}>Save</Button>
            </form>
          </DialogContent>
        </Dialog>
      ) : null}
    </div>
  );
}

// ------------------------------------------------------------------ platform settings

export function AdminSettings({ role }: { role: AdminRole }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['admin', 'settings'], queryFn: () => api<{ key: string; value: unknown; updatedAt: string }[]>(A('settings')) });
  const [key, setKey] = React.useState('');
  const [value, setValue] = React.useState('');
  const [err, setErr] = React.useState<string | null>(null);
  const save = useMutation({
    mutationFn: (v: unknown) => api(A(`settings/${key}`), { method: 'PUT', body: { value: v } }),
    onSuccess: () => {
      toast.success('Setting saved');
      void qc.invalidateQueries({ queryKey: ['admin', 'settings'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  return (
    <div className="flex flex-col gap-4">
      {q.error ? <ErrorPanel message={errorMessage(q.error)} /> : null}
      {!q.data ? <SkeletonRows rows={3} /> : (
        <Card>
          {!q.data.length ? <EmptyState title="No platform settings yet" /> : (
            <ul className="divide-y divide-line">
              {q.data.map((s) => (
                <li key={s.key} className="flex items-start justify-between gap-3 px-4 py-3 text-sm">
                  <div className="min-w-0">
                    <p className="font-mono font-medium">{s.key}</p>
                    <pre className="mt-1 overflow-x-auto rounded bg-canvas p-2 text-xs">{JSON.stringify(s.value, null, 2)}</pre>
                  </div>
                  {role === 'superadmin' ? (
                    <Button size="sm" variant="ghost" onClick={() => { setKey(s.key); setValue(JSON.stringify(s.value, null, 2)); }}>Edit</Button>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </Card>
      )}
      {role === 'superadmin' ? (
        <Card className="p-5">
          <form
            className="flex flex-col gap-3"
            onSubmit={(e) => {
              e.preventDefault();
              setErr(null);
              try {
                save.mutate(JSON.parse(value));
              } catch {
                setErr('Value must be valid JSON, e.g. {"text": "Maintenance on Sunday"}');
              }
            }}
          >
            <Field id="ps-key" label="Key"><Input id="ps-key" value={key} onChange={(e) => setKey(e.target.value)} /></Field>
            <Field id="ps-val" label="Value (JSON)" error={err ?? undefined}><Textarea id="ps-val" rows={4} value={value} onChange={(e) => setValue(e.target.value)} className="font-mono" /></Field>
            <Button type="submit" loading={save.isPending} disabled={!/^[a-z][a-z0-9_.-]{2,60}$/.test(key)}>Save setting</Button>
          </form>
        </Card>
      ) : null}
    </div>
  );
}

// ------------------------------------------------------------------ audit

export function AdminAudit() {
  const q = useQuery({
    queryKey: ['admin', 'audit'],
    queryFn: () => api<{ id: string; action: string; targetType: string; targetId: string | null; reason: string | null; adminName: string; createdAt: string }[]>(A('audit')),
  });
  if (q.error) return <ErrorPanel message={errorMessage(q.error)} />;
  if (!q.data) return <SkeletonRows rows={5} />;
  if (!q.data.length) return <EmptyState title="No admin actions yet" />;
  return (
    <Card>
      <ul className="divide-y divide-line text-sm">
        {q.data.map((l) => (
          <li key={l.id} className="px-4 py-2.5">
            <p><span className="font-medium">{l.adminName}</span> · <span className="font-mono">{l.action}</span> · {l.targetType}{l.targetId ? ` ${l.targetId.slice(0, 8)}…` : ''}</p>
            <p className={cn('text-xs text-muted')}>{dateTime(l.createdAt)}{l.reason ? ` · ${l.reason}` : ''}</p>
          </li>
        ))}
      </ul>
    </Card>
  );
}
