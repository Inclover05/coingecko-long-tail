import { expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { Coordinator } from '../src/lib/server/coordination';

if (process.env.EXITDEPTH_LIVE_REDIS === '1') {
  it('M2 bounded real Redis dispatch spacing and single-owner cache publish', async () => {
    process.loadEnvFile('.env.local');
    const signal = AbortSignal.timeout(14_000);
    const namespace = 'exitdepth:v2:probe:' + randomUUID() + ':';
    const first = new Coordinator(signal, Date.now() + 14_000, namespace);
    const second = new Coordinator(signal, Date.now() + 14_000, namespace);
    await first.permit('jupiter');
    const start = Date.now();
    await second.permit('jupiter');
    const spacing = Date.now() - start;
    expect(spacing).toBeGreaterThanOrEqual(1200);
    const key = 'shared-cache';
    let fills = 0;
    const load = async () => { fills++; return { value: { status: 'synthetic' }, ttl: 3000 }; };
    const valid = (row: { status: string }) => row.status === 'synthetic';
    const results = await Promise.all([first.cached(key, valid, load), second.cached(key, valid, load)]);
    expect(results).toEqual([{ status: 'synthetic' }, { status: 'synthetic' }]);
    expect(fills).toBe(1);
    await first.block('gecko', 5);
    await second.block('gecko', 1);
    await expect(second.permit('gecko')).rejects.toMatchObject({ code: 'THROTTLED' });
    await first.limit([['shared-budget', 10_000, 1]]);
    await expect(second.limit([['shared-budget', 10_000, 1]])).rejects.toMatchObject({ code: 'THROTTLED' });
    console.info('M2 Redis smoke', { spacingMs: spacing, redisRequests: first.redisRequests + second.redisRequests,
      redisCommandsUpperBound: first.redisCommandsUpperBound + second.redisCommandsUpperBound, upstreamRequests: 0 });
  }, 15_000);
} else {
  it('keeps real Redis smoke opt-in', () => expect(process.env.EXITDEPTH_LIVE_REDIS).not.toBe('1'));
}
