import { Pool } from 'pg';
import { runMigrations } from '@flowledger/database';
import { TEMPLATE_OWNER_URL, TEST_WORKERS, templateName, withDatabase, workerDatabase } from './env';

/** Migrate the template test database, empty it, then give every test worker its own fresh copy. */
export default async function setup(): Promise<void> {
  await runMigrations(TEMPLATE_OWNER_URL);
  const pool = new Pool({ connectionString: TEMPLATE_OWNER_URL, max: 1 });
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

  const admin = new Pool({ connectionString: withDatabase(TEMPLATE_OWNER_URL, 'postgres'), max: 1 });
  try {
    for (let n = 1; n <= TEST_WORKERS; n++) {
      // FORCE: a crashed earlier run may have left connections open to its worker database.
      await admin.query(`drop database if exists "${workerDatabase(n)}" with (force)`);
      await admin.query(`create database "${workerDatabase(n)}" template "${templateName}"`);
    }
  } finally {
    await admin.end();
  }
}
