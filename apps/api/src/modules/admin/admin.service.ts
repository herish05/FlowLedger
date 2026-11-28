import { Inject, Injectable } from '@nestjs/common';
import { and, desc, eq, ilike, isNull, or, sql } from 'drizzle-orm';
import {
  PERMISSIONS,
  type AbuseReportDto,
  type AdminHealthDto,
  type AdminOrgDto,
  type AdminUserDto,
  type FeatureFlagDto,
  type Paginated,
  type Permission,
  type PlanDto,
  type ReceivablesAgingDto,
  type SubscriptionDto,
  type SupportGrantDto,
} from '@flowledger/contracts';
import {
  abuseReports,
  auditLogs,
  featureFlags,
  orgSubscriptions,
  plans,
  platformAdmins,
  platformAuditLogs,
  platformSettings,
  sessions,
  supportAccessGrants,
  users,
  type TenantTx,
} from '@flowledger/database';
import { APP_CONFIG, type AppConfig } from '../../common/config';
import { AuditService } from '../../common/audit';
import { DbService } from '../../common/db';
import { AppError, invalidState, notFound } from '../../common/errors';
import type { OrgContext } from '../../common/request-context';
import { ReportsService } from '../reports/reports.service';
import type { PlatformAdmin } from './admin.guard';

const started = Date.now();
/** What support can read during an approved grant: read-only permissions, nothing that writes. */
const SUPPORT_PERMISSIONS = new Set<Permission>(PERMISSIONS.filter((p) => p.endsWith('.read')));

const toPlan = (p: typeof plans.$inferSelect): PlanDto => ({
  code: p.code,
  name: p.name,
  monthlyPricePaise: p.monthlyPricePaise,
  maxCustomers: p.maxCustomers,
  maxStaff: p.maxStaff,
  features: p.features,
});

export function grantStatus(g: { status: string; expiresAt: Date | string | null }): SupportGrantDto['status'] {
  if (g.status === 'approved' && g.expiresAt && new Date(g.expiresAt) <= new Date()) return 'expired';
  return g.status as SupportGrantDto['status'];
}

@Injectable()
export class AdminService {
  constructor(
    private readonly db: DbService,
    private readonly audit: AuditService,
    private readonly reports: ReportsService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  private log(admin: PlatformAdmin, action: string, targetType: string, targetId: string | null, reason: string | null, metadata?: Record<string, unknown>) {
    return this.db.db.insert(platformAuditLogs).values({ adminUserId: admin.userId, action, targetType, targetId, reason, metadata: metadata ?? null, ipHash: admin.ipHash });
  }

  /** Also written into the business's own audit log, so the owner sees what FlowLedger staff did. */
  private orgAudit(orgId: string, action: string, summary: string, metadata?: Record<string, unknown>) {
    return this.db.orgTx(orgId, (tx) => this.audit.record(tx, { orgId, actorType: 'support', action, entityType: 'organization', entityId: orgId, summary, metadata }));
  }

  // ------------------------------------------------------------------ organizations

  async orgs(q: { page: number; pageSize: number; search?: string }): Promise<Paginated<AdminOrgDto>> {
    const filter = q.search ? sql`where name ilike ${`%${q.search.replace(/[%_\\]/g, (m) => `\\${m}`)}%`}` : sql``;
    const rows = await this.db.db.execute<Record<string, unknown>>(sql`
      select *, count(*) over () as total from admin_org_overview() ${filter}
      order by created_at desc limit ${q.pageSize} offset ${(q.page - 1) * q.pageSize}`);
    return {
      items: rows.rows.map((r) => ({
        orgId: String(r.org_id),
        name: String(r.name),
        city: (r.city as string | null) ?? null,
        status: String(r.status),
        createdAt: new Date(r.created_at as string).toISOString(),
        members: Number(r.members),
        customers: Number(r.customers),
        entriesLast30Days: Number(r.entries_30d),
        lastActivityAt: r.last_activity ? new Date(r.last_activity as string).toISOString() : null,
        planCode: (r.plan_code as string | null) ?? null,
        subscriptionStatus: (r.subscription_status as string | null) ?? null,
        portalEnabled: Boolean(r.portal_enabled),
      })),
      page: q.page,
      pageSize: q.pageSize,
      total: Number(rows.rows[0]?.total ?? 0),
    };
  }

  private async assertOrg(orgId: string) {
    const r = await this.db.db.execute<{ org_id: string }>(sql`select org_id from admin_org_overview() where org_id = ${orgId}`);
    if (!r.rows.length) throw notFound('Business');
  }

  async setOrgStatus(admin: PlatformAdmin, orgId: string, status: 'active' | 'suspended', reason: string) {
    await this.assertOrg(orgId);
    await this.db.db.execute(sql`select admin_set_org_status(${orgId}, ${status})`);
    await this.log(admin, status === 'suspended' ? 'org.suspended' : 'org.reactivated', 'organization', orgId, reason);
    await this.orgAudit(orgId, `platform.org_${status}`, `FlowLedger ${status === 'suspended' ? 'suspended' : 'reactivated'} this business: ${reason}`);
    return { ok: true, status };
  }

  plans(): Promise<PlanDto[]> {
    return this.db.db.select().from(plans).where(eq(plans.active, true)).orderBy(plans.monthlyPricePaise).then((r) => r.map(toPlan));
  }

  async setPlan(admin: PlatformAdmin, orgId: string, input: { planCode: string; status: SubscriptionDto['status']; currentPeriodEnd?: string | null; reason: string }) {
    await this.assertOrg(orgId);
    const [plan] = await this.db.db.select().from(plans).where(and(eq(plans.code, input.planCode), eq(plans.active, true)));
    if (!plan) throw new AppError('VALIDATION_FAILED', 422, 'Unknown plan');
    await this.db.db.execute(sql`select admin_set_org_plan(${orgId}, ${input.planCode}, ${input.status}, ${input.currentPeriodEnd ?? null}::date)`);
    await this.log(admin, 'subscription.changed', 'organization', orgId, input.reason, { planCode: input.planCode, status: input.status });
    await this.orgAudit(orgId, 'platform.subscription_changed', `FlowLedger changed the plan to ${plan.name} (${input.status})`);
    return { ok: true };
  }

  // ------------------------------------------------------------------ users

  async users(q: { page: number; pageSize: number; search?: string }): Promise<Paginated<AdminUserDto>> {
    const where = q.search ? or(ilike(users.email, `%${q.search}%`), ilike(users.name, `%${q.search}%`)) : undefined;
    const [count] = await this.db.db.select({ n: sql<number>`count(*)::int` }).from(users).where(where);
    const rows = await this.db.db
      .select({ u: users, role: platformAdmins.role })
      .from(users)
      .leftJoin(platformAdmins, eq(platformAdmins.userId, users.id))
      .where(where)
      .orderBy(desc(users.createdAt))
      .limit(q.pageSize)
      .offset((q.page - 1) * q.pageSize);
    const items: AdminUserDto[] = [];
    for (const { u, role } of rows) {
      const m = await this.db.db.execute<{ org_id: string; org_name: string; role: string; status: string }>(sql`select * from admin_user_memberships(${u.id})`);
      items.push({
        userId: u.id,
        name: u.name,
        email: u.email,
        status: u.status,
        mfaEnabled: Boolean(u.mfaEnabledAt),
        lastLoginAt: u.lastLoginAt?.toISOString() ?? null,
        createdAt: u.createdAt.toISOString(),
        memberships: m.rows.map((r) => ({ orgId: r.org_id, orgName: r.org_name, role: r.role, status: r.status })),
        platformRole: role ?? null,
      });
    }
    return { items, page: q.page, pageSize: q.pageSize, total: count?.n ?? 0 };
  }

  /** Disabling signs the user out everywhere at once. Platform admins cannot be changed here. */
  async setUserStatus(admin: PlatformAdmin, userId: string, status: 'active' | 'disabled', reason: string) {
    if (userId === admin.userId) throw invalidState('You cannot change your own account here');
    const [u] = await this.db.db.select({ id: users.id }).from(users).where(eq(users.id, userId));
    if (!u) throw notFound('User');
    const [isAdmin] = await this.db.db.select().from(platformAdmins).where(eq(platformAdmins.userId, userId));
    if (isAdmin) throw invalidState('Platform administrators are managed from the command line');
    await this.db.db.update(users).set({ status }).where(eq(users.id, userId));
    if (status === 'disabled') {
      await this.db.db.update(sessions).set({ revokedAt: new Date(), revokeReason: 'disabled_by_platform' }).where(and(eq(sessions.userId, userId), isNull(sessions.revokedAt)));
    }
    await this.log(admin, status === 'disabled' ? 'user.disabled' : 'user.enabled', 'user', userId, reason);
    return { ok: true, status };
  }

  // ------------------------------------------------------------------ usage and health

  async usage(days: number) {
    const r = await this.db.db.execute<Record<string, unknown>>(sql`select * from admin_usage(${days})`);
    const [totals] = (
      await this.db.db.execute<Record<string, unknown>>(sql`
        select count(*) as orgs, count(*) filter (where status = 'active') as active_orgs,
          count(*) filter (where entries_30d > 0) as orgs_active_30d, coalesce(sum(customers), 0) as customers
        from admin_org_overview()`)
    ).rows;
    const [u] = await this.db.db.select({ n: sql<number>`count(*)::int`, mfa: sql<number>`count(mfa_enabled_at)::int` }).from(users);
    return {
      totals: {
        organizations: Number(totals?.orgs ?? 0),
        activeOrganizations: Number(totals?.active_orgs ?? 0),
        organizationsActiveLast30Days: Number(totals?.orgs_active_30d ?? 0),
        customers: Number(totals?.customers ?? 0),
        users: u?.n ?? 0,
        usersWithMfa: u?.mfa ?? 0,
      },
      days: r.rows.map((d) => ({
        date: String(d.day).slice(0, 10),
        newOrganizations: Number(d.new_orgs),
        newUsers: Number(d.new_users),
        entries: Number(d.entries),
        payments: Number(d.payments),
        sales: Number(d.sales),
      })),
    };
  }

  async health(): Promise<AdminHealthDto> {
    const t0 = performance.now();
    let dbOk = true;
    try {
      await this.db.db.execute(sql`select 1`);
    } catch {
      dbOk = false;
    }
    const latencyMs = Math.round(performance.now() - t0);
    let migrations: AdminHealthDto['migrations'] = { applied: 0, latest: null };
    try {
      const r = await this.db.db.execute<{ n: string; latest: string | null }>(sql`select count(*) as n, max(created_at)::text as latest from drizzle.__drizzle_migrations`);
      migrations = { applied: Number(r.rows[0]?.n ?? 0), latest: r.rows[0]?.latest ?? null };
    } catch {
      // The app role may not read the migrations table; report what we can.
    }
    return {
      status: dbOk ? 'ok' : 'degraded',
      database: { ok: dbOk, latencyMs },
      migrations,
      // Names only — never secrets.
      integrations: {
        messaging: this.config.MESSAGING_PROVIDER,
        speech: this.config.SPEECH_PROVIDER,
        assistant: this.config.ASSISTANT_PROVIDER,
        mfaKeyConfigured: Boolean(this.config.MFA_ENCRYPTION_KEY),
        webhookSecretConfigured: Boolean(this.config.MESSAGING_WEBHOOK_SECRET),
      },
      uptimeSeconds: Math.round((Date.now() - started) / 1000),
      nodeVersion: process.version,
    };
  }

  // ------------------------------------------------------------------ feature flags and settings

  flags(): Promise<FeatureFlagDto[]> {
    return this.db.db
      .select()
      .from(featureFlags)
      .orderBy(featureFlags.key)
      .then((r) => r.map((f) => ({ key: f.key, description: f.description, enabledGlobally: f.enabledGlobally, enabledOrgIds: f.enabledOrgIds, updatedAt: f.updatedAt.toISOString() })));
  }

  async upsertFlag(admin: PlatformAdmin, key: string, input: { description: string; enabledGlobally: boolean; enabledOrgIds: string[] }) {
    const values = { ...input, enabledOrgIds: [...new Set(input.enabledOrgIds)], updatedBy: admin.userId, updatedAt: new Date() };
    await this.db.db.insert(featureFlags).values({ key, ...values }).onConflictDoUpdate({ target: featureFlags.key, set: values });
    await this.log(admin, 'feature_flag.changed', 'feature_flag', key, null, input);
    return (await this.flags()).find((f) => f.key === key)!;
  }

  settings() {
    return this.db.db.select().from(platformSettings).orderBy(platformSettings.key);
  }

  async putSetting(admin: PlatformAdmin, key: string, value: unknown) {
    const set = { value: value as never, updatedBy: admin.userId, updatedAt: new Date() };
    await this.db.db.insert(platformSettings).values({ key, ...set }).onConflictDoUpdate({ target: platformSettings.key, set });
    await this.log(admin, 'platform_setting.changed', 'platform_setting', key, null, { value });
    return { key, value };
  }

  // ------------------------------------------------------------------ abuse reports

  async abuseReports(status?: string): Promise<AbuseReportDto[]> {
    const rows = await this.db.db.execute<Record<string, unknown>>(sql`
      select r.*, o.name as org_name from abuse_reports r left join (select org_id, name from admin_org_overview()) o on o.org_id = r.org_id
      ${status ? sql`where r.status = ${status}` : sql``} order by r.created_at desc limit 200`);
    return rows.rows.map((r) => ({
      id: String(r.id),
      orgId: (r.org_id as string | null) ?? null,
      orgName: (r.org_name as string | null) ?? null,
      reporterType: r.reporter_type as 'customer' | 'user',
      category: String(r.category),
      description: String(r.description),
      status: r.status as AbuseReportDto['status'],
      resolutionNote: (r.resolution_note as string | null) ?? null,
      createdAt: new Date(r.created_at as string).toISOString(),
    }));
  }

  async resolveAbuse(admin: PlatformAdmin, id: string, input: { status: 'reviewing' | 'resolved' | 'dismissed'; note: string }) {
    const done = input.status !== 'reviewing';
    const [r] = await this.db.db
      .update(abuseReports)
      .set({ status: input.status, resolutionNote: input.note, resolvedBy: done ? admin.userId : null, resolvedAt: done ? new Date() : null })
      .where(eq(abuseReports.id, id))
      .returning({ id: abuseReports.id });
    if (!r) throw notFound('Report');
    await this.log(admin, `abuse_report.${input.status}`, 'abuse_report', id, input.note);
    return { ok: true };
  }

  // ------------------------------------------------------------------ support access (owner-approved, time-boxed)

  async requestSupport(admin: PlatformAdmin, input: { orgId: string; reason: string; hours: number }) {
    await this.assertOrg(input.orgId);
    const r = await this.db.db.execute<{ id: string }>(sql`select admin_request_support(${input.orgId}, ${admin.userId}, ${input.reason}, ${input.hours}) as id`);
    const id = r.rows[0]!.id;
    await this.log(admin, 'support.requested', 'organization', input.orgId, input.reason, { grantId: id, hours: input.hours });
    await this.orgAudit(input.orgId, 'support.access_requested', `FlowLedger support asked for ${input.hours}h read-only access: ${input.reason}`, { grantId: id });
    return { id, status: 'requested' as const };
  }

  async myGrants(admin: PlatformAdmin): Promise<SupportGrantDto[]> {
    const r = await this.db.db.execute<Record<string, unknown>>(sql`select * from admin_support_grants(${admin.userId})`);
    return r.rows.map((g) => ({
      id: String(g.id),
      orgId: String(g.org_id),
      orgName: (g.org_name as string | null) ?? null,
      adminUserId: admin.userId,
      adminName: null,
      reason: String(g.reason),
      requestedHours: Number(g.requested_hours),
      status: grantStatus({ status: String(g.status), expiresAt: (g.expires_at as string | null) ?? null }),
      decidedAt: g.decided_at ? new Date(g.decided_at as string).toISOString() : null,
      expiresAt: g.expires_at ? new Date(g.expires_at as string).toISOString() : null,
      createdAt: new Date(g.created_at as string).toISOString(),
    }));
  }

  /**
   * Read-only view of one business during an approved, unexpired grant. Every access is logged on the
   * platform and in the business's own audit log.
   */
  async supportOverview(admin: PlatformAdmin, grantId: string): Promise<{ grant: SupportGrantDto; receivables: ReceivablesAgingDto; recentActivity: { action: string; summary: string; createdAt: string }[] }> {
    const grant = (await this.myGrants(admin)).find((g) => g.id === grantId);
    if (!grant) throw notFound('Support access');
    if (grant.status !== 'approved') throw new AppError('FORBIDDEN', 403, `Access is ${grant.status}. The business owner must approve it.`);
    const ctx: OrgContext = {
      orgId: grant.orgId,
      userId: admin.userId,
      role: 'viewer',
      permissions: SUPPORT_PERMISSIONS,
      timezone: 'Asia/Kolkata',
      ipHash: admin.ipHash,
      userAgent: null,
    };
    const receivables = await this.reports.receivablesAging(ctx);
    const recent = await this.db.orgTx(grant.orgId, (tx: TenantTx) =>
      tx.select({ action: auditLogs.action, summary: auditLogs.summary, createdAt: auditLogs.createdAt }).from(auditLogs).where(eq(auditLogs.orgId, grant.orgId)).orderBy(desc(auditLogs.createdAt)).limit(20),
    );
    await this.log(admin, 'support.viewed', 'organization', grant.orgId, null, { grantId });
    await this.orgAudit(grant.orgId, 'support.viewed', 'FlowLedger support viewed receivables and recent activity (read-only)', { grantId });
    return { grant, receivables, recentActivity: recent.map((a) => ({ action: a.action, summary: a.summary, createdAt: a.createdAt.toISOString() })) };
  }

  async platformAudit(limit = 100) {
    const rows = await this.db.db
      .select({ l: platformAuditLogs, name: users.name })
      .from(platformAuditLogs)
      .innerJoin(users, eq(users.id, platformAuditLogs.adminUserId))
      .orderBy(desc(platformAuditLogs.createdAt))
      .limit(limit);
    return rows.map(({ l, name }) => ({ ...l, adminName: name, createdAt: l.createdAt.toISOString() }));
  }
}

// ------------------------------------------------------------------ business-side services (owners)

@Injectable()
export class OrgPlatformService {
  constructor(
    private readonly db: DbService,
    private readonly audit: AuditService,
  ) {}

  grants(ctx: OrgContext): Promise<SupportGrantDto[]> {
    return this.db.tx(ctx, async (tx) => {
      const rows = await tx.select({ g: supportAccessGrants, name: users.name }).from(supportAccessGrants).leftJoin(users, eq(users.id, supportAccessGrants.adminUserId)).where(eq(supportAccessGrants.orgId, ctx.orgId)).orderBy(desc(supportAccessGrants.createdAt));
      return rows.map(({ g, name }) => ({
        id: g.id,
        orgId: g.orgId,
        orgName: null,
        adminUserId: g.adminUserId,
        adminName: name ? `${name} (FlowLedger support)` : 'FlowLedger support',
        reason: g.reason,
        requestedHours: g.requestedHours,
        status: grantStatus(g),
        decidedAt: g.decidedAt?.toISOString() ?? null,
        expiresAt: g.expiresAt?.toISOString() ?? null,
        createdAt: g.createdAt.toISOString(),
      }));
    });
  }

  async decide(ctx: OrgContext, grantId: string, decision: 'approve' | 'deny' | 'revoke', hours?: number): Promise<SupportGrantDto[]> {
    await this.db.tx(ctx, async (tx) => {
      const [g] = await tx.select().from(supportAccessGrants).where(and(eq(supportAccessGrants.orgId, ctx.orgId), eq(supportAccessGrants.id, grantId))).for('update');
      if (!g) throw notFound('Support request');
      const status = grantStatus(g);
      if (decision === 'revoke' ? status !== 'approved' : status !== 'requested') throw invalidState(`This request is ${status}`);
      const now = new Date();
      const h = Math.min(hours ?? g.requestedHours, 72);
      await tx
        .update(supportAccessGrants)
        .set({
          status: decision === 'approve' ? 'approved' : decision === 'deny' ? 'denied' : 'revoked',
          decidedBy: ctx.userId,
          decidedAt: now,
          expiresAt: decision === 'approve' ? new Date(now.getTime() + h * 3600_000) : decision === 'revoke' ? now : null,
        })
        .where(eq(supportAccessGrants.id, g.id));
      await this.audit.record(tx, {
        orgId: ctx.orgId,
        actorType: 'user',
        actorUserId: ctx.userId,
        action: `support.access_${decision === 'approve' ? 'approved' : decision === 'deny' ? 'denied' : 'revoked'}`,
        entityType: 'support_access',
        entityId: g.id,
        summary: decision === 'approve' ? `Allowed FlowLedger support read-only access for ${h} hours` : decision === 'deny' ? 'Declined FlowLedger support access' : 'Ended FlowLedger support access',
        ipHash: ctx.ipHash,
      });
    });
    return this.grants(ctx);
  }

  features(ctx: OrgContext): Promise<Record<string, boolean>> {
    return this.db.db
      .select()
      .from(featureFlags)
      .then((rows) => Object.fromEntries(rows.map((f) => [f.key, f.enabledGlobally || f.enabledOrgIds.includes(ctx.orgId)])));
  }

  subscription(ctx: OrgContext): Promise<SubscriptionDto> {
    return this.db.tx(ctx, async (tx) => {
      const [s] = await tx.select({ s: orgSubscriptions, p: plans }).from(orgSubscriptions).innerJoin(plans, eq(plans.code, orgSubscriptions.planCode)).where(eq(orgSubscriptions.orgId, ctx.orgId));
      if (!s) throw notFound('Subscription');
      const [u] = (
        await tx.execute<{ customers: string; staff: string }>(sql`
          select (select count(*) from customers where org_id = ${ctx.orgId} and archived_at is null) as customers,
                 (select count(*) from memberships where org_id = ${ctx.orgId} and status = 'active') as staff`)
      ).rows;
      return {
        plan: toPlan(s.p),
        status: s.s.status,
        trialEndsAt: s.s.trialEndsAt,
        currentPeriodEnd: s.s.currentPeriodEnd,
        usage: { customers: Number(u?.customers ?? 0), staff: Number(u?.staff ?? 0) },
        billingConnected: false,
      };
    });
  }

  async reportAbuseByUser(ctx: OrgContext, input: { category: (typeof abuseReports.$inferInsert)['category']; description: string }) {
    await this.db.db.insert(abuseReports).values({ orgId: ctx.orgId, reporterType: 'user', reporterRef: ctx.userId, category: input.category, description: input.description });
    return { ok: true };
  }
}

