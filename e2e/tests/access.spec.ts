import { expect, test } from '@playwright/test';

test.describe('signed out', () => {
  test.use({ storageState: { cookies: [], origins: [] } });
  test('visitors are sent to sign in', async ({ page }) => {
    await page.goto('/customers');
    await expect(page).toHaveURL(/\/login/);
    await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  });
});

test('the platform admin panel is invisible to a shop owner', async ({ page }) => {
  await page.goto('/admin');
  await expect(page.getByText(/not found|404/i).first()).toBeVisible();
  await expect(page.getByText('Businesses')).toHaveCount(0);
});
