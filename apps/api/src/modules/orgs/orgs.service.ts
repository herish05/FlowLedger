import { Inject, Injectable } from '@nestjs/common';
import { and, desc, eq, sql } from 'drizzle-orm';
import {
  addMemberSchema,
  auditQuery,
  orgSettingsSchema,
  type AuditLogDto,
  type MemberDto,
  type OrgSettings,
  type Paginated,
} from '@flowledger/contracts';
import { auditLogs, memberships, organizations, users } from '@flowledger/database';
import { localDateInZone } from '@flowledger/domain';
import { z } from 'zod';
import { AuditService } from '../../common/audit';
import { DbService } from '../../common/db';
import { AppError, forbidden, notFound } from '../../common/errors';
import type { OrgContext } from '../../common/request-context';
import type { MessagingProvider } from '@flowledger/messaging';
import { AuthService } from '../auth/auth.service';
import { MESSAGING_PROVIDER } from '../messaging/messaging.module';

export const updateMemberSchema = z.object({
  role: addMemberSchema.shape.role.optional(),
  status: z.enum(['active', 'disabled']).optional(),
});

@Injectable()
export class OrgsService {
  constructor(
    private readonly db: DbService,
    private readonly audit: AuditService,
    private readonly auth: AuthService,
    @Inject(MESSAGING_PROVIDER) private readonly messaging: MessagingProvider,
  ) {}

  settings(ctx: OrgContext): Promise<OrgSettings> {
    return this.db.tx(ctx, async (tx) => {
      const [o] = await tx.select().from(organizations).where(eq(organizations.id, ctx.orgId));
      if (!o) throw notFound('Business');
      return {
        id: o.id,
        name: o.name,
        city: o.city,
        timezone: o.timezone,
        creditPolicyMode: o.creditPolicyMode,
        remindersEnabled: o.remindersEnabled,
        quietHoursStart: o.quietHoursStart,
        quietHoursEnd: o.quietHoursEnd,
        defaultPaymentTermsDays: o.defaultPaymentTermsDays,
        today: localDateInZone(new Date(), o.timezone),
        address: o.address,
        phone: o.phone,
        creditWarnPct: o.creditWarnPct,
        creditNearPct: o.creditNearPct,
        reminderOffsets: o.reminderOffsets,
        reminderMinGapDays: o.reminderMinGapDays,
        reminderChannel: o.reminderChannel,
        messageChannels: (['sms', 'whatsapp', 'email'] as const).filter((c) => this.messaging.supports(c)),
        monthlyStatementsEnabled: o.monthlyStatementsEnabled,
        portalEnabled: o.portalEnabled,
        upiVpa: o.upiVpa,
        trustGraceDays: o.trustGraceDays,
        requireMfa: o.requireMfa,
        trustShareCode: o.trustShareCode,
      };
    });
  }

  async updateSettings(ctx: OrgContext, input: z.output<typeof orgSettingsSchema>): Promise<OrgSettings> {
    await this.db.tx(ctx, async (tx) => {
      const [before] = await tx.select().from(organizations).where(eq(organizations.id, ctx.orgId));
      const warn = input.creditWarnPct ?? before?.creditWarnPct ?? 70;
      const near = input.creditNearPct ?? before?.creditNearPct ?? 90;
      if (warn >= near) throw new AppError('VALIDATION_FAILED', 400, 'The "approaching" threshold must be below the "near limit" threshold');
      if (input.requireMfa && !before?.requireMfa) {
        const [me] = await tx.execute<{ mfa: boolean }>(sql`select mfa_enabled_at is not null as mfa from users where id = ${ctx.userId}`).then((r) => r.rows);
        if (!me?.mfa) throw new AppError('MFA_REQUIRED', 422, 'Turn on two-step verification for your own account first');
      }
      await tx.update(organizations).set({ ...input, updatedAt: new Date() }).where(eq(organizations.id, ctx.orgId));
      await this.audit.record(tx, {
        orgId: ctx.orgId,
        actorType: 'user',
        actorUserId: ctx.userId,
        action: 'org.settings_changed',
        entityType: 'organization',
        entityId: ctx.orgId,
        summary: `Changed settings: ${Object.keys(input).join(', ')}`,
        metadata: {
          before: Object.fromEntries(Object.keys(input).map((k) => [k, (before as Record<string, unknown> | undefined)?.[k]])),
          after: input,
        },
        ipHash: ctx.ipHash,
      });
    });
    return this.settings(ctx);
  }

  members(ctx: OrgContext): Promise<MemberDto[]> {
    return this.db.tx(ctx, async (tx) => {
      const rows = await tx
        .select({ m: memberships, name: users.name, email: users.email })
        .from(memberships)
        .innerJoin(users, eq(users.id, memberships.userId))
        .where(eq(memberships.orgId, ctx.orgId))
        .orderBy(memberships.createdAt);
      return rows.map(({ m, name, email }) => ({
        userId: m.userId,
        name,
        email,
        role: m.role,
        status: m.status,
        createdAt: m.createdAt.toISOString(),
      }));
    });
  }

  /**
   * Add a staff member. If the email has no account yet, one is created with the temporary
   * password (to be shared in person). Existing accounts keep their own password.
   */
  async addMember(ctx: OrgContext, input: z.output<typeof addMemberSchema>): Promise<MemberDto[]> {
    const passwordHash = await this.auth.hashPassword(input.temporaryPassword);
    await this.db.tx(ctx, async (tx) => {
      let [user] = await tx.select().from(users).where(sql`lower(${users.email}) = ${input.email}`);
      if (!user) {
        [user] = await tx.insert(users).values({ email: input.email, name: input.name, passwordHash }).returning();
      }
      await tx.insert(memberships).values({ orgId: ctx.orgId, userId: user!.id, role: input.role });
      await this.audit.record(tx, {
        orgId: ctx.orgId,
        actorType: 'user',
        actorUserId: ctx.userId,
        action: 'team.member_added',
        entityType: 'membership',
        entityId: user!.id,
        summary: `Added ${input.name} as ${input.role}`,
        ipHash: ctx.ipHash,
      });
    });
    return this.members(ctx);
  }

  async updateMember(ctx: OrgContext, userId: string, input: z.output<typeof updateMemberSchema>): Promise<MemberDto[]> {
    if (userId === ctx.userId) throw forbidden('You cannot change your own role or access');
    await this.db.tx(ctx, async (tx) => {
      const [m] = await tx
        .select()
        .from(memberships)
        .where(and(eq(memberships.orgId, ctx.orgId), eq(memberships.userId, userId)));
      if (!m) throw notFound('Member');
      if (m.role === 'owner') throw forbidden('The owner cannot be changed here');
      if (input.role === undefined && input.status === undefined) throw new AppError('VALIDATION_FAILED', 400, 'Nothing to change');
      await tx
        .update(memberships)
        .set({ ...(input.role ? { role: input.role } : {}), ...(input.status ? { status: input.status } : {}) })
        .where(eq(memberships.id, m.id));
      await this.audit.record(tx, {
        orgId: ctx.orgId,
        actorType: 'user',
        actorUserId: ctx.userId,
        action: 'team.member_updated',
        entityType: 'membership',
        entityId: userId,
        summary: `Changed member access`,
        metadata: { before: { role: m.role, status: m.status }, after: input },
        ipHash: ctx.ipHash,
      });
    });
    return this.members(ctx);
  }

  auditLog(ctx: OrgContext, q: z.output<typeof auditQuery>): Promise<Paginated<AuditLogDto>> {
    return this.db.tx(ctx, async (tx) => {
      const where = and(
        eq(auditLogs.orgId, ctx.orgId),
        q.entityType ? eq(auditLogs.entityType, q.entityType) : undefined,
        q.entityId ? eq(auditLogs.entityId, q.entityId) : undefined,
      );
      const [count] = await tx.select({ n: sql<number>`count(*)::int` }).from(auditLogs).where(where);
      const rows = await tx
        .select({ a: auditLogs, actorName: users.name })
        .from(auditLogs)
        .leftJoin(users, eq(users.id, auditLogs.actorUserId))
        .where(where)
        .orderBy(desc(auditLogs.createdAt))
        .limit(q.pageSize)
        .offset((q.page - 1) * q.pageSize);
      return {
        items: rows.map(({ a, actorName }) => ({
          id: a.id,
          action: a.action,
          entityType: a.entityType,
          entityId: a.entityId,
          actorType: a.actorType,
          actorName: a.actorType === 'customer' ? 'Customer (via link)' : a.actorType === 'system' ? 'FlowLedger' : actorName,
          summary: a.summary,
          metadata: a.metadata,
          createdAt: a.createdAt.toISOString(),
        })),
        page: q.page,
        pageSize: q.pageSize,
        total: count?.n ?? 0,
      };
    });
  }
}
