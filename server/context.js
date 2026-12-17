import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * Request/job tenancy context.
 *
 * - `runAsTenant(workspaceId, fn)` scopes every Prisma query on tenant models to that workspace.
 * - `runAsSystem(fn)` explicitly opts out of scoping (webhook routing, cross-tenant jobs).
 * Anything else that touches a tenant model throws (see db.js) — tenancy fails closed.
 */
export const tenantContext = new AsyncLocalStorage();

export const getTenantId = () => tenantContext.getStore()?.tenantId;
export const isSystemContext = () => tenantContext.getStore()?.system === true;

// Prisma queries are lazy thenables that execute when awaited, so the callback's result is awaited
// *inside* the context; otherwise `runAsTenant(id, () => prisma.x.findMany())` would run unscoped.
export const runAsTenant = (workspaceId, fn) => {
  if (!workspaceId) throw new Error('runAsTenant requires a workspaceId');
  return tenantContext.run({ tenantId: workspaceId }, async () => await fn());
};

export const runAsSystem = (fn) => tenantContext.run({ system: true }, async () => await fn());
