import { expect, test } from '@playwright/test';

test.use({ storageState: { cookies: [], origins: [] } });
import { PASSWORD, unique } from './helpers';

test('a new shop signs up, gives udhaar to a new customer and records a part payment', async ({ page }) => {
  await page.goto('/register');
  await page.getByLabel('Your name').fill('E2E Owner');
  await page.getByLabel('Business name').fill('E2E Kirana');
  await page.getByLabel('Email').fill(`${unique('e2e')}@example.test`);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'E2E Kirana' })).toBeVisible();
  await expect(page.getByText('Please confirm your email address')).toBeVisible();

  // Udhaar for a brand-new customer, straight from the dashboard.
  await page.getByRole('main').getByRole('button', { name: 'Add udhaar' }).first().click();
  const dialog = page.getByRole('dialog', { name: 'Add udhaar' });
  await dialog.getByRole('combobox', { name: 'Customer' }).fill('Ramesh Kumar');
  await dialog.getByRole('option', { name: /Add new customer/ }).click();
  await dialog.getByLabel('Amount').fill('850');
  await dialog.getByLabel('Description').fill('Grocery purchase');
  await dialog.getByRole('button', { name: 'Record udhaar' }).click();
  await expect(page.getByText(/₹850/).first()).toBeVisible();
  await page.keyboard.press('Escape');

  // Part payment, from the customer's own page (same flow on phones and desktops).
  await page.goto('/customers');
  await page.getByRole('link', { name: /Ramesh Kumar/ }).first().click();
  await expect(page.getByRole('heading', { name: /Ramesh Kumar/ })).toBeVisible();
  await page.getByRole('button', { name: /Record payment/ }).first().click();
  const pay = page.getByRole('dialog');
  await pay.getByLabel(/Amount/).fill('300');
  await pay.getByRole('button', { name: /Record payment/ }).click();
  await expect(page.getByText(/₹550/).first()).toBeVisible();
});
