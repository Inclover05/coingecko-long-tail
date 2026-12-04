import { isSolanaAddress } from '../solana/validation';
import { eventCoverage, selectEvents, validPages, validWindow } from './coverage';
import type { PageState, TimedEvent, TimeWindow } from './coverage';
import { add, compare, formatNullable, percent, positiveDecimal, subtract, zero } from './exact';
import type { Rational } from './exact';

type Trade = TimedEvent & Readonly<{
  fromMint: string | null;
  toMint: string | null;
  sender: string | null;
  volumeUsd: string | null;
  anomalous: boolean | null;
  baseRelative?: Readonly<{ kind: 'buy' | 'sell'; baseMint: string; quoteMint: string }>;
}>;

function direction(row: Trade, mint: string) {
  if (row.fromMint && row.toMint && isSolanaAddress(row.fromMint) && isSolanaAddress(row.toMint)) {
    if (row.fromMint === mint && row.toMint !== mint) return 'sell';
    if (row.toMint === mint && row.fromMint !== mint) return 'buy';
    return 'unknown';
  }
  const relative = row.baseRelative;
  if (!relative || relative.baseMint === relative.quoteMint || !isSolanaAddress(relative.baseMint)
    || !isSolanaAddress(relative.quoteMint)) return 'unknown';
  if (relative.baseMint === mint) return relative.kind;
  if (relative.quoteMint === mint) return relative.kind === 'buy' ? 'sell' : 'buy';
  return 'unknown';
}

export function summarizeTrades(mint: string, window: TimeWindow, pagination: PageState, rows: readonly Trade[]) {
  if (!isSolanaAddress(mint) || !validWindow(window, 3_600_000) || window.endMs - window.startMs !== 3_600_000
    || !validPages(pagination, rows.length, 300)) return { status: 'invalid' } as const;
  // The provider query is already token-wide. Keep missing legs as unknown direction.
  const selection = selectEvents(rows, window, row => {
    const hasBoth = row.fromMint && row.toMint && isSolanaAddress(row.fromMint) && isSolanaAddress(row.toMint);
    return !hasBoth || row.fromMint === mint || row.toMint === mint;
  });
  const coverage = eventCoverage(selection, window, pagination, rows.length);
  const flags = { flagged: zero, unflagged: zero, unknown: zero };
  const directions = { buy: zero, sell: zero, unknown: zero };
  const senderVolumes = new Map<string, Rational>();
  const senders = new Set<string>();
  let observed = zero;
  let validVolumeRows = 0;
  for (const row of selection.selected) {
    const sender = row.sender && isSolanaAddress(row.sender) ? row.sender : null;
    if (sender) senders.add(sender);
    const volume = positiveDecimal(row.volumeUsd);
    if (!volume) continue;
    validVolumeRows++;
    observed = add(observed, volume);
    const flag = row.anomalous === true ? 'flagged' : row.anomalous === false ? 'unflagged' : 'unknown';
    flags[flag] = add(flags[flag], volume);
    const side = direction(row, mint);
    directions[side] = add(directions[side], volume);
    if (sender) senderVolumes.set(sender, add(senderVolumes.get(sender) ?? zero, volume));
  }
  const byVolume = [...senderVolumes].sort(([a, x], [b, y]) => compare(y, x) || (a < b ? -1 : a > b ? 1 : 0));
  const total = (items: readonly (readonly [string, Rational])[]) => items.reduce((sum, [, amount]) => add(sum, amount), zero);
  const classified = add(directions.buy, directions.sell);
  const knownSendersVolume = total(byVolume);
  const pct = (numerator: Rational, denominator = observed) => formatNullable(percent(numerator, denominator));
  const status = selection.selected.length === 0
    ? pagination.end === 'exhausted' && rows.length === 0 ? 'empty' : 'unavailable'
    : coverage.complete ? 'ok' : 'partial';
  return {
    status, coverage, validVolumeRows, invalidVolumeRows: selection.selected.length - validVolumeRows,
    distinctReportedSenders: senders.size,
    observedVolumeUsd: validVolumeRows > 0 ? formatNullable(observed) : null,
    anomalyPercent: { flagged: pct(flags.flagged), unflagged: pct(flags.unflagged), unknown: pct(flags.unknown) },
    directionPercent: {
      buy: pct(directions.buy, classified), imbalance: pct(subtract(directions.buy, directions.sell), classified),
      classifiedCoverage: pct(classified), unknownCoverage: pct(directions.unknown),
    },
    senderPercent: { topFive: pct(total(byVolume.slice(0, 5)), knownSendersVolume), knownCoverage: pct(knownSendersVolume) },
  } as const;
}
