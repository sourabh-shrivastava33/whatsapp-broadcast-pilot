import express from 'express';
import { z } from 'zod';
import { ah, parse, paging, forbidden } from '../../lib/http.js';
import { requirePermission } from '../../middleware/rbac.js';
import { PERMISSIONS } from '../../constants/permissions.js';
import * as svc from './leads.service.js';
import { importLeads, MAX_IMPORT_ROWS } from './import.service.js';
import { STAGES, SOURCES, LOST_REASONS, TEMPERATURES } from './constants.js';
import { prisma } from '../../db.js';
import { logger } from '../../logger.js';
import { computeLeadSignals } from '../ai/intelligence.js';

const router = express.Router();
const P = PERMISSIONS;

const inr = z.coerce.number().int().min(0).max(1e11).nullable().optional();
const leadInput = z.object({
  name: z.string().trim().max(120).optional(),
  phone: z.string().trim().min(5).max(30),
  email: z.string().trim().email().max(254).optional().or(z.literal('')),
  source: z.enum(SOURCES).optional(),
  sourceDetail: z.string().trim().max(200).optional(),
  budgetMin: inr, budgetMax: inr,
  preferredLocation: z.string().trim().max(200).optional(),
  propertyType: z.string().trim().max(50).optional(),
  projectId: z.string().uuid().nullable().optional(),
  unitId: z.string().uuid().nullable().optional(),
  assignedToId: z.string().nullable().optional(),
  notes: z.string().max(5000).optional(),
  nextFollowUpAt: z.coerce.date().optional(),
  consent: z.object({
    action: z.literal('OPT_IN'),
    source: z.enum(['MANUAL', 'WEB_FORM', 'WHATSAPP_INBOUND']).default('MANUAL'),
    purpose: z.string().max(200).optional(),
    evidence: z.record(z.string(), z.any()).optional(),
  }).optional(),
});
const leadPatch = leadInput.partial().extend({
  temperature: z.enum(TEMPERATURES).nullable().optional(),
  tags: z.array(z.string().max(40)).max(20).optional(),
});

router.get('/meta', requirePermission(P.LEADS_VIEW), (req, res) => {
  res.json({ stages: STAGES, sources: SOURCES, lostReasons: LOST_REASONS, temperatures: TEMPERATURES, maxImportRows: MAX_IMPORT_ROWS });
});

router.get('/', requirePermission(P.LEADS_VIEW), ah(async (req, res) => {
  const pg = paging(req.query, { defaultLimit: 30, maxLimit: 200 });
  const { items, total } = await svc.listLeads(svc.ctxFromReq(req), req.query, pg);
  res.json({ items, total, page: pg.page, limit: pg.limit });
}));

/** Pipeline board: counts per stage + first N leads in each. */
router.get('/pipeline', requirePermission(P.LEADS_VIEW), ah(async (req, res) => {
  const ctx = svc.ctxFromReq(req);
  const per = Math.min(parseInt(req.query.per, 10) || 50, 200);
  const columns = await Promise.all(STAGES.map(async (stage) => {
    const where = svc.buildListWhere(ctx, { ...req.query, stage });
    const [items, total] = await Promise.all([
      prisma.contact.findMany({ where, select: svc.LEAD_LIST_SELECT, orderBy: [{ stageChangedAt: { sort: 'desc', nulls: 'last' } }], take: per }),
      prisma.contact.count({ where }),
    ]);
    return { stage, total, items };
  }));
  res.json({ columns });
}));

router.get('/duplicates', requirePermission(P.LEADS_VIEW), ah(async (req, res) => {
  res.json(await svc.findDuplicates(svc.ctxFromReq(req)));
}));

router.get('/export', requirePermission(P.LEADS_EXPORT), ah(async (req, res) => {
  const ctx = svc.ctxFromReq(req);
  const leads = await prisma.contact.findMany({
    where: svc.buildListWhere(ctx, req.query), select: svc.LEAD_LIST_SELECT, orderBy: { createdAt: 'desc' }, take: 20000,
  });
  logger.audit('LEADS_EXPORTED', 'Contact', null, { count: leads.length, filters: req.query });
  const esc = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const header = ['Name', 'Phone', 'Email', 'Stage', 'Source', 'Budget min', 'Budget max', 'Location', 'Project', 'Assigned to', 'Next follow-up', 'Created'];
  const lines = leads.map((l) => [l.name, `+${l.phone}`, l.email, l.leadStage, l.source, l.budgetMin, l.budgetMax, l.preferredLocation, l.project?.name, l.assignedTo?.name || l.assignedTo?.email, l.nextFollowUpAt?.toISOString(), l.createdAt.toISOString()].map(esc).join(','));
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="leads-${new Date().toISOString().slice(0, 10)}.csv"`);
  res.send([header.join(','), ...lines].join('\n'));
}));

router.post('/', requirePermission(P.LEADS_MANAGE), ah(async (req, res) => {
  const body = parse(leadInput, req.body);
  res.status(201).json(await svc.createLead(svc.ctxFromReq(req), body));
}));

router.post('/import', requirePermission(P.LEADS_IMPORT), ah(async (req, res) => {
  const body = parse(z.object({
    rows: z.array(z.record(z.string(), z.any())).min(1).max(MAX_IMPORT_ROWS),
    onDuplicate: z.enum(['skip', 'update']).default('skip'),
    projectId: z.string().uuid().nullable().optional(),
    assignedToId: z.string().nullable().optional(),
    consentAttested: z.boolean().default(false),
  }), req.body);
  res.json(await importLeads(svc.ctxFromReq(req), body.rows, body));
}));

router.post('/assign', requirePermission(P.LEADS_MANAGE), ah(async (req, res) => {
  const body = parse(z.object({ ids: z.array(z.string().uuid()).min(1).max(500), assignedToId: z.string().nullable() }), req.body);
  res.json(await svc.assignLeads(svc.ctxFromReq(req), body.ids, body.assignedToId));
}));

router.post('/bulk', requirePermission(P.LEADS_MANAGE), ah(async (req, res) => {
  const body = parse(z.object({
    ids: z.array(z.string().uuid()).min(1).max(500),
    action: z.enum(['stage', 'delete']),
    stage: z.enum(STAGES).optional(),
    lostReason: z.string().max(200).optional(),
  }), req.body);
  const ctx = svc.ctxFromReq(req);
  if (body.action === 'delete') {
    if (!svc.can(ctx, P.LEADS_DELETE)) throw forbidden();
    const r = await svc.deleteLeads(ctx, body.ids);
    logger.audit('LEADS_DELETED', 'Contact', null, { count: r.deleted });
    return res.json(r);
  }
  res.json(await svc.bulkStage(ctx, body.ids, body.stage, body.lostReason));
}));

router.post('/merge', requirePermission(P.LEADS_DELETE), ah(async (req, res) => {
  const body = parse(z.object({ primaryId: z.string().uuid(), secondaryId: z.string().uuid() }), req.body);
  const merged = await svc.mergeLeads(svc.ctxFromReq(req), body.primaryId, body.secondaryId);
  logger.audit('LEADS_MERGED', 'Contact', body.primaryId, { secondaryId: body.secondaryId });
  res.json(merged);
}));

router.get('/:id', requirePermission(P.LEADS_VIEW), ah(async (req, res) => {
  const ctx = svc.ctxFromReq(req);
  const lead = await svc.getLeadDetail(ctx, req.params.id);
  const recent = await prisma.chatMessage.findMany({
    where: { contactId: lead.id }, orderBy: { timestamp: 'desc' }, take: 20,
    select: { fromMe: true, body: true, isInternalNote: true, timestamp: true },
  });
  const withMessages = { ...lead, messages: recent.reverse() };
  res.json({ ...lead, signals: computeLeadSignals(withMessages) });
}));

router.patch('/:id', requirePermission(P.LEADS_MANAGE), ah(async (req, res) => {
  res.json(await svc.updateLead(svc.ctxFromReq(req), req.params.id, parse(leadPatch, req.body)));
}));

router.post('/:id/stage', requirePermission(P.LEADS_MANAGE), ah(async (req, res) => {
  const body = parse(z.object({ stage: z.enum(STAGES), lostReason: z.string().max(200).optional() }), req.body);
  res.json(await svc.changeStage(svc.ctxFromReq(req), req.params.id, body.stage, body));
}));

router.post('/:id/notes', requirePermission(P.LEADS_MANAGE), ah(async (req, res) => {
  const body = parse(z.object({ body: z.string().min(1).max(5000) }), req.body);
  res.status(201).json(await svc.addNote(svc.ctxFromReq(req), req.params.id, body.body));
}));

router.post('/:id/calls', requirePermission(P.LEADS_MANAGE), ah(async (req, res) => {
  const body = parse(z.object({
    outcome: z.enum(['CONNECTED', 'NO_ANSWER', 'BUSY', 'CALLBACK_REQUESTED', 'WRONG_NUMBER']),
    notes: z.string().max(5000).optional(),
  }), req.body);
  res.status(201).json(await svc.logCall(svc.ctxFromReq(req), req.params.id, body));
}));

router.post('/:id/consent', requirePermission(P.LEADS_MANAGE), ah(async (req, res) => {
  const body = parse(z.object({
    channel: z.enum(['WHATSAPP', 'CALL', 'SMS', 'EMAIL']).default('WHATSAPP'),
    action: z.enum(['OPT_IN', 'OPT_OUT']),
    purpose: z.string().max(200).optional(),
    note: z.string().max(500).optional(),
  }), req.body);
  const ctx = svc.ctxFromReq(req);
  await svc.getVisibleLead(ctx, req.params.id);
  await svc.recordConsent(ctx, req.params.id, { ...body, source: 'MANUAL', evidence: body.note ? { note: body.note } : null });
  res.status(201).json({ ok: true });
}));

router.delete('/:id', requirePermission(P.LEADS_DELETE), ah(async (req, res) => {
  const ctx = svc.ctxFromReq(req);
  await svc.getVisibleLead(ctx, req.params.id);
  await svc.deleteLeads(ctx, [req.params.id]);
  logger.audit('LEAD_DELETED', 'Contact', req.params.id, {});
  res.status(204).end();
}));

export default router;
