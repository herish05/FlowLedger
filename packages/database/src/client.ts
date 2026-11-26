import { sql } from 'drizzle-orm';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { Pool, types, type PoolConfig } from 'pg';
import * as schema from './schema';

// DATE columns are business-local dates: never let pg convert them into JS Dates in server time.
types.setTypeParser(types.builtins.DATE, (v: string) => v);

export type Schema = typeof schema;
export type Database = NodePgDatabase<Schema>;
/** A transaction handle bound to one tenant via `app.org_id`. */
export type TenantTx = Parameters<Parameters<Database['transaction']>[0]>[0];

export interface TenantContext {
  orgId: string;
  userId?: string | null;
}

export interface DbHandle {
  pool: Pool;
  db: Database;
  /**
   * Run `fn` in a transaction scoped to one organization. Row-level security policies read
   * `app.org_id`, so even a query that forgets `WHERE org_id = …` cannot see other tenants.
   */
  tenant<T>(ctx: TenantContext, fn: (tx: TenantTx) => Promise<T>): Promise<T>;
  /** Transaction with only a user context (for listing a user's own memberships). */
  asUser<T>(userId: string, fn: (tx: TenantTx) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function createDb(connectionString: string, config: Omit<PoolConfig, 'connectionString'> = {}): DbHandle {
  const pool = new Pool({ connectionString, max: 10, ...config });
  const db = drizzle(pool, { schema });

  const tenant = <T>(ctx: TenantContext, fn: (tx: TenantTx) => Promise<T>): Promise<T> => {
    if (!UUID_RE.test(ctx.orgId)) throw new Error('Invalid organization context');
    if (ctx.userId && !UUID_RE.test(ctx.userId)) throw new Error('Invalid user context');
    return db.transaction(async (tx) => {
      await tx.execute(
        sql`select set_config('app.org_id', ${ctx.orgId}, true), set_config('app.user_id', ${ctx.userId ?? ''}, true)`,
      );
      return fn(tx);
    });
  };

  const asUser = <T>(userId: string, fn: (tx: TenantTx) => Promise<T>): Promise<T> => {
    if (!UUID_RE.test(userId)) throw new Error('Invalid user context');
    return db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('app.user_id', ${userId}, true)`);
      return fn(tx);
    });
  };

  return { pool, db, tenant, asUser, close: () => pool.end() };
}
