import { tenantContext } from '../context.js';
import { basePrisma } from '../db.js';

/**
 * Resolve the active workspace for an authenticated request and verify membership.
 * - Uses X-Workspace-Id when present, otherwise the user's oldest membership.
 * - A client-supplied workspace id is never trusted without a membership row.
 * - No membership => 403 (never run unscoped).
 */
export const tenancyMiddleware = async (req, res, next) => {
  if (!req.user) return res.status(401).json({ error: 'Please sign in', code: 'UNAUTHENTICATED' });
  try {
    const requested = req.headers['x-workspace-id'];
    const membership = requested
      ? await basePrisma.membership.findUnique({
          where: { userId_workspaceId: { userId: req.user.id, workspaceId: String(requested) } },
        })
      : await basePrisma.membership.findFirst({ where: { userId: req.user.id }, orderBy: { createdAt: 'asc' } });

    if (!membership) {
      return res.status(403).json({ error: 'You do not have access to this workspace', code: 'NO_WORKSPACE_ACCESS' });
    }
    req.membership = membership;
    req.workspaceId = membership.workspaceId;
    tenantContext.run({ tenantId: membership.workspaceId, userId: req.user.id, role: membership.role }, () => next());
  } catch (err) {
    next(err);
  }
};
