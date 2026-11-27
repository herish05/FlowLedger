'use client';

import * as React from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { MembershipSummary, OrgSettings, Permission, SessionResponse } from '@flowledger/contracts';
import { api, ApiError } from './api';

const ORG_KEY = 'fl.currentOrg';

interface OrgContextValue {
  user: SessionResponse['user'];
  memberships: MembershipSummary[];
  membership: MembershipSummary;
  orgId: string;
  settings: OrgSettings | undefined;
  today: string;
  can: (p: Permission) => boolean;
  switchOrg: (orgId: string) => void;
  /** Org-scoped API path, e.g. path('customers') => /orgs/:orgId/customers */
  path: (p: string) => string;
}

const OrgContext = React.createContext<OrgContextValue | null>(null);

export function useSession() {
  return useQuery({
    queryKey: ['session'],
    queryFn: () => api<SessionResponse>('/auth/session', { noRedirect: true }),
    retry: (count, err) => !(err instanceof ApiError && err.status === 401) && count < 2,
    staleTime: 60_000,
  });
}

function readStoredOrg(): string | null {
  try {
    return window.localStorage.getItem(ORG_KEY);
  } catch {
    return null;
  }
}

export function OrgProvider({ session, children }: { session: SessionResponse; children: React.ReactNode }) {
  const qc = useQueryClient();
  const [selected, setSelected] = React.useState<string | null>(null);

  React.useEffect(() => {
    setSelected(readStoredOrg());
  }, []);

  const membership = session.memberships.find((m) => m.orgId === selected) ?? session.memberships[0]!;
  const orgId = membership.orgId;

  const settings = useQuery({
    queryKey: ['org', orgId],
    queryFn: () => api<OrgSettings>(`/orgs/${orgId}`),
    staleTime: 5 * 60_000,
  });

  const value = React.useMemo<OrgContextValue>(() => {
    const perms = new Set(membership.permissions);
    return {
      user: session.user,
      memberships: session.memberships,
      membership,
      orgId,
      settings: settings.data,
      today: settings.data?.today ?? new Date().toISOString().slice(0, 10),
      can: (p) => perms.has(p),
      switchOrg: (id) => {
        try {
          window.localStorage.setItem(ORG_KEY, id);
        } catch {
          /* storage unavailable: selection lasts for this tab only */
        }
        setSelected(id);
        qc.clear();
      },
      path: (p) => `/orgs/${orgId}/${p.replace(/^\//, '')}`,
    };
  }, [membership, orgId, session, settings.data, qc]);

  return <OrgContext.Provider value={value}>{children}</OrgContext.Provider>;
}

export function useOrg(): OrgContextValue {
  const ctx = React.useContext(OrgContext);
  if (!ctx) throw new Error('useOrg must be used inside OrgProvider');
  return ctx;
}
