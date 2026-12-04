import { quoteInput } from '../../../../lib/contracts/analysis';
import { quoteResult } from '../../../../lib/contracts/quote';
import { analysisFailure, quote } from '../../../../lib/server/analysis';
import { handleRequest, readInput } from '../../../../lib/server/http';

export const runtime = 'nodejs';
export const maxDuration = 30;

export function POST(request: Request) {
  return handleRequest(request, 'quote', signal => readInput(request, quoteInput, signal), async (coordinator, input, client) => {
    const result = await quote(coordinator, input.mint, input.amountAtomic, client).catch(error => analysisFailure('jupiter', error));
    const status = result.status === 'invalid' ? 400 : result.status === 'throttled' ? 429 : result.status === 'unavailable' ? 503 : 200;
    const retryAfter = 'retryAfterSeconds' in result ? result.retryAfterSeconds : undefined;
    return { body: quoteResult.parse({ analysisId: input.analysisId, result }), status, retryAfter };
  });
}
