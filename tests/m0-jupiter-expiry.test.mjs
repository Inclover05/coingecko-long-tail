import { expect, it } from 'vitest';
import { quoteExpiry } from '../scripts/m0-jupiter-expiry.mjs';

const received = Date.parse('2026-12-03T17:00:00Z');

it.each([
  { router: 'metis' }, { router: 'dflow', swapType: 'aggregator+rfq' },
  { router: 'okx', expireAt: null }, { swapType: 'okx' },
])('uses the local deadline when the winning route is aggregator-only (%j)', body => {
  expect(quoteExpiry(body, received)).toEqual({
    status: 'current', source: 'local', expiresAtMs: received + 30_000,
  });
});

it.each([
  { swapType: 'rfq', router: 'jupiterz' },
  { swapType: 'aggregator', router: 'jupiterz', expireAt: null },
  {},
])('fails closed when expiry is absent and the response does not establish an aggregator quote (%j)', body => {
  expect(quoteExpiry(body, received)).toEqual({ status: 'unavailable', source: 'missing' });
});

it.each([
  ['2026-12-03T18:00:05+01:00', 5_000, 'current'],
  ['2026-12-03T17:00:45Z', 30_000, 'current'],
  ['2026-12-03T17:00:00Z', 0, 'stale'],
  ['2026-12-03T16:59:59Z', -1_000, 'stale'],
])('bounds the quote by both deadlines for %s', (expireAt, delta, status) => {
  expect(quoteExpiry({ expireAt, swapType: 'rfq' }, received)).toEqual({
    status, source: 'provider', expiresAtMs: received + delta,
  });
});

it.each([1796317200000, '2026-12-03T17:00:10', '2026-02-30T17:00:10Z'])(
  'rejects a malformed provider timestamp (%s)', expireAt => {
    expect(quoteExpiry({ expireAt, swapType: 'rfq' }, received)).toEqual({
      status: 'unavailable', source: 'invalid',
    });
  },
);
