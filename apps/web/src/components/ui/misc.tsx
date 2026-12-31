import * as React from 'react';
import { cn } from '@/lib/utils';
import { t, tx } from '@/lib/i18n/translate';

export function Card({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return <div className={cn('rounded-[var(--radius-card)] border border-line bg-surface', className)} {...props} />;
}

export function CardHeader({
  title,
  action,
  description,
  className,
}: {
  title: React.ReactNode;
  action?: React.ReactNode;
  description?: React.ReactNode;
  className?: string;
}) {
  return (
    <div className={cn('flex items-start justify-between gap-3 px-5 pt-4 pb-3', className)}>
      <div className="min-w-0">
        <h2 className="text-[15px] font-semibold text-ink">{title}</h2>
        {description ? <p className="mt-0.5 text-sm text-muted">{description}</p> : null}
      </div>
      {action}
    </div>
  );
}

export function Skeleton({ className }: { className?: string }) {
  return <div aria-hidden className={cn('animate-skeleton rounded-md bg-navy-100/70', className)} />;
}

export function SkeletonRows({ rows = 5 }: { rows?: number }) {
  return (
    <div className="flex flex-col gap-3 p-5" role="status" aria-label={t('Loading')}>
      {Array.from({ length: rows }, (_, i) => (
        <Skeleton key={i} className="h-10 w-full" />
      ))}
    </div>
  );
}

export function EmptyState({
  icon,
  title,
  description,
  action,
}: {
  icon?: React.ReactNode;
  title: string;
  description?: string;
  action?: React.ReactNode;
}) {
  return (
    <div className="flex flex-col items-center px-6 py-12 text-center">
      {icon ? <div className="mb-3 flex size-12 items-center justify-center rounded-full bg-navy-50 text-navy-700">{icon}</div> : null}
      <p className="font-semibold text-ink">{title}</p>
      {description ? <p className="mt-1 max-w-sm text-sm text-muted">{description}</p> : null}
      {action ? <div className="mt-4">{action}</div> : null}
    </div>
  );
}

export function PageHeader({
  title,
  description,
  actions,
}: {
  title: string;
  description?: React.ReactNode;
  actions?: React.ReactNode;
}) {
  return (
    <div className="mb-5 flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
      <div className="min-w-0">
        <h1 className="text-2xl font-semibold tracking-tight text-ink">{title}</h1>
        {description ? <p className="mt-1 text-sm text-muted">{description}</p> : null}
      </div>
      {actions ? <div className="flex flex-wrap gap-2">{actions}</div> : null}
    </div>
  );
}

export function ErrorPanel({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div role="alert" className="m-5 rounded-lg border border-danger/20 bg-danger-soft p-4 text-sm text-danger">
      <p className="font-medium">{t('Couldn’t load this')}</p>
      <p className="mt-1">{message}</p>
      {onRetry ? (
        <button onClick={onRetry} className="mt-2 font-medium underline underline-offset-2">
          {t('Try again')}
        </button>
      ) : null}
    </div>
  );
}

export function Pagination({
  page,
  pageSize,
  total,
  onPage,
}: {
  page: number;
  pageSize: number;
  total: number;
  onPage: (p: number) => void;
}) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  if (total <= pageSize) return null;
  return (
    <nav className="flex items-center justify-between border-t border-line px-5 py-3 text-sm" aria-label={t('Pagination')}>
      <span className="text-muted">
        {t('Page {page} of {pages} · {total} total', { page, pages, total })}
      </span>
      <div className="flex gap-2">
        <button
          className="h-9 rounded-lg border border-line px-3 font-medium disabled:opacity-40"
          onClick={() => onPage(page - 1)}
          disabled={page <= 1}
        >
          {t('Previous')}
        </button>
        <button
          className="h-9 rounded-lg border border-line px-3 font-medium disabled:opacity-40"
          onClick={() => onPage(page + 1)}
          disabled={page >= pages}
        >
          {t('Next')}
        </button>
      </div>
    </nav>
  );
}

/** Segmented filter control (radio semantics). */
export function Segmented<T extends string>({
  value,
  onChange,
  options,
  label,
}: {
  value: T;
  onChange: (v: T) => void;
  options: { value: T; label: string }[];
  label: string;
}) {
  return (
    <div role="radiogroup" aria-label={tx(label)} className="flex max-w-full overflow-x-auto rounded-lg border border-line bg-surface p-0.5">
      {options.map((o) => (
        <button
          key={o.value}
          role="radio"
          aria-checked={value === o.value}
          onClick={() => onChange(o.value)}
          className={cn(
            'h-9 shrink-0 rounded-md px-3 text-sm font-medium whitespace-nowrap transition-colors',
            value === o.value ? 'bg-navy-900 text-white' : 'text-muted hover:text-ink',
          )}
        >
          {tx(o.label)}
        </button>
      ))}
    </div>
  );
}

export function Stat({
  label,
  value,
  sub,
  tone = 'default',
}: {
  label: string;
  value: React.ReactNode;
  sub?: React.ReactNode;
  tone?: 'default' | 'danger' | 'positive' | 'pending';
}) {
  const toneCls = {
    default: 'text-ink',
    danger: 'text-danger',
    positive: 'text-positive',
    pending: 'text-pending',
  }[tone];
  return (
    <div className="min-w-0">
      <p className="text-[13px] font-medium text-muted">{label}</p>
      <p className={cn('num mt-1 truncate text-2xl font-semibold tracking-tight', toneCls)}>{value}</p>
      {sub ? <p className="mt-0.5 text-[13px] text-muted">{sub}</p> : null}
    </div>
  );
}

/** Shown when a member opens a page their role cannot use (the API would refuse it anyway). */
export function NoAccess() {
  return (
    <div className="mx-auto mt-10 max-w-md rounded-[var(--radius-card)] border border-line bg-surface px-6 py-10 text-center">
      <p className="font-semibold text-ink">{t('You don’t have access to this page')}</p>
      <p className="mt-1 text-sm text-muted">{t('Your role doesn’t include this section. Ask the business owner if you need it.')}</p>
      <a href="/" className="mt-4 inline-block text-sm font-medium text-navy-700 hover:underline">{t('Go to home')}</a>
    </div>
  );
}
