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

describe('Workspace deletion', () => {
  it('only the owner can delete, with the exact name, and everything in the workspace is removed', async () => {
    const a = await signup('Alice'); const b = await signup('Bob');
    const sales = await signup('Sales');
    await addMember(a.workspaceId, sales.userId, 'ADMIN');
    await as(a).post('/api/leads', { name: 'Buyer', phone: '9876500111' });
    const keep = (await as(b).post('/api/leads', { name: 'Other', phone: '9876500112' })).data;
    // Back on the free plan so deletion is allowed.
    await basePrisma.subscription.update({ where: { workspaceId: a.workspaceId }, data: { planId: 'free' } });
    assert.equal((await as(sales, a.workspaceId).del('/api/workspace', {}, { confirmName: 'x' })).status, 403);
    const ws = await basePrisma.workspace.findUnique({ where: { id: a.workspaceId } });
    assert.equal((await as(a).del('/api/workspace', {}, { confirmName: 'wrong' })).status, 400);
    assert.equal((await as(a).del('/api/workspace', {}, { confirmName: ws.name })).status, 204);
    assert.equal(await basePrisma.workspace.count({ where: { id: a.workspaceId } }), 0);
    assert.equal(await basePrisma.contact.count({ where: { workspaceId: a.workspaceId } }), 0);
    assert.equal((await as(b).get(`/api/leads/${keep.id}`)).status, 200);
  });

  it('refuses while a provider subscription is not cancelled, even before activation', async () => {
    const a = await signup('Alice');
    await basePrisma.subscription.update({ where: { workspaceId: a.workspaceId }, data: { planId: 'free', status: 'PENDING', providerSubscriptionId: `sub_${Date.now()}` } });
    const ws = await basePrisma.workspace.findUnique({ where: { id: a.workspaceId } });
    assert.equal((await as(a).del('/api/workspace', {}, { confirmName: ws.name })).status, 409);
  });

  it('refuses while a paid plan is active', async () => {
    const a = await signup('Alice');
    await basePrisma.subscription.update({ where: { workspaceId: a.workspaceId }, data: { planId: 'solo', status: 'ACTIVE' } });
    const ws = await basePrisma.workspace.findUnique({ where: { id: a.workspaceId } });
    const r = await as(a).del('/api/workspace', {}, { confirmName: ws.name });
    assert.equal(r.status, 409);
    assert.equal(r.data.code, 'ACTIVE_SUBSCRIPTION');
  });
});

describe('Salesperson visibility (review fixes)', () => {
  async function team() {
    const owner = await signup('Owner'); const s1 = await signup('Sales One'); const s2 = await signup('Sales Two');
    await addMember(owner.workspaceId, s1.userId, 'MEMBER');
    await basePrisma.membership.create({ data: { workspaceId: owner.workspaceId, userId: s2.userId, role: 'MEMBER' } });
    const ws = owner.workspaceId;
    return { owner, s1: { ...s1, workspaceId: ws }, s2: { ...s2, workspaceId: ws } };
  }

  it('legacy workspace-wide contacts and broadcast APIs are closed to salespeople', async () => {
    const { s1 } = await team();
    assert.equal((await as(s1).get('/api/contacts')).status, 403);
    assert.equal((await as(s1).post('/api/contacts', { phone: '9876500300', name: 'x' })).status, 403);
    assert.equal((await as(s1).post('/api/broadcasts', {})).status, 403);
  });

  it('a duplicate phone does not reveal another salesperson\'s lead', async () => {
    const { s1, s2 } = await team();
    const lead = (await as(s1).post('/api/leads', { name: 'Private Buyer', phone: '9876500301' })).data;
    const r = await as(s2).post('/api/leads', { phone: '9876500301' });
    assert.equal(r.status, 409);
    assert.equal(r.data.details, undefined);
    assert.ok(!JSON.stringify(r.data).includes(lead.id));
    assert.ok(!JSON.stringify(r.data).includes('Private Buyer'));
  });

  it('import never updates a lead the importer cannot see', async () => {
    const { s1, s2 } = await team();
    const lead = (await as(s1).post('/api/leads', { name: 'Mine', phone: '9876500302' })).data;
    const r = await as(s2).post('/api/leads/import', { rows: [{ Name: 'x', Mobile: '9876500302', Email: 'spy@example.com' }], onDuplicate: 'update' });
    assert.equal(r.data.updated, 0);
    const after = await basePrisma.contact.findUnique({ where: { id: lead.id } });
    assert.equal(after.email, null);
  });

  it('tasks on a lead disappear for the old owner after reassignment', async () => {
    const { owner, s1, s2 } = await team();
    const lead = (await as(s1).post('/api/leads', { name: 'Moving', phone: '9876500303', nextFollowUpAt: new Date(Date.now() + 86400000).toISOString() })).data;
    assert.ok((await as(s1).get('/api/tasks?status=ALL')).data.items.some((t) => t.contactId === lead.id));
    await as(owner).post('/api/leads/assign', { ids: [lead.id], assignedToId: s2.userId });
    assert.ok(!(await as(s1).get('/api/tasks?status=ALL')).data.items.some((t) => t.contactId === lead.id));
  });
});
