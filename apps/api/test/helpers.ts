import os from 'node:os';
import path from 'node:path';
import 'reflect-metadata';
import type { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import type { MockMessagingProvider } from '@flowledger/messaging';
import { createDb, type DbHandle } from '@flowledger/database';
import { createApp } from '../src/bootstrap';
import { loadConfig } from '../src/common/config';
import { MESSAGING_PROVIDER } from '../src/modules/messaging/messaging.module';
import { TEST_APP_URL, TEST_OWNER_URL } from './env';

export const TEST_WEBHOOK_SECRET = 'webhook-secret-for-tests-0123456789abcdef';

export interface TestContext {
  app: INestApplication;
  messaging: MockMessagingProvider;
  /** Direct DB access as the restricted app role (RLS applies). */
  appDb: DbHandle;
  /** Owner access for assertions that must bypass RLS. */
  ownerDb: DbHandle;
  close(): Promise<void>;
}

export async function createTestContext(env: Record<string, string> = {}): Promise<TestContext> {
  const config = loadConfig({
    NODE_ENV: 'test',
    DATABASE_URL: TEST_APP_URL,
    JWT_ACCESS_SECRET: 'test-secret-test-secret-test-secret-0123456789',
    PUBLIC_APP_URL: 'http://localhost:3000',
    WEB_ORIGIN: 'http://localhost:3000',
    RATE_LIMIT_DISABLED: 'true',
    MESSAGING_PROVIDER: 'mock',
    MESSAGING_WEBHOOK_SECRET: TEST_WEBHOOK_SECRET,
    SPEECH_PROVIDER: 'mock',
    PAYMENT_PROVIDER: 'mock',
    METRICS_TOKEN: 'metrics-token-for-tests-0123456789',
    STORAGE_DIR: path.join(os.tmpdir(), `flowledger-test-uploads-${process.pid}`),
    ...env,
  });
  const app = await createApp(config);
  await app.init();
  const appDb = createDb(TEST_APP_URL, { max: 2 });
  const ownerDb = createDb(TEST_OWNER_URL, { max: 2 });
  return {
    app,
    messaging: app.get(MESSAGING_PROVIDER),
    appDb,
    ownerDb,
    async close() {
      await app.close();
      await appDb.close();
      await ownerDb.close();
    },
  };
}

/** A signed-in user agent. Adds the CSRF header to every request. */
export class Client {
  constructor(
    private readonly app: INestApplication,
    readonly agent: ReturnType<typeof request.agent>,
    public orgId: string,
    readonly userId: string,
  ) {}

  private url(path: string) {
    return path.startsWith('/') ? `/api/v1${path}` : `/api/v1/orgs/${this.orgId}/${path}`;
  }

  get(path: string) {
    return this.agent.get(this.url(path));
  }
  post(path: string, body?: object, headers: Record<string, string> = {}) {
    let r = this.agent.post(this.url(path)).set('X-Requested-With', 'flowledger');
    // Like the real app: every submission has its own key. Pass one explicitly to test retries, or '' to omit it.
    for (const [k, v] of Object.entries({ 'Idempotency-Key': randomUUID(), ...headers })) if (v) r = r.set(k, v);
    return body ? r.send(body) : r;
  }
  patch(path: string, body: object) {
    return this.agent.patch(this.url(path)).set('X-Requested-With', 'flowledger').send(body);
  }
  put(path: string, body: object) {
    return this.agent.put(this.url(path)).set('X-Requested-With', 'flowledger').send(body);
  }

  /** Record a payment with a fresh idempotency key unless one is given. */
  pay(body: object, key: string = randomUUID()) {
    return this.post('payments', body, { 'Idempotency-Key': key });
  }
}

export async function registerOwner(app: INestApplication, label = 'Owner'): Promise<Client> {
  const agent = request.agent(app.getHttpServer());
  const email = `${label.toLowerCase().replace(/\W/g, '')}-${randomUUID().slice(0, 8)}@example.test`;
  const res = await agent
    .post('/api/v1/auth/register')
    .set('X-Requested-With', 'flowledger')
    .send({ name: `${label} Kumar`, email, password: 'correct-horse-battery', businessName: `${label} Kirana Store` });
  if (res.status !== 201) throw new Error(`register failed: ${res.status} ${JSON.stringify(res.body)}`);
  return new Client(app, agent, res.body.memberships[0].orgId, res.body.user.id);
}

/** Add a staff member with a role and return a signed-in client for them. */
export async function addStaff(app: INestApplication, owner: Client, role: string): Promise<Client> {
  const email = `${role}-${randomUUID().slice(0, 8)}@example.test`;
  const add = await owner.post('members', { email, name: `${role} staff`, role, temporaryPassword: 'temporary-pass-123' });
  if (add.status !== 201) throw new Error(`add member failed: ${add.status} ${JSON.stringify(add.body)}`);
  const agent = request.agent(app.getHttpServer());
  const login = await agent
    .post('/api/v1/auth/login')
    .set('X-Requested-With', 'flowledger')
    .send({ email, password: 'temporary-pass-123' });
  if (login.status !== 200) throw new Error(`login failed: ${login.status}`);
  return new Client(app, agent, owner.orgId, login.body.user.id);
}

export async function createCustomer(c: Client, body: object = {}): Promise<string> {
  const res = await c.post('customers', { name: 'Rahul Sharma', ...body });
  if (res.status !== 201) throw new Error(`create customer failed: ${res.status} ${JSON.stringify(res.body)}`);
  return res.body.id as string;
}

export async function giveUdhaar(c: Client, customerId: string, amountPaise: number, extra: object = {}) {
  const res = await c.post('udhaar', { customerId, amountPaise, description: 'Grocery purchase', ...extra });
  if (res.status !== 201) throw new Error(`udhaar failed: ${res.status} ${JSON.stringify(res.body)}`);
  return res.body as { entry: { id: string; reference: string }; balanceAfterPaise: number };
}

/** Drizzle wraps driver errors as "Failed query"; assert on the underlying Postgres message. */
export async function expectDbError(promise: Promise<unknown>, pattern: RegExp): Promise<void> {
  let caught: unknown;
  try {
    await promise;
  } catch (e) {
    caught = e;
  }
  if (!caught) throw new Error('Expected the database to reject the operation');
  const messages: string[] = [];
  for (let cur: unknown = caught; cur; cur = (cur as { cause?: unknown }).cause) {
    messages.push(String((cur as Error).message));
  }
  if (!messages.some((m) => pattern.test(m))) {
    throw new Error(`Expected DB error matching ${pattern}, got: ${messages.join(' | ')}`);
  }
}
