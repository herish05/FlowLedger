import { Inject, Injectable, type CanActivate, type ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { and, eq } from 'drizzle-orm';
import { ROLE_PERMISSIONS, type Permission } from '@flowledger/contracts';
import { memberships, organizations, users } from '@flowledger/database';
import { AuthService } from '../modules/auth/auth.service';
import { APP_CONFIG, type AppConfig } from './config';
import { hashIp } from './crypto';
import { DbService } from './db';
import { AppError } from './errors';
import { IS_PUBLIC, REQUIRED_PERMISSION, type FlRequest } from './request-context';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
export const CSRF_HEADER = 'x-requested-with';
export const CSRF_VALUE = 'flowledger';

/**
 * Global guard, in order:
 *  1. CSRF: state-changing requests must carry `X-Requested-With: flowledger`
 *     (cross-site forms cannot set custom headers; CORS blocks cross-origin scripts).
 *  2. Authentication (skipped for @Public routes).
 *  3. Tenant membership for `/orgs/:orgId/...` routes. Non-members get 404, not 403,
 *     so the existence of other businesses is not revealed.
 *  4. Permission check from @RequirePermission.
 */
@Injectable()
export class AccessGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly auth: AuthService,
    private readonly db: DbService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<FlRequest>();
    req.ipHash = hashIp(req.ip, this.config.JWT_ACCESS_SECRET) ?? undefined;

    // Signed provider webhooks are server-to-server; they carry no cookies, so CSRF does not apply.
    const isWebhook = req.path.startsWith('/api/v1/public/webhooks/');
    if (!SAFE_METHODS.has(req.method) && !isWebhook && req.header(CSRF_HEADER) !== CSRF_VALUE) {
      throw new AppError('FORBIDDEN', 403, 'Missing request verification header');
    }

    const targets = [context.getHandler(), context.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, targets)) return true;

    const bearer = req.header('authorization')?.match(/^Bearer (.+)$/)?.[1];
    const token = bearer ?? (req.cookies as Record<string, string> | undefined)?.fl_at;
    if (!token) throw new AppError('UNAUTHENTICATED', 401, 'Please sign in');
    req.authUser = await this.auth.verifyAccessToken(token);

    const permission = this.reflector.getAllAndOverride<Permission | undefined>(REQUIRED_PERMISSION, targets);
    if (!permission) return true;

    const rawOrgId = req.params.orgId;
    const orgId = typeof rawOrgId === 'string' ? rawOrgId : undefined;
    if (!orgId || !UUID_RE.test(orgId)) throw new AppError('NOT_FOUND', 404, 'Business not found');
    const userId = req.authUser.userId;
    const [m] = await this.db.handle.asUser(userId, (tx) =>
      tx
        .select({ role: memberships.role, timezone: organizations.timezone, requireMfa: organizations.requireMfa })
        .from(memberships)
        .innerJoin(organizations, eq(organizations.id, memberships.orgId))
        .where(
          and(
            eq(memberships.orgId, orgId),
            eq(memberships.userId, userId),
            eq(memberships.status, 'active'),
            eq(organizations.status, 'active'),
          ),
        ),
    );
    if (!m) throw new AppError('NOT_FOUND', 404, 'Business not found');
    if (m.requireMfa) {
      const [u] = await this.db.db.select({ mfa: users.mfaEnabledAt }).from(users).where(eq(users.id, userId));
      if (!u?.mfa) throw new AppError('MFA_REQUIRED', 403, 'This business requires two-step verification. Turn it on in your account security settings.');
    }
    const permissions = ROLE_PERMISSIONS[m.role];
    if (!permissions.has(permission)) {
      throw new AppError('FORBIDDEN', 403, 'Your role does not allow this action', { required: permission, role: m.role });
    }
    req.orgContext = {
      orgId,
      userId,
      role: m.role,
      permissions,
      timezone: m.timezone,
      ipHash: req.ipHash ?? null,
      userAgent: req.header('user-agent')?.slice(0, 300) ?? null,
    };
    return true;
  }
}
