import { test, expect } from '@playwright/test';
import type { Page } from '@playwright/test';

const target = '8sWe4GzK1YqG3vyzKHf8ZyB1WB5asofw2o6TqgFePtPo';
const pool = 'DCyrA6dumbKmSZk77cWv1wfZfjtBDYQjLjoHwvBxK3U1';
const native = 'So11111111111111111111111111111111111111112';
const usdc = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const source = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
const vaultA = 'SysvarRent111111111111111111111111111111111';
const vaultB = 'SysvarC1ock11111111111111111111111111111111';
const unknown = { status: 'unavailable', source: 'coingecko', observedAt: null, retrievedAt: null, expiresAt: null, data: null };

async function setup(page: Page, supported = true) {
  let evidenceRequests = 0;
  let quotes = 0;
  const now = Date.now();
  const utc = (ms: number) => new Date(ms).toISOString();
  const clock = { observedAt: null, retrievedAt: utc(now), expiresAt: utc(now + 25_000) };
  const venue = { poolAddress: pool, dexId: 'meteora-damm-v2', dexName: 'Meteora DAMM v2', indexedTvlUsd: '12000' };
  const bare = { ...clock, source: 'coingecko', status: 'ok' };
  await page.route('**/api/analyze/market', async route => {
    const { mint } = route.request().postDataJSON();
    const identity = { mint, slot: '400', commitment: 'confirmed', supplyAtomic: '9500000000000', decimals: 6, program: source,
      mintAuthority: { status: 'absent', address: null }, freezeAuthority: { status: 'absent', address: null },
      transferFee: { status: 'absent' }, extensions: [] };
    await route.fulfill({ json: { mint, identity: { ...clock, source: 'solana', status: 'ok', data: identity },
      referencePrice: { ...bare, data: { mint, priceUsd: '0.004' } }, pools: { ...bare, data: [venue] },
      selectedPool: { ...bare, data: { ...venue, input: { mint, indexedUsd: '4000', nativeAmount: '1000000' },
        output: { mint: native, indexedUsd: '8000', nativeAmount: '100' }, outputSharePercent: '66.66', indexedTvlDifferenceUsd: '0' } },
      knownVaults: unknown, stress: unknown, outputReferencePrice: unknown,
    } });
  });
  await page.route('**/api/analyze/evidence', async route => {
    evidenceRequests++;
    const { mint, poolAddress, analysisId } = route.request().postDataJSON();
    const coverage = { requestedFrom: utc(now - 86_400_000), requestedTo: utc(now), observedFrom: utc(now - 60_000),
      observedTo: utc(now - 60_000), pages: 1, rows: 1, retained: 1, duplicates: 0, uncertainEventIds: 0,
      excluded: 0, termination: 'exhausted', complete: true };
    const model = { version: 'damm-v2-compounding-v1', poolAddress, inputMint: mint, outputMint: native, targetVault: vaultA,
      outputVault: vaultB, authority: pool, slot: '401', inputDecimals: 6, outputDecimals: 9,
      supply: '9500000000000', inputReserve: '1000000000000', outputReserve: '100000000000',
      physicalInput: '1000000000000', physicalOutput: '100000000000', fee: '10000000', suggestedInput: '1000000000',
      retrievedAt: clock.retrievedAt, expiresAt: clock.expiresAt };
    await route.fulfill({ json: { mint, poolAddress, analysisId, trades: { ...bare, data: {
      status: 'ok', coverage, validVolumeRows: 1, invalidVolumeRows: 0, distinctReportedSenders: 1, observedVolumeUsd: '898.4',
      anomalyPercent: { flagged: '0', unflagged: '0', unknown: '100' },
      directionPercent: { buy: '100', imbalance: '100', classifiedCoverage: '100', unknownCoverage: '0' },
      senderPercent: { topFive: '100', knownCoverage: '100' },
    } }, holders: { ...unknown, status: 'unsupported', reasonCode: 'ENTITLEMENT_REQUIRED' }, vaultTags: unknown,
    liquidity: { ...bare, data: { status: 'ok', outputMint: native, coverage, validRows: 1, addedNative: '0',
      removedNative: '10', netNative: '-10', events: [{ id: 'synthetic-removal', timestamp: utc(now - 60_000),
        tx: null, kind: 'remove', usd: '120', legs: [{ mint, amount: '200000' }, { mint: native, amount: '10' }] }],
    } }, model: supported && mint === target ? { ...clock, source: 'solana', status: 'ok', slot: '401', data: model }
      : { ...unknown, source: 'solana', status: 'unsupported', reasonCode: 'UNSUPPORTED_PROTOCOL' },
    } });
  });
  await page.route('**/api/analyze/quote', async route => {
    const { mint, amountAtomic, analysisId } = route.request().postDataJSON();
    quotes++;
    await route.fulfill({ json: { analysisId, result: quotes === 1
      ? { ...clock, source: 'jupiter', status: 'ok', data: {
        inputMint: mint, inputAtomic: amountAtomic, outputMint: usdc, outputAtomic: '500000000',
        swapMode: 'ExactIn', router: 'metis', route: [],
      } } : { ...unknown, source: 'jupiter', status: 'unavailable', reasonCode: 'INVALID_OR_UNKNOWN_EXPIRY' } } });
  });
  return { evidence: () => evidenceRequests, quotes: () => quotes };
}

test('simulates and anchors an observed removal locally, then expires the model', async ({ page }) => {
  await page.clock.install();
  const calls = await setup(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await page.getByRole('button', { name: 'Liquidity simulation', exact: true }).click();
  const slider = page.getByRole('slider', { name: 'Reduce pool reserves by' });
  await expect(slider).toBeVisible();
  await expect(page.getByText('Provider access unavailable for this endpoint')).toBeVisible();
  await expect(page.getByText('$898.4')).toBeVisible();
  const baseline = await page.getByTestId('stress-output').innerText();
  await page.getByRole('button', { name: '25%', exact: true }).click();
  await expect(page.getByTestId('stress-output')).not.toHaveText(baseline);
  await slider.focus();
  await page.keyboard.press('ArrowRight');
  await expect(slider).toHaveAttribute('aria-valuetext', '25.01 percent');
  await page.getByRole('button', { name: '10 SOL', exact: true }).click();
  await expect(page.getByText(/1000 bps on both sides/)).toBeVisible();
  expect(calls.evidence()).toBe(1);
  expect(calls.quotes()).toBe(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.clock.fastForward(26_000);
  await expect(slider).toHaveCount(0);
  await expect(page.getByText(/model snapshot expired/)).toBeVisible();
});

test('keeps unsupported evidence useful and exposes precise quote reasons', async ({ page }) => {
  await setup(page, false);
  await page.goto('/');
  await page.getByRole('button', { name: 'Liquidity simulation', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Select a verified DAMM v2 preset' })).toBeVisible();
  const position = page.getByLabel('Position size');
  await expect(position).toHaveValue('2500000');
  expect(await position.evaluate((input: HTMLInputElement) => {
    const canvas = document.createElement('canvas').getContext('2d');
    if (!canvas) return false;
    const style = getComputedStyle(input);
    canvas.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
    return canvas.measureText(input.value).width <= input.clientWidth;
  })).toBe(true);
  await expect(page.getByText('$898.4')).toBeVisible();
  await expect(page.getByRole('slider')).toHaveCount(0);
  await page.getByRole('button', { name: 'Analyse exit value' }).click();
  await expect(page.getByRole('cell', { name: /Unavailable.*Quote expiry could not be verified/ }).first()).toBeVisible();
});

test('cancels obsolete market evidence while preserving the newer pool result', async ({ page }) => {
  await setup(page);
  let release: () => void = () => {};
  const pending = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/api/analyze/evidence', async route => {
    if (route.request().postDataJSON().mint !== target) return route.fallback();
    await pending;
    await route.fulfill({ status: 503, json: { status: 'unavailable' } }).catch(() => undefined);
  });
  await page.goto('/');
  const started = page.waitForRequest(request => request.url().endsWith('/api/analyze/evidence'));
  await page.getByRole('button', { name: 'Liquidity simulation', exact: true }).click();
  const obsolete = await started;
  const cancelled = page.waitForEvent('requestfailed', { predicate: request => request === obsolete });
  try {
    await page.getByRole('button', { name: 'Thin pool', exact: true }).click();
    expect((await cancelled).failure()?.errorText).toMatch(/ABORTED|CANCELLED/);
    await expect(page.getByRole('button', { name: 'Select a verified DAMM v2 preset' })).toBeVisible();
    await expect(page.getByText('$898.4')).toBeVisible();
  } finally {
    release();
  }
});
