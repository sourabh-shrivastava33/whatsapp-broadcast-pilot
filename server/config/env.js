import crypto from 'crypto';

export const IS_PRODUCTION = process.env.NODE_ENV === 'production';
export const IS_TEST = process.env.NODE_ENV === 'test';

let devSecret;

/**
 * JWT signing secret. Required (>= 32 chars) in production; the server refuses to start without it.
 * In development a random per-process secret is used, so sessions reset on restart.
 */
export function getJwtSecret() {
  const s = process.env.JWT_SECRET;
  if (s && s.length >= 32) return s;
  if (IS_PRODUCTION) {
    throw new Error('JWT_SECRET must be set to at least 32 random characters in production');
  }
  if (!devSecret) {
    devSecret = crypto.randomBytes(48).toString('hex');
    if (!IS_TEST) console.warn('⚠️  JWT_SECRET not set: using a random development secret (sessions reset on restart).');
  }
  return devSecret;
}

/** Public URL of the web app, used in emails and share links. */
export const APP_URL = () => (process.env.APP_URL || process.env.ALLOWED_ORIGIN || 'http://localhost:3000').replace(/\/$/, '');
/** Public URL of this API, used for webhook callback URLs. */
export const API_URL = () => (process.env.BACKEND_URL || `http://localhost:${process.env.PORT || 10000}`).replace(/\/$/, '');

/** Fail fast on configuration that would make production insecure. */
export function assertProductionConfig() {
  if (!IS_PRODUCTION) return;
  getJwtSecret();
  const missing = ['DATABASE_URL', 'META_APP_SECRET', 'ALLOWED_ORIGIN', 'ENCRYPTION_KEY'].filter((k) => !process.env[k]);
  if (missing.length) throw new Error(`Missing required production env vars: ${missing.join(', ')}`);
}
