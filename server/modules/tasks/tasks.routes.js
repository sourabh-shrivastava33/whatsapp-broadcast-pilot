import express from 'express';
import { z } from 'zod';
import { prisma } from '../../db.js';
import { ah, parse, paging, notFound, badRequest, forbidden } from '../../lib/http.js';
import { requirePermission } from '../../middleware/rbac.js';
import { PERMISSIONS } from '../../constants/permissions.js';
import { ctxFromReq, can, getVisibleLead, logActivity, recomputeNextFollowUp } from '../leads/leads.service.js';
import { trackActivation } from '../activation/activation.service.js';

const router = express.Router();
const TYPES = ['FOLLOW_UP', 'CALL', 'SITE_VISIT', 'MEETING', 'OTHER'];

/** Tasks a user may see: admins all; salespeople their own and unassigned ones on visible leads. */
export function taskVisibility(ctx) {
  if (can(ctx, PERMISSIONS.LEADS_VIEW_ALL)) return {};
  // A task on a lead must also be on a lead the user can still see (leads get reassigned).
  const visibleLead = { OR: [{ contactId: null }, { contact: { OR: [{ assignedToId: ctx.userId }, { assignedToId: null }] } }] };
  return { AND: [visibleLead, { OR: [{ assignedToId: ctx.userId }, { assignedToId: null }] }] };
}

const TASK_INCLUDE = {
  contact: { select: { id: true, name: true, phone: true, leadStage: true, project: { select: { id: true, name: true } } } },
  assignedTo: { select: { id: true, name: true, email: true } },
};

function dayBounds(offsetDays = 0) {
  const s = new Date(); s.setHours(0, 0, 0, 0); s.setDate(s.getDate() + offsetDays);
  const e = new Date(s); e.setHours(23, 59, 59, 999);
  return [s, e];
}

router.get('/', requirePermission(PERMISSIONS.TASKS_MANAGE), ah(async (req, res) => {
  const ctx = ctxFromReq(req);
  const pg = paging(req.query, { defaultLimit: 50, maxLimit: 200 });
  const and = [taskVisibility(ctx)];
  const status = req.query.status || 'OPEN';
  if (status !== 'ALL') and.push({ status });
  if (req.query.assignedTo === 'me') and.push({ assignedToId: ctx.userId });
  else if (req.query.assignedTo) and.push({ assignedToId: req.query.assignedTo });
  if (req.query.type) and.push({ type: req.query.type });
  if (req.query.contactId) and.push({ contactId: req.query.contactId });
  const [todayStart, todayEnd] = dayBounds(0);
  if (req.query.due === 'overdue') and.push({ dueAt: { lt: new Date() } });
  else if (req.query.due === 'today') and.push({ dueAt: { gte: todayStart, lte: todayEnd } });
  else if (req.query.due === 'upcoming') and.push({ dueAt: { gt: todayEnd } });
  const where = { AND: and };
  const [items, total] = await Promise.all([
    prisma.task.findMany({ where, include: TASK_INCLUDE, orderBy: { dueAt: status === 'DONE' ? 'desc' : 'asc' }, take: pg.take, skip: pg.skip }),
    prisma.task.count({ where }),
  ]);
  res.json({ items, total, page: pg.page, limit: pg.limit });
}));

const taskInput = z.object({
  contactId: z.string().uuid().nullable().optional(),
  type: z.enum(TYPES).default('FOLLOW_UP'),
  title: z.string().trim().min(1).max(200).optional(),
  notes: z.string().max(2000).optional(),
  dueAt: z.coerce.date(),
  assignedToId: z.string().nullable().optional(),
});

router.post('/', requirePermission(PERMISSIONS.TASKS_MANAGE), ah(async (req, res) => {
  const ctx = ctxFromReq(req);
  const body = parse(taskInput, req.body);
  let lead = null;
  if (body.contactId) lead = await getVisibleLead(ctx, body.contactId);
  let assignedToId = body.assignedToId === 'me' ? ctx.userId : body.assignedToId;
  if (assignedToId === undefined) assignedToId = lead?.assignedToId || ctx.userId;
  if (assignedToId && assignedToId !== ctx.userId && !can(ctx, PERMISSIONS.LEADS_ASSIGN)) throw forbidden('Only admins can assign tasks to others');
  const defaultTitle = { FOLLOW_UP: 'Follow up', CALL: 'Call', SITE_VISIT: 'Site visit', MEETING: 'Meeting', OTHER: 'Task' }[body.type];
  const task = await prisma.task.create({
    data: {
      contactId: body.contactId || null, type: body.type, notes: body.notes || null,
      title: body.title || (lead ? `${defaultTitle}: ${lead.name}` : defaultTitle),
      dueAt: body.dueAt, assignedToId: assignedToId || null, createdById: ctx.userId,
    },
    include: TASK_INCLUDE,
  });
  if (lead) {
    await logActivity(ctx, lead.id, body.type === 'SITE_VISIT' ? 'SITE_VISIT' : 'SYSTEM',
      `${body.type === 'SITE_VISIT' ? 'Site visit scheduled' : 'Follow-up scheduled'} for ${body.dueAt.toISOString()}`,
      { taskId: task.id, dueAt: body.dueAt, scheduled: true });
    await recomputeNextFollowUp(lead.id);
  }
  res.status(201).json(task);
}));

async function getVisibleTask(ctx, id) {
  const task = await prisma.task.findFirst({ where: { id, ...taskVisibility(ctx) } });
  if (!task) throw notFound('Task');
  return task;
}

router.patch('/:id', requirePermission(PERMISSIONS.TASKS_MANAGE), ah(async (req, res) => {
  const ctx = ctxFromReq(req);
  const task = await getVisibleTask(ctx, req.params.id);
  const body = parse(taskInput.partial().omit({ contactId: true }), req.body);
  if (body.assignedToId && body.assignedToId !== ctx.userId && !can(ctx, PERMISSIONS.LEADS_ASSIGN)) throw forbidden();
  const updated = await prisma.task.update({ where: { id: task.id }, data: body, include: TASK_INCLUDE });
  if (task.contactId) await recomputeNextFollowUp(task.contactId);
  res.json(updated);
}));

/**
 * Complete a task with an outcome; optionally schedule the next follow-up in the same step
 * (the most common broker action: "spoke, call again Friday").
 */
router.post('/:id/complete', requirePermission(PERMISSIONS.TASKS_MANAGE), ah(async (req, res) => {
  const ctx = ctxFromReq(req);
  const task = await getVisibleTask(ctx, req.params.id);
  if (task.status !== 'OPEN') throw badRequest('This task is already closed');
  const body = parse(z.object({
    outcome: z.string().max(1000).optional(),
    visitOutcome: z.enum(['VISITED', 'NO_SHOW', 'RESCHEDULED']).optional(),
    nextFollowUpAt: z.coerce.date().optional(),
    nextType: z.enum(TYPES).optional(),
  }), req.body);
  const now = new Date();
  const done = await prisma.task.update({ where: { id: task.id }, data: { status: 'DONE', completedAt: now, outcome: body.outcome || body.visitOutcome || null }, include: TASK_INCLUDE });
  if (task.contactId) {
    const isVisit = task.type === 'SITE_VISIT';
    await logActivity(ctx, task.contactId, isVisit ? 'SITE_VISIT' : 'TASK_DONE',
      body.outcome || (isVisit ? `Site visit: ${(body.visitOutcome || 'VISITED').toLowerCase().replace('_', ' ')}` : `Completed: ${task.title}`),
      { taskId: task.id, visitOutcome: body.visitOutcome || null });
    await prisma.contact.update({ where: { id: task.contactId }, data: { lastContactedAt: now } });
    if (body.nextFollowUpAt) {
      await prisma.task.create({
        data: {
          contactId: task.contactId, type: body.nextType || 'FOLLOW_UP', title: task.title.replace(/^(Completed: )/, ''),
          dueAt: body.nextFollowUpAt, assignedToId: task.assignedToId, createdById: ctx.userId,
        },
      });
    }
    await recomputeNextFollowUp(task.contactId);
  }
  trackActivation(ctx.workspaceId, 'FIRST_FOLLOW_UP_DONE', ctx.userId);
  res.json(done);
}));

router.post('/:id/cancel', requirePermission(PERMISSIONS.TASKS_MANAGE), ah(async (req, res) => {
  const ctx = ctxFromReq(req);
  const task = await getVisibleTask(ctx, req.params.id);
  const updated = await prisma.task.update({ where: { id: task.id }, data: { status: 'CANCELLED' } });
  if (task.contactId) await recomputeNextFollowUp(task.contactId);
  res.json(updated);
}));

export default router;
