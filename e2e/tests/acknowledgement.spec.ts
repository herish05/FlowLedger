import { expect, test } from '@playwright/test';
import { api, testShop } from './helpers';

test('a customer confirms an entry from the secure link, and the shop sees it as acknowledged', async ({ page, browser }) => {
  const { orgId } = testShop();
  const c = await api<{ id: string }>(page, 'post', `/orgs/${orgId}/customers`, { name: 'Link Customer' });
  const u = await api<{ entry: { id: string } }>(page, 'post', `/orgs/${orgId}/udhaar`, { customerId: c.id, amountPaise: 45_000, description: 'Rice and dal' });
  const link = await api<{ url: string; qrSvgDataUrl: string }>(page, 'post', `/orgs/${orgId}/udhaar/${u.entry.id}/ack/link`);
  expect(link.qrSvgDataUrl).toMatch(/^data:image\/svg\+xml/);

  // The customer opens the link on their own phone: no account, no app.
  const customer = await browser.newContext();
  const cp = await customer.newPage();
  await cp.goto(new URL(link.url).pathname);
  await expect(cp.getByText(/₹450/).first()).toBeVisible();
  await expect(cp.getByText('Rice and dal')).toBeVisible();
  await cp.getByRole('button', { name: /Confirm|Yes, this is correct/i }).first().click();
  await expect(cp.getByText(/confirmed|Thank you/i).first()).toBeVisible();
  await customer.close();

  const entry = await api<{ ackStatus: string; ackMethod: string }>(page, 'get', `/orgs/${orgId}/udhaar/${u.entry.id}`);
  expect(entry).toMatchObject({ ackStatus: 'acknowledged', ackMethod: 'link' });
});
