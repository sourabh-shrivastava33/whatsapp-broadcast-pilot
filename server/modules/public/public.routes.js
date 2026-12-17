import express from 'express';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { basePrisma } from '../../db.js';
import { ah, parse, notFound, HttpError } from '../../lib/http.js';
import { safeEqual, sha256 } from '../../lib/crypto.js';
import { intakeLead } from '../leads/intake.js';
import { parseGoogleLead, parsePortalEmail } from '../integrations/parsers.js';
import { logger } from '../../logger.js';

/** Unauthenticated endpoints: shareable project pages, enquiry forms and inbound lead webhooks. */
const router = express.Router();

const formLimiter = rateLimit({ windowMs: 10 * 60 * 1000, limit: process.env.NODE_ENV === 'test' ? 1000 : 20, standardHeaders: true, legacyHeaders: false });
const hookLimiter = rateLimit({ windowMs: 60 * 1000, limit: 300, standardHeaders: true, legacyHeaders: false });

const publicProject = (p) => ({
  name: p.name, slug: p.slug, location: p.location, city: p.city, developerName: p.developerName,
  description: p.description, reraId: p.reraId, priceMin: p.priceMin, priceMax: p.priceMax,
  amenities: p.amenities || [], images: p.images || [], brochureUrl: p.brochureUrl,
});

router.get('/projects/:slug', ah(async (req, res) => {
  const p = await basePrisma.project.findUnique({
    where: { slug: req.params.slug },
    include: {
      workspace: { select: { name: true, phone: true } },
      units: { where: { status: 'AVAILABLE' }, select: { type: true, bhk: true, areaSqft: true, price: true } },
      leadForms: { where: { isActive: true }, select: { token: true }, take: 1 },
    },
  });
  if (!p || !p.isPublic || p.status !== 'ACTIVE') throw notFound('Project');
  // Summarise availability by configuration; exact unit numbers stay private.
  const configs = {};
  for (const u of p.units) {
    const key = u.type === 'APARTMENT' && u.bhk ? `${u.bhk} BHK` : u.type.charAt(0) + u.type.slice(1).toLowerCase();
    configs[key] = configs[key] || { label: key, available: 0, minPrice: null, minArea: null, maxArea: null };
    const c = configs[key];
    c.available++;
    if (u.price && (c.minPrice == null || u.price < c.minPrice)) c.minPrice = u.price;
    if (u.areaSqft && (c.minArea == null || u.areaSqft < c.minArea)) c.minArea = u.areaSqft;
    if (u.areaSqft && (c.maxArea == null || u.areaSqft > c.maxArea)) c.maxArea = u.areaSqft;
  }
  res.set('Cache-Control', 'public, max-age=60');
  res.json({ ...publicProject(p), broker: { name: p.workspace.name, phone: p.workspace.phone }, configurations: Object.values(configs), formToken: p.leadForms[0]?.token || null });
}));

router.get('/forms/:token', ah(async (req, res) => {
  const f = await basePrisma.leadForm.findUnique({ where: { token: req.params.token }, include: { project: true, workspace: { select: { name: true } } } });
  if (!f || !f.isActive) throw notFound('Form');
  res.json({ name: f.name, consentText: f.consentText, business: f.workspace.name, project: f.project && f.project.status === 'ACTIVE' ? { name: f.project.name, location: f.project.location, slug: f.project.isPublic ? f.project.slug : null } : null });
}));

router.post('/forms/:token', formLimiter, ah(async (req, res) => {
  const body = parse(z.object({
    name: z.string().trim().min(1, 'Enter your name').max(120),
    phone: z.string().trim().min(8, 'Enter your phone number').max(20),
    email: z.string().trim().email().max(254).optional().or(z.literal('')),
    budget: z.string().trim().max(40).optional(),
    message: z.string().trim().max(1000).optional(),
    consent: z.literal(true, { message: 'Please agree to be contacted' }),
    website: z.string().max(0).optional(), // honeypot: must stay empty
  }), req.body);
  const f = await basePrisma.leadForm.findUnique({ where: { token: req.params.token } });
  if (!f || !f.isActive) throw notFound('Form');
  const { parseInr } = await import('../leads/import.service.js');
  const r = await intakeLead(f.workspaceId, {
    name: body.name, phone: body.phone, email: body.email || null, budgetMax: parseInr(body.budget), projectId: f.projectId, notes: body.message || null,
  }, {
    source: 'WEB_FORM', sourceDetail: f.name,
    consent: { channel: 'WHATSAPP', action: 'OPT_IN', source: 'WEB_FORM', purpose: 'Contact about property enquiry', evidence: { formId: f.id, consentText: f.consentText, ip: req.ip, userAgent: String(req.headers['user-agent'] || '').slice(0, 200) } },
  });
  if (r.status === 'rejected') throw new HttpError(400, 'Enter a valid phone number', 'INVALID_PHONE');
  await basePrisma.leadForm.update({ where: { id: f.id }, data: { submissions: { increment: 1 } } });
  res.status(201).json({ ok: true, message: 'Thank you! We will contact you shortly.' });
}));

async function loadConnection(id, provider, secret) {
  const conn = await basePrisma.integrationConnection.findUnique({ where: { id } });
  if (!conn || conn.provider !== provider || conn.status === 'DISCONNECTED' || !conn.secretHash) return null;
  if (!safeEqual(conn.secretHash, sha256(secret || ''))) return null;
  return conn;
}

/** Google Ads lead form webhook. Google sends the configured key as `google_key`. */
router.post('/integrations/google/:id', hookLimiter, ah(async (req, res) => {
  const conn = await loadConnection(req.params.id, 'GOOGLE_LEAD_FORM', req.body?.google_key);
  if (!conn) return res.status(401).json({ error: 'Invalid key' });
  const fields = parseGoogleLead(req.body);
  const r = await intakeLead(conn.workspaceId, fields, { source: 'GOOGLE_LEAD_FORM', sourceDetail: req.body.is_test ? 'Google (test lead)' : `Google form ${req.body.form_id || ''}`.trim() });
  await basePrisma.integrationConnection.update({ where: { id: conn.id }, data: { status: r.status === 'rejected' ? conn.status : 'CONNECTED', lastEventAt: new Date(), lastError: r.status === 'rejected' ? 'Lead without a valid phone number' : null } });
  res.json({ ok: true });
}));

/** Inbound portal email (from an email-forwarding service). Key in ?key= or X-Integration-Key. */
router.post('/integrations/email/:id', hookLimiter, ah(async (req, res) => {
  const conn = await loadConnection(req.params.id, 'PORTAL_EMAIL', req.query.key || req.headers['x-integration-key']);
  if (!conn) return res.status(401).json({ error: 'Invalid key' });
  const b = req.body || {};
  const parsed = parsePortalEmail({ from: b.from || b.From || '', subject: b.subject || b.Subject || '', text: b.text || b.TextBody || b['body-plain'] || '' });
  const r = await intakeLead(conn.workspaceId, parsed, { source: 'PORTAL_EMAIL', sourceDetail: parsed.portal || 'Email' });
  await basePrisma.integrationConnection.update({
    where: { id: conn.id },
    data: { status: r.status === 'rejected' ? conn.status : 'CONNECTED', lastEventAt: new Date(), lastError: r.status === 'rejected' ? 'Could not find a phone number in the last email' : null },
  });
  if (r.status === 'rejected') logger.warn('Portal email without phone', { connectionId: conn.id });
  res.json({ ok: true, status: r.status });
}));

export default router;
