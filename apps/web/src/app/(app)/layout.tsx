'use client';

import * as React from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { ApiError } from '@/lib/api';
import { OrgProvider, useSession } from '@/lib/session';
import { AppShell } from '@/components/app-shell';
import { QuickActionsProvider } from '@/components/quick-actions';
import { Logo } from '@/components/logo';
import { Button } from '@/components/ui/button';
import { t, tx } from '@/lib/i18n/translate';

export default function AppLayout({ children }: { children: React.ReactNode }) {
  const session = useSession();
  const router = useRouter();
  const pathname = usePathname();
  const unauthenticated = session.error instanceof ApiError && session.error.status === 401;

  React.useEffect(() => {
    if (unauthenticated) router.replace(`/login?next=${encodeURIComponent(pathname)}`);
  }, [unauthenticated, router, pathname]);

  if (session.isLoading || unauthenticated) {
    return (
      <div className="flex min-h-dvh items-center justify-center" role="status" aria-label={t('Loading')}>
        <div className="animate-skeleton">
          <Logo />
        </div>
      </div>
    );
  }
  if (session.error || !session.data) {
    return (
      <div className="flex min-h-dvh flex-col items-center justify-center gap-3 p-6 text-center">
        <p className="font-semibold">{t('We couldn’t load your account.')}</p>
        <p className="text-sm text-muted">{tx(session.error?.message)}</p>
        <Button onClick={() => session.refetch()}>{t('Try again')}</Button>
      </div>
    );
  }
  if (session.data.memberships.length === 0) {
    return (
      <div className="flex min-h-dvh flex-col items-center justify-center gap-3 p-6 text-center">
        <p className="font-semibold">{t('Your account isn’t linked to an active business.')}</p>
        <p className="max-w-sm text-sm text-muted">{t('Ask the business owner to add you again, or create your own business account.')}</p>
      </div>
    );
  }
  return (
    <OrgProvider session={session.data}>
      <QuickActionsProvider>
        <AppShell>{children}</AppShell>
      </QuickActionsProvider>
    </OrgProvider>
  );
}
