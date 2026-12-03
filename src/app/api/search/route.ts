import { randomUUID } from 'node:crypto';
import { searchSolana } from '../../../lib/server/m0-search';

export const runtime = 'nodejs';
export const maxDuration = 30;

export async function GET(request: Request) {
  const url = new URL(request.url);
  const origin = request.headers.get('origin');
  const requestId = randomUUID();
  const headers = { 'Cache-Control': 'private, no-store' };
  const query = url.searchParams.get('query')?.trim();
  if ((origin && origin !== url.origin) || url.searchParams.size !== 1 || !query
    || query.length < 2 || query.length > 100 || /[\u0000-\u001f\u007f]/.test(query)) {
    return Response.json({ status: 'invalid', requestId }, { status: 400, headers });
  }

  try {
    const result = await searchSolana(query);
    if (result.status === 'ok') {
      return Response.json({
        status: 'ok', data: result.results, requestId, source: 'CoinGecko',
        observedAt: null, retrievedAt: new Date().toISOString(), expiresAt: null,
      }, { headers });
    }
    if (result.status === 'throttled') {
      return Response.json({ status: 'throttled', requestId }, {
        status: 429, headers: { ...headers, 'Retry-After': String(result.retryAfter) },
      });
    }
  } catch {
    console.warn('m0 search unavailable', { requestId });
  }
  return Response.json({ status: 'unavailable', requestId }, { status: 503, headers });
}
