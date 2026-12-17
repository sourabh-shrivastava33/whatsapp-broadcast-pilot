/**
 * Integration test harness: boots the real Express app against the crm_test database.
 * Run via `npm test` (sets env and applies migrations first).
 */
import { before, after } from 'node:test';

process.env.NODE_ENV = 'test';
process.env.META_APP_SECRET ||= 'test-meta-app-secret';
process.env.JWT_SECRET ||= 'test-jwt-secret-test-jwt-secret-0123456789';
process.env.RAZORPAY_WEBHOOK_SECRET ||= 'test-razorpay-webhook-secret';
process.env.DATABASE_URL ||= 'postgresql://crm:crm@localhost:5432/crm_test';
if (!/_test\b|localhost|127\.0\.0\.1/.test(process.env.DATABASE_URL)) throw new Error('Refusing to run tests against a non-test database');

const { app, httpServer } = await import('../index.js');
const { basePrisma } = await import('../db.js');
export { basePrisma, app };

let base;
const realFetch = globalThis.fetch;
/** Outgoing HTTP stubs: [{ match: RegExp, handler: (url, init) => Response }] */
export const stubs = [];
globalThis.fetch = async (url, init) => {
  const u = String(url);
  if (u.startsWith('http://127.0.0.1') || u.startsWith('http://localhost')) return realFetch(url, init);
  const s = stubs.find((x) => x.match.test(u));
  if (!s) throw new Error(`Unexpected outbound request in test: ${u}`);
  return s.handler(u, init);
};
export const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

before(async () => {
  await new Promise((r) => httpServer.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${httpServer.address().port}`;
  await resetDb();
});
after(async () => {
  await new Promise((r) => httpServer.close(r));
  const { connection } = await import('../queue.js');
  connection.disconnect();
  await basePrisma.$disconnect();
});

export async function resetDb() {
  const tables = await basePrisma.$queryRaw`SELECT tablename FROM pg_tables WHERE schemaname='public' AND tablename <> '_prisma_migrations'`;
  await basePrisma.$executeRawUnsafe(`TRUNCATE ${tables.map((t) => `"${t.tablename}"`).join(',')} CASCADE`);
}

export const url = (p) => `${base}${p}`;

export async function api(token, method, path, body, headers = {}) {
  const res = await realFetch(url(path), {
    method,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers },
    body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
  });
  const text = await res.text();
  let data; try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data, headers: res.headers };
}

let n = 0;
/** Register a fresh user (+ their own workspace). */
export async function signup(name = 'User') {
  n++;
  const email = `${name.toLowerCase().replace(/\W/g, '')}${n}${Date.now()}@test.dev`;
  const r = await api(null, 'POST', '/api/auth/register', { email, password: 'correct-horse-1', name });
  if (r.status !== 201) throw new Error(`signup failed: ${JSON.stringify(r.data)}`);
  return { token: r.data.token, userId: r.data.user.id, workspaceId: r.data.workspaceId, email };
}

/** Add an existing user to a workspace with a role (direct DB, test setup only). */
export async function addMember(workspaceId, userId, role) {
  await basePrisma.membership.create({ data: { workspaceId, userId, role } });
  // Lift seat limit for team tests.
  await basePrisma.subscription.update({ where: { workspaceId }, data: { planId: 'team', seats: 5 } });
}

export const as = (u, wsId) => ({
  get: (p, h) => api(u.token, 'GET', p, undefined, { 'x-workspace-id': wsId || u.workspaceId, ...h }),
  post: (p, b, h) => api(u.token, 'POST', p, b ?? {}, { 'x-workspace-id': wsId || u.workspaceId, ...h }),
  patch: (p, b, h) => api(u.token, 'PATCH', p, b ?? {}, { 'x-workspace-id': wsId || u.workspaceId, ...h }),
  del: (p, h) => api(u.token, 'DELETE', p, undefined, { 'x-workspace-id': wsId || u.workspaceId, ...h }),
});
