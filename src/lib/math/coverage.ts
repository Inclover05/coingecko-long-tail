export type TimeWindow = Readonly<{ startMs: number; endMs: number }>;
export type PageState = Readonly<{ pages: number; end: 'exhausted' | 'truncated' | 'failed' }>;
export type TimedEvent = Readonly<{
  occurredAtMs: number;
  eventId: string | null;
  transaction: string | null;
  // Set only when the provider documents a stable per-transaction event identifier.
  instructionId?: string | null;
}>;

export function validWindow(window: TimeWindow, maxDurationMs: number) {
  const { startMs, endMs } = window;
  return [startMs, endMs].every(t => Number.isSafeInteger(t) && Math.abs(t) <= 8.64e15)
    && endMs > startMs && endMs - startMs <= maxDurationMs;
}

export function validPages(pagination: PageState, count: number, perPage: number) {
  return Number.isInteger(pagination.pages) && pagination.pages >= 0 && pagination.pages <= 3
    && count <= pagination.pages * perPage && (pagination.pages > 0 || pagination.end === 'failed');
}

export function selectEvents<T extends TimedEvent>(rows: readonly T[], window: TimeWindow, inScope: (row: T) => boolean) {
  const seen = new Set<string>();
  let duplicates = 0;
  let uncertainEventIds = 0;
  let excluded = 0;
  const selected: T[] = [];
  for (const row of rows) {
    if (!Number.isSafeInteger(row.occurredAtMs) || row.occurredAtMs < window.startMs
      || row.occurredAtMs > window.endMs || !inScope(row)) {
      excluded++;
      continue;
    }
    const key = row.eventId ? JSON.stringify(['event', row.eventId])
      : row.transaction && row.instructionId ? JSON.stringify(['instruction', row.transaction, row.instructionId]) : null;
    if (key === null) uncertainEventIds++;
    else if (seen.has(key)) {
      duplicates++;
      continue;
    } else seen.add(key);
    selected.push(row);
  }
  return { selected, duplicates, uncertainEventIds, excluded };
}

export function eventCoverage<T extends TimedEvent>(selection: ReturnType<typeof selectEvents<T>>, window: TimeWindow,
  pagination: PageState, received: number) {
  const { selected, duplicates, uncertainEventIds, excluded } = selection;
  const times = selected.map(row => row.occurredAtMs);
  return {
    requestedFrom: new Date(window.startMs).toISOString(), requestedTo: new Date(window.endMs).toISOString(),
    ...(times.length > 0 ? {
      observedFrom: new Date(Math.min(...times)).toISOString(), observedTo: new Date(Math.max(...times)).toISOString(),
    } : {}),
    pages: pagination.pages, rows: received,
    complete: pagination.end === 'exhausted' && uncertainEventIds === 0,
    termination: pagination.end,
    retained: selected.length, duplicates, uncertainEventIds, excluded,
  };
}
