import { isSolanaAddress } from '../solana/validation';
import { eventCoverage, selectEvents, validPages, validWindow } from './coverage';
import type { PageState, TimedEvent, TimeWindow } from './coverage';
import { add, formatDecimal, positiveDecimal, subtract, zero } from './exact';

type LiquidityEvent = TimedEvent & Readonly<{
  poolAddress: string;
  kind: 'add' | 'remove' | null;
  legs: readonly Readonly<{ mint: string; nativeAmount: string | null }>[];
}>;
type LiquidityInput =
  | Readonly<{ status: 'indexed'; pagination: PageState; rows: readonly LiquidityEvent[] }>
  | Readonly<{ status: 'unsupported' | 'unavailable' }>;

export function summarizeLiquidity(pool: string, outputMint: string, window: TimeWindow, input: LiquidityInput) {
  if (![pool, outputMint].every(isSolanaAddress) || !validWindow(window, 86_400_000)) {
    return { status: 'invalid', netNative: null } as const;
  }
  if (input.status !== 'indexed') return { status: input.status, netNative: null } as const;
  if (!validPages(input.pagination, input.rows.length, 20)) return { status: 'invalid', netNative: null } as const;
  const selection = selectEvents(input.rows, window, row => row.poolAddress === pool);
  const coverage = eventCoverage(selection, window, input.pagination, input.rows.length);
  let added = zero;
  let removed = zero;
  let validRows = 0;
  for (const row of selection.selected) {
    const legs = row.legs.filter(leg => leg.mint === outputMint);
    const amount = legs.length === 1 ? positiveDecimal(legs[0].nativeAmount) : null;
    if (!amount || row.kind === null) continue;
    validRows++;
    if (row.kind === 'add') added = add(added, amount);
    else if (row.kind === 'remove') removed = add(removed, amount);
  }
  const status = validRows
    ? coverage.complete && validRows === selection.selected.length ? 'ok' : 'partial'
    : input.rows.length === 0 && coverage.complete ? 'empty' : 'unavailable';
  return {
    status, outputMint, coverage, validRows,
    addedNative: validRows ? formatDecimal(added) : null,
    removedNative: validRows ? formatDecimal(removed) : null,
    netNative: validRows ? formatDecimal(subtract(added, removed)) : null,
  } as const;
}
