import { Inject, Injectable, type OnModuleDestroy } from '@nestjs/common';
import { createDb, type DbHandle, type TenantTx } from '@flowledger/database';
import { APP_CONFIG, type AppConfig } from './config';
import type { OrgContext } from './request-context';

@Injectable()
export class DbService implements OnModuleDestroy {
  readonly handle: DbHandle;

  constructor(@Inject(APP_CONFIG) config: AppConfig) {
    this.handle = createDb(config.DATABASE_URL);
  }

  get db() {
    return this.handle.db;
  }

  /** Tenant-scoped transaction for the current org member. */
  tx<T>(ctx: Pick<OrgContext, 'orgId' | 'userId'>, fn: (tx: TenantTx) => Promise<T>): Promise<T> {
    return this.handle.tenant({ orgId: ctx.orgId, userId: ctx.userId }, fn);
  }

  /** Tenant-scoped transaction without a user (public links, system jobs). */
  orgTx<T>(orgId: string, fn: (tx: TenantTx) => Promise<T>): Promise<T> {
    return this.handle.tenant({ orgId }, fn);
  }

  async onModuleDestroy(): Promise<void> {
    await this.handle.close();
  }
}
