import 'server-only';

import { createHmac, timingSafeEqual } from 'node:crypto';

export const agreementCookie = 'exitdepth-agreement';

export function agreementConfig() {
  const version = process.env.EXITDEPTH_AGREEMENT_VERSION?.trim();
  if (!version) return null;
  const operator = process.env.EXITDEPTH_OPERATOR?.trim();
  const email = process.env.EXITDEPTH_PRIVACY_EMAIL?.trim();
  const salt = process.env.RATE_LIMIT_SALT;
  if (!/^[A-Za-z0-9._-]{1,40}$/.test(version) || !operator || !email
    || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !salt) return { status: 'incomplete' as const };
  const token = createHmac('sha256', salt).update('exitdepth-agreement:' + version).digest('hex');
  return { status: 'ready' as const, version, operator, email, token };
}

export function agreementAccepted(config: ReturnType<typeof agreementConfig>, cookie: string | undefined) {
  if (!config) return true;
  if (config.status !== 'ready' || !cookie || !/^[a-f0-9]{64}$/.test(cookie)) return false;
  return timingSafeEqual(Buffer.from(config.token, 'hex'), Buffer.from(cookie, 'hex'));
}
