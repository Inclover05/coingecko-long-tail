import { evidenceInput } from '../../../../lib/contracts/analysis';
import { evidence } from '../../../../lib/server/evidence';
import { handleRequest, readInput } from '../../../../lib/server/http';

export const runtime = 'nodejs';
export const maxDuration = 30;

export function POST(request: Request) {
  return handleRequest(request, 'evidence', signal => readInput(request, evidenceInput, signal),
    async (coordinator, input) => ({ body: await evidence(coordinator, input.mint, input.poolAddress, input.analysisId) }));
}
