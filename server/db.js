import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";
import dotenv from "dotenv";
import { getTenantId, isSystemContext } from "./context.js";

if (process.env.NODE_ENV !== "production") {
  dotenv.config({ path: '../.env' });
}

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
const adapter = new PrismaPg(pool);

/** Unscoped client. Only for auth, webhook routing and explicitly cross-tenant work. */
export const basePrisma = new PrismaClient({ adapter });

/** Models without a workspaceId column (or with an optional one handled explicitly). */
export const GLOBAL_MODELS = new Set([
  'Workspace', 'User', 'Membership', 'AuditLog', 'SystemConfig', 'AuthToken',
  'BillingEvent', 'Invitation',
]);

const SCOPED_READ_WRITE = new Set([
  'findFirst', 'findFirstOrThrow', 'findMany', 'findUnique', 'findUniqueOrThrow',
  'count', 'aggregate', 'groupBy', 'update', 'updateMany', 'upsert', 'delete', 'deleteMany',
]);

export class TenantContextError extends Error {
  constructor(model, operation) {
    super(`Tenant context missing for ${model}.${operation}. Wrap the call in runAsTenant() or runAsSystem().`);
    this.name = 'TenantContextError';
  }
}

/**
 * Tenant-scoped client. Adds workspaceId to every where/create on tenant models.
 * Fails closed: a tenant model queried with no tenant and no explicit system context throws.
 */
export const prisma = basePrisma.$extends({
  query: {
    $allModels: {
      async $allOperations({ model, operation, args, query }) {
        if (GLOBAL_MODELS.has(model)) return query(args);

        const tenantId = getTenantId();
        if (!tenantId) {
          if (isSystemContext()) return query(args);
          throw new TenantContextError(model, operation);
        }

        args = args || {};
        if (SCOPED_READ_WRITE.has(operation)) {
          args.where = { ...args.where, workspaceId: tenantId };
        }
        if (operation === 'create') {
          args.data = { ...args.data, workspaceId: tenantId };
        } else if (operation === 'createMany' || operation === 'createManyAndReturn') {
          args.data = Array.isArray(args.data)
            ? args.data.map((item) => ({ ...item, workspaceId: tenantId }))
            : { ...args.data, workspaceId: tenantId };
        } else if (operation === 'upsert') {
          args.create = { ...args.create, workspaceId: tenantId };
        }
        return query(args);
      },
    },
  },
});
