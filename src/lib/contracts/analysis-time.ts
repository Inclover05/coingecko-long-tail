// Three follow-up quotes at 1.25s minimum spacing, plus request and provider latency.
export const MARKET_CACHE_HEADROOM_MS = 15_000;
export const ANALYSIS_START_HEADROOM_MS = 12_000;
export const ANALYSIS_CLOCK_HEADER = 'X-ExitDepth-Time';

export function hasTimeRemaining(expiresAt: string | null, now: number, minimumMs = 0) {
  return expiresAt !== null && Date.parse(expiresAt) - now > minimumMs;
}

export function serverTimeAtReceipt(header: string | null, roundTripMs: number) {
  if (!header || !/^\d{13}:\d{1,5}$/.test(header) || !Number.isFinite(roundTripMs)
    || roundTripMs < 0 || roundTripMs > 30_000) return null;
  const [sentAt, handlingMs] = header.split(':').map(Number);
  // Charge the whole remaining network time against freshness. The response cannot
  // have spent longer in transit after dispatch than it spent in transit both ways.
  return sentAt + Math.ceil(Math.max(0, roundTripMs - handlingMs));
}
