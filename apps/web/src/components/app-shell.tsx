'use client';

import * as React from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useQueryClient } from '@tanstack/react-query';
import {
  BookOpen,
  CalendarClock,
  ChevronDown,
  History,
  Home,
  LogOut,
  MessageCircleWarning,
  Menu,
  Plus,
  Settings,
  Users,
  Wallet,
  Truck,
  FileText,
  Receipt,
  TrendingUp,
  BellRing,
  FileSpreadsheet,
  Mic,
  ReceiptText,
  Package,
  BarChart3,
  PieChart,
  Bot,
  ShieldCheck,
  BadgeCheck,
} from 'lucide-react';
import type { Permission } from '@flowledger/contracts';
import { ROLE_LABELS } from '@flowledger/contracts';
import { api } from '@/lib/api';
import { useOrg } from '@/lib/session';
import { cn, initials } from '@/lib/utils';
import { LanguageSwitcher } from './language-switcher';
import { EmailVerifyBanner } from './email-verify-banner';
import { Logo } from './logo';
import { useQuickActions } from './quick-actions';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from './ui/dropdown';
import { l, t, tx } from '@/lib/i18n/translate';

interface NavItem {
  href: string;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  permission?: Permission;
  anyOf?: Permission[];
  group?: 'Sales' | 'Money out' | 'Insights';
}

/** Group headings and role names, listed for translation. */
const SHELL_TEXTS = [l('Sales'), l('Money out'), l('Insights'), l('Owner'), l('Administrator'), l('Accountant'), l('Manager'), l('Cashier'), l('Collection executive'), l('Read-only viewer')];
void SHELL_TEXTS;

export const NAV: NavItem[] = [
  { href: '/', label: l('Overview'), icon: Home },
  { href: '/udhaar', label: l('Udhaar ledger'), icon: BookOpen, permission: 'udhaar.read' },
  { href: '/customers', label: l('Customers'), icon: Users, permission: 'customers.read' },
  { href: '/payments', label: l('Payments'), icon: Wallet, permission: 'payments.read' },
  { href: '/promises', label: l('Promises'), icon: CalendarClock, permission: 'promises.read' },
  { href: '/disputes', label: l('Disputes & queries'), icon: MessageCircleWarning, permission: 'disputes.read' },
  { href: '/statements', label: l('Statements'), icon: FileSpreadsheet, permission: 'udhaar.read' },
  { href: '/reminders', label: l('Reminders'), icon: BellRing, permission: 'customers.read' },
  { href: '/sales', label: l('Sales & invoices'), icon: ReceiptText, permission: 'sales.read', group: 'Sales' },
  { href: '/products', label: l('Products'), icon: Package, permission: 'products.read', group: 'Sales' },
  { href: '/suppliers', label: l('Suppliers'), icon: Truck, permission: 'suppliers.read', group: 'Money out' },
  { href: '/payables', label: l('Payables'), icon: FileText, permission: 'payables.read', group: 'Money out' },
  { href: '/expenses', label: l('Expenses'), icon: Receipt, permission: 'expenses.read', group: 'Money out' },
  { href: '/cash-flow', label: l('Cash flow'), icon: TrendingUp, permission: 'cashflow.read', group: 'Money out' },
  { href: '/reports', label: l('Reports'), icon: BarChart3, permission: 'reports.read', group: 'Insights' },
  { href: '/analytics', label: l('Analytics'), icon: PieChart, permission: 'reports.read', group: 'Insights' },
  { href: '/assistant', label: l('Ask FlowLedger'), icon: Bot, permission: 'reports.read', group: 'Insights' },
  { href: '/trust', label: l('Repayment profiles'), icon: BadgeCheck, permission: 'reports.read', group: 'Insights' },
  { href: '/audit', label: l('Audit log'), icon: History, permission: 'audit.read' },
  { href: '/settings', label: l('Settings'), icon: Settings },
];

function isActive(pathname: string, href: string) {
  return href === '/' ? pathname === '/' : pathname === href || pathname.startsWith(`${href}/`);
}

function useSignOut() {
  const router = useRouter();
  const qc = useQueryClient();
  return async () => {
    try {
      await api('/auth/logout', { method: 'POST', noRedirect: true });
    } finally {
      qc.clear();
      router.replace('/login');
    }
  };
}

export function useVisibleNav() {
  const { can } = useOrg();
  return NAV.filter((n) => !n.permission || can(n.permission));
}

export function AppShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const { user, membership, memberships, switchOrg, can } = useOrg();
  const { openUdhaar, openVoice } = useQuickActions();
  const signOut = useSignOut();
  const nav = useVisibleNav();
  const canAdd = can('udhaar.create');

  return (
    <div className="min-h-dvh lg:pl-64">
      {/* Desktop sidebar */}
      <aside className="fixed inset-y-0 left-0 z-30 hidden w-64 flex-col border-r border-line bg-surface lg:flex">
        <div className="flex h-16 items-center px-5">
          <Link href="/" aria-label={t('FlowLedger home')}>
            <Logo />
          </Link>
        </div>
        {canAdd ? (
          <div className="px-4 pb-3">
            <button
              onClick={() => openUdhaar()}
              className="flex h-11 w-full items-center justify-center gap-2 rounded-lg bg-navy-900 text-sm font-semibold text-white shadow-sm hover:bg-navy-800"
            >
              <Plus className="size-4" aria-hidden /> {t('Add udhaar')}
              <kbd className="ml-1 rounded border border-white/25 px-1.5 text-[11px] font-normal text-white/70">N</kbd>
            </button>
            <button
              onClick={() => openVoice()}
              className="mt-2 flex h-10 w-full items-center justify-center gap-2 rounded-lg border border-line text-sm font-medium text-navy-900 hover:bg-navy-50"
            >
              <Mic className="size-4" aria-hidden /> {t('Speak udhaar')}
            </button>
          </div>
        ) : null}
        <nav className="flex-1 overflow-y-auto px-3 py-2" aria-label={t('Main')}>
          <ul className="space-y-0.5">
            {nav.map((item, i) => {
              const active = isActive(pathname, item.href);
              const startsGroup = item.group && nav[i - 1]?.group !== item.group;
              const endsGroup = !item.group && nav[i - 1]?.group;
              return (
                <li key={item.href}>
                  {endsGroup ? <div className="mx-3 my-3 h-px bg-line" aria-hidden /> : null}
                  {startsGroup ? (
                    <p className="px-3 pt-4 pb-1.5 text-[11px] font-semibold tracking-wider text-subtle uppercase">{tx(item.group)}</p>
                  ) : null}
                  <Link
                    href={item.href}
                    aria-current={active ? 'page' : undefined}
                    className={cn(
                      'flex h-10 items-center gap-3 rounded-lg px-3 text-sm font-medium',
                      active ? 'bg-navy-50 text-navy-900' : 'text-muted hover:bg-navy-50/60 hover:text-ink',
                    )}
                  >
                    <item.icon className={cn('size-[18px]', active ? 'text-navy-900' : 'text-subtle')} />
                    {tx(item.label)}
                  </Link>
                </li>
              );
            })}
          </ul>
        </nav>
        <div className="border-t border-line p-3">
          <LanguageSwitcher className="mb-2 px-2" />
          <AccountMenu
            trigger={
              <button className="flex w-full items-center gap-3 rounded-lg p-2 text-left hover:bg-navy-50">
                <span className="flex size-9 items-center justify-center rounded-full bg-navy-100 text-sm font-semibold text-navy-900">
                  {initials(user.name)}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium">{membership.orgName}</span>
                  <span className="block truncate text-xs text-muted">
                    {user.name} · {tx(ROLE_LABELS[membership.role])}
                  </span>
                </span>
                <ChevronDown className="size-4 text-subtle" aria-hidden />
              </button>
            }
            memberships={memberships}
            currentOrgId={membership.orgId}
            onSwitch={switchOrg}
            onSignOut={signOut}
          />
        </div>
      </aside>

      {/* Mobile top bar */}
      <header className="sticky top-0 z-30 flex h-14 items-center justify-between border-b border-line bg-surface/95 px-4 backdrop-blur lg:hidden">
        <Link href="/" aria-label={t('FlowLedger home')} className="flex min-w-0 items-center gap-2">
          <Logo compact />
          <span className="truncate text-[15px] font-semibold">{membership.orgName}</span>
        </Link>
        <div className="flex shrink-0 items-center gap-1">
        <LanguageSwitcher compact />
        <AccountMenu
          trigger={
            <button
              aria-label={t('Account menu')}
              className="flex size-10 items-center justify-center rounded-full bg-navy-100 text-sm font-semibold text-navy-900"
            >
              {initials(user.name)}
            </button>
          }
          memberships={memberships}
          currentOrgId={membership.orgId}
          onSwitch={switchOrg}
          onSignOut={signOut}
        />
        </div>
      </header>

      <main className="mx-auto w-full max-w-6xl px-4 pt-5 pb-28 sm:px-6 lg:px-8 lg:pt-8 lg:pb-12">
        <EmailVerifyBanner emailVerified={user.emailVerified !== false} />
        {children}
      </main>

      <MobileNav canAdd={canAdd} onAdd={() => openUdhaar()} />
      <KeyboardShortcut enabled={canAdd} onTrigger={() => openUdhaar()} />
    </div>
  );
}

function AccountMenu({
  trigger,
  memberships,
  currentOrgId,
  onSwitch,
  onSignOut,
}: {
  trigger: React.ReactNode;
  memberships: { orgId: string; orgName: string }[];
  currentOrgId: string;
  onSwitch: (id: string) => void;
  onSignOut: () => void;
}) {
  const router = useRouter();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>{trigger}</DropdownMenuTrigger>
      <DropdownMenuContent>
        {memberships.length > 1
          ? memberships.map((m) => (
              <DropdownMenuItem key={m.orgId} onSelect={() => onSwitch(m.orgId)} className={m.orgId === currentOrgId ? 'font-semibold' : ''}>
                {m.orgName}
                {m.orgId === currentOrgId ? <span className="ml-auto text-xs text-muted">{t('Current')}</span> : null}
              </DropdownMenuItem>
            ))
          : null}
        {memberships.length > 1 ? <DropdownMenuSeparator /> : null}
        <DropdownMenuItem onSelect={() => router.push('/settings')}>
          <Settings /> {t('Settings')}
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => router.push('/settings/security')}>
          <ShieldCheck /> {t('Account security')}
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={onSignOut}>
          <LogOut /> {t('Sign out')}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function MobileNav({ canAdd, onAdd }: { canAdd: boolean; onAdd: () => void }) {
  const pathname = usePathname();
  const { can } = useOrg();
  const item = (href: string, label: string, Icon: React.ComponentType<{ className?: string }>) => {
    const active = isActive(pathname, href);
    return (
      <Link
        href={href}
        aria-current={active ? 'page' : undefined}
        className={cn('flex min-h-14 flex-1 flex-col items-center justify-center gap-0.5 text-[11px] font-medium', active ? 'text-navy-900' : 'text-subtle')}
      >
        <Icon className="size-[22px]" />
        {tx(label)}
      </Link>
    );
  };
  return (
    <nav
      aria-label={t('Primary')}
      className="fixed inset-x-0 bottom-0 z-30 flex items-end border-t border-line bg-surface/95 pb-[env(safe-area-inset-bottom)] backdrop-blur lg:hidden"
    >
      {item('/', l('Home'), Home)}
      {can('udhaar.read') ? item('/udhaar', l('Udhaar'), BookOpen) : item('/payments', l('Payments'), Wallet)}
      {canAdd ? (
        <div className="flex flex-1 justify-center">
          <button
            onClick={onAdd}
            aria-label={t('Add udhaar')}
            className="-mt-5 flex size-14 items-center justify-center rounded-full bg-navy-900 text-white shadow-lg ring-4 ring-surface active:bg-navy-950"
          >
            <Plus className="size-7" aria-hidden />
          </button>
        </div>
      ) : null}
      {item('/customers', l('Customers'), Users)}
      {item('/more', l('More'), Menu)}
    </nav>
  );
}

/** Press "n" anywhere (outside inputs) to open quick udhaar entry. */
function KeyboardShortcut({ enabled, onTrigger }: { enabled: boolean; onTrigger: () => void }) {
  React.useEffect(() => {
    if (!enabled) return;
    const handler = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (e.key.toLowerCase() !== 'n' || e.metaKey || e.ctrlKey || e.altKey) return;
      if (t && (t.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName))) return;
      if (document.querySelector('[role="dialog"]')) return;
      e.preventDefault();
      onTrigger();
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [enabled, onTrigger]);
  return null;
}
