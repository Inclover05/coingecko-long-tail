import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { TOKEN_2022_PROGRAM, TOKEN_PROGRAM, USDC_MINT, WRAPPED_SOL_MINT } from '../../src/lib/solana/validation';

const pool = '11111111111111111111111111111111';
const retrieval = (now = Date.now()) => {
  return { observedAt: null, retrievedAt: new Date(now - 500).toISOString(), expiresAt: new Date(now + 29_500).toISOString() };
};
const vacant = { status: 'unavailable', source: 'solana', observedAt: null, retrievedAt: null, expiresAt: null, data: null };
const positionPrice = '2';
const noAuth = { status: 'unknown', address: null };
const poolSummary = { poolAddress: pool, dexId: 'synthetic', dexName: 'Synthetic venue', indexedTvlUsd: '62400' };
const fixtures = (mint: string, hasPrice: boolean) => ({
  mint,
  identity: { status: 'ok', source: 'solana', ...retrieval(), data: {
    mint, program: TOKEN_PROGRAM, decimals: 6, supplyAtomic: '9007199254740993', slot: '123',
    commitment: 'confirmed', mintAuthority: noAuth, freezeAuthority: noAuth, extensions: [], transferFee: { status: 'absent' },
  } },
  referencePrice: hasPrice ? { status: 'ok', source: 'coingecko', ...retrieval(), data: { mint, priceUsd: positionPrice } } : vacant,
  pools: { status: 'ok', source: 'coingecko', ...retrieval(), data: [poolSummary] },
  selectedPool: { status: 'ok', source: 'coingecko', ...retrieval(), data: { ...poolSummary,
    input: { mint, indexedUsd: '32448', nativeAmount: '16224' },
    output: { mint: WRAPPED_SOL_MINT, indexedUsd: '29952', nativeAmount: '174.5' },
    outputSharePercent: '48', indexedTvlDifferenceUsd: '0',
  } },
  knownVaults: vacant, stress: vacant, outputReferencePrice: vacant,
});

async function installMocks(page: Page, options: { price?: boolean; fail?: 'mixed' | 'all' | 'gap'; expiry?: number;
  serverNow?: () => number } = {}) {
  const requests: string[] = [];
  await page.route('**/api/analyze/market', async route => {
    const { mint } = route.request().postDataJSON();
    await route.fulfill({ json: fixtures(mint, options.price ?? true) });
  });
  await page.route('**/api/analyze/quote', async route => {
    const input = route.request().postDataJSON() as { mint: string; amountAtomic: string; analysisId: string };
    requests.push(input.amountAtomic);
    const [custom] = requests;
    const x = BigInt(input.amountAtomic);
    const failure = options.fail === 'all' ? 'no_route' : options.fail === 'mixed'
      ? input.amountAtomic === custom ? 'no_route' : 'throttled'
      : options.fail === 'gap' && x === 500_000_000n ? 'no_route' : null;
    const clock = options.serverNow?.();
    const timestamps = retrieval(clock);
    if (options.expiry !== undefined) timestamps.expiresAt = new Date(Date.now() + options.expiry).toISOString();
    const delta = x <= 125_000_000n ? 103n : x <= 500_000_000n ? 96n : x <= 2_500_000_000n ? 89n : 76n;
    const valid = { ...timestamps, status: 'ok', source: 'jupiter', data: {
      inputMint: input.mint, outputMint: USDC_MINT, inputAtomic: input.amountAtomic, outputAtomic: String(x * 2n * delta / 100n),
      swapMode: 'ExactIn', router: 'metis', route: [], feeBps: 20,
    } };
    await route.fulfill({ status: failure === 'throttled' ? 429 : 200,
      ...(clock === undefined ? {} : { headers: { 'X-ExitDepth-Time': `${clock}:0` } }), json: { analysisId: input.analysisId,
      result: failure ? { ...vacant, source: 'jupiter', status: failure,
        ...(failure === 'throttled' ? { retryAfterSeconds: 12 } : {}) } : valid } });
  });
  return requests;
}

async function start(page: Page, priced = true) {
  await page.goto('/');
  await page.getByRole('button', { name: 'Deep control', exact: true }).click();
  await expect(page.getByText('Mint fields verified')).toBeVisible();
  if (priced) {
    await page.getByRole('button', { name: 'Dollar value', exact: true }).click();
    await page.getByLabel('Position size').fill('250');
  }
}

for (const { width, height, label } of [{ width: 1440, height: 1080, label: 'desktop' },
  { width: 390, height: 844, label: 'mobile' }]) {
  test(`reviewed ${label} chart, per-position shares, and accessible table`, async ({ page }, info) => {
    const requests = await installMocks(page);
    await page.setViewportSize({ width, height });
    await start(page);
    await page.getByRole('button', { name: 'Analyse exit value' }).click();
    await expect(page.getByText('4/4 current quotes', { exact: false })).toBeVisible();
    await expect(page.getByText('-3%', { exact: true }).first()).toBeVisible();
    await expect(page.getByRole('table').getByRole('img', { name: '103% quoted', exact: true })).toBeVisible();
    await expect(page.getByText('Marker = 100%', { exact: false })).toBeVisible();
    await expect(page.getByRole('columnheader', { name: 'Quote · USDC' })).toBeVisible();
    await expect(page.locator('.recharts-line').last()).toBeVisible();
    expect(requests).toEqual(['125000000', '500000000', '2500000000', '12500000000']);
    await page.getByRole('button', { name: 'Token quantity', exact: true }).click();
    await expect(page.getByLabel('Position size')).toHaveValue('125');
    await page.getByRole('button', { name: 'Dollar value', exact: true }).click();
    await expect(page.getByLabel('Position size')).toHaveValue('250');
    await page.getByRole('button', { name: label === 'desktop' ? 'Methodology' : 'How it works', exact: true }).click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toBeHidden();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    if (label === 'desktop') {
      await page.setViewportSize({ width: 390, height: 844 });
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
      await page.setViewportSize({ width, height });
    }
    await page.evaluate(() => {
      const banner = document.createElement('p');
      banner.textContent = 'Synthetic QA fixture · sample data';
      banner.style.cssText = 'font-size:12px;color:var(--muted);margin:12px 0 0';
      document.querySelector('.network-label')?.after(banner);
    });
    await page.screenshot({ path: info.outputPath(`exitdepth-${label}.png`), fullPage: true, animations: 'disabled' });
  });
}

test('first visit matches the empty analysis state without requesting providers', async ({ page }, info) => {
  const requests: string[] = [];
  page.on('request', request => { if (request.url().includes('/api/')) requests.push(request.url()); });
  await page.setViewportSize({ width: 1440, height: 860 });
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Understand your exit before selling.' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Start an analysis' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Analyse exit value' })).toBeDisabled();
  await expect(page.getByRole('table')).toHaveCount(0);
  expect(requests).toEqual([]);
  await page.screenshot({ path: info.outputPath('exitdepth-first-visit.png'), fullPage: true, animations: 'disabled' });
});

test('token quotes without reference price and blocks over-supply before dispatch', async ({ page }) => {
  const requests = await installMocks(page, { price: false });
  await start(page, false);
  await page.getByRole('button', { name: 'Dollar value', exact: true }).click();
  await expect(page.getByRole('status').getByText('A current reference price is needed for USD input.')).toBeVisible();
  await page.getByRole('button', { name: 'Token quantity', exact: true }).click();
  await page.getByLabel('Position size').fill('18446744073709551615');
  await page.getByRole('button', { name: 'Analyse exit value' }).click();
  expect(requests).toHaveLength(0);
  await page.getByLabel('Position size').fill('100');
  await page.getByRole('button', { name: 'Analyse exit value' }).click();
  await expect(page.getByText('4/4 current quotes', { exact: false })).toBeVisible();
  await expect(page.getByText('Reference unavailable for the gap threshold.')).toBeVisible();
});

test('keeps no route and throttled outcomes distinct and never draws a zero curve', async ({ page }) => {
  await installMocks(page, { fail: 'mixed' });
  await start(page);
  await page.getByRole('button', { name: 'Analyse exit value' }).click();
  await expect(page.getByText('0/4 current quotes')).toBeVisible();
  await expect(page.getByText('No full exit route was quoted for this position.')).toBeVisible();
  await expect(page.getByText('Rate limited', { exact: true }).first()).toBeVisible();
  await expect(page.locator('.recharts-line')).toHaveCount(0);
});

test('keeps a missing graphical observation as a gap in the quote path', async ({ page }) => {
  await installMocks(page, { fail: 'gap' });
  await start(page);
  await page.getByRole('button', { name: 'Analyse exit value' }).click();
  await expect(page.getByText('3/4 current quotes', { exact: false })).toBeVisible();
  await expect(page.getByText('A missing quote interrupts the candidate threshold bracket.')).toBeVisible();
  const path = await page.locator('path.recharts-line-curve').last().getAttribute('d');
  expect(path?.match(/M/g)).toHaveLength(2);
  await expect(page.getByRole('table').getByText('No full route')).toBeVisible();
});

test('stops the cohort at its explicit deadline without refetch on focus', async ({ page }) => {
  const requests: string[] = [];
  let release: () => void = () => undefined;
  const settle = new Promise<void>(resolve => { release = resolve; });
  await page.clock.install();
  await page.route('**/api/analyze/market', async route => {
    const { mint } = route.request().postDataJSON();
    await route.fulfill({ json: fixtures(mint, true) });
  });
  await page.route('**/api/analyze/quote', async route => {
    requests.push(route.request().postDataJSON().amountAtomic);
    await settle;
    await route.fulfill({ status: 503, json: { status: 'unavailable' } }).catch(() => undefined);
  });
  try {
    await start(page);
    await page.getByRole('button', { name: 'Analyse exit value' }).click();
    await expect.poll(() => requests.length).toBe(1);
    await page.clock.fastForward(30_001);
    await expect(page.getByText('The analysis window ended before all sizes returned.', { exact: false })).toBeVisible();
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    expect(requests).toHaveLength(1);
  } finally { release(); }
});

test('marks expired results without auto-fetch and can explicitly refresh', async ({ page }) => {
  const requests = await installMocks(page, { expiry: 1300 });
  await start(page);
  await page.getByRole('button', { name: 'Analyse exit value' }).click();
  await expect(page.getByText('4/4 current quotes', { exact: false })).toBeVisible();
  await expect(page.getByText('This quote expired.', { exact: false })).toBeVisible({ timeout: 8000 });
  expect(requests).toHaveLength(4);
  await page.getByRole('button', { name: 'Analyse exit value' }).click();
  await expect(page.getByText('4/4 current quotes', { exact: false })).toBeVisible();
  expect(requests).toHaveLength(8);
});

test('changing the token invalidates an obsolete result', async ({ page }) => {
  await installMocks(page);
  await page.route('**/api/analyze/quote', async route => {
    await new Promise(resolve => setTimeout(resolve, 500));
    await route.fulfill({ status: 503, json: { status: 'unavailable' } }).catch(() => undefined);
  });
  await start(page);
  await page.getByRole('button', { name: 'Analyse exit value' }).click();
  await page.getByRole('button', { name: 'Thin pool' }).click();
  await expect(page.getByText('Mint fields verified')).toBeVisible();
  await expect(page.getByText('Waiting for a position')).toBeVisible();
  await expect(page.getByRole('table')).toHaveCount(0);
});

test('expires the frozen comparison together while a standalone quote remains current', async ({ page }) => {
  let clockShift = 0;
  const serverNow = () => Date.now() + clockShift;
  await installMocks(page, { serverNow });
  let marketReads = 0;
  await page.route('**/api/analyze/market', async route => {
    marketReads += 1;
    const data = fixtures(route.request().postDataJSON().mint, true);
    const sent = serverNow();
    const clock = { ...retrieval(sent), expiresAt: new Date(sent + 17_000).toISOString() };
    await route.fulfill({ headers: { 'X-ExitDepth-Time': `${sent}:0` },
      json: { ...data, identity: { ...data.identity, ...clock }, referencePrice: { ...data.referencePrice, ...clock } } });
  });
  await page.clock.install();
  await start(page);
  await page.getByRole('button', { name: /^Analyse exit value/ }).click();
  await expect(page.getByText(/4\/4 current quotes/)).toBeVisible();
  clockShift = 17_100;
  await page.clock.fastForward(clockShift);
  await expect(page.getByText(/Frozen comparison expired/)).toBeVisible();
  await expect(page.getByText(/4\/4 current quotes/)).toBeVisible();
  await expect(page.getByRole('table').getByText('$250', { exact: true })).toHaveCount(0);
  expect(marketReads).toBe(1);
  await page.getByRole('button', { name: /^Analyse exit value/ }).click();
  await expect(page.getByRole('table').getByText('$250', { exact: true })).toBeVisible();
  expect(marketReads).toBe(2);
});

test('keeps token-quantity quotes available when CoinGecko access is unavailable', async ({ page }) => {
  const requested = await installMocks(page);
  await page.route('**/api/analyze/market', async route => {
    const { mint } = route.request().postDataJSON();
    const data = fixtures(mint, false);
    await route.fulfill({ json: { ...data, referencePrice: {
      ...vacant, source: 'coingecko', status: 'unsupported', reasonCode: 'ENTITLEMENT_REQUIRED',
    } } });
  });
  await page.setViewportSize({ width: 360, height: 800 });
  await start(page, false);
  await expect(page.getByText(/CoinGecko reference pricing is unavailable/)).toBeVisible();
  await page.getByRole('button', { name: 'Token quantity', exact: true }).click();
  await page.getByLabel('Position size').fill('125');
  await page.getByRole('button', { name: 'Analyse exit value' }).click();
  await expect(page.getByText(/4\/4 current quotes/)).toBeVisible();
  expect(requested[0]).toBe('125000000');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(360);
});

test('shows the active Token-2022 fee separately from quoted proceeds', async ({ page }) => {
  await installMocks(page);
  await page.route('**/api/analyze/market', async route => {
    const { mint } = route.request().postDataJSON();
    const data = fixtures(mint, true);
    await route.fulfill({ json: { ...data, identity: { ...data.identity, data: {
      ...data.identity.data, program: TOKEN_2022_PROGRAM, extensions: ['transferFeeConfig'],
      transferFee: { status: 'present', active: { epoch: '55', basisPoints: 85, maximumFeeAtomic: '10000' } },
    } } } });
  });
  await page.goto('/');
  await page.getByRole('button', { name: 'Transfer fee', exact: true }).click();
  await expect(page.getByText(/85 bps/)).toBeVisible();
  await expect(page.getByText(/The quote is shown as returned/)).toBeVisible();
});
