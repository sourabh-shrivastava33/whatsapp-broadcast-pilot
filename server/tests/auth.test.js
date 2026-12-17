import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import jwt from 'jsonwebtoken';
import { createRequire } from 'node:module';
import { api, signup, url } from './helpers.js';
import { testOutbox } from '../lib/mailer.js';

describe('Authentication', () => {
  it('validates signup input and rejects duplicate emails', async () => {
    assert.equal((await api(null, 'POST', '/api/auth/register', { email: 'bad', password: 'x', name: '' })).status, 400);
    const u = await signup('Dup');
    const r = await api(null, 'POST', '/api/auth/register', { email: u.email, password: 'another-pass-1', name: 'X' });
    assert.equal(r.status, 409);
  });

  it('signup creates an owner workspace on the free plan', async () => {
    const u = await signup('Owner');
    const ws = await api(u.token, 'GET', '/api/auth/workspaces');
    assert.equal(ws.data.length, 1);
    assert.equal(ws.data[0].role, 'OWNER');
    const billing = await api(u.token, 'GET', '/api/billing');
    assert.equal(billing.data.plan.id, 'free');
  });

  it('login fails with the wrong password and succeeds with the right one', async () => {
    const u = await signup('Login');
    assert.equal((await api(null, 'POST', '/api/auth/login', { email: u.email, password: 'nope-nope-1' })).status, 401);
    const ok = await api(null, 'POST', '/api/auth/login', { email: u.email.toUpperCase(), password: 'correct-horse-1' });
    assert.equal(ok.status, 200);
    assert.ok(ok.headers.get('set-cookie').includes('HttpOnly'));
  });

  it('rejects expired, wrongly-signed and alg=none tokens', async () => {
    const u = await signup('Tok');
    const expired = jwt.sign({ id: u.userId, v: 0 }, process.env.JWT_SECRET, { expiresIn: -10, issuer: 'broker-crm', audience: 'broker-crm-app' });
    assert.equal((await api(expired, 'GET', '/api/auth/me')).status, 401);
    const forged = jwt.sign({ id: u.userId, v: 0 }, 'your-super-secret-key-change-this', { issuer: 'broker-crm', audience: 'broker-crm-app' });
    assert.equal((await api(forged, 'GET', '/api/auth/me')).status, 401);
    const none = `${Buffer.from('{"alg":"none","typ":"JWT"}').toString('base64url')}.${Buffer.from(JSON.stringify({ id: u.userId, v: 0 })).toString('base64url')}.`;
    assert.equal((await api(none, 'GET', '/api/auth/me')).status, 401);
  });

  it('logout-all revokes existing sessions', async () => {
    const u = await signup('Revoke');
    assert.equal((await api(u.token, 'GET', '/api/auth/me')).status, 200);
    assert.equal((await api(u.token, 'POST', '/api/auth/logout-all', {})).status, 200);
    assert.equal((await api(u.token, 'GET', '/api/auth/me')).status, 401);
  });

  it('password reset: single-use token, old sessions revoked, same response for unknown email', async () => {
    const u = await signup('Reset');
    const unknown = await api(null, 'POST', '/api/auth/password/forgot', { email: 'nobody@test.dev' });
    const known = await api(null, 'POST', '/api/auth/password/forgot', { email: u.email });
    assert.equal(unknown.data.message, known.data.message);
    const mail = testOutbox.filter((m) => m.to === u.email && /Reset/.test(m.subject)).pop();
    const token = mail.text.match(/token=([\w-]+)/)[1];
    assert.equal((await api(null, 'POST', '/api/auth/password/reset', { token, password: 'brand-new-pass-1' })).status, 200);
    assert.equal((await api(null, 'POST', '/api/auth/password/reset', { token, password: 'again-new-pass-1' })).status, 400);
    assert.equal((await api(u.token, 'GET', '/api/auth/me')).status, 401);
    assert.equal((await api(null, 'POST', '/api/auth/login', { email: u.email, password: 'brand-new-pass-1' })).status, 200);
  });

  it('email verification link confirms the email', async () => {
    const u = await signup('Verify');
    const mail = testOutbox.filter((m) => m.to === u.email && /Confirm/.test(m.subject)).pop();
    const token = mail.text.match(/token=([\w-]+)/)[1];
    assert.equal((await api(null, 'POST', '/api/auth/email/verify', { token })).status, 200);
    assert.equal((await api(u.token, 'GET', '/api/auth/me')).data.emailVerified, true);
  });

  it('cookie-authenticated writes require a custom header (CSRF)', async () => {
    const u = await signup('Csrf');
    const res = await fetch(url('/api/leads'), { method: 'POST', headers: { cookie: `token=${u.token}`, 'content-type': 'application/json' }, body: JSON.stringify({ phone: '9876511111' }) });
    assert.equal(res.status, 403);
  });

  it('socket connections without a valid token are refused', async () => {
    const require = createRequire(import.meta.url);
    const { io } = require('../../node_modules/socket.io-client');
    const tryConnect = (auth) => new Promise((resolve) => {
      const s = io(url(''), { auth, transports: ['websocket'], reconnection: false, timeout: 3000 });
      s.on('connect', () => { s.close(); resolve('connected'); });
      s.on('connect_error', (e) => { s.close(); resolve(e.message); });
    });
    assert.equal(await tryConnect({}), 'unauthorized');
    const u = await signup('Sock');
    assert.equal(await tryConnect({ token: u.token }), 'connected');
  });
});

describe('Invitations', () => {
  it('invite link only works for the invited email and adds the right role', async () => {
    const owner = await signup('Owner');
    await (await import('./helpers.js')).basePrisma.subscription.update({ where: { workspaceId: owner.workspaceId }, data: { planId: 'team', seats: 3 } });
    const invitee = await signup('Invitee'); const stranger = await signup('Stranger');
    const inv = await api(owner.token, 'POST', '/api/workspace/invitations', { email: invitee.email, role: 'MEMBER' });
    assert.equal(inv.status, 201);
    const token = inv.data.link.split('/join/')[1];
    assert.equal((await api(stranger.token, 'POST', `/api/invitations/${token}/accept`, {})).status, 403);
    assert.equal((await api(invitee.token, 'POST', `/api/invitations/${token}/accept`, {})).status, 200);
    const ws = await api(invitee.token, 'GET', '/api/auth/workspaces');
    assert.ok(ws.data.some((w) => w.id === owner.workspaceId && w.role === 'MEMBER'));
    assert.equal((await api(invitee.token, 'POST', `/api/invitations/${token}/accept`, {})).status, 404);
  });

  it('free plan blocks inviting beyond the seat limit', async () => {
    const owner = await signup('Solo');
    const r = await api(owner.token, 'POST', '/api/workspace/invitations', { email: 'x@test.dev' });
    assert.equal(r.status, 402);
    assert.equal(r.data.code, 'PLAN_LIMIT');
  });
});
