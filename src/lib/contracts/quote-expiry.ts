import { z } from 'zod';

const instant = z.iso.datetime({ offset: true });
export const QUOTE_MAX_AGE_MS = 30_000;
export const EXCLUDED_JUPITER_ROUTER = 'jupiterz';
export const JUPITER_QUOTE_SETTINGS = 'jupiter-swap-v2:takerless:exclude=' + EXCLUDED_JUPITER_ROUTER;
const aggregatorRouters = new Set(['metis', 'dflow', 'okx']);
const legacyAggregatorTypes = new Set(['aggregator', 'dflow', 'okx']);

export function quoteExpiry(
  { expireAt, swapType, router }: { expireAt?: unknown; swapType?: string | null; router?: string | null },
  retrievedAtMs: number,
) {
  const localDeadline = retrievedAtMs + QUOTE_MAX_AGE_MS;
  if (expireAt == null) {
    // Jupiter documents swapType as deprecated. Its winner field takes precedence.
    const aggregator = router == null ? legacyAggregatorTypes.has(swapType ?? '') : aggregatorRouters.has(router);
    return aggregator
      ? { status: 'current', source: 'local', expiresAtMs: localDeadline } as const
      : { status: 'unavailable', source: 'missing' } as const;
  }

  const parsed = instant.safeParse(expireAt);
  const providerDeadline = parsed.success ? Date.parse(parsed.data) : NaN;
  if (!Number.isFinite(providerDeadline)) return { status: 'unavailable', source: 'invalid' } as const;
  const expiresAtMs = Math.min(localDeadline, providerDeadline);
  return { status: expiresAtMs > retrievedAtMs ? 'current' : 'stale', source: 'provider', expiresAtMs } as const;
}
