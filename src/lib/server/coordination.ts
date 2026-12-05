import 'server-only';

import { randomUUID } from 'node:crypto';
import { Redis } from '@upstash/redis';

export class ServiceError extends Error {
  constructor(readonly code: 'THROTTLED' | 'UNAVAILABLE' | 'TIMEOUT' | 'INVALID' | 'UNSUPPORTED' | 'ENTITLEMENT_REQUIRED',
    readonly retryAfter = 0) { super(code); }
}

const time = `
  local t = redis.call('TIME')
  local now = tonumber(t[1])*1000 + math.floor(tonumber(t[2])/1000)
`;
const reserve = time + `
  local slot = math.max(now+tonumber(ARGV[2]), tonumber(redis.call('GET',KEYS[1]) or '0'),
    tonumber(redis.call('GET',KEYS[2]) or '0'), tonumber(redis.call('GET',KEYS[3]) or '0')+1250)
  if slot-now > tonumber(ARGV[1]) then return {-1,slot-now} end
  redis.call('SET',KEYS[1],slot+1250,'PX',math.max(slot-now+10000,10000))
  return {slot,slot-now}
`;
const dispatch = time + `
  local slot = tonumber(ARGV[1])
  if now < slot or now-slot > 200 then return -1250 end
  local blocked = tonumber(redis.call('GET',KEYS[1]) or '0')
  local last = tonumber(redis.call('GET',KEYS[2]) or '0')
  if blocked > now then return blocked-now end
  if last+1250 > now then return last+1250-now end
  if KEYS[3] and redis.call('GET',KEYS[3]) ~= ARGV[2] then return 1250 end
  if KEYS[4] then
    local cached = redis.call('GET',KEYS[4])
    if cached and cached ~= ARGV[3] then return 1250 end
  end
  redis.call('SET',KEYS[2],now,'PX',10000)
  return 0
`;
const budget = time + `
  local guards = tonumber(ARGV[2])
  local count = #KEYS-guards
  if guards > 0 then
    local delay = redis.call('PTTL',KEYS[count+1])
    if delay > 0 then return delay end
  end
  if guards == 2 and redis.call('GET',KEYS[count+2]) ~= ARGV[3] then return 1250 end
  for i=1,count do
    local key = KEYS[i]
    local window = tonumber(ARGV[i*2+2])
    redis.call('ZREMRANGEBYSCORE',key,'-inf',now-window)
    if redis.call('ZCARD',key) >= tonumber(ARGV[i*2+3]) then
      local oldest = redis.call('ZRANGE',key,0,0,'WITHSCORES')
      return math.max(1,tonumber(oldest[2])+window-now)
    end
  end
  for i=1,count do
    local key = KEYS[i]
    redis.call('ZADD',key,now,ARGV[1])
    redis.call('PEXPIRE',key,tonumber(ARGV[i*2+2]))
  end
  return 0
`;
const backoff = time + `
  local untilMs = now+tonumber(ARGV[1])
  if untilMs > tonumber(redis.call('GET',KEYS[1]) or '0') then
    redis.call('SET',KEYS[1],untilMs,'PX',ARGV[1])
  end
  return untilMs-now
`;
const release = `if redis.call('GET',KEYS[1])==ARGV[1] then return redis.call('DEL',KEYS[1]) end return 0`;
const publish = `
  if redis.call('GET',KEYS[1])~=ARGV[1] then return 0 end
  redis.call('SET',KEYS[2],ARGV[2],'PX',ARGV[3])
  redis.call('DEL',KEYS[1])
  return 1
`;

export type Provider = 'gecko' | 'rpc' | 'jupiter';
type Limit = readonly [key: string, windowMs: number, maximum: number];
type Lease = { key: string; token: string; cacheKey?: string; cachedRaw?: string };
type Loaded<T> = { value: T; ttl: number };
const root = 'exitdepth:v2:solana:';

export function wait(ms: number, signal: AbortSignal) {
  signal.throwIfAborted();
  return new Promise<void>((resolve, reject) => {
    const abort = () => { clearTimeout(timer); reject(signal.reason); };
    const timer = setTimeout(() => { signal.removeEventListener('abort', abort); resolve(); }, ms);
    signal.addEventListener('abort', abort, { once: true });
  });
}

export class Coordinator {
  redisRequests = 0;
  redisCommandsUpperBound = 0;
  starts: { provider: Provider; atMs: number }[] = [];
  private readonly redis: Redis;

  constructor(readonly signal: AbortSignal, readonly deadline: number, private readonly namespace = root) {
    const url = process.env.UPSTASH_REDIS_REST_URL;
    const token = process.env.UPSTASH_REDIS_REST_TOKEN;
    if (!url || !/^https:\/\/[a-z0-9-]+\.upstash\.io\/?$/.test(url) || !token) throw new ServiceError('UNAVAILABLE');
    this.redis = new Redis({ url, token, retry: false, automaticDeserialization: false,
      signal: () => AbortSignal.any([signal, AbortSignal.timeout(1500)]) });
  }

  private count(commands: number) {
    this.signal.throwIfAborted();
    this.redisRequests++;
    this.redisCommandsUpperBound += commands;
  }

  private async eval<T>(script: string, keys: string[], args: (number | string)[], commands: number): Promise<T> {
    this.count(commands);
    return this.redis.eval(script, keys, args);
  }

  async limit(limits: Limit[], guard?: { blocked: string; lease?: Lease }) {
    const guardKeys = guard ? [guard.blocked, ...(guard.lease ? [guard.lease.key] : [])] : [];
    const delay = await this.eval<number>(budget, [...limits.map(([key]) => this.namespace + key), ...guardKeys],
      [randomUUID(), guardKeys.length, guard?.lease?.token ?? '', ...limits.flatMap(([, window, cap]) => [window, cap])],
      2 + limits.length * 4 + guardKeys.length);
    if (!Number.isFinite(delay) || delay < 0) throw new ServiceError('UNAVAILABLE');
    if (delay) throw new ServiceError('THROTTLED', Math.ceil(delay / 1000));
  }

  private providerKey(provider: Provider, name: string) { return this.namespace + 'provider:' + provider + ':' + name; }

  async block(provider: Provider, seconds: number) {
    await this.eval(backoff, [this.providerKey(provider, 'block')], [seconds * 1000], 4);
  }

  async permit(provider: Provider, options: { method?: string; client?: string; lease?: Lease; fresh?: () => boolean } = {}) {
    const blocked = this.providerKey(provider, 'block');
    if (provider !== 'jupiter') {
      const limits: Limit[] = provider === 'rpc'
        ? [['rpc:all', 10_000, 20], ['rpc:' + options.method, 10_000, 10]]
        : [['gecko:minute', 60_000, 120], ['gecko:day', 86_400_000, 10_000]];
      await this.limit(limits, { blocked, lease: options.lease });
      return;
    }
    if (options.client) await this.limit([['jupiter:client:' + options.client, 60_000, 12]]);
    let lead = 450;
    for (let missed = 0; missed < 2; missed++) {
      const remaining = Math.min(5000, Math.floor(this.deadline - Date.now() - 5100));
      if (remaining < lead) throw new ServiceError('TIMEOUT');
      const start = performance.now();
      const [slot, delay] = await this.eval<[number, number]>(reserve,
        [this.providerKey(provider, 'next'), blocked, this.providerKey(provider, 'last')], [remaining, lead], 6);
      const roundTrip = Math.ceil(performance.now() - start);
      if (!Number.isSafeInteger(slot) || !Number.isSafeInteger(delay) || delay < 0) throw new ServiceError('UNAVAILABLE');
      if (slot < 0) throw new ServiceError('THROTTLED', Math.max(1, Math.ceil(delay / 1000)));
      if (delay) await wait(Math.max(0, delay - Math.min(roundTrip, 150) + 30), this.signal);
      if (options.fresh && !options.fresh()) throw new ServiceError('UNAVAILABLE');
      const guard = await this.eval<number>(dispatch,
        [blocked, this.providerKey(provider, 'last'), ...(options.lease ? [options.lease.key] : []),
          ...(options.lease?.cacheKey ? [options.lease.cacheKey] : [])],
        [slot, options.lease?.token ?? '', options.lease?.cachedRaw ?? ''], 7);
      if (!Number.isFinite(guard) || (guard < 0 && guard !== -1250)) throw new ServiceError('UNAVAILABLE');
      if (guard === 0) {
        this.signal.throwIfAborted();
        if (options.fresh && !options.fresh()) throw new ServiceError('UNAVAILABLE');
        return;
      }
      if (guard > 0) throw new ServiceError('THROTTLED', Math.max(1, Math.ceil(guard / 1000)));
      lead = Math.max(lead, Math.min(1400, roundTrip + 200));
    }
    throw new ServiceError('THROTTLED', 2);
  }

  async cached<T>(name: string, valid: (value: T) => boolean, load: (lease: Lease) => Promise<Loaded<T>>): Promise<T> {
    const key = this.namespace + 'cache:' + name;
    const lease: Lease = { key: key + ':lock', token: randomUUID(), cacheKey: key };
    const read = async () => {
      this.count(1);
      const raw = await this.redis.get<string>(key);
      lease.cachedRaw = typeof raw === 'string' ? raw : undefined;
      const value = typeof raw === 'string' ? JSON.parse(raw) as T : null;
      return value !== null && valid(value) ? value : null;
    };
    const hit = await read();
    if (hit !== null) return hit;
    this.count(1);
    const leaseMs = Math.max(1000, Math.min(21_000, this.deadline - Date.now() + 2000));
    if (await this.redis.set(lease.key, lease.token, { nx: true, px: leaseMs }) !== 'OK') {
      if (this.deadline - Date.now() > 900) await wait(700, this.signal);
      const completed = await read();
      if (completed !== null) return completed;
      throw new ServiceError('THROTTLED', 1);
    }
    let committed = false;
    try {
      const filled = await read();
      if (filled !== null) return filled;
      const { value, ttl } = await load(lease);
      if (ttl > 0) {
        const result = await this.eval<number>(publish, [lease.key, key], [lease.token, JSON.stringify(value), Math.ceil(ttl)], 4);
        if (result !== 1) throw new ServiceError('THROTTLED', 1);
        committed = true;
      }
      return value;
    } finally {
      if (!committed && !this.signal.aborted) {
        await this.eval(release, [lease.key], [lease.token], 3);
      }
    }
  }
}

export type PermitOptions = Parameters<Coordinator['permit']>[1];
