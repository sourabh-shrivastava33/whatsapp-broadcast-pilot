import jwt from 'jsonwebtoken';
import { basePrisma } from '../../db.js';
import { getJwtSecret } from '../../config/env.js';

function readToken(req) {
  const header = req.headers.authorization;
  if (header?.startsWith('Bearer ')) return { token: header.slice(7), viaCookie: false };
  if (req.cookies?.token) return { token: req.cookies.token, viaCookie: true };
  return {};
}

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * Authenticate the request. Verifies signature, algorithm, issuer/audience, expiry and that the
 * session has not been revoked (User.tokenVersion).
 * Cookie-authenticated state-changing requests must carry a custom header (X-Workspace-Id or
 * X-Requested-With), which cross-site forms cannot set without a CORS preflight — CSRF protection.
 */
export const protect = async (req, res, next) => {
  const { token, viaCookie } = readToken(req);
  if (!token) return res.status(401).json({ error: 'Please sign in', code: 'UNAUTHENTICATED' });
  let decoded;
  try {
    decoded = jwt.verify(token, getJwtSecret(), {
      algorithms: ['HS256'],
      issuer: 'broker-crm',
      audience: 'broker-crm-app',
    });
  } catch {
    return res.status(401).json({ error: 'Your session has expired. Please sign in again.', code: 'UNAUTHENTICATED' });
  }
  if (viaCookie && !SAFE_METHODS.has(req.method) && !req.headers['x-workspace-id'] && !req.headers['x-requested-with']) {
    return res.status(403).json({ error: 'Missing request header', code: 'CSRF' });
  }
  try {
    const user = await basePrisma.user.findUnique({ where: { id: decoded.id }, select: { id: true, tokenVersion: true } });
    if (!user || user.tokenVersion !== (decoded.v ?? 0)) {
      return res.status(401).json({ error: 'Your session has ended. Please sign in again.', code: 'UNAUTHENTICATED' });
    }
    req.user = { id: user.id };
    next();
  } catch (err) {
    next(err);
  }
};
