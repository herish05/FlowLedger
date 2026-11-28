'use client';

import * as React from 'react';
import Link from 'next/link';
import { Suspense } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { ShieldCheck } from 'lucide-react';
import { api, ApiError, errorMessage } from '@/lib/api';
import { cn } from '@/lib/utils';
import { Logo } from '@/components/logo';
import { AdminAbuse, AdminAudit, AdminBusinesses, AdminFlags, AdminOverview, AdminSettings, AdminSupport, AdminUsers, type AdminRole } from '@/components/admin';

const SECTIONS = [
  { key: 'overview', label: 'Overview' },
  { key: 'businesses', label: 'Businesses' },
  { key: 'users', label: 'Users' },
  { key: 'support', label: 'Support access' },
  { key: 'abuse', label: 'Abuse reports' },
  { key: 'flags', label: 'Feature flags' },
  { key: 'settings', label: 'Settings' },
  { key: 'audit', label: 'Audit log' },
] as const;
type Section = (typeof SECTIONS)[number]['key'];

function AdminInner() {
  const router = useRouter();
  const params = useSearchParams();
  const section = (SECTIONS.find((s) => s.key === params.get('s'))?.key ?? 'overview') as Section;
  const me = useQuery({ queryKey: ['admin', 'me'], queryFn: () => api<{ userId: string; role: AdminRole }>('/admin/me'), retry: false });

  if (me.isLoading) return <div className="m-6 h-40 animate-skeleton rounded-2xl bg-navy-100/60" role="status" aria-label="Loading" />;
  if (me.error instanceof ApiError && me.error.code === 'MFA_REQUIRED') {
    return (
      <div className="mx-auto mt-16 max-w-md rounded-2xl border border-line bg-surface p-6 text-center">
        <ShieldCheck className="mx-auto mb-2 size-8 text-navy-700" aria-hidden />
        <p className="font-semibold">Turn on two-step verification</p>
        <p className="mt-1 text-sm text-muted">The admin panel requires two-step verification on your account.</p>
        <Link href="/settings/security" className="mt-4 inline-block font-medium text-navy-700 underline">Go to account security</Link>
      </div>
    );
  }
  if (me.error || !me.data) {
    // Not an admin: the admin surface is not discoverable.
    return (
      <div className="mx-auto mt-16 max-w-md p-6 text-center">
        <p className="text-4xl font-semibold">404</p>
        <p className="mt-2 text-muted">This page could not be found.</p>
        {me.error && !(me.error instanceof ApiError && (me.error.status === 404 || me.error.status === 401)) ? <p className="mt-2 text-sm text-danger">{errorMessage(me.error)}</p> : null}
      </div>
    );
  }
  const role = me.data.role;
  return (
    <div className="min-h-dvh bg-canvas">
      <header className="sticky top-0 z-20 flex h-14 items-center justify-between border-b border-line bg-navy-950 px-4 text-white">
        <span className="flex items-center gap-3"><Logo /><span className="text-sm font-semibold tracking-wide">Platform admin</span></span>
        <span className="text-xs text-white/70">{role === 'superadmin' ? 'Superadmin' : 'Support'}</span>
      </header>
      <div className="mx-auto flex max-w-6xl flex-col gap-4 p-4 md:flex-row">
        <nav aria-label="Admin sections" className="flex shrink-0 gap-1 overflow-x-auto md:w-48 md:flex-col">
          {SECTIONS.map((s) => (
            <button
              key={s.key}
              onClick={() => router.replace(`/admin?s=${s.key}`)}
              aria-current={section === s.key ? 'page' : undefined}
              className={cn('h-10 shrink-0 rounded-lg px-3 text-left text-sm font-medium whitespace-nowrap', section === s.key ? 'bg-navy-900 text-white' : 'text-muted hover:bg-navy-50 hover:text-ink')}
            >
              {s.label}
            </button>
          ))}
        </nav>
        <main className="min-w-0 flex-1">
          <h1 className="mb-4 text-xl font-semibold tracking-tight">{SECTIONS.find((s) => s.key === section)?.label}</h1>
          {section === 'overview' ? <AdminOverview /> : null}
          {section === 'businesses' ? <AdminBusinesses role={role} /> : null}
          {section === 'users' ? <AdminUsers role={role} /> : null}
          {section === 'support' ? <AdminSupport /> : null}
          {section === 'abuse' ? <AdminAbuse /> : null}
          {section === 'flags' ? <AdminFlags role={role} /> : null}
          {section === 'settings' ? <AdminSettings role={role} /> : null}
          {section === 'audit' ? <AdminAudit /> : null}
        </main>
      </div>
    </div>
  );
}

export default function AdminPage() {
  return (
    <Suspense fallback={null}>
      <AdminInner />
    </Suspense>
  );
}
