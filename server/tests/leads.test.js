import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { signup, as, basePrisma } from './helpers.js';
import { normalizePhone } from '../lib/phone.js';
import { parseInr, mapRow } from '../modules/leads/import.service.js';
import { runFollowUpSweep } from '../modules/automation/followups.js';

describe('Phone and import parsing', () => {
  it('normalizes Indian numbers in common formats', () => {
    for (const v of ['9876543210', '+91 98765 43210', '098765 43210', '0091-9876543210', '91-98765-43210']) {
      assert.equal(normalizePhone(v), '919876543210', v);
    }
    assert.equal(normalizePhone('+1 415 555 0100'), '14155550100');
    assert.equal(normalizePhone('12345'), null);
    assert.equal(normalizePhone('abc'), null);
  });
  it('parses INR budgets in lakh/crore notation', () => {
    assert.equal(parseInr('80L'), 8000000);
    assert.equal(parseInr('1.2 Cr'), 12000000);
    assert.equal(parseInr('₹75,00,000'), 7500000);
    assert.equal(parseInr('soon'), null);
  });
  it('maps loosely named CSV headers', () => {
    const r = mapRow({ 'Customer Name': 'A', 'Mobile No': '98', 'E-mail ID': 'a@b.co', Locality: 'Baner' });
    assert.equal(r.name, 'A'); assert.equal(r.phone, '98'); assert.equal(r.email, 'a@b.co'); assert.equal(r.preferredLocation, 'Baner');
  });
});

describe('Lead lifecycle', () => {
  it('rejects duplicate phone numbers with a pointer to the existing lead', async () => {
    const u = await signup('Broker');
    const a = await as(u).post('/api/leads', { name: 'Ravi', phone: '9876543210' });
    const b = await as(u).post('/api/leads', { name: 'Ravi again', phone: '+91 98765-43210' });
    assert.equal(b.status, 409);
    assert.equal(b.data.details.existingLeadId, a.data.id);
  });

  it('moves through the pipeline with history, requires a lost reason, and closes follow-ups', async () => {
    const u = await signup('Broker');
    const lead = (await as(u).post('/api/leads', { phone: '9876500100', nextFollowUpAt: new Date(Date.now() + 86400000).toISOString() })).data;
    assert.ok(lead.nextFollowUpAt);
    for (const s of ['CONTACTED', 'SITE_VISIT', 'NEGOTIATION']) assert.equal((await as(u).post(`/api/leads/${lead.id}/stage`, { stage: s })).status, 200);
    assert.equal((await as(u).post(`/api/leads/${lead.id}/stage`, { stage: 'LOST' })).status, 400);
    assert.equal((await as(u).post(`/api/leads/${lead.id}/stage`, { stage: 'LOST', lostReason: 'Bought elsewhere' })).status, 200);
    const d = (await as(u).get(`/api/leads/${lead.id}`)).data;
    const moves = d.activities.filter((a) => a.type === 'STAGE_CHANGE').map((a) => a.metadata.to).reverse();
    assert.deepEqual(moves, ['CONTACTED', 'SITE_VISIT', 'NEGOTIATION', 'LOST']);
    assert.equal(d.tasks.length, 0);
    assert.equal(d.nextFollowUpAt, null);
  });

  it('imports CSV rows with per-row errors and in-file de-duplication', async () => {
    const u = await signup('Broker');
    await as(u).post('/api/leads', { name: 'Existing', phone: '9811000001' });
    const r = await as(u).post('/api/leads/import', {
      rows: [
        { Name: 'New One', Mobile: '9811000002', Budget: '90L' },
        { Name: 'Bad', Mobile: '123' },
        { Name: 'Repeat', Mobile: '9811000002' },
        { Name: 'Existing', Mobile: '9811000001', Email: 'e@x.com' },
      ],
      onDuplicate: 'update',
    });
    assert.equal(r.status, 200);
    assert.deepEqual({ c: r.data.created, u: r.data.updated, e: r.data.errors.length }, { c: 1, u: 1, e: 2 });
    const list = (await as(u).get('/api/leads?q=New One')).data.items[0];
    assert.equal(list.budgetMax, 9000000);
    assert.equal(list.source, 'CSV_IMPORT');
  });

  it('finds possible duplicates and merges them safely', async () => {
    const u = await signup('Broker');
    const a = (await as(u).post('/api/leads', { name: 'Neha', phone: '9822000001', email: 'neha@x.com' })).data;
    const b = (await as(u).post('/api/leads', { name: 'Neha S', phone: '9822000002', email: 'NEHA@x.com', preferredLocation: 'Baner' })).data;
    await as(u).post(`/api/leads/${b.id}/notes`, { body: 'Prefers east facing' });
    const dups = (await as(u).get('/api/leads/duplicates')).data;
    assert.equal(dups.length, 1);
    const merged = await as(u).post('/api/leads/merge', { primaryId: a.id, secondaryId: b.id });
    assert.equal(merged.status, 200);
    assert.equal(merged.data.preferredLocation, 'Baner');
    assert.ok(merged.data.activities.some((x) => x.body === 'Prefers east facing'));
    assert.ok(merged.data.activities.some((x) => x.type === 'MERGE'));
    assert.equal((await as(u).get(`/api/leads/${b.id}`)).status, 404);
    assert.equal((await as(u).get('/api/leads')).data.total, 1);
  });

  it('logging a connected call moves a NEW lead to CONTACTED; no-answer does not', async () => {
    const u = await signup('Broker');
    const a = (await as(u).post('/api/leads', { phone: '9833000001' })).data;
    const b = (await as(u).post('/api/leads', { phone: '9833000002' })).data;
    assert.equal((await as(u).post(`/api/leads/${a.id}/calls`, { outcome: 'CONNECTED' })).data.advancedTo, 'CONTACTED');
    assert.equal((await as(u).post(`/api/leads/${b.id}/calls`, { outcome: 'NO_ANSWER' })).data.advancedTo, null);
  });

  it('completing a task logs the outcome and schedules the next follow-up', async () => {
    const u = await signup('Broker');
    const lead = (await as(u).post('/api/leads', { phone: '9844000001' })).data;
    const t = (await as(u).post('/api/tasks', { contactId: lead.id, type: 'SITE_VISIT', dueAt: new Date().toISOString() })).data;
    const next = new Date(Date.now() + 2 * 86400000).toISOString();
    const done = await as(u).post(`/api/tasks/${t.id}/complete`, { visitOutcome: 'VISITED', nextFollowUpAt: next });
    assert.equal(done.status, 200);
    const d = (await as(u).get(`/api/leads/${lead.id}`)).data;
    assert.equal(d.tasks.length, 1);
    assert.equal(new Date(d.nextFollowUpAt).toISOString(), next);
    assert.ok(d.activities.some((a) => a.type === 'SITE_VISIT' && a.metadata.visitOutcome === 'VISITED'));
    assert.ok(d.signals.reasons.includes('Has visited the site'));
  });
});

describe('Follow-up automation', () => {
  it('creates one call reminder for an uncontacted new lead and never changes owner or stage', async () => {
    const u = await signup('Broker');
    const lead = (await as(u).post('/api/leads', { phone: '9855000001' })).data;
    await basePrisma.contact.update({ where: { id: lead.id }, data: { createdAt: new Date(Date.now() - 5 * 3600 * 1000) } });
    const r1 = await runFollowUpSweep(u.workspaceId);
    const r2 = await runFollowUpSweep(u.workspaceId);
    assert.equal(r1.firstContact, 1);
    assert.equal(r2.firstContact, 0);
    const d = (await as(u).get(`/api/leads/${lead.id}`)).data;
    assert.equal(d.tasks.length, 1);
    assert.equal(d.tasks[0].source, 'AUTOMATION');
    assert.equal(d.leadStage, 'NEW');
    assert.equal(d.assignedTo.id, u.userId);
    assert.ok(d.activities.some((a) => a.type === 'SYSTEM' && /Reminder created/.test(a.body)));
  });
});

describe('Dashboard', () => {
  it('reports metrics that match the underlying records', async () => {
    const u = await signup('Broker');
    const p = (await as(u).post('/api/projects', { name: 'Skyline' })).data;
    await as(u).post('/api/leads', { phone: '9866000001', projectId: p.id });
    const l2 = (await as(u).post('/api/leads', { phone: '9866000002' })).data;
    await as(u).post(`/api/leads/${l2.id}/stage`, { stage: 'BOOKED' });
    const d = (await as(u).get('/api/dashboard')).data;
    assert.equal(d.metrics.newToday.value, 2);
    assert.equal(d.metrics.activeLeads.value, 1);
    assert.equal(d.metrics.bookedInRange.value, 1);
    assert.equal(d.projects.find((x) => x.projectId === p.id).count, 1);
    const listed = (await as(u).get(`/api/leads?${new URLSearchParams(d.metrics.activeLeads.filter)}`)).data.total;
    assert.equal(listed, d.metrics.activeLeads.value);
  });
});
