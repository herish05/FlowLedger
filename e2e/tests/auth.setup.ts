import fs from 'node:fs';
import { test as setup } from '@playwright/test';
import { apiSignUp } from './helpers';

/** One shop per run (sign-up is rate limited): its session and org id are reused by the other specs. */
setup('create the test shop', async ({ page }) => {
  const { orgId, email } = await apiSignUp(page, 'Portal Shop');
  fs.mkdirSync('.auth', { recursive: true });
  await page.context().storageState({ path: '.auth/state.json' });
  fs.writeFileSync('.auth/shop.json', JSON.stringify({ orgId, email }));
});
