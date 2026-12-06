import { expect, test } from '@playwright/test';

test('the production build serves the setup page on a narrow screen', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 });
  await page.goto('/');
  await expect(page.getByRole('img', { name: 'ExitDepth' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Understand your exit before selling.' })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
});

test('app pages and API responses have the release security headers', async ({ request }) => {
  for (const url of ['/', '/api/search?query=x']) {
    const response = await request.get(url);
    expect(response.headers()).toMatchObject({
      'x-content-type-options': 'nosniff',
      'x-frame-options': 'DENY',
      'referrer-policy': 'no-referrer',
      'permissions-policy': 'camera=(), microphone=(), geolocation=(), payment=()',
    });
  }
});

test('unconfigured search fails closed and rejects invalid requests', async ({ request }) => {
  const invalid = await request.get('/api/search?query=x');
  expect(invalid.status()).toBe(400);
  const unavailable = await request.get('/api/search?query=example');
  expect(unavailable.status()).toBe(503);
  expect(unavailable.headers()['cache-control']).toBe('private, no-store');
});
