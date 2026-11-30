import { expect, test } from '@playwright/test';
import { testShop } from './helpers';

test('the shop app switches to Hindi and Punjabi and remembers the choice', async ({ page }) => {
  testShop();
  await page.goto('/');
  // Side menu on desktop, bottom bar on phones: use whichever navigation is on screen.
  const nav = page.getByRole('navigation').filter({ visible: true }).first();
  const lang = page.getByRole('combobox', { name: /Language|भाषा|ਭਾਸ਼ਾ/ }).first();
  await lang.selectOption({ label: 'हिन्दी' });
  await expect(page.locator('html')).toHaveAttribute('lang', /^hi/);
  await expect(nav.getByRole('link').filter({ hasText: /[ऀ-ॿ]/ }).first()).toBeVisible();
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('lang', /^hi/);
  await page.getByRole('combobox', { name: /Language|भाषा|ਭਾਸ਼ਾ/ }).first().selectOption({ label: 'ਪੰਜਾਬੀ' });
  await expect(page.locator('html')).toHaveAttribute('lang', /^pa/);
  await expect(nav.getByRole('link').filter({ hasText: /[਀-੿]/ }).first()).toBeVisible();
  await page.getByRole('combobox', { name: /Language|भाषा|ਭਾਸ਼ਾ/ }).first().selectOption({ label: 'English' });
  await expect(nav.getByRole('link', { name: 'Customers' }).first()).toBeVisible();
});
