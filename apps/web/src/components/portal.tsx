'use client';

import * as React from 'react';
import Link from 'next/link';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { PortalSessionDto } from '@flowledger/contracts';
import { LogOut } from 'lucide-react';
import { api, ApiError } from '@/lib/api';
import { LanguageSwitcher } from './language-switcher';
import { Logo } from './logo';
import { t } from '@/lib/i18n';

/** Shell for the public customer portal (no staff navigation). */
export function PortalShell({ children, signedIn, onSignedOut }: { children: React.ReactNode; signedIn?: boolean; onSignedOut?: () => void }) {
  const qc = useQueryClient();
  const signOut = async () => {
    try {
      await api('/portal/auth/logout', { method: 'POST', noRedirect: true });
    } finally {
      qc.removeQueries({ queryKey: ['portal'] });
      onSignedOut?.();
    }
  };
  return (
    <div className="min-h-dvh bg-canvas">
      <header className="sticky top-0 z-20 flex h-14 items-center justify-between border-b border-line bg-surface/95 px-4 backdrop-blur">
        <Link href="/portal" aria-label={t('My accounts')}><Logo /></Link>
        <div className="flex items-center gap-1">
          <LanguageSwitcher compact />
          {signedIn ? (
            <button onClick={signOut} className="inline-flex h-10 items-center gap-1.5 rounded-lg px-3 text-sm font-medium text-muted hover:bg-navy-50 hover:text-ink">
              <LogOut className="size-4" aria-hidden /> {t('Sign out')}
            </button>
          ) : null}
        </div>
      </header>
      <main className="mx-auto w-full max-w-xl px-4 pt-5 pb-[max(2rem,env(safe-area-inset-bottom))]">{children}</main>
    </div>
  );
}

/** The signed-in customer (null after sign-out). A 401 means "show the phone sign-in". */
export function usePortalSession() {
  return useQuery<PortalSessionDto | null>({
    queryKey: ['portal', 'session'],
    queryFn: () => api<PortalSessionDto>('/portal/session', { noRedirect: true }),
    retry: (n, e) => !(e instanceof ApiError && e.status === 401) && n < 1,
  });
}
