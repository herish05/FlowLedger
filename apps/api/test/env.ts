/**
 * Each parallel test worker gets its own database (flowledger_test_w1, _w2, ...), copied from the migrated
 * template `flowledger_test` by global-setup. Test files never share rows, so they can run side by side.
 */
const OWNER_BASE = process.env.TEST_DATABASE_OWNER_URL ?? 'postgres://flowledger_owner:flowledger_owner_dev@localhost:55432/flowledger_test';
const APP_BASE = process.env.TEST_DATABASE_URL ?? 'postgres://flowledger_app:flowledger_app_dev@localhost:55432/flowledger_test';

/** Kept low on purpose: every worker runs a whole Nest app. Raise it with TEST_WORKERS on a bigger machine. */
export const TEST_WORKERS = Math.max(1, Number(process.env.TEST_WORKERS ?? 3));

export function withDatabase(url: string, name: string): string {
  const u = new URL(url);
  u.pathname = `/${name}`;
  return u.toString();
}

export const templateName = new URL(OWNER_BASE).pathname.slice(1);
export const workerDatabase = (n: number | string): string => `${templateName}_w${n}`;

export const TEMPLATE_OWNER_URL = OWNER_BASE;
const pool = process.env.VITEST_POOL_ID;
export const TEST_OWNER_URL = pool ? withDatabase(OWNER_BASE, workerDatabase(pool)) : OWNER_BASE;
export const TEST_APP_URL = pool ? withDatabase(APP_BASE, workerDatabase(pool)) : APP_BASE;
