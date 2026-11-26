import { Inject, Injectable } from '@nestjs/common';
import { hash, verify } from '@node-rs/argon2';
import { randomBytes, randomUUID } from 'node:crypto';
import { and, eq, gt, isNull, sql } from 'drizzle-orm';
import { jwtVerify, SignJWT } from 'jose';
import {
  ROLE_PERMISSIONS,
  type LoginInput,
  type MembershipSummary,
  type RegisterInput,
  type SessionResponse,
} from '@flowledger/contracts';
import {
  branches,
  financialAccounts,
  memberships,
  organizations,
  orgSubscriptions,
  sessions,
  SYSTEM_ACCOUNTS,
  users,
} from '@flowledger/database';
import { APP_CONFIG, type AppConfig } from '../../common/config';
import { AuditService } from '../../common/audit';
import { hashIp, randomToken, sha256 } from '../../common/crypto';
import { DbService } from '../../common/db';
import { AppError } from '../../common/errors';
import type { AuthUser } from '../../common/request-context';

export const ACCESS_TTL_SECONDS = 15 * 60;
export const REFRESH_TTL_SECONDS = 30 * 24 * 60 * 60;
/** A rotated refresh token re-presented within this window is treated as a benign race (two tabs), not theft. */
const ROTATION_GRACE_MS = 15_000;

// OWASP-recommended argon2id parameters.
const ARGON_OPTS = { memoryCost: 19456, timeCost: 2, parallelism: 1 };

export interface IssuedTokens {
  accessToken: string;
  refreshToken: string;
}

export interface ClientInfo {
  ip?: string;
  userAgent?: string;
}

@Injectable()
export class AuthService {
  private readonly secret: Uint8Array;
  private dummyHash: Promise<string>;

  constructor(
    private readonly db: DbService,
    private readonly audit: AuditService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {
    this.secret = new TextEncoder().encode(config.JWT_ACCESS_SECRET);
    // Used to equalise login timing when the email does not exist.
    this.dummyHash = hash('flowledger-timing-equaliser', ARGON_OPTS);
  }

  async register(input: RegisterInput, client: ClientInfo): Promise<IssuedTokens & { userId: string; orgId: string }> {
    const passwordHash = await hash(input.password, ARGON_OPTS);
    const userId = randomUUID();
    const orgId = randomUUID();
    await this.db.handle.tenant({ orgId, userId }, async (tx) => {
      const existing = await tx.select({ id: users.id }).from(users).where(sql`lower(${users.email}) = ${input.email}`);
      if (existing.length) throw new AppError('CONFLICT', 409, 'An account with this email already exists');
      await tx.insert(users).values({ id: userId, email: input.email, name: input.name, passwordHash });
      await tx.insert(organizations).values({ id: orgId, name: input.businessName, city: input.city ?? null, trustShareCode: randomBytes(4).toString('hex').toUpperCase() });
      await tx.insert(memberships).values({ orgId, userId, role: 'owner' });
      await tx.insert(branches).values({ orgId, name: 'Main', isDefault: true });
      await tx.insert(financialAccounts).values(SYSTEM_ACCOUNTS.map((a) => ({ orgId, code: a.code, name: a.name, type: a.type })));
      // 30-day trial of the Starter plan. Billing is not connected yet; plans are changed by FlowLedger support.
      await tx.insert(orgSubscriptions).values({ orgId, planCode: 'starter', status: 'trial', trialEndsAt: new Date(Date.now() + 30 * 86400_000).toISOString().slice(0, 10) });
      await this.audit.record(tx, {
        orgId,
        actorType: 'user',
        actorUserId: userId,
        action: 'org.created',
        entityType: 'organization',
        entityId: orgId,
        summary: `${input.name} created the business "${input.businessName}"`,
      });
    });
    const tokens = await this.createSession(userId, client);
    return { ...tokens, userId, orgId };
  }

  /**
   * Check the password. Without MFA a session is issued; with MFA on, the caller must complete the
   * second step (SecurityService.completeChallenge) before any session exists.
   */
  async login(input: LoginInput, client: ClientInfo): Promise<{ userId: string; mfaRequired: true } | (IssuedTokens & { userId: string; mfaRequired: false })> {
    const [user] = await this.db.db
      .select()
      .from(users)
      .where(sql`lower(${users.email}) = ${input.email}`);
    const ok = user
      ? await verify(user.passwordHash, input.password)
      : (await verify(await this.dummyHash, input.password), false);
    if (!user || !ok || user.status !== 'active') {
      throw new AppError('UNAUTHENTICATED', 401, 'Email or password is incorrect');
    }
    if (user.mfaEnabledAt) return { userId: user.id, mfaRequired: true };
    await this.db.db.update(users).set({ lastLoginAt: new Date() }).where(eq(users.id, user.id));
    const tokens = await this.createSession(user.id, client);
    return { ...tokens, userId: user.id, mfaRequired: false };
  }

  async createSession(userId: string, client: ClientInfo, familyId: string = randomUUID()): Promise<IssuedTokens> {
    const refreshToken = randomToken();
    await this.db.db.insert(sessions).values({
      userId,
      familyId,
      tokenHash: sha256(refreshToken),
      expiresAt: new Date(Date.now() + REFRESH_TTL_SECONDS * 1000),
      userAgent: client.userAgent?.slice(0, 300) ?? null,
      ipHash: hashIp(client.ip, this.config.JWT_ACCESS_SECRET),
    });
    const accessToken = await new SignJWT({ sid: familyId })
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject(userId)
      .setIssuedAt()
      .setIssuer('flowledger')
      .setAudience('flowledger-api')
      .setExpirationTime(`${ACCESS_TTL_SECONDS}s`)
      .sign(this.secret);
    return { accessToken, refreshToken };
  }

  /** Rotate a refresh token. Re-use of an already-rotated token revokes the whole session family. */
  async refresh(refreshToken: string, client: ClientInfo): Promise<IssuedTokens> {
    const tokenHash = sha256(refreshToken);
    const [claimed] = await this.db.db
      .update(sessions)
      .set({ rotatedAt: new Date() })
      .where(
        and(
          eq(sessions.tokenHash, tokenHash),
          isNull(sessions.rotatedAt),
          isNull(sessions.revokedAt),
          gt(sessions.expiresAt, new Date()),
        ),
      )
      .returning();
    if (claimed) return this.createSession(claimed.userId, client, claimed.familyId);

    const [existing] = await this.db.db.select().from(sessions).where(eq(sessions.tokenHash, tokenHash));
    if (existing?.rotatedAt && !existing.revokedAt && Date.now() - existing.rotatedAt.getTime() > ROTATION_GRACE_MS) {
      await this.revokeFamily(existing.familyId, 'refresh_token_reuse_detected');
    }
    throw new AppError('UNAUTHENTICATED', 401, 'Your session has expired. Please sign in again.');
  }

  async revokeFamily(familyId: string, reason: string): Promise<void> {
    await this.db.db
      .update(sessions)
      .set({ revokedAt: new Date(), revokeReason: reason })
      .where(and(eq(sessions.familyId, familyId), isNull(sessions.revokedAt)));
  }

  async revokeAllForUser(userId: string): Promise<void> {
    await this.db.db
      .update(sessions)
      .set({ revokedAt: new Date(), revokeReason: 'user_revoked_all' })
      .where(and(eq(sessions.userId, userId), isNull(sessions.revokedAt)));
  }

  async logoutByRefreshToken(refreshToken: string): Promise<void> {
    const [s] = await this.db.db.select().from(sessions).where(eq(sessions.tokenHash, sha256(refreshToken)));
    if (s) await this.revokeFamily(s.familyId, 'logout');
  }

  /** Verify access token AND that its session family is still live (supports immediate revocation). */
  async verifyAccessToken(token: string): Promise<AuthUser> {
    let payload: { sub?: string; sid?: unknown };
    try {
      ({ payload } = await jwtVerify(token, this.secret, { issuer: 'flowledger', audience: 'flowledger-api' }));
    } catch {
      throw new AppError('UNAUTHENTICATED', 401, 'Please sign in');
    }
    if (!payload.sub || typeof payload.sid !== 'string') throw new AppError('UNAUTHENTICATED', 401, 'Please sign in');
    const [live] = await this.db.db
      .select({ id: sessions.id })
      .from(sessions)
      .innerJoin(users, eq(users.id, sessions.userId))
      .where(
        and(
          eq(sessions.familyId, payload.sid),
          eq(sessions.userId, payload.sub),
          isNull(sessions.revokedAt),
          gt(sessions.expiresAt, new Date()),
          eq(users.status, 'active'),
        ),
      )
      .limit(1);
    if (!live) throw new AppError('UNAUTHENTICATED', 401, 'Your session has ended. Please sign in again.');
    return { userId: payload.sub, sessionFamilyId: payload.sid };
  }

  async session(userId: string): Promise<SessionResponse> {
    const [user] = await this.db.db.select().from(users).where(eq(users.id, userId));
    if (!user) throw new AppError('UNAUTHENTICATED', 401, 'Please sign in');
    const rows = await this.db.handle.asUser(userId, (tx) =>
      tx
        .select({ orgId: memberships.orgId, role: memberships.role, orgName: organizations.name })
        .from(memberships)
        .innerJoin(organizations, eq(organizations.id, memberships.orgId))
        .where(and(eq(memberships.userId, userId), eq(memberships.status, 'active'), eq(organizations.status, 'active'))),
    );
    const membershipList: MembershipSummary[] = rows.map((r) => ({
      orgId: r.orgId,
      orgName: r.orgName,
      role: r.role,
      permissions: [...ROLE_PERMISSIONS[r.role]],
    }));
    return { user: { id: user.id, name: user.name, email: user.email, mfaEnabled: Boolean(user.mfaEnabledAt), emailVerified: Boolean(user.emailVerifiedAt) }, memberships: membershipList };
  }

  hashPassword(password: string): Promise<string> {
    return hash(password, ARGON_OPTS);
  }
}
