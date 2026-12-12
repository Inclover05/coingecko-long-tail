import { expect, test } from '@playwright/test';

test.use({ baseURL: 'http://127.0.0.1:3191' });

test('returns home from direct legal entry and both agreement links', async ({ page, request }) => {
  const home = 'http://127.0.0.1:3191/';
  const gatedHeading = page.getByRole('heading', { name: 'See what you could receive when you sell' });
  await page.goto('/legal');
  await page.getByRole('link', { name: 'Back to ExitDepth' }).click();
  await expect(page).toHaveURL(home);
  await expect(gatedHeading).toBeVisible();

  for (const [label, section] of [['Terms of Use', 'terms'], ['Privacy Policy', 'privacy']]) {
    await page.getByRole('link', { name: label, exact: true }).click();
    await expect(page).toHaveURL(home + 'legal#' + section);
    await expect(page.getByRole('heading', { name: 'Terms and privacy' })).toBeVisible();
    await page.getByRole('link', { name: 'Back to ExitDepth' }).click();
    await expect(page).toHaveURL(home);
    await expect(gatedHeading).toBeVisible();
  }

  expect((await request.get('/api/search?query=LOAD')).status()).toBe(403);
  await page.getByRole('button', { name: /agree/i }).click();
  const workspace = page.getByRole('heading', { name: 'Start an analysis' });
  await expect(workspace).toBeVisible();
  await page.getByRole('link', { name: 'Terms', exact: true }).click();
  await page.getByRole('link', { name: 'Back to ExitDepth' }).click();
  await expect(page).toHaveURL(home);
  await expect(workspace).toBeVisible();
});
