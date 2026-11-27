import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { base32Decode, hotp } from '../src/common/totp';
import { createTestContext, registerOwner, type TestContext } from './helpers';

let t: TestContext;
beforeAll(async () => {
  t = await createTestContext();
});
afterAll(() => t.close());
afterEach(() => vi.restoreAllMocks());

const PASSWORD = 'correct-horse-battery';
const post = (agent: ReturnType<typeof request.agent>, path: string, body?: object) =>
  agent.post(`/api/v1${path}`).set('X-Requested-With', 'flowledger').send(body ?? {});

async function newAccount(label: string) {
  const owner = await registerOwner(t.app, label);
  const session = await owner.get('/auth/session').expect(200);
  return { owner, email: session.body.user.email as string };
}
const login = (email: string, password = PASSWORD, agent = request.agent(t.app.getHttpServer())) =>
  post(agent, '/auth/login', { email, password }).then((res) => ({ res, agent }));

/** Run with the server clock moved by whole TOTP steps (each step is 30 s). */
async function atStep<T>(offset: number, fn: () => Promise<T>): Promise<T> {
  const real = Date.now();
  vi.spyOn(Date, 'now').mockReturnValue(real + offset * 30_000);
  try {
    return await fn();
  } finally {
    vi.restoreAllMocks();
  }
}
const codeAt = (secret: string, offset: number) => hotp(base32Decode(secret), Math.floor(Date.now() / 30_000) + offset);
const lastEmailTo = (to: string) => t.messaging.outbox.filter((m) => m.to === to).at(-1);

describe('Password reset', () => {
  it('answers the same for unknown emails and sends nothing', async () => {
    const before = t.messaging.outbox.length;
    const res = await post(request.agent(t.app.getHttpServer()), '/auth/password-reset/request', { email: 'nobody@example.test' }).expect(200);
    expect(res.body).toEqual({ ok: true });
    expect(t.messaging.outbox.length).toBe(before);
  });

  it('emails a single-use link; the new password works, the old one and every old session stop working', async () => {
    const { owner, email } = await newAccount('Reset');
    const res = await post(request.agent(t.app.getHttpServer()), '/auth/password-reset/request', { email }).expect(200);
    expect(res.body).toEqual({ ok: true });
    const mail = lastEmailTo(email)!;
    expect(mail.channel).toBe('email');
    expect(mail.body).toMatch(/never ask for your password, OTP or UPI PIN/);
    const token = /reset-password\/([A-Za-z0-9_-]+)/.exec(mail.body)![1]!;

    expect((await post(request.agent(t.app.getHttpServer()), '/auth/password-reset/confirm', { token, password: 'short' })).status).toBe(400);
    await post(request.agent(t.app.getHttpServer()), '/auth/password-reset/confirm', { token, password: 'a-brand-new-password' }).expect(200);
    // Single use.
    expect((await post(request.agent(t.app.getHttpServer()), '/auth/password-reset/confirm', { token, password: 'another-new-password' })).status).toBe(410);
    // Old session signed out; old password refused; new password works.
    expect((await owner.get('/auth/session')).status).toBe(401);
    expect((await login(email)).res.status).toBe(401);
    expect((await login(email, 'a-brand-new-password')).res.status).toBe(200);
  });

  it('expired or unknown links fail; at most 3 links per hour are sent', async () => {
    const { email } = await newAccount('Limit');
    const agent = request.agent(t.app.getHttpServer());
    expect((await post(agent, '/auth/password-reset/confirm', { token: 'x'.repeat(43), password: 'a-brand-new-password' })).status).toBe(410);
    const before = t.messaging.outbox.filter((m) => m.to === email).length;
    for (let i = 0; i < 4; i++) await post(agent, '/auth/password-reset/request', { email }).expect(200);
    expect(t.messaging.outbox.filter((m) => m.to === email).length - before).toBe(3);
  });
});

describe('Change password', () => {
  it('needs the current password and signs out other devices but not this one', async () => {
    const { owner, email } = await newAccount('Change');
    const { agent: phone } = await login(email);
    expect((await post(owner.agent, '/auth/password', { currentPassword: 'wrong-password', newPassword: 'x-new-password-1' })).status).toBe(401);
    expect((await post(owner.agent, '/auth/password', { currentPassword: PASSWORD, newPassword: PASSWORD })).status).toBe(422);
    await post(owner.agent, '/auth/password', { currentPassword: PASSWORD, newPassword: 'x-new-password-1' }).expect(200);
    expect((await owner.get('/auth/session')).status).toBe(200);
    expect((await phone.get('/api/v1/auth/session')).status).toBe(401);
  });
});

describe('Two-step verification (TOTP)', () => {
  it('full lifecycle: setup, enable, MFA login, replay protection, recovery codes, attempt limit, disable', async () => {
    const { owner, email } = await newAccount('Mfa');
    expect((await owner.get('/auth/mfa').expect(200)).body).toEqual({ enabled: false, enabledAt: null, recoveryCodesRemaining: 0 });

    const setup = await post(owner.agent, '/auth/mfa/setup').expect(200);
    const secret = setup.body.secret as string;
    expect(setup.body.otpauthUrl).toMatch(/^otpauth:\/\/totp\/FlowLedger/);
    expect(setup.body.qrSvgDataUrl).toMatch(/^data:image\/svg\+xml;base64,/);
    // The secret is stored encrypted, never in plain text.
    const stored = await t.ownerDb.pool.query('select mfa_secret_encrypted from users where lower(email) = $1', [email]);
    expect(stored.rows[0].mfa_secret_encrypted).toMatch(/^v1\./);
    expect(stored.rows[0].mfa_secret_encrypted).not.toContain(secret);
    // Not on until confirmed: login still works with a password only.
    expect((await login(email)).res.body.user).toBeDefined();

    expect((await post(owner.agent, '/auth/mfa/enable', { code: '000000' })).status).toBe(422);
    const enabled = await post(owner.agent, '/auth/mfa/enable', { code: codeAt(secret, 0) }).expect(200);
    const recovery = enabled.body.recoveryCodes as string[];
    expect(recovery).toHaveLength(10);
    expect((await owner.get('/auth/session')).body.user.mfaEnabled).toBe(true);
    expect((await post(owner.agent, '/auth/mfa/setup')).status).toBe(409);

    // Password alone no longer creates a session.
    const { res: step1, agent } = await login(email);
    expect(step1.body).toMatchObject({ mfaRequired: true });
    expect(step1.headers['set-cookie']).toBeUndefined();
    expect((await agent.get('/api/v1/auth/session')).status).toBe(401);
    // The code already used to enable cannot be replayed.
    expect((await post(agent, '/auth/login/mfa', { challengeToken: step1.body.challengeToken, code: codeAt(secret, 0) })).status).toBe(401);
    const ok = await post(agent, '/auth/login/mfa', { challengeToken: step1.body.challengeToken, code: codeAt(secret, 1) }).expect(200);
    expect(ok.body.user.email).toBe(email);
    expect((await agent.get('/api/v1/auth/session')).status).toBe(200);
    // A finished challenge cannot be used again.
    expect((await post(agent, '/auth/login/mfa', { challengeToken: step1.body.challengeToken, recoveryCode: recovery[0] })).status).toBe(401);

    // Recovery code: works once (any formatting), then is spent.
    const r1 = (await login(email)).res.body.challengeToken;
    await post(request.agent(t.app.getHttpServer()), '/auth/login/mfa', { challengeToken: r1, recoveryCode: recovery[0]!.toUpperCase().replace(/-/g, ' ') }).expect(200);
    const r2 = (await login(email)).res.body.challengeToken;
    expect((await post(request.agent(t.app.getHttpServer()), '/auth/login/mfa', { challengeToken: r2, recoveryCode: recovery[0] })).status).toBe(401);
    expect((await owner.get('/auth/mfa')).body.recoveryCodesRemaining).toBe(9);

    // Five wrong codes end the challenge, even for a correct recovery code afterwards.
    const r3 = (await login(email)).res.body.challengeToken;
    const a3 = request.agent(t.app.getHttpServer());
    for (let i = 0; i < 5; i++) expect((await post(a3, '/auth/login/mfa', { challengeToken: r3, code: '123456' })).status).toBe(401);
    const dead = await post(a3, '/auth/login/mfa', { challengeToken: r3, recoveryCode: recovery[1] });
    expect(dead.status).toBe(401);
    expect(dead.body.error.message).toMatch(/expired/);

    // A password reset does not switch MFA off.
    await post(request.agent(t.app.getHttpServer()), '/auth/password-reset/request', { email }).expect(200);
    const token = /reset-password\/([A-Za-z0-9_-]+)/.exec(lastEmailTo(email)!.body)![1]!;
    await post(request.agent(t.app.getHttpServer()), '/auth/password-reset/confirm', { token, password: 'after-reset-password' }).expect(200);
    const afterReset = await login(email, 'after-reset-password');
    expect(afterReset.res.body).toMatchObject({ mfaRequired: true });
    const c2 = codeAt(secret, 2);
    const back = await atStep(2, () => post(afterReset.agent, '/auth/login/mfa', { challengeToken: afterReset.res.body.challengeToken, code: c2 }));
    expect(back.status).toBe(200);

    // Turning MFA off needs the password and a fresh code.
    const c3 = codeAt(secret, 3);
    const c4 = codeAt(secret, 4);
    expect((await atStep(3, () => post(afterReset.agent, '/auth/mfa/disable', { password: 'wrong-password', code: c3 }))).status).toBe(401);
    expect((await atStep(4, () => post(afterReset.agent, '/auth/mfa/disable', { password: 'after-reset-password', code: c4 }))).status).toBe(200);
    expect((await login(email, 'after-reset-password')).res.body.user).toBeDefined();
    expect((await afterReset.agent.get('/api/v1/auth/mfa')).body).toEqual({ enabled: false, enabledAt: null, recoveryCodesRemaining: 0 });

    const events = (await afterReset.agent.get('/api/v1/auth/security-events').expect(200)).body.map((e: { event: string }) => e.event);
    expect(events).toEqual(expect.arrayContaining(['mfa_enabled', 'login_with_mfa', 'login_with_recovery_code', 'mfa_login_failed', 'password_reset_completed', 'mfa_disabled']));
  });

  it('challenge tokens are opaque and random; garbage is rejected', async () => {
    const agent = request.agent(t.app.getHttpServer());
    expect((await post(agent, '/auth/login/mfa', { challengeToken: randomUUID().replace(/-/g, '') + 'abcdefghijk', code: '123456' })).status).toBe(401);
    expect((await post(agent, '/auth/login/mfa', { challengeToken: 'short', code: '123456' })).status).toBe(400);
    expect((await post(agent, '/auth/login/mfa', { challengeToken: 'x'.repeat(43) })).status).toBe(400);
  });
});

describe('Owner can require two-step verification for all staff', () => {
  it('needs the owner’s own MFA first, then blocks members without MFA until they turn it on', async () => {
    const { registerOwner: reg, addStaff } = await import('./helpers');
    const owner = await reg(t.app, 'RequireMfa');
    const staff = await addStaff(t.app, owner, 'cashier');
    const first = await owner.patch('', { requireMfa: true });
    expect(first.status).toBe(422);
    expect(first.body.error.code).toBe('MFA_REQUIRED');
    const setup = await post(owner.agent, '/auth/mfa/setup').expect(200);
    await post(owner.agent, '/auth/mfa/enable', { code: codeAt(setup.body.secret, 0) }).expect(200);
    await owner.patch('', { requireMfa: true }).expect(200);
    expect((await owner.get('customers')).status).toBe(200);
    const blocked = await staff.get('customers');
    expect(blocked.status).toBe(403);
    expect(blocked.body.error.code).toBe('MFA_REQUIRED');
    // Their own account settings still work, so they can turn MFA on.
    expect((await staff.get('/auth/mfa')).status).toBe(200);
    const s2 = await post(staff.agent, '/auth/mfa/setup').expect(200);
    await post(staff.agent, '/auth/mfa/enable', { code: codeAt(s2.body.secret, 0) }).expect(200);
    expect((await staff.get('customers')).status).toBe(200);
    expect((await owner.get('')).body.requireMfa).toBe(true);
  });
});

describe('Email verification', () => {
  it('sends a link on sign-up; the link verifies once; resend is limited and stops once verified', async () => {
    const { owner, email } = await newAccount('Verify');
    expect((await owner.get('/auth/session')).body.user.emailVerified).toBe(false);
    const mail = lastEmailTo(email)!;
    expect(mail.body).toMatch(/verify-email\//);
    const token = /verify-email\/([A-Za-z0-9_-]+)/.exec(mail.body)![1]!;
    const anon = request.agent(t.app.getHttpServer());
    await post(anon, '/auth/verify-email', { token }).expect(200);
    expect((await post(anon, '/auth/verify-email', { token })).status).toBe(410);
    expect((await owner.get('/auth/session')).body.user.emailVerified).toBe(true);
    expect((await post(owner.agent, '/auth/verify-email/resend').expect(200)).body).toEqual({ ok: true, alreadyVerified: true });
    expect((await post(anon, '/auth/verify-email', { token: 'x'.repeat(43) })).status).toBe(410);

    const { owner: o2, email: e2 } = await newAccount('Verify2');
    const before = t.messaging.outbox.filter((m) => m.to === e2).length;
    for (let i = 0; i < 4; i++) await post(o2.agent, '/auth/verify-email/resend').expect(200);
    expect(t.messaging.outbox.filter((m) => m.to === e2).length - before).toBe(2); // 1 at sign-up + 2 more = 3 per hour
  });
});
