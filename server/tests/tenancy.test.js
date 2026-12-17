import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { signup, as, api, addMember, basePrisma } from './helpers.js';
import { prisma } from '../db.js';
import { runAsTenant, runAsSystem } from '../context.js';

describe('Tenant isolation', () => {
  it('a user cannot read, edit, list or delete another workspace\'s lead', async () => {
    const a = await signup('Alice'); const b = await signup('Bob');
    const lead = (await as(a).post('/api/leads', { name: 'Secret Buyer', phone: '9876500001' })).data;
    assert.equal((await as(b).get(`/api/leads/${lead.id}`)).status, 404);
    assert.equal((await as(b).patch(`/api/leads/${lead.id}`, { name: 'x' })).status, 404);
    assert.equal((await as(b).post(`/api/leads/${lead.id}/stage`, { stage: 'CONTACTED' })).status, 404);
    assert.equal((await as(b).get(`/api/inbox/${lead.id}`)).status, 404);
    const list = await as(b).get('/api/leads?q=Secret');
    assert.equal(list.data.total, 0);
    // Same phone in another workspace is a different lead, not a conflict.
    assert.equal((await as(b).post('/api/leads', { name: 'Other', phone: '9876500001' })).status, 201);
  });

  it('rejects a spoofed X-Workspace-Id the user is not a member of', async () => {
    const a = await signup('Alice'); const b = await signup('Bob');
    const r = await as(a, b.workspaceId).get('/api/leads');
    assert.equal(r.status, 403);
    assert.equal(r.data.code, 'NO_WORKSPACE_ACCESS');
  });

  it('does not let case or trailing-slash variants bypass permission rules', async () => {
    const a = await signup('Alice');
    assert.equal((await as(a).get('/api/LEADS')).status, 404);
    assert.equal((await as(a).del('/api/Contacts/abc')).status, 404);
  });

  it('assigning a lead to a user outside the workspace fails', async () => {
    const a = await signup('Alice'); const b = await signup('Bob');
    const lead = (await as(a).post('/api/leads', { phone: '9876500002' })).data;
    const r = await as(a).post('/api/leads/assign', { ids: [lead.id], assignedToId: b.userId });
    assert.equal(r.status, 400);
  });

  it('audit logs only show the caller\'s workspace', async () => {
    const a = await signup('Alice'); const b = await signup('Bob');
    await as(a).post('/api/leads', { phone: '9876500003' });
    await as(a).get(`/api/leads/export`);
    const logs = (await as(b).get('/api/audit-logs')).data;
    assert.ok(Array.isArray(logs));
    assert.ok(logs.every((l) => l.workspaceId === b.workspaceId));
  });

  it('the tenant-scoped Prisma client fails closed without a tenant context', async () => {
    await assert.rejects(() => prisma.contact.findMany(), /Tenant context missing/);
    const a = await signup('Alice'); const b = await signup('Bob');
    await as(a).post('/api/leads', { phone: '9876500004' });
    const inB = await runAsTenant(b.workspaceId, () => prisma.contact.count());
    assert.equal(inB, 0);
    const all = await runAsSystem(() => prisma.contact.count({ where: { workspaceId: a.workspaceId } }));
    assert.equal(all, 1);
  });
});

describe('Roles', () => {
  it('salesperson sees own + unassigned leads only, and cannot assign to others', async () => {
    const owner = await signup('Owner'); const sp = await signup('Sales'); const sp2 = await signup('Sales2');
    await addMember(owner.workspaceId, sp.userId, 'MEMBER');
    await addMember(owner.workspaceId, sp2.userId, 'MEMBER');
    const S = as(sp, owner.workspaceId); const O = as(owner);
    const mine = (await O.post('/api/leads', { phone: '9000000001', assignedToId: sp.userId })).data;
    const others = (await O.post('/api/leads', { phone: '9000000002', assignedToId: sp2.userId })).data;
    const open = (await O.post('/api/leads', { phone: '9000000003', assignedToId: null })).data;
    const ids = (await S.get('/api/leads')).data.items.map((l) => l.id).sort();
    assert.deepEqual(ids, [mine.id, open.id].sort());
    assert.equal((await S.get(`/api/leads/${others.id}`)).status, 404);
    assert.equal((await S.post('/api/leads/assign', { ids: [open.id], assignedToId: sp2.userId })).status, 403);
    // claiming an unassigned lead is allowed
    assert.equal((await S.post('/api/leads/assign', { ids: [open.id], assignedToId: 'me' })).status, 200);
    // cannot export or delete
    assert.equal((await S.get('/api/leads/export')).status, 403);
    assert.equal((await S.del(`/api/leads/${mine.id}`)).status, 403);
    // owner can reassign
    assert.equal((await O.post('/api/leads/assign', { ids: [mine.id], assignedToId: sp2.userId })).status, 200);
    assert.equal((await S.get(`/api/leads/${mine.id}`)).status, 404);
  });

  it('viewer cannot create leads; admin cannot turn on AI auto-reply', async () => {
    const owner = await signup('Owner'); const viewer = await signup('Viewer'); const admin = await signup('Admin');
    await addMember(owner.workspaceId, viewer.userId, 'VIEWER');
    await addMember(owner.workspaceId, admin.userId, 'ADMIN');
    assert.equal((await as(viewer, owner.workspaceId).post('/api/leads', { phone: '9000000009' })).status, 403);
    assert.equal((await as(admin, owner.workspaceId).patch('/api/workspace', { settings: { aiAutoReply: true } })).status, 403);
    assert.equal((await as(owner).patch('/api/workspace', { settings: { aiAutoReply: true } })).status, 200);
  });

  it('salesperson only sees their own tasks', async () => {
    const owner = await signup('Owner'); const sp = await signup('Sales');
    await addMember(owner.workspaceId, sp.userId, 'MEMBER');
    const lead = (await as(owner).post('/api/leads', { phone: '9000000010' })).data; // owner's lead
    await as(owner).post('/api/tasks', { contactId: lead.id, dueAt: new Date().toISOString() });
    const r = await as(sp, owner.workspaceId).get('/api/tasks');
    assert.equal(r.data.total, 0);
  });
});

describe('Unauthenticated access', () => {
  it('rejects API calls without a token', async () => {
    assert.equal((await api(null, 'GET', '/api/leads')).status, 401);
    assert.equal((await api('garbage', 'GET', '/api/leads')).status, 401);
  });
  it('health endpoint does not leak internals', async () => {
    const r = await api(null, 'GET', '/api/health');
    assert.deepEqual(Object.keys(r.data), ['status']);
  });
});
