import { searchInput } from '../../../lib/contracts/analysis';
import { search } from '../../../lib/server/analysis';
import { handleRequest } from '../../../lib/server/http';

export const runtime = 'nodejs';
export const maxDuration = 30;

export function GET(request: Request) {
  return handleRequest(request, 'search', () => {
    const params = new URL(request.url).searchParams;
    if (params.size !== 1) return null;
    const input = searchInput.safeParse({ query: params.get('query')?.trim() });
    return input.success ? input.data.query : null;
  }, async (coordinator, query) => ({ body: await search(coordinator, query) }));
}
