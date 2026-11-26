import { Pool } from 'pg';
import { runMigrations } from '@flowledger/database';
import { TEST_OWNER_URL } from './env';

/** Migrate the dedicated test database and start from empty tables. */
export default async function setup(): Promise<void> {
  await runMigrations(TEST_OWNER_URL);
  const pool = new Pool({ connectionString: TEST_OWNER_URL, max: 1 });
  try {
    const { rows } = await pool.query<{ tablename: string }>(
      `select tablename from pg_tables where schemaname = 'public' and tablename not in ('plans', 'trust_score_methodology_versions')`,
    );
    // TRUNCATE bypasses the row-level no-delete triggers; acceptable only for the throwaway test database.
    await pool.query(`truncate ${rows.map((r) => `"${r.tablename}"`).join(', ')} cascade`);
    // Reference row from migrations: the system account that records gateway-confirmed payments.
    await pool.query(`insert into users (id, email, name, password_hash, status) values
      ('00000000-0000-0000-0000-000000000001', 'system@flowledger.internal', 'FlowLedger (online payment)', '!', 'disabled') on conflict do nothing`);
  } finally {
    await pool.end();
  }
}
