import { Inject, Injectable } from '@nestjs/common';
import { hash, verify } from '@node-rs/argon2';
import { and, desc, eq, gt, isNull, ne, or, sql } from 'drizzle-orm';
import QRCode from 'qrcode';
import type { MfaChallengeResponse, MfaSetupResponse, MfaStatusDto, SecurityEventDto } from '@flowledger/contracts';
import { emailVerificationTokens, mfaChallenges, mfaRecoveryCodes, passwordResetTokens, sessions, users, userSecurityEvents } from '@flowledger/database';
import type { MessagingProvider } from '@flowledger/messaging';
import { APP_CONFIG, type AppConfig } from '../../common/config';
import { hashIp, randomToken, sha256 } from '../../common/crypto';
import { DbService } from '../../common/db';
import { AppError, conflict, invalidState } from '../../common/errors';
import {
  decryptSecret,
  encryptSecret,
  mfaKey,
  newRecoveryCodes,
  newTotpSecret,
  normaliseRecoveryCode,
  otpauthUrl,
  verifyTotp,
  base32Encode,
} from '../../common/totp';
import { MESSAGING_PROVIDER } from '../messaging/messaging.module';
import { AuthService, type ClientInfo, type IssuedTokens } from './auth.service';

const RESET_TTL_MS = 30 * 60 * 1000;
const MAX_RESETS_PER_HOUR = 3;
const CHALLENGE_TTL_MS = 5 * 60 * 1000;
const MAX_CHALLENGE_ATTEMPTS = 5;
const ARGON_OPTS = { memoryCost: 19456, timeCost: 2, parallelism: 1 };

const unauthorized = (message: string) => new AppError('UNAUTHENTICATED', 401, message);

@Injectable()
export class SecurityService {
  private readonly key: Buffer;

  constructor(
    private readonly db: DbService,
    private readonly auth: AuthService,
    @Inject(MESSAGING_PROVIDER) private readonly messaging: MessagingProvider,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {
    this.key = mfaKey(config.MFA_ENCRYPTION_KEY, config.JWT_ACCESS_SECRET);
  }

  private async event(userId: string, event: string, client: ClientInfo = {}) {
    await this.db.db.insert(userSecurityEvents).values({
      userId,
      event,
      ipHash: hashIp(client.ip, this.config.JWT_ACCESS_SECRET),
      userAgent: client.userAgent?.slice(0, 300) ?? null,
    });
  }

  // ------------------------------------------------------------------ Email verification

  /** Send (or re-send) a verification link. At most 3 per hour; already-verified accounts get nothing. */
  async sendEmailVerification(userId: string): Promise<{ ok: true; alreadyVerified: boolean }> {
    const [user] = await this.db.db.select().from(users).where(eq(users.id, userId));
    if (!user) throw unauthorized('Please sign in');
    if (user.emailVerifiedAt) return { ok: true, alreadyVerified: true };
    const [recent] = await this.db.db
      .select({ n: sql<number>`count(*)::int` })
      .from(emailVerificationTokens)
      .where(and(eq(emailVerificationTokens.userId, userId), gt(emailVerificationTokens.createdAt, new Date(Date.now() - 3600_000))));
    if ((recent?.n ?? 0) >= 3) return { ok: true, alreadyVerified: false };
    const token = randomToken();
    const [row] = await this.db.db
      .insert(emailVerificationTokens)
      .values({ userId, tokenHash: sha256(token), expiresAt: new Date(Date.now() + 24 * 3600_000) })
      .returning({ id: emailVerificationTokens.id });
    await this.messaging.send({
      channel: 'email',
      to: user.email,
      templateKey: 'auth.verify_email',
      idempotencyKey: `verify-email:${row!.id}`,
      body: `Hello ${user.name},\n\nPlease confirm this email address for your FlowLedger account (valid for 24 hours):\n${this.config.PUBLIC_APP_URL}/verify-email/${token}\n\nIf you did not create a FlowLedger account, ignore this email.`,
    });
    return { ok: true, alreadyVerified: false };
  }

  async verifyEmail(token: string): Promise<{ ok: true }> {
    const [claimed] = await this.db.db
      .update(emailVerificationTokens)
      .set({ usedAt: new Date() })
      .where(and(eq(emailVerificationTokens.tokenHash, sha256(token)), isNull(emailVerificationTokens.usedAt), gt(emailVerificationTokens.expiresAt, new Date())))
      .returning({ userId: emailVerificationTokens.userId });
    if (!claimed) throw new AppError('LINK_EXPIRED', 410, 'This verification link has expired or was already used. Ask for a new one.');
    await this.db.db.update(users).set({ emailVerifiedAt: new Date() }).where(and(eq(users.id, claimed.userId), isNull(users.emailVerifiedAt)));
    await this.event(claimed.userId, 'email_verified');
    return { ok: true };
  }

  // ------------------------------------------------------------------ Password reset

  /**
   * Always answers the same way, whether or not the email has an account, so the endpoint cannot be
   * used to discover who uses FlowLedger. At most 3 links per account per hour.
   */
  async requestPasswordReset(email: string, client: ClientInfo): Promise<{ ok: true }> {
    const [user] = await this.db.db.select().from(users).where(sql`lower(${users.email}) = ${email}`);
    if (!user || user.status !== 'active') return { ok: true };
    const [recent] = await this.db.db
      .select({ n: sql<number>`count(*)::int` })
      .from(passwordResetTokens)
      .where(and(eq(passwordResetTokens.userId, user.id), gt(passwordResetTokens.createdAt, new Date(Date.now() - 3600_000))));
    if ((recent?.n ?? 0) >= MAX_RESETS_PER_HOUR) return { ok: true };

    const token = randomToken();
    const [row] = await this.db.db
      .insert(passwordResetTokens)
      .values({
        userId: user.id,
        tokenHash: sha256(token),
        expiresAt: new Date(Date.now() + RESET_TTL_MS),
        ipHash: hashIp(client.ip, this.config.JWT_ACCESS_SECRET),
      })
      .returning({ id: passwordResetTokens.id });
    const link = `${this.config.PUBLIC_APP_URL}/reset-password/${token}`;
    await this.messaging.send({
      channel: 'email',
      to: user.email,
      templateKey: 'auth.password_reset',
      idempotencyKey: `password-reset:${row!.id}`,
      body:
        `Hello ${user.name},\n\nSomeone asked to reset the password of your FlowLedger account. ` +
        `If it was you, open this link within 30 minutes:\n${link}\n\n` +
        `If you did not ask for this, ignore this email; your password stays the same. FlowLedger will never ask for your password, OTP or UPI PIN.`,
    });
    await this.event(user.id, 'password_reset_requested', client);
    return { ok: true };
  }

  /** Single-use: the token is claimed atomically. Every session is signed out afterwards. MFA stays on. */
  async confirmPasswordReset(token: string, password: string, client: ClientInfo): Promise<{ ok: true }> {
    const passwordHash = await hash(password, ARGON_OPTS);
    const userId = await this.db.db.transaction(async (tx) => {
      const [claimed] = await tx
        .update(passwordResetTokens)
        .set({ usedAt: new Date() })
        .where(and(eq(passwordResetTokens.tokenHash, sha256(token)), isNull(passwordResetTokens.usedAt), gt(passwordResetTokens.expiresAt, new Date())))
        .returning({ userId: passwordResetTokens.userId });
      if (!claimed) return null;
      const [user] = await tx.select({ status: users.status }).from(users).where(eq(users.id, claimed.userId));
      if (user?.status !== 'active') return null;
      await tx.update(users).set({ passwordHash, passwordChangedAt: new Date() }).where(eq(users.id, claimed.userId));
      // Any other outstanding reset links stop working too.
      await tx
        .update(passwordResetTokens)
        .set({ usedAt: new Date() })
        .where(and(eq(passwordResetTokens.userId, claimed.userId), isNull(passwordResetTokens.usedAt)));
      await tx
        .update(sessions)
        .set({ revokedAt: new Date(), revokeReason: 'password_reset' })
        .where(and(eq(sessions.userId, claimed.userId), isNull(sessions.revokedAt)));
      return claimed.userId;
    });
    if (!userId) throw new AppError('LINK_EXPIRED', 410, 'This reset link has expired or was already used. Ask for a new one.');
    await this.event(userId, 'password_reset_completed', client);
    return { ok: true };
  }

  /** Change password while signed in. Other devices are signed out; this one stays signed in. */
  async changePassword(userId: string, currentFamilyId: string, current: string, next: string, client: ClientInfo): Promise<{ ok: true }> {
    const [user] = await this.db.db.select().from(users).where(eq(users.id, userId));
    if (!user || !(await verify(user.passwordHash, current))) throw unauthorized('Your current password is incorrect');
    if (await verify(user.passwordHash, next)) throw new AppError('VALIDATION_FAILED', 422, 'Choose a password different from the current one');
    await this.db.db.update(users).set({ passwordHash: await hash(next, ARGON_OPTS), passwordChangedAt: new Date() }).where(eq(users.id, userId));
    await this.db.db
      .update(sessions)
      .set({ revokedAt: new Date(), revokeReason: 'password_changed' })
      .where(and(eq(sessions.userId, userId), isNull(sessions.revokedAt), ne(sessions.familyId, currentFamilyId)));
    await this.event(userId, 'password_changed', client);
    return { ok: true };
  }

  // ------------------------------------------------------------------ MFA (TOTP)

  async mfaStatus(userId: string): Promise<MfaStatusDto> {
    const [user] = await this.db.db.select({ enabledAt: users.mfaEnabledAt }).from(users).where(eq(users.id, userId));
    const [codes] = await this.db.db
      .select({ n: sql<number>`count(*)::int` })
      .from(mfaRecoveryCodes)
      .where(and(eq(mfaRecoveryCodes.userId, userId), isNull(mfaRecoveryCodes.usedAt)));
    return { enabled: Boolean(user?.enabledAt), enabledAt: user?.enabledAt?.toISOString() ?? null, recoveryCodesRemaining: user?.enabledAt ? (codes?.n ?? 0) : 0 };
  }

  /** Start setup: a new secret is stored (encrypted) but MFA stays off until a code from it is confirmed. */
  async mfaSetup(userId: string): Promise<MfaSetupResponse> {
    const [user] = await this.db.db.select().from(users).where(eq(users.id, userId));
    if (!user) throw unauthorized('Please sign in');
    if (user.mfaEnabledAt) throw conflict('Two-step verification is already on. Turn it off first to set up a new device.');
    const secret = newTotpSecret();
    await this.db.db
      .update(users)
      .set({ mfaSecretEncrypted: encryptSecret(this.key, secret, userId), mfaLastStep: null })
      .where(eq(users.id, userId));
    const url = otpauthUrl(secret, user.email);
    const svg = await QRCode.toString(url, { type: 'svg', errorCorrectionLevel: 'M', margin: 1 });
    return { secret: base32Encode(secret), otpauthUrl: url, qrSvgDataUrl: `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}` };
  }

  /** Confirm setup with a code from the app. Returns recovery codes ONCE; only their hashes are stored. */
  async mfaEnable(userId: string, code: string, client: ClientInfo): Promise<{ recoveryCodes: string[] }> {
    const [user] = await this.db.db.select().from(users).where(eq(users.id, userId));
    if (!user?.mfaSecretEncrypted) throw invalidState('Start two-step verification setup first');
    if (user.mfaEnabledAt) throw conflict('Two-step verification is already on');
    const step = verifyTotp(decryptSecret(this.key, user.mfaSecretEncrypted, userId), code);
    if (step === null) throw new AppError('VALIDATION_FAILED', 422, 'That code is not right. Check the time on your phone and try the newest code.');
    const codes = newRecoveryCodes();
    await this.db.db.transaction(async (tx) => {
      await tx.update(users).set({ mfaEnabledAt: new Date(), mfaLastStep: step }).where(eq(users.id, userId));
      await tx.update(mfaRecoveryCodes).set({ usedAt: new Date() }).where(and(eq(mfaRecoveryCodes.userId, userId), isNull(mfaRecoveryCodes.usedAt)));
      await tx.insert(mfaRecoveryCodes).values(codes.map((c) => ({ userId, codeHash: sha256(normaliseRecoveryCode(c)) })));
    });
    await this.event(userId, 'mfa_enabled', client);
    return { recoveryCodes: codes };
  }

  async mfaDisable(userId: string, password: string, code: string, client: ClientInfo): Promise<{ ok: true }> {
    const [user] = await this.db.db.select().from(users).where(eq(users.id, userId));
    if (!user?.mfaEnabledAt || !user.mfaSecretEncrypted) throw invalidState('Two-step verification is not on');
    if (!(await verify(user.passwordHash, password))) throw unauthorized('Your password is incorrect');
    if (!(await this.consumeTotp(userId, user.mfaSecretEncrypted, user.mfaLastStep, code))) {
      throw new AppError('VALIDATION_FAILED', 422, 'That code is not right');
    }
    await this.db.db.transaction(async (tx) => {
      await tx.update(users).set({ mfaEnabledAt: null, mfaSecretEncrypted: null, mfaLastStep: null }).where(eq(users.id, userId));
      await tx.update(mfaRecoveryCodes).set({ usedAt: new Date() }).where(and(eq(mfaRecoveryCodes.userId, userId), isNull(mfaRecoveryCodes.usedAt)));
    });
    await this.event(userId, 'mfa_disabled', client);
    return { ok: true };
  }

  async regenerateRecoveryCodes(userId: string, code: string, client: ClientInfo): Promise<{ recoveryCodes: string[] }> {
    const [user] = await this.db.db.select().from(users).where(eq(users.id, userId));
    if (!user?.mfaEnabledAt || !user.mfaSecretEncrypted) throw invalidState('Two-step verification is not on');
    if (!(await this.consumeTotp(userId, user.mfaSecretEncrypted, user.mfaLastStep, code))) {
      throw new AppError('VALIDATION_FAILED', 422, 'That code is not right');
    }
    const codes = newRecoveryCodes();
    await this.db.db.transaction(async (tx) => {
      await tx.update(mfaRecoveryCodes).set({ usedAt: new Date() }).where(and(eq(mfaRecoveryCodes.userId, userId), isNull(mfaRecoveryCodes.usedAt)));
      await tx.insert(mfaRecoveryCodes).values(codes.map((c) => ({ userId, codeHash: sha256(normaliseRecoveryCode(c)) })));
    });
    await this.event(userId, 'mfa_recovery_codes_regenerated', client);
    return { recoveryCodes: codes };
  }

  /** Verify a TOTP code and atomically record its step, so the same code can never be accepted twice. */
  private async consumeTotp(userId: string, encrypted: string, lastStep: number | null, code: string): Promise<boolean> {
    const step = verifyTotp(decryptSecret(this.key, encrypted, userId), code, { lastUsedStep: lastStep });
    if (step === null) return false;
    const [ok] = await this.db.db
      .update(users)
      .set({ mfaLastStep: step })
      .where(and(eq(users.id, userId), or(isNull(users.mfaLastStep), sql`${users.mfaLastStep} < ${step}`)))
      .returning({ id: users.id });
    return Boolean(ok);
  }

  // ------------------------------------------------------------------ Login with MFA

  /** Called after a correct password for an account with MFA on. No session is created yet. */
  async createChallenge(userId: string): Promise<MfaChallengeResponse> {
    const token = randomToken();
    const expiresAt = new Date(Date.now() + CHALLENGE_TTL_MS);
    await this.db.db.insert(mfaChallenges).values({ userId, tokenHash: sha256(token), expiresAt });
    return { mfaRequired: true, challengeToken: token, expiresAt: expiresAt.toISOString() };
  }

  async completeChallenge(
    input: { challengeToken: string; code?: string; recoveryCode?: string },
    client: ClientInfo,
  ): Promise<IssuedTokens & { userId: string }> {
    // Count the attempt first and commit it, so failed guesses are limited even though we then throw.
    const [challenge] = await this.db.db
      .update(mfaChallenges)
      .set({ attempts: sql`${mfaChallenges.attempts} + 1` })
      .where(
        and(
          eq(mfaChallenges.tokenHash, sha256(input.challengeToken)),
          isNull(mfaChallenges.usedAt),
          gt(mfaChallenges.expiresAt, new Date()),
          sql`${mfaChallenges.attempts} < ${MAX_CHALLENGE_ATTEMPTS}`,
        ),
      )
      .returning();
    if (!challenge) throw unauthorized('This sign-in attempt has expired. Please enter your password again.');
    const [user] = await this.db.db.select().from(users).where(eq(users.id, challenge.userId));
    if (!user || user.status !== 'active' || !user.mfaEnabledAt || !user.mfaSecretEncrypted) throw unauthorized('Please sign in again');

    let ok = false;
    let usedRecovery = false;
    if (input.code) {
      ok = await this.consumeTotp(user.id, user.mfaSecretEncrypted, user.mfaLastStep, input.code);
    } else if (input.recoveryCode) {
      const [used] = await this.db.db
        .update(mfaRecoveryCodes)
        .set({ usedAt: new Date() })
        .where(
          and(
            eq(mfaRecoveryCodes.userId, user.id),
            eq(mfaRecoveryCodes.codeHash, sha256(normaliseRecoveryCode(input.recoveryCode))),
            isNull(mfaRecoveryCodes.usedAt),
          ),
        )
        .returning({ id: mfaRecoveryCodes.id });
      ok = Boolean(used);
      usedRecovery = ok;
    }
    if (!ok) {
      await this.event(user.id, 'mfa_login_failed', client);
      const left = MAX_CHALLENGE_ATTEMPTS - challenge.attempts;
      throw unauthorized(left > 0 ? `That code is not right. ${left} attempt${left === 1 ? '' : 's'} left.` : 'Too many wrong codes. Please sign in again.');
    }
    const [claimed] = await this.db.db
      .update(mfaChallenges)
      .set({ usedAt: new Date() })
      .where(and(eq(mfaChallenges.id, challenge.id), isNull(mfaChallenges.usedAt)))
      .returning({ id: mfaChallenges.id });
    if (!claimed) throw unauthorized('This sign-in attempt was already used. Please sign in again.');
    await this.db.db.update(users).set({ lastLoginAt: new Date() }).where(eq(users.id, user.id));
    await this.event(user.id, usedRecovery ? 'login_with_recovery_code' : 'login_with_mfa', client);
    const tokens = await this.auth.createSession(user.id, client);
    return { ...tokens, userId: user.id };
  }

  async recentEvents(userId: string): Promise<SecurityEventDto[]> {
    const rows = await this.db.db
      .select()
      .from(userSecurityEvents)
      .where(eq(userSecurityEvents.userId, userId))
      .orderBy(desc(userSecurityEvents.createdAt))
      .limit(30);
    return rows.map((r) => ({ event: r.event, createdAt: r.createdAt.toISOString(), userAgent: r.userAgent }));
  }
}
