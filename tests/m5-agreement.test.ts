import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST } from '../src/app/agree/route';
import { agreementAccepted, agreementConfig } from '../src/lib/server/agreement';
import { handleRequest } from '../src/lib/server/http';

const origin = 'https://coingecko-long-tail.vercel.app';

function accept(body: unknown, originHeader: string | null = origin) {
  const headers = new Headers({ 'content-type': 'application/json' });
  if (originHeader !== null) headers.set('origin', originHeader);
  return POST(new NextRequest(origin + '/agree', { method: 'POST', body: JSON.stringify(body), headers }));
}

describe('public release agreement', () => {
  beforeEach(() => {
    vi.stubEnv('VERCEL', '1');
    vi.stubEnv('VERCEL_ENV', 'production');
    vi.stubEnv('VERCEL_PROJECT_PRODUCTION_URL', new URL(origin).hostname);
    vi.stubEnv('EXITDEPTH_AGREEMENT_VERSION', 'test-v1');
    vi.stubEnv('RATE_LIMIT_SALT', 'synthetic-test-salt');
  });
  afterEach(() => vi.unstubAllEnvs());

  it('uses an agreement by default in production and fails closed without a signing salt', () => {
    vi.stubEnv('RATE_LIMIT_SALT', '');
    const incomplete = agreementConfig();
    expect(incomplete).toEqual({ status: 'incomplete' });
    expect(agreementAccepted(incomplete, undefined)).toBe(false);
    vi.stubEnv('EXITDEPTH_AGREEMENT_VERSION', '');
    expect(agreementAccepted(agreementConfig(), undefined)).toBe(false);
    vi.stubEnv('RATE_LIMIT_SALT', 'synthetic-test-salt');
    expect(agreementConfig()).toMatchObject({ status: 'ready', version: '1' });
    vi.stubEnv('VERCEL_ENV', 'preview');
    expect(agreementAccepted(agreementConfig(), undefined)).toBe(true);
  });

  it('sets a secure session marker only after a current, same-origin affirmative action', async () => {
    const body = { accepted: true, version: 'test-v1' };
    for (const requestOrigin of ['null', 'https://example.invalid', null]) {
      expect((await accept(body, requestOrigin)).status).toBe(400);
    }
    for (const invalid of [{ ...body, accepted: false }, { ...body, version: 'old' },
      { ...body, unexpected: 'field' }, { ...body, version: 'x'.repeat(151) }]) {
      expect((await accept(invalid)).status).toBe(400);
    }
    const response = await accept(body);
    expect(response.status).toBe(204);
    const cookie = response.headers.get('set-cookie');
    expect(cookie).toMatch(/exitdepth-agreement=.*; Path=\/; Secure; HttpOnly; SameSite=lax/i);
    const marker = cookie?.match(/^exitdepth-agreement=([^;]+)/)?.[1];
    expect(agreementAccepted(agreementConfig(), marker)).toBe(true);
    vi.stubEnv('EXITDEPTH_AGREEMENT_VERSION', 'test-v2');
    expect(agreementAccepted(agreementConfig(), marker)).toBe(false);
  });

  it('rejects missing or invalid agreement markers before provider work on every route', async () => {
    const run = vi.fn();
    for (const route of ['search', 'market', 'quote', 'evidence'] as const) {
      const request = new Request(origin, { headers: { cookie: 'exitdepth-agreement=invalid' } });
      const result = await handleRequest(request, route, () => 'valid', run);
      expect(result.status).toBe(403);
      expect(await result.json()).toMatchObject({ reasonCode: 'AGREEMENT_REQUIRED' });
    }
    expect(run).not.toHaveBeenCalled();
  });
});
