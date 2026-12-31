import fs from 'node:fs';
import type { Page } from '@playwright/test';

export const PASSWORD = 'correct-horse-battery';
const H = { 'X-Requested-With': 'flowledger' };
export const unique = (p: string) => `${p}-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
export const randomPhone = () => `7${String(Math.floor(Math.random() * 1e9)).padStart(9, '0')}`;

/** Sign up through the API on the page's own origin, so the browser gets the session cookies. */
export async function apiSignUp(page: Page, business = 'E2E Kirana') {
  const email = `${unique('e2e')}@example.test`;
  const r = await page.request.post('/api/v1/auth/register', { headers: H, data: { name: 'E2E Owner', email, password: PASSWORD, businessName: business } });
  if (!r.ok()) throw new Error(`register failed: ${r.status()} ${await r.text()}`);
  const body = (await r.json()) as { memberships: { orgId: string }[] };
  return { email, orgId: body.memberships[0]!.orgId };
}

export async function api<T = unknown>(page: Page, method: 'get' | 'post' | 'patch', path: string, data?: object, headers: Record<string, string> = {}): Promise<T> {
  const r = await page.request[method](`/api/v1${path}`, { headers: { ...H, ...(method === 'post' ? { 'Idempotency-Key': unique('e2e') } : {}), ...headers }, data });
  if (!r.ok()) throw new Error(`${method.toUpperCase()} ${path} failed: ${r.status()} ${await r.text()}`);
  return (await r.json()) as T;
}

/** Mock SMS/email bodies are written to the API log in development ("[mock-messaging] sms to +91…: body"). */
export function lastMessageTo(to: string): string | null {
  const log = process.env.E2E_API_LOG;
  if (!log || !fs.existsSync(log)) return null;
  const lines = fs.readFileSync(log, 'utf8').split('\n').filter((l) => l.includes('[mock-messaging]') && l.includes(to));
  return lines.at(-1) ?? null;
}

/** The shop created once by auth.setup.ts (the page is already signed in as its owner). */
export function testShop(): { orgId: string; email: string } {
  return JSON.parse(fs.readFileSync('.auth/shop.json', 'utf8')) as { orgId: string; email: string };
}
