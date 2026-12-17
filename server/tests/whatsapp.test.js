import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { api, signup, as, basePrisma, stubs, json, url } from './helpers.js';

const sign = (raw) => `sha256=${crypto.createHmac('sha256', process.env.META_APP_SECRET).update(raw).digest('hex')}`;

async function postWebhook(payload, { signature } = {}) {
  const raw = JSON.stringify(payload);
  const res = await fetch(url('/api/webhooks'), { method: 'POST', headers: { 'content-type': 'application/json', 'x-hub-signature-256': signature ?? sign(raw) }, body: raw });
  return res.status;
}

const inbound = (phoneNumberId, { from = '919811122233', id = `wamid.${crypto.randomUUID()}`, text = 'Hi, is 2BHK available?', name = 'Kiran' } = {}) => ({
  object: 'whatsapp_business_account',
  entry: [{ changes: [{ field: 'messages', value: { metadata: { phone_number_id: phoneNumberId }, contacts: [{ wa_id: from, profile: { name } }], messages: [{ id, from, type: 'text', text: { body: text }, timestamp: String(Math.floor(Date.now() / 1000)) }] } }] }],
});

async function connectNumber(user, phoneNumberId) {
  return basePrisma.account.create({ data: { workspaceId: user.workspaceId, displayName: 'Biz', phoneNumberId, accessToken: 'token-' + phoneNumberId, isActive: true } });
}

describe('WhatsApp webhook', () => {
  let owner; let other; let pn;
  beforeEach(async () => {
    owner = await signup('Owner'); other = await signup('Other');
    pn = `pn${Date.now()}${Math.floor(Math.random() * 1000)}`;
    await connectNumber(owner, pn);
  });

  it('rejects unsigned and wrongly signed payloads', async () => {
    assert.equal(await postWebhook(inbound(pn), { signature: '' }), 401);
    assert.equal(await postWebhook(inbound(pn), { signature: 'sha256=deadbeef' }), 401);
    assert.equal(await basePrisma.chatMessage.count({ where: { workspaceId: owner.workspaceId } }), 0);
  });

  it('creates a lead with consent from a first inbound message, only in the owning workspace', async () => {
    assert.equal(await postWebhook(inbound(pn)), 200);
    const leads = (await as(owner).get('/api/leads')).data;
    assert.equal(leads.total, 1);
    assert.equal(leads.items[0].source, 'WHATSAPP');
    assert.equal(leads.items[0].optInStatus, 'opted_in');
    assert.equal((await as(other).get('/api/leads')).data.total, 0);
    const consent = await basePrisma.consentEvent.findMany({ where: { workspaceId: owner.workspaceId } });
    assert.equal(consent[0].source, 'WHATSAPP_INBOUND');
  });

  it('is idempotent for duplicate deliveries of the same message', async () => {
    const p = inbound(pn, { id: 'wamid.dup-1' });
    await postWebhook(p); await postWebhook(p); await postWebhook(p);
    assert.equal(await basePrisma.chatMessage.count({ where: { metaMessageId: 'wamid.dup-1' } }), 1);
    const lead = (await as(owner).get('/api/leads')).data.items[0];
    assert.equal(lead.unreadCount, 1);
  });

  it('honours STOP: opts the contact out and blocks sending', async () => {
    await postWebhook(inbound(pn, { text: 'hello' }));
    await postWebhook(inbound(pn, { text: 'STOP' }));
    const lead = (await as(owner).get('/api/leads')).data.items[0];
    assert.equal(lead.optInStatus, 'opted_out');
    const r = await as(owner).post(`/api/inbox/${lead.id}/send`, { text: 'Still there?' });
    assert.equal(r.status, 403);
    assert.equal(r.data.code, 'NOT_ELIGIBLE');
  });

  it('ignores messages for unknown numbers', async () => {
    assert.equal(await postWebhook(inbound('unknown-number')), 200);
  });

  it('applies delivery statuses forward only', async () => {
    await postWebhook(inbound(pn));
    const lead = (await as(owner).get('/api/leads')).data.items[0];
    stubs.length = 0;
    stubs.push({ match: /graph\.facebook\.com/, handler: () => json({ messages: [{ id: 'wamid.out-1' }] }) });
    const sent = await as(owner).post(`/api/inbox/${lead.id}/send`, { text: 'Yes, sharing details' });
    assert.equal(sent.status, 201);
    const status = (s) => ({ object: 'whatsapp_business_account', entry: [{ changes: [{ field: 'messages', value: { metadata: { phone_number_id: pn }, statuses: [{ id: 'wamid.out-1', status: s }] } }] }] });
    await postWebhook(status('read'));
    await postWebhook(status('delivered'));
    const m = await basePrisma.chatMessage.findUnique({ where: { metaMessageId: 'wamid.out-1' } });
    assert.equal(m.status, 'read');
  });
});

describe('Sending messages', () => {
  it('blocks free-form messages outside the 24h window and templates without opt-in', async () => {
    const owner = await signup('Owner');
    await connectNumber(owner, `pn-s-${Date.now()}`);
    const lead = (await as(owner).post('/api/leads', { phone: '9811100001' })).data;
    const r = await as(owner).post(`/api/inbox/${lead.id}/send`, { text: 'hi' });
    assert.equal(r.status, 403);
    const tpl = await basePrisma.template.create({ data: { workspaceId: owner.workspaceId, name: 'followup', body: 'Hi {{1}}', status: 'approved' } });
    const t = await as(owner).post(`/api/inbox/${lead.id}/template`, { templateId: tpl.id, variables: ['Asha'] });
    assert.equal(t.status, 403);
  });

  it('stores provider failures as failed messages that can be retried', async () => {
    const owner = await signup('Owner');
    const pn = `pn-f-${Date.now()}`;
    await connectNumber(owner, pn);
    const raw = JSON.stringify(inbound(pn, { from: '919811100002' }));
    await fetch(url('/api/webhooks'), { method: 'POST', headers: { 'content-type': 'application/json', 'x-hub-signature-256': sign(raw) }, body: raw });
    const lead = (await as(owner).get('/api/leads')).data.items[0];
    stubs.length = 0;
    stubs.push({ match: /graph\.facebook\.com/, handler: () => json({ error: { message: 'Rate limit hit', code: 130429 } }, 429) });
    const fail = await as(owner).post(`/api/inbox/${lead.id}/send`, { text: 'Brochure attached' });
    assert.equal(fail.status, 502);
    assert.equal(fail.data.message.status, 'failed');
    assert.match(fail.data.message.error, /Rate limit/);
    stubs.length = 0;
    stubs.push({ match: /graph\.facebook\.com/, handler: () => json({ messages: [{ id: 'wamid.retry-ok' }] }) });
    const retry = await as(owner).post(`/api/inbox/messages/${fail.data.message.id}/retry`, {});
    assert.equal(retry.status, 200);
    assert.equal(retry.data.message.status, 'sent');
    const usage = await basePrisma.usageRecord.count({ where: { workspaceId: owner.workspaceId, metric: 'WA_MESSAGE_OUT' } });
    assert.equal(usage, 1);
  });

  it('refuses to move a WhatsApp number that belongs to another workspace', async () => {
    const victim = await signup('Victim'); const attacker = await signup('Attacker');
    const pn = `pn-t-${Date.now()}`;
    await connectNumber(victim, pn);
    const r = await as(attacker).post('/api/meta/sync-account', { phoneNumberId: pn, accessToken: 'attacker-token' });
    assert.equal(r.status, 409);
    const acc = await basePrisma.account.findUnique({ where: { phoneNumberId: pn } });
    assert.equal(acc.workspaceId, victim.workspaceId);
  });
});
