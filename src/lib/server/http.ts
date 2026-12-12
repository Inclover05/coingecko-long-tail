import 'server-only';

import { createHmac, randomUUID } from 'node:crypto';
import { isIP } from 'node:net';
import type { z } from 'zod';
import { ANALYSIS_CLOCK_HEADER } from '../contracts/analysis-time';
import { agreementAccepted, agreementConfig } from './agreement';
import { Coordinator, ServiceError } from './coordination';

const noStore = { 'Cache-Control': 'private, no-store' };
const cap = 8 * 1024;

export function originAllowed(request: Request) {
  const supplied = request.headers.get('origin');
  if (supplied === null) return true;
  const url = new URL(request.url);
  if (process.env.VERCEL === '1') {
    const allowedHosts = [process.env.VERCEL_URL, process.env.VERCEL_BRANCH_URL];
    // Vercel supplies the production hostname to Preview deployments as well.
    if (process.env.VERCEL_ENV === 'production') allowedHosts.push(process.env.VERCEL_PROJECT_PRODUCTION_URL);
    return allowedHosts.some(host => host && supplied === 'https://' + host);
  }
  const loopback = ['localhost', '127.0.0.1', '[::1]'];
  return supplied === url.origin || (loopback.includes(url.hostname)
    && loopback.some(host => supplied === url.protocol + '//' + host + (url.port ? ':' + url.port : '')));
}

export function clientBucket(headers: Headers) {
  const salt = process.env.RATE_LIMIT_SALT;
  if (process.env.VERCEL !== '1' || !salt) return 'anonymous';
  const ip = headers.get('x-vercel-forwarded-for')?.trim();
  if (!ip || !isIP(ip)) return 'anonymous';
  return createHmac('sha256', salt).update(ip).digest('hex');
}

export class BodyError extends Error {
  constructor(readonly status: 400 | 413 | 415) { super('Invalid request'); }
}

export async function readInput<T extends z.ZodType>(request: Request, schema: T, signal: AbortSignal): Promise<z.infer<T>> {
  if (!/^application\/json(?:\s*;\s*charset\s*=\s*"?utf-8"?)?$/i.test(request.headers.get('content-type')?.trim() ?? '')) {
    throw new BodyError(415);
  }
  if (Number(request.headers.get('content-length')) > cap) throw new BodyError(413);
  if (!request.body) throw new BodyError(400);
  const reader = request.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  const abort = () => { void reader.cancel().catch(() => undefined); };
  signal.addEventListener('abort', abort, { once: true });
  let input = '';
  let size = 0;
  try {
    for (;;) {
      signal.throwIfAborted();
      const chunk = await reader.read();
      if (chunk.done) break;
      size += chunk.value.byteLength;
      if (size > cap) { abort(); throw new BodyError(413); }
      input += decoder.decode(chunk.value, { stream: true });
    }
    signal.throwIfAborted();
    return schema.parse(JSON.parse(input + decoder.decode()));
  } catch (error) {
    if (error instanceof BodyError || signal.aborted) throw error;
    throw new BodyError(400);
  } finally {
    signal.removeEventListener('abort', abort);
    reader.releaseLock();
  }
}

type Route = 'search' | 'market' | 'quote' | 'evidence';
type HttpResult = { body: unknown; status?: number; retryAfter?: number };
const routeDenials = new Map<string, number>();
const denialLimit = 256;

function rememberDenial(bucket: string, until: number) {
  routeDenials.delete(bucket);
  if (routeDenials.size >= denialLimit) {
    const oldest = routeDenials.keys().next().value;
    if (oldest !== undefined) routeDenials.delete(oldest);
  }
  routeDenials.set(bucket, until);
}

export async function handleRequest<T>(request: Request, route: Route, parse: (signal: AbortSignal) => T | Promise<T>,
  run: (coordinator: Coordinator, input: NonNullable<T>, client: string) => Promise<HttpResult>) {
  const requestId = randomUUID();
  const begin = Date.now();
  const started = performance.now();
  const duration = route === 'search' ? 10_000 : route === 'evidence' ? 19_000 : 12_000;
  const deadline = begin + duration;
  const signal = AbortSignal.any([AbortSignal.timeout(duration), request.signal]);
  let coordinator: Coordinator | undefined;
  const json = (body: unknown, status = 200, retryAfter?: number) => Response.json(
    { ...(typeof body === 'object' && body !== null ? body : {}), requestId }, {
      status, headers: { ...noStore, [ANALYSIS_CLOCK_HEADER]: Date.now() + ':' + Math.floor(performance.now() - started),
        ...(retryAfter ? { 'Retry-After': String(retryAfter) } : {}) },
    },
  );
  const throttled = (retryAfter: number) => json({ status: 'throttled', reasonCode: 'THROTTLED' }, 429, Math.max(1, retryAfter));
  try {
    if (!originAllowed(request)) throw new BodyError(400);
    const input = await parse(signal);
    if (input === null || input === undefined) throw new BodyError(400);
    const config = agreementConfig();
    if (config && !agreementAccepted(config, request.headers.get('cookie')?.match(/(?:^|;\s*)exitdepth-agreement=([^;]+)/)?.[1])) {
      return json({ status: 'unavailable', reasonCode: 'AGREEMENT_REQUIRED' }, 403);
    }
    const client = clientBucket(request.headers);
    const bucket = route + ':' + client;
    const until = routeDenials.get(bucket);
    if (until !== undefined) {
      const delay = Math.ceil((until - Date.now()) / 1000);
      if (delay > 0) return throttled(delay);
      routeDenials.delete(bucket);
    }
    coordinator = new Coordinator(signal, deadline);
    const caps = { search: [15, 90], market: [8, 60], quote: [24, 120], evidence: [5, 35] } as const;
    try {
      await coordinator.limit([['request:' + bucket, 60_000, caps[route][0]],
        ['request:' + route + ':all', 60_000, caps[route][1]]]);
    } catch (error) {
      if (error instanceof ServiceError && error.code === 'THROTTLED') {
        const delay = Math.min(60, Math.max(1, error.retryAfter));
        rememberDenial(bucket, Date.now() + delay * 1000);
      }
      throw error;
    }
    const result = await run(coordinator, input, client);
    return json(result.body, result.status, result.retryAfter);
  } catch (error) {
    if (error instanceof BodyError) return json({ status: 'invalid' }, error.status);
    if (error instanceof ServiceError) {
      if (error.code === 'THROTTLED') return throttled(error.retryAfter);
      if (error.code === 'INVALID') return json({ status: 'invalid', reasonCode: error.code }, 400);
      if (error.code === 'UNSUPPORTED') return json({ status: 'unsupported', reasonCode: error.code }, 200);
      if (error.code === 'ENTITLEMENT_REQUIRED') return json({ status: 'unsupported', reasonCode: error.code }, 200);
    }
    return json({ status: 'unavailable', reasonCode: signal.aborted || (error instanceof ServiceError && error.code === 'TIMEOUT')
      ? 'TIMEOUT' : 'UNAVAILABLE' }, 503);
  } finally {
    if (coordinator && process.env.VERCEL === '1') console.info('exitdepth request', {
      requestId, route, elapsedMs: Date.now() - begin, redisRequests: coordinator.redisRequests,
      redisCommandsUpperBound: coordinator.redisCommandsUpperBound, starts: coordinator.starts,
    });
  }
}
