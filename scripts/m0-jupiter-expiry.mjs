import { z } from 'zod';

const instant = z.iso.datetime({ offset: true });
const freshnessMs = 30_000;
const aggregatorRouters = new Set(['metis', 'dflow', 'okx']);
const legacyAggregatorTypes = new Set(['aggregator', 'dflow', 'okx']);

export function quoteExpiry({ expireAt, swapType, router }, retrievedAtMs) {
  const localDeadline = retrievedAtMs + freshnessMs;
  if (expireAt == null) {
    // Jupiter documents swapType as deprecated. Its winner field takes precedence.
    const aggregator = router == null ? legacyAggregatorTypes.has(swapType) : aggregatorRouters.has(router);
    return aggregator
      ? { status: 'current', source: 'local', expiresAtMs: localDeadline }
      : { status: 'unavailable', source: 'missing' };
  }

  const providerDeadline = instant.safeParse(expireAt).success ? Date.parse(expireAt) : NaN;
  if (!Number.isFinite(providerDeadline)) return { status: 'unavailable', source: 'invalid' };
  const expiresAtMs = Math.min(localDeadline, providerDeadline);
  return { status: expiresAtMs > retrievedAtMs ? 'current' : 'stale', source: 'provider', expiresAtMs };
}
