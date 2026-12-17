import { ZodError } from 'zod';
import { logger } from '../logger.js';

/** Error with an HTTP status and a safe, user-facing message. */
export class HttpError extends Error {
  constructor(status, message, code, details) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export const badRequest = (msg, details) => new HttpError(400, msg, 'BAD_REQUEST', details);
export const notFound = (what = 'Resource') => new HttpError(404, `${what} not found`, 'NOT_FOUND');
export const forbidden = (msg = 'You do not have access to this resource') => new HttpError(403, msg, 'FORBIDDEN');
export const conflict = (msg, details) => new HttpError(409, msg, 'CONFLICT', details);

/** Wrap an async route handler so thrown errors reach the error middleware. */
export const ah = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

/** Parse with a zod schema, throwing a 400 with field errors. */
export function parse(schema, data) {
  const r = schema.safeParse(data);
  if (!r.success) {
    throw new HttpError(400, 'Please check the highlighted fields', 'VALIDATION_ERROR',
      r.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })));
  }
  return r.data;
}

/** Final error handler. Never leaks internals; logs with correlation id. */
export function errorHandler(err, req, res, _next) {
  if (err instanceof ZodError) err = new HttpError(400, 'Invalid input', 'VALIDATION_ERROR');
  if (err?.type === 'entity.too.large') err = new HttpError(413, 'Request too large', 'TOO_LARGE');
  if (err?.type === 'entity.parse.failed') err = new HttpError(400, 'Malformed JSON', 'BAD_JSON');
  if (err?.code === 'P2025') err = new HttpError(404, 'Resource not found', 'NOT_FOUND');
  if (err?.code === 'P2002') err = new HttpError(409, 'A record with these details already exists', 'CONFLICT');
  const status = err instanceof HttpError ? err.status : (Number.isInteger(err?.status) && err.status < 500 ? err.status : 500);
  const safe = err instanceof HttpError;
  if (status >= 500 && !safe) {
    logger.error('Unhandled error', { correlationId: req.correlationId, path: req.path, method: req.method, persist: false }, err);
  }
  res.status(status).json({
    error: status >= 500 && !safe ? 'Something went wrong. Please try again.' : err.message,
    code: (safe || status < 500) ? err.code : 'INTERNAL',
    details: err.details,
    correlationId: req.correlationId,
  });
}

/** Clamp pagination params. */
export function paging(query, { defaultLimit = 25, maxLimit = 100 } = {}) {
  const limit = Math.min(Math.max(parseInt(query.limit, 10) || defaultLimit, 1), maxLimit);
  const page = Math.max(parseInt(query.page, 10) || 1, 1);
  return { take: limit, skip: (page - 1) * limit, page, limit };
}
