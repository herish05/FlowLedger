import {
  AlertTriangle,
  BadgeCheck,
  CheckCircle2,
  CircleDashed,
  CircleSlash,
  Clock,
  HelpCircle,
  MessageCircleWarning,
  PenLine,
  RotateCcw,
  ShieldCheck,
  XCircle,
} from 'lucide-react';
import type { ReactNode } from 'react';
import { formatINR } from '@flowledger/domain';
import { cn } from '@/lib/utils';
import { l, t, tx } from '@/lib/i18n/translate';

type Tone = 'positive' | 'pending' | 'danger' | 'neutral' | 'info';

const toneCls: Record<Tone, string> = {
  positive: 'bg-positive-soft text-positive',
  pending: 'bg-pending-soft text-pending',
  danger: 'bg-danger-soft text-danger',
  info: 'bg-info-soft text-info',
  neutral: 'bg-navy-50 text-muted',
};

export function Badge({ tone, icon, children, className }: { tone: Tone; icon?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <span
      className={cn(
        'inline-flex h-6 items-center gap-1 rounded-full px-2 text-xs font-medium whitespace-nowrap [&_svg]:size-3.5',
        toneCls[tone],
        className,
      )}
    >
      {icon}
      {children}
    </span>
  );
}

const ACK: Record<string, { tone: Tone; label: string; icon: ReactNode }> = {
  pending: { tone: 'pending', label: l('Not acknowledged'), icon: <Clock aria-hidden /> },
  acknowledged: { tone: 'positive', label: l('Acknowledged'), icon: <CheckCircle2 aria-hidden /> },
  disputed: { tone: 'danger', label: l('Disputed'), icon: <MessageCircleWarning aria-hidden /> },
  clarification_requested: { tone: 'info', label: l('Question asked'), icon: <HelpCircle aria-hidden /> },
  partially_acknowledged: { tone: 'pending', label: l('Partly acknowledged'), icon: <CircleDashed aria-hidden /> },
  cancelled: { tone: 'neutral', label: l('Not applicable'), icon: <CircleSlash aria-hidden /> },
  corrected: { tone: 'neutral', label: l('Corrected'), icon: <PenLine aria-hidden /> },
};

export function AckBadge({ status }: { status: string }) {
  const s = ACK[status] ?? { tone: 'neutral' as Tone, label: status, icon: <HelpCircle aria-hidden /> };
  return (
    <Badge tone={s.tone} icon={s.icon}>
      {tx(s.label)}
    </Badge>
  );
}

export function ackMethodLabel(method: string | null): string | null {
  switch (method) {
    case 'link':
      return t('Confirmed by the customer via secure link');
    case 'otp':
      return t('Confirmed by the customer with a one-time code (OTP)');
    case 'staff_assisted':
      return t('Recorded by staff (customer present)');
    case 'portal':
      return t('Confirmed in the customer portal');
    case 'qr':
      return t('Confirmed by QR code');
    default:
      return null;
  }
}

export function EntryStatusBadge({ status, openPaise, dueDate, today }: { status: string; openPaise: number; dueDate: string | null; today: string }) {
  if (status === 'reversed') return <Badge tone="neutral" icon={<RotateCcw aria-hidden />}>{t('Reversed')}</Badge>;
  if (openPaise === 0) return <Badge tone="positive" icon={<CheckCircle2 aria-hidden />}>{t('Settled')}</Badge>;
  if (dueDate && dueDate < today) return <Badge tone="danger" icon={<AlertTriangle aria-hidden />}>{t('Overdue')}</Badge>;
  return <Badge tone="info" icon={<Clock aria-hidden />}>{t('Open')}</Badge>;
}

export function VerificationBadge({ level }: { level: string }) {
  switch (level) {
    case 'contact_verified':
      return <Badge tone="positive" icon={<BadgeCheck aria-hidden />}>{t('Phone verified')}</Badge>;
    case 'portal_registered':
      return <Badge tone="positive" icon={<BadgeCheck aria-hidden />}>{t('Portal registered')}</Badge>;
    case 'identity_verified':
      return <Badge tone="positive" icon={<ShieldCheck aria-hidden />}>{t('Identity verified')}</Badge>;
    default:
      return <Badge tone="neutral" icon={<CircleDashed aria-hidden />}>{t('Unverified')}</Badge>;
  }
}

const PROMISE: Record<string, { tone: Tone; label: string; icon: ReactNode }> = {
  upcoming: { tone: 'info', label: l('Upcoming'), icon: <Clock aria-hidden /> },
  fulfilled: { tone: 'positive', label: l('Kept'), icon: <CheckCircle2 aria-hidden /> },
  partially_fulfilled: { tone: 'pending', label: l('Partly kept'), icon: <CircleDashed aria-hidden /> },
  missed: { tone: 'danger', label: l('Missed'), icon: <XCircle aria-hidden /> },
  rescheduled: { tone: 'neutral', label: l('Rescheduled'), icon: <RotateCcw aria-hidden /> },
  cancelled: { tone: 'neutral', label: l('Cancelled'), icon: <CircleSlash aria-hidden /> },
};

export function PromiseBadge({ status }: { status: string }) {
  const s = PROMISE[status] ?? PROMISE.upcoming!;
  return (
    <Badge tone={s.tone} icon={s.icon}>
      {tx(s.label)}
    </Badge>
  );
}

const DISPUTE: Record<string, { tone: Tone; label: string; icon: ReactNode }> = {
  open: { tone: 'danger', label: l('Open'), icon: <MessageCircleWarning aria-hidden /> },
  under_review: { tone: 'pending', label: l('Under review'), icon: <Clock aria-hidden /> },
  resolved_upheld: { tone: 'neutral', label: l('Resolved · kept'), icon: <CheckCircle2 aria-hidden /> },
  resolved_corrected: { tone: 'positive', label: l('Resolved · corrected'), icon: <PenLine aria-hidden /> },
  withdrawn: { tone: 'neutral', label: l('Withdrawn'), icon: <CircleSlash aria-hidden /> },
};

export function DisputeBadge({ status }: { status: string }) {
  const s = DISPUTE[status] ?? DISPUTE.open!;
  return (
    <Badge tone={s.tone} icon={s.icon}>
      {tx(s.label)}
    </Badge>
  );
}

export function Money({ paise, className, tone }: { paise: number; className?: string; tone?: 'auto' }) {
  return (
    <span className={cn('num', tone === 'auto' && paise > 0 && 'text-ink', tone === 'auto' && paise < 0 && 'text-positive', className)}>
      {formatINR(paise)}
    </span>
  );
}
