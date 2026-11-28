import { createParamDecorator, Injectable, SetMetadata, type CanActivate, type ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { eq } from 'drizzle-orm';
import { platformAdmins, users } from '@flowledger/database';
import { DbService } from '../../common/db';
import { AppError } from '../../common/errors';
import type { FlRequest } from '../../common/request-context';

export interface PlatformAdmin {
  userId: string;
  role: 'support' | 'superadmin';
  ipHash: string | null;
}

const SUPERADMIN = 'flowledger:superadmin';
/** Only superadmins (not support staff) may call this route. */
export const SuperAdminOnly = () => SetMetadata(SUPERADMIN, true);

export const CurrentAdmin = createParamDecorator((_: unknown, ctx: ExecutionContext): PlatformAdmin => {
  const admin = (ctx.switchToHttp().getRequest<FlRequest & { platformAdmin?: PlatformAdmin }>()).platformAdmin;
  if (!admin) throw new AppError('FORBIDDEN', 403, 'Platform administrators only');
  return admin;
});

/**
 * Runs after the global access guard has authenticated the user. Requires a platform_admins row (granted
 * only from the command line) AND two-step verification on the account. Everything else is 404 so the
 * admin surface is not discoverable.
 */
@Injectable()
export class PlatformAdminGuard implements CanActivate {
  constructor(
    private readonly db: DbService,
    private readonly reflector: Reflector,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<FlRequest & { platformAdmin?: PlatformAdmin }>();
    const userId = req.authUser?.userId;
    if (!userId) throw new AppError('UNAUTHENTICATED', 401, 'Please sign in');
    const [row] = await this.db.db
      .select({ role: platformAdmins.role, mfa: users.mfaEnabledAt, status: users.status })
      .from(platformAdmins)
      .innerJoin(users, eq(users.id, platformAdmins.userId))
      .where(eq(platformAdmins.userId, userId));
    if (!row || row.status !== 'active') throw new AppError('NOT_FOUND', 404, 'Not found');
    if (!row.mfa) throw new AppError('MFA_REQUIRED', 403, 'Turn on two-step verification to use the admin panel');
    const superOnly = this.reflector.getAllAndOverride<boolean>(SUPERADMIN, [context.getHandler(), context.getClass()]);
    if (superOnly && row.role !== 'superadmin') throw new AppError('FORBIDDEN', 403, 'Superadmin only');
    req.platformAdmin = { userId, role: row.role, ipHash: req.ipHash ?? null };
    return true;
  }
}
