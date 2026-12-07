import 'server-only';

import { createHmac, timingSafeEqual } from 'node:crypto';

export const agreementCookie = 'exitdepth-agreement';
const publicAgreementVersion = '1';

export function agreementConfig() {
  const version = process.env.EXITDEPTH_AGREEMENT_VERSION?.trim()
    || (process.env.VERCEL === '1' && process.env.VERCEL_ENV === 'production' ? publicAgreementVersion : '');
  if (!version) return null;
  const salt = process.env.RATE_LIMIT_SALT;
  if (!/^[A-Za-z0-9._-]{1,40}$/.test(version) || !salt) return { status: 'incomplete' as const };
  const token = createHmac('sha256', salt).update('exitdepth-agreement:' + version).digest('hex');
  return { status: 'ready' as const, version, token };
}

export function agreementAccepted(config: ReturnType<typeof agreementConfig>, cookie: string | undefined) {
  if (!config) return true;
  if (config.status !== 'ready' || !cookie || !/^[a-f0-9]{64}$/.test(cookie)) return false;
  return timingSafeEqual(Buffer.from(config.token, 'hex'), Buffer.from(cookie, 'hex'));
}
