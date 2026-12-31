import { expect, test, type Page } from '@playwright/test';
import { api, testShop, unique } from './helpers';

async function customerOwing(page: Page, rupees: number) {
  const { orgId } = testShop();
  const c = await api<{ id: string; name: string }>(page, 'post', `/orgs/${orgId}/customers`, { name: unique('Fix') });
  await api(page, 'post', `/orgs/${orgId}/udhaar`, { customerId: c.id, amountPaise: rupees * 100, description: 'Ration' });
  return { ...c, orgId };
}
const balanceOf = async (page: Page, orgId: string, id: string) => (await api<{ balancePaise: number }>(page, 'get', `/orgs/${orgId}/customers/${id}`)).balancePaise;

test('settle for less, then undo the discount and the payment', async ({ page }) => {
  const c = await customerOwing(page, 1000);
  await page.goto(`/customers/${c.id}`);
  await page.getByRole('button', { name: 'Record payment' }).first().click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Amount received').fill('950');
  await dialog.getByRole('button', { name: /Settle now and give the remaining ₹50/ }).click();
  await expect(dialog.getByLabel('Discount on the rest')).toHaveValue('50');
  await dialog.getByRole('button', { name: /^Record payment/ }).click();
  await expect(dialog.getByText('Fully settled')).toBeVisible();
  await expect(dialog.getByText('Discount of ₹50 given')).toBeVisible();
  await dialog.getByRole('button', { name: 'Done' }).click();
  expect(await balanceOf(page, c.orgId, c.id)).toBe(0);

  await page.getByRole('tab', { name: 'Payments' }).click();
  for (const left of [1, 0]) {
    await page.getByRole('button', { name: /^Undo / }).first().click();
    await dialog.getByLabel('Reason').fill('Typed for the wrong person');
    await dialog.getByRole('button', { name: /^Undo/ }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByRole('button', { name: /^Undo / })).toHaveCount(left);
  }
  expect(await balanceOf(page, c.orgId, c.id)).toBe(100000);
});

test('an advance can be given back', async ({ page }) => {
  const c = await customerOwing(page, 100);
  await api(page, 'post', `/orgs/${c.orgId}/payments`, { customerId: c.id, amountPaise: 30000, method: 'cash' });
  await page.goto(`/customers/${c.id}`);
  await page.getByRole('button', { name: 'More actions' }).click();
  await page.getByRole('menuitem', { name: 'Return advance' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByLabel('Amount returned')).toHaveValue('200');
  await dialog.getByRole('button', { name: 'Return advance' }).click();
  await expect(dialog).toBeHidden();
  expect(await balanceOf(page, c.orgId, c.id)).toBe(0);
});

test('a lost reply never saves the same udhaar twice', async ({ page }) => {
  const c = await customerOwing(page, 100);
  let dropped = false;
  await page.route(`**/api/v1/orgs/${c.orgId}/udhaar`, async (route) => {
    if (route.request().method() !== 'POST' || dropped) return route.continue();
    dropped = true;
    await route.fetch(); // the server saves it…
    await route.abort(); // …but the phone never hears back
  });
  await page.goto(`/customers/${c.id}`);
  await page.getByRole('main').getByRole('button', { name: 'Add udhaar' }).first().click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Amount').first().fill('250');
  await dialog.getByLabel('Description').fill('Sugar');
  const save = dialog.locator('button[type=submit]');
  await save.click();
  await expect(dialog.getByText(/Cannot reach FlowLedger/)).toBeVisible();
  await save.click();
  await expect(dialog.getByText(/Cannot reach FlowLedger/)).toBeHidden();
  await expect.poll(() => balanceOf(page, c.orgId, c.id)).toBe(35000);
});
