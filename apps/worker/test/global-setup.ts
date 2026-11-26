import { Pool } from 'pg';
import { runMigrations } from '@flowledger/database';
import { ADMIN_URL, DB_NAME, OWNER_URL } from './env';

/** Worker tests use their own database so they can run in parallel with the API suite. */
export default async function setup(): Promise<void> {
  const admin = new Pool({ connectionString: ADMIN_URL, max: 1 });
  try {
    const exists = await admin.query('select 1 from pg_database where datname = $1', [DB_NAME]);
    if (!exists.rowCount) await admin.query(`create database ${DB_NAME}`);
  } finally {
    await admin.end();
  }
  await runMigrations(OWNER_URL);
  const pool = new Pool({ connectionString: OWNER_URL, max: 1 });
  try {
    const { rows } = await pool.query<{ tablename: string }>(`select tablename from pg_tables where schemaname = 'public' and tablename not in ('plans', 'trust_score_methodology_versions')`);
    await pool.query(`truncate ${rows.map((r) => `"${r.tablename}"`).join(', ')} cascade`);
    // Reference row from migrations: the system account that records gateway-confirmed payments.
    await pool.query(`insert into users (id, email, name, password_hash, status) values
      ('00000000-0000-0000-0000-000000000001', 'system@flowledger.internal', 'FlowLedger (online payment)', '!', 'disabled') on conflict do nothing`);
  } finally {
    await pool.end();
  }
}
