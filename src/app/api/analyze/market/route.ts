import { marketInput } from '../../../../lib/contracts/analysis';
import { market } from '../../../../lib/server/analysis';
import { handleRequest, readInput } from '../../../../lib/server/http';

export const runtime = 'nodejs';
export const maxDuration = 30;

export function POST(request: Request) {
  return handleRequest(request, 'market', signal => readInput(request, marketInput, signal),
    async (coordinator, input) => ({ body: await market(coordinator, input.mint, input.poolAddress) }));
}
