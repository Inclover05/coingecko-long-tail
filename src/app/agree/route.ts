import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { agreementConfig, agreementCookie } from '../../lib/server/agreement';
import { BodyError, originAllowed, readInput } from '../../lib/server/http';

export const runtime = 'nodejs';
export const maxDuration = 5;
const acceptance = z.strictObject({ accepted: z.literal(true), version: z.string().max(40) });

export async function POST(request: NextRequest) {
  const config = agreementConfig();
  if (!config || config.status !== 'ready') return new Response(null, { status: 503 });
  if (!request.headers.has('origin') || !originAllowed(request)) return new Response(null, { status: 400 });
  try {
    const signal = AbortSignal.any([request.signal, AbortSignal.timeout(3000)]);
    const input = await readInput(request, acceptance, signal);
    if (input.version !== config.version) return new Response(null, { status: 400 });
  } catch (error) {
    return new Response(null, { status: error instanceof BodyError ? error.status : 408 });
  }
  const response = new NextResponse(null, { status: 204, headers: { 'Cache-Control': 'private, no-store' } });
  response.cookies.set(agreementCookie, config.token, { httpOnly: true, sameSite: 'lax',
    secure: process.env.VERCEL === '1' || request.nextUrl.protocol === 'https:', path: '/' });
  return response;
}
