export * from './money';
export * from './dates';
export * from './ledger';
export * from './allocation';
export * from './credit-policy';
export * from './promises';
export * from './reminders';
export * from './behaviour';
export * from './recurrence';
export * from './cashflow';
export * from './gst';
export * from './voice';

/** Human-friendly unique reference: UDH-2611-00042. Uniqueness is guaranteed by a per-org DB sequence. */
export type ReferencePrefix =
  | 'UDH' | 'PAY' | 'REV' | 'OPN' | 'BIL' | 'BRV' | 'SPY' | 'EXP' | 'ERV' | 'SAL' | 'CNL' | 'STM'
  /** Payment undone · advance returned · discount given · supplier payment undone. */
  | 'PRV' | 'RFD' | 'DSC' | 'SRV';

export function formatReference(prefix: ReferencePrefix, localDate: string, seq: number): string {
  const yymm = `${localDate.slice(2, 4)}${localDate.slice(5, 7)}`;
  return `${prefix}-${yymm}-${String(seq).padStart(5, '0')}`;
}
export * from './words';
export * from './analytics';
export * from './assistant';
export * from './trust';
