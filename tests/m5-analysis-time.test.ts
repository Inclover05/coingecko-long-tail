import { describe, expect, it } from 'vitest';
import { hasTimeRemaining, serverTimeAtReceipt } from '../src/lib/contracts/analysis-time';
import { isCurrentQuote } from '../src/lib/math/quote';

const server = Date.parse('2026-12-12T12:00:00.000Z');
const iso = (ms: number) => new Date(ms).toISOString();
const observation = { retrievedAt: iso(server - 100), observedAt: null, expiresAt: iso(server + 10_000) };

describe('Server-relative analysis time', () => {
  it.each([-20_000, 45_000])('uses server time when the browser clock differs by %i ms', skew => {
    expect(isCurrentQuote(observation, server + skew)).toBe(false);
    const now = serverTimeAtReceipt(`${server}:400`, 580)!;
    expect(now).toBe(server + 180);
    expect(isCurrentQuote(observation, now)).toBe(true);
  });

  it('charges network latency and honors the exact expiry boundary', () => {
    expect(isCurrentQuote(observation, serverTimeAtReceipt(`${server}:400`, 10_399)!)).toBe(true);
    expect(isCurrentQuote(observation, serverTimeAtReceipt(`${server}:400`, 10_400)!)).toBe(false);
    expect(isCurrentQuote(observation, server + 11_000)).toBe(false);
  });

  it('rejects malformed clocks and future observation or retrieval times', () => {
    expect(serverTimeAtReceipt('not-a-clock', 30)).toBeNull();
    expect(serverTimeAtReceipt(`${server}:30`, NaN)).toBeNull();
    expect(isCurrentQuote({ ...observation, observedAt: iso(server + 5000) }, server)).toBe(false);
    expect(isCurrentQuote({ ...observation, retrievedAt: iso(server + 5000) }, server)).toBe(false);
    expect(isCurrentQuote({ ...observation, expiresAt: 'invalid' }, server)).toBe(false);
  });

  it('requires headroom without extending the cached deadline', () => {
    expect(hasTimeRemaining(observation.expiresAt, server - 1, 10_000)).toBe(true);
    expect(hasTimeRemaining(observation.expiresAt, server, 10_000)).toBe(false);
    expect(hasTimeRemaining(observation.expiresAt, server + 9999)).toBe(true);
    expect(hasTimeRemaining(observation.expiresAt, server + 10_000)).toBe(false);
  });
});
