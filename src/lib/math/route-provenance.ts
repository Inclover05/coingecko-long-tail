import type { ModelState } from '../contracts/model';
import type { QuoteFacts } from '../contracts/quote';

export function routeProvenance(facts: QuoteFacts, model: ModelState | null) {
  return facts.route.map(leg => {
    if (!leg.ammKey) return { ...leg, match: 'unknown' as const };
    if (!model || leg.ammKey !== model.poolAddress) return { ...leg, match: 'unmatched' as const };
    const forward = leg.inputMint === model.inputMint && leg.outputMint === model.outputMint;
    const reverse = leg.inputMint === model.outputMint && leg.outputMint === model.inputMint;
    return { ...leg, match: forward || reverse ? 'verified' as const : 'conflict' as const };
  });
}
