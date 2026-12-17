import express from 'express';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { prisma } from '../../db.js';
import { ah, parse, paging, HttpError, notFound } from '../../lib/http.js';
import { requirePermission } from '../../middleware/rbac.js';
import { PERMISSIONS } from '../../constants/permissions.js';
import { ctxFromReq, getVisibleLead, visibilityWhere, LEAD_LIST_SELECT } from '../leads/leads.service.js';
import { eligibility, sendAndRecord, templatePayload, renderTemplate } from './outbound.js';
import { getIO } from '../../socket.js';

const router = express.Router();
const sendLimiter = rateLimit({
  windowMs: 60 * 1000, limit: 60, standardHeaders: true, legacyHeaders: false,
  keyGenerator: (req) => `send:${req.user?.id}`,
  message: { error: 'You are sending too fast. Wait a minute and try again.' },
});

/** Conversation list: leads with messages, newest first, scoped to what the user can see. */
router.get('/', requirePermission(PERMISSIONS.INBOX_VIEW), ah(async (req, res) => {
  const ctx = ctxFromReq(req);
  const pg = paging(req.query, { defaultLimit: 30, maxLimit: 100 });
  const and = [visibilityWhere(ctx), { lastMessageAt: { not: null } }];
  if (req.query.q) {
    const term = String(req.query.q).slice(0, 100);
    const digits = term.replace(/\D/g, '');
    and.push({ OR: [{ name: { contains: term, mode: 'insensitive' } }, ...(digits.length >= 3 ? [{ phone: { contains: digits } }] : []), { chatMessages: { some: { body: { contains: term, mode: 'insensitive' } } } }] });
  }
  if (req.query.filter === 'unread') and.push({ unreadCount: { gt: 0 } });
  if (req.query.filter === 'mine') and.push({ assignedToId: ctx.userId });
  if (req.query.filter === 'unassigned') and.push({ assignedToId: null });
  const where = { AND: and };
  const [items, total] = await Promise.all([
    prisma.contact.findMany({
      where, orderBy: { lastMessageAt: 'desc' }, take: pg.take, skip: pg.skip,
      select: { ...LEAD_LIST_SELECT, lastReplyAt: true, chatMessages: { where: { isInternalNote: false }, orderBy: { timestamp: 'desc' }, take: 1, select: { body: true, type: true, fromMe: true, status: true, timestamp: true } } },
    }),
    prisma.contact.count({ where }),
  ]);
  res.json({
    items: items.map(({ chatMessages, ...c }) => ({ ...c, lastMessage: chatMessages[0] || null, windowOpen: eligibility(c).windowOpen || false })),
    total, page: pg.page, limit: pg.limit,
  });
}));

router.get('/:contactId', requirePermission(PERMISSIONS.INBOX_VIEW), ah(async (req, res) => {
  const ctx = ctxFromReq(req);
  const lead = await getVisibleLead(ctx, req.params.contactId);
  const before = req.query.before ? new Date(req.query.before) : null;
  const messages = await prisma.chatMessage.findMany({
    where: { contactId: lead.id, ...(before ? { timestamp: { lt: before } } : {}) },
    orderBy: { timestamp: 'desc' }, take: 100,
  });
  if (lead.unreadCount) await prisma.contact.update({ where: { id: lead.id }, data: { unreadCount: 0 } });
  res.json({ messages: messages.reverse(), eligibility: eligibility(lead), hasMore: messages.length === 100 });
}));

router.post('/:contactId/send', requirePermission(PERMISSIONS.INBOX_SEND), sendLimiter, ah(async (req, res) => {
  const ctx = ctxFromReq(req);
  const body = parse(z.object({
    text: z.string().trim().max(4096).optional(),
    mediaUrl: z.string().url().max(1000).optional(),
    mediaType: z.enum(['image', 'document', 'video']).optional(),
    filename: z.string().max(200).optional(),
  }).refine((b) => b.text || b.mediaUrl, 'Type a message'), req.body);
  const lead = await getVisibleLead(ctx, req.params.contactId);
  const el = eligibility(lead);
  if (!el.canSendText) throw new HttpError(403, el.reason, 'NOT_ELIGIBLE', el);
  let payload; let type = 'text';
  if (body.mediaUrl) {
    type = body.mediaType || 'document';
    if (!/^https:\/\//.test(body.mediaUrl)) throw new HttpError(400, 'Media must be a public https link', 'BAD_MEDIA');
    payload = { type, [type]: { link: body.mediaUrl, ...(body.text ? { caption: body.text } : {}), ...(type === 'document' && body.filename ? { filename: body.filename } : {}) } };
  } else {
    payload = { type: 'text', text: { body: body.text, preview_url: true } };
  }
  const r = await sendAndRecord(ctx, lead, { payload, type, body: body.text || (type === 'document' ? body.filename || 'Document' : `[${type}]`), mediaUrl: body.mediaUrl || null });
  res.status(r.ok ? 201 : 502).json({ message: r.message, ok: r.ok, error: r.error });
}));

router.get('/:contactId/templates', requirePermission(PERMISSIONS.INBOX_VIEW), ah(async (req, res) => {
  const templates = await prisma.template.findMany({
    where: { status: 'approved', isArchived: false }, orderBy: { name: 'asc' },
    select: { id: true, name: true, language: true, category: true, body: true, headerType: true, variables: true },
  });
  res.json(templates);
}));

router.post('/:contactId/template', requirePermission(PERMISSIONS.INBOX_SEND), sendLimiter, ah(async (req, res) => {
  const ctx = ctxFromReq(req);
  const body = parse(z.object({ templateId: z.string().uuid(), variables: z.array(z.string().max(500)).max(10).default([]) }), req.body);
  const lead = await getVisibleLead(ctx, req.params.contactId);
  const el = eligibility(lead);
  if (!el.canSendTemplate) throw new HttpError(403, el.reason, 'NOT_ELIGIBLE', el);
  const template = await prisma.template.findUnique({ where: { id: body.templateId } });
  if (!template || template.status !== 'approved') throw new HttpError(400, 'Only Meta-approved templates can be sent', 'TEMPLATE_NOT_APPROVED');
  const r = await sendAndRecord(ctx, lead, {
    payload: templatePayload(template, body.variables), type: 'template', body: renderTemplate(template.body, body.variables), mediaUrl: template.mediaUrl,
  });
  res.status(r.ok ? 201 : 502).json({ message: r.message, ok: r.ok, error: r.error });
}));

/** Retry a failed outbound text (only text/media we can rebuild exactly). */
router.post('/messages/:messageId/retry', requirePermission(PERMISSIONS.INBOX_SEND), sendLimiter, ah(async (req, res) => {
  const ctx = ctxFromReq(req);
  const msg = await prisma.chatMessage.findUnique({ where: { id: req.params.messageId } });
  if (!msg || !msg.fromMe || msg.status !== 'failed') throw notFound('Failed message');
  const lead = await getVisibleLead(ctx, msg.contactId);
  const el = eligibility(lead);
  if (msg.type !== 'text') throw new HttpError(400, 'Only text messages can be retried. Send the file again.', 'NOT_RETRYABLE');
  if (!el.canSendText) throw new HttpError(403, el.reason, 'NOT_ELIGIBLE', el);
  const r = await sendAndRecord(ctx, lead, { payload: { type: 'text', text: { body: msg.body } }, type: 'text', body: msg.body, retryOf: msg.id });
  res.status(r.ok ? 200 : 502).json({ message: r.message, ok: r.ok, error: r.error });
}));

/** Internal note inside the conversation. Never sent to the customer. */
router.post('/:contactId/notes', requirePermission(PERMISSIONS.LEADS_MANAGE), ah(async (req, res) => {
  const ctx = ctxFromReq(req);
  const body = parse(z.object({ text: z.string().trim().min(1).max(2000) }), req.body);
  const lead = await getVisibleLead(ctx, req.params.contactId);
  const message = await prisma.chatMessage.create({ data: { contactId: lead.id, fromMe: true, isInternalNote: true, type: 'note', body: body.text, sentByUserId: ctx.userId } });
  getIO().emit('new_message', { contactId: lead.id, messageId: message.id, fromMe: true });
  res.status(201).json(message);
}));

export default router;
