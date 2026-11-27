import { cn } from '@/lib/utils';

export function Logo({ inverted, compact }: { inverted?: boolean; compact?: boolean }) {
  return (
    <span className={cn('inline-flex items-center gap-2.5', inverted ? 'text-white' : 'text-navy-900')}>
      <svg viewBox="0 0 32 32" className="size-8" aria-hidden>
        <rect width="32" height="32" rx="9" className={inverted ? 'fill-white' : 'fill-navy-900'} />
        <path d="M9 21.5c3.5 0 4.5-11 8-11s3.5 6 6 6" fill="none" strokeWidth="2.6" strokeLinecap="round" className={inverted ? 'stroke-navy-900' : 'stroke-white'} />
        <circle cx="23" cy="16.5" r="2.2" className="fill-emerald-400" />
      </svg>
      {compact ? null : <span className="text-lg font-semibold tracking-tight">FlowLedger</span>}
    </span>
  );
}
