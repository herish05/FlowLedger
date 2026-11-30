import { expect, test } from '@playwright/test';
import { api, lastMessageTo, randomPhone, testShop } from './helpers';

test('a customer signs in to the portal with an OTP and confirms an entry', async ({ page, browser }) => {
  test.skip(!process.env.E2E_API_LOG, 'Set E2E_API_LOG to the dev API log to read mock OTP SMS');
  const { orgId } = testShop();
  const phone = randomPhone();
  const c = await api<{ id: string }>(page, 'post', `/orgs/${orgId}/customers`, { name: 'Portal Customer', phone, contactConsent: true });
  await api(page, 'post', `/orgs/${orgId}/udhaar`, { customerId: c.id, amountPaise: 72_000, description: 'Monthly ration' });

  const ctx = await browser.newContext();
  const p = await ctx.newPage();
  await p.goto('/portal');
  await p.getByLabel(/phone|mobile/i).first().fill(phone);
  await p.getByRole('button', { name: /Send code|Get code/i }).click();
  let code: string | null = null;
  await expect.poll(() => (code = /(\d{6}) is your FlowLedger code/.exec(lastMessageTo(`+91${phone}`) ?? '')?.[1] ?? null), { timeout: 15_000 }).not.toBeNull();
  await p.getByLabel(/code|OTP/i).first().fill(code!);
  await p.getByRole('button', { name: /Verify|Sign in|Continue/i }).first().click();
  await expect(p.getByText('Portal Shop').first()).toBeVisible();
  await p.getByText('Portal Shop').first().click();
  await expect(p.getByText(/₹720/).first()).toBeVisible();
  await p.getByRole('button', { name: /^Confirm/i }).first().click();
  await expect(p.getByText(/confirmed|acknowledged/i).first()).toBeVisible();
  await ctx.close();
});
