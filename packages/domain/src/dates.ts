/**
 * Business-local calendar dates are represented as ISO strings "YYYY-MM-DD".
 * They are computed in the organization's timezone and never converted through
 * the server's local timezone. Timestamps (instants) remain UTC `Date`s.
 */

export type LocalDate = string;

export const DEFAULT_TIMEZONE = 'Asia/Kolkata';

const LOCAL_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

export function isLocalDate(value: unknown): value is LocalDate {
  if (typeof value !== 'string') return false;
  const m = LOCAL_DATE_RE.exec(value);
  if (!m) return false;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return d.toISOString().slice(0, 10) === value;
}

function assertLocalDate(value: LocalDate): void {
  if (!isLocalDate(value)) throw new Error(`Invalid local date: ${value}`);
}

/** Calendar date of `instant` in `timeZone`. */
export function localDateInZone(instant: Date, timeZone: string = DEFAULT_TIMEZONE): LocalDate {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(instant);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
  return `${get('year')}-${get('month')}-${get('day')}`;
}

/** Minutes since local midnight of `instant` in `timeZone` (0..1439). */
export function localMinutesInZone(instant: Date, timeZone: string = DEFAULT_TIMEZONE): number {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(instant);
  const h = Number(parts.find((p) => p.type === 'hour')?.value ?? 0);
  const m = Number(parts.find((p) => p.type === 'minute')?.value ?? 0);
  return h * 60 + m;
}

function toUtcDays(d: LocalDate): number {
  assertLocalDate(d);
  const [y, m, day] = d.split('-').map(Number) as [number, number, number];
  return Date.UTC(y, m - 1, day) / 86_400_000;
}

export function addDays(d: LocalDate, days: number): LocalDate {
  const ms = (toUtcDays(d) + days) * 86_400_000;
  return new Date(ms).toISOString().slice(0, 10);
}

/** b - a in whole days. */
export function diffDays(a: LocalDate, b: LocalDate): number {
  return toUtcDays(b) - toUtcDays(a);
}

export function compareLocalDates(a: LocalDate, b: LocalDate): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** Indian-style display: "07 Dec 2026". */
export function formatLocalDate(d: LocalDate): string {
  assertLocalDate(d);
  const [y, m, day] = d.split('-') as [string, string, string];
  return `${day} ${MONTHS[Number(m) - 1]} ${y}`;
}
