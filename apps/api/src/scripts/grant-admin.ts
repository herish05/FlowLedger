/**
 * Grant or remove FlowLedger platform-admin access. Run by an operator with the OWNER database URL:
 *   DATABASE_OWNER_URL=... node dist/scripts/grant-admin.js <email> <support|superadmin|remove>
 * There is deliberately no API for this.
 */
import { Pool } from 'pg';

async function main() {
  const [email, role] = process.argv.slice(2);
  const url = process.env.DATABASE_OWNER_URL;
  if (!url || !email || !['support', 'superadmin', 'remove'].includes(role ?? '')) {
    console.error('Usage: DATABASE_OWNER_URL=postgres://owner... node dist/scripts/grant-admin.js <email> <support|superadmin|remove>');
    process.exit(2);
  }
  const pool = new Pool({ connectionString: url, max: 1 });
  try {
    const u = await pool.query<{ id: string; mfa: boolean }>('select id, mfa_enabled_at is not null as mfa from users where lower(email) = lower($1)', [email]);
    if (!u.rows[0]) throw new Error(`No user with email ${email}`);
    if (role === 'remove') {
      await pool.query('delete from platform_admins where user_id = $1', [u.rows[0].id]);
      console.log(`Removed platform access for ${email}`);
    } else {
      await pool.query('insert into platform_admins (user_id, role) values ($1, $2) on conflict (user_id) do update set role = excluded.role', [u.rows[0].id, role]);
      console.log(`${email} is now a platform ${role}.${u.rows[0].mfa ? '' : ' They must turn on two-step verification before the admin API will work.'}`);
    }
  } finally {
    await pool.end();
  }
}

main().catch((e: unknown) => {
  console.error((e as Error).message);
  process.exit(1);
});
