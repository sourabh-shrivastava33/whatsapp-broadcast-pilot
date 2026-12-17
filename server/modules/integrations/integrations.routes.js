import express from 'express';
import { z } from 'zod';
import { prisma, basePrisma } from '../../db.js';
import { ah, parse, notFound } from '../../lib/http.js';
import { requirePermission } from '../../middleware/rbac.js';
import { PERMISSIONS } from '../../constants/permissions.js';
import { randomToken, sha256, encryptSecret } from '../../lib/crypto.js';
import { API_URL } from '../../config/env.js';
import { aiConfig } from '../ai/provider.js';
import { isEmailConfigured } from '../../lib/mailer.js';
import { razorpayConfigured } from '../billing/razorpay.js';
import { META_API_BASE_URL, META_API_VERSION } from '../../constants.js';
import { fetchWithTimeout } from '../../utils.js';

const router = express.Router();

const inboundUrl = (c) => {
  if (c.provider === 'GOOGLE_LEAD_FORM') return `${API_URL()}/api/public/integrations/google/${c.id}`;
  if (c.provider === 'PORTAL_EMAIL') return `${API_URL()}/api/public/integrations/email/${c.id}`;
  return null;
};
const view = (c) => ({
  id: c.id, provider: c.provider, label: c.label, externalId: c.externalId, status: c.status,
  lastEventAt: c.lastEventAt, lastError: c.lastError, createdAt: c.createdAt, inboundUrl: inboundUrl(c),
});

/** Honest connection status for every integration. Nothing is shown as connected unless it is. */
router.get('/', requirePermission(PERMISSIONS.LEADS_VIEW), ah(async (req, res) => {
  const [accounts, connections, forms, lastInbound] = await Promise.all([
    prisma.account.findMany({ where: { isArchived: false }, select: { id: true, displayName: true, displayPhoneNumber: true, isActive: true, qualityRating: true, accountMode: true } }),
    prisma.integrationConnection.findMany({ orderBy: { createdAt: 'desc' } }),
    prisma.leadForm.count({ where: { isActive: true } }),
    prisma.chatMessage.findFirst({ where: { fromMe: false }, orderBy: { timestamp: 'desc' }, select: { timestamp: true } }),
  ]);
  const platformWebhookReady = Boolean(process.env.META_APP_SECRET);
  const ai = aiConfig();
  res.json({
    whatsapp: {
      status: accounts.some((a) => a.isActive) ? (platformWebhookReady ? 'CONNECTED' : 'ERROR') : 'NOT_CONNECTED',
      accounts,
      lastInboundAt: lastInbound?.timestamp || null,
      issues: platformWebhookReady ? [] : ['Webhook signing secret (META_APP_SECRET) is not configured on the server, so incoming messages are rejected.'],
      webhookUrl: `${API_URL()}/api/webhooks`,
    },
    webForms: { status: forms > 0 ? 'CONNECTED' : 'NOT_CONNECTED', activeForms: forms },
    connections: connections.map(view),
    ai: { status: ai.configured ? 'CONNECTED' : 'NOT_CONFIGURED', provider: ai.provider || null },
    email: { status: isEmailConfigured() ? 'CONNECTED' : 'NOT_CONFIGURED' },
    payments: { status: razorpayConfigured() ? 'CONNECTED' : 'NOT_CONFIGURED', mode: process.env.RAZORPAY_KEY_ID?.startsWith('rzp_live') ? 'live' : 'test' },
  });
}));

router.post('/', requirePermission(PERMISSIONS.INTEGRATIONS_MANAGE), ah(async (req, res) => {
  const body = parse(z.discriminatedUnion('provider', [
    z.object({ provider: z.literal('GOOGLE_LEAD_FORM'), label: z.string().trim().max(80).optional() }),
    z.object({ provider: z.literal('PORTAL_EMAIL'), label: z.string().trim().max(80).optional() }),
    z.object({ provider: z.literal('META_LEAD_ADS'), label: z.string().trim().max(80).optional(), pageId: z.string().regex(/^\d{5,30}$/), pageAccessToken: z.string().min(20).max(1000) }),
  ]), req.body);

  if (body.provider === 'META_LEAD_ADS') {
    const clash = await basePrisma.integrationConnection.findUnique({ where: { provider_externalId: { provider: 'META_LEAD_ADS', externalId: body.pageId } } });
    if (clash && clash.workspaceId !== req.workspaceId) {
      return res.status(409).json({ error: 'This Facebook page is already connected to another workspace' });
    }
    let status = 'CONNECTED'; let lastError = null; let label = body.label;
    try {
      const r = await fetchWithTimeout(`${META_API_BASE_URL}/${META_API_VERSION}/${body.pageId}?fields=id,name&access_token=${encodeURIComponent(body.pageAccessToken)}`, {}, 10000);
      const d = await r.json();
      if (!r.ok || d.id !== body.pageId) throw new Error(d.error?.message || 'Token does not belong to this page');
      label = label || d.name;
      const s = await fetchWithTimeout(`${META_API_BASE_URL}/${META_API_VERSION}/${body.pageId}/subscribed_apps?subscribed_fields=leadgen&access_token=${encodeURIComponent(body.pageAccessToken)}`, { method: 'POST' }, 10000);
      if (!s.ok) throw new Error((await s.json().catch(() => ({}))).error?.message || 'Could not subscribe the page to lead events');
    } catch (err) {
      status = 'ERROR'; lastError = String(err.message).slice(0, 300);
    }
    const data = { label: label || 'Facebook page', status, lastError, credentials: encryptSecret(JSON.stringify({ pageAccessToken: body.pageAccessToken })) };
    const conn = clash
      ? await prisma.integrationConnection.update({ where: { id: clash.id }, data })
      : await prisma.integrationConnection.create({ data: { ...data, provider: 'META_LEAD_ADS', externalId: body.pageId } });
    return res.status(201).json(view(conn));
  }

  const secret = randomToken(24);
  const conn = await prisma.integrationConnection.create({
    data: {
      provider: body.provider,
      label: body.label || (body.provider === 'GOOGLE_LEAD_FORM' ? 'Google Ads lead form' : 'Portal enquiry emails'),
      secretHash: sha256(secret),
      // Becomes CONNECTED when the first valid event arrives.
      status: 'PENDING',
    },
  });
  // The secret is shown once; only its hash is stored.
  res.status(201).json({ ...view(conn), secret });
}));

router.delete('/:id', requirePermission(PERMISSIONS.INTEGRATIONS_MANAGE), ah(async (req, res) => {
  const conn = await prisma.integrationConnection.findUnique({ where: { id: req.params.id } });
  if (!conn) throw notFound('Integration');
  await prisma.integrationConnection.update({ where: { id: conn.id }, data: { status: 'DISCONNECTED', credentials: null, secretHash: null } });
  res.status(204).end();
}));

export default router;
