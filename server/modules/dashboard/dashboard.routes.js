import express from 'express';
import { prisma, basePrisma } from '../../db.js';
import { ah, badRequest } from '../../lib/http.js';
import { requirePermission } from '../../middleware/rbac.js';
import { PERMISSIONS } from '../../constants/permissions.js';
import { ctxFromReq, visibilityWhere, can, LEAD_LIST_SELECT } from '../leads/leads.service.js';
import { taskVisibility } from '../tasks/tasks.routes.js';
import { OPEN_STAGES, STAGES } from '../leads/constants.js';
import { getActivation } from '../activation/activation.service.js';

const router = express.Router();

const startOfDay = (d = new Date()) => { const x = new Date(d); x.setHours(0, 0, 0, 0); return x; };
const endOfDay = (d = new Date()) => { const x = new Date(d); x.setHours(23, 59, 59, 999); return x; };

/**
 * The salesperson's "what do I do now" screen. Everything here is a real query; every list links
 * to the underlying records.
 */
router.get('/today', requirePermission(PERMISSIONS.LEADS_VIEW), ah(async (req, res) => {
  const ctx = ctxFromReq(req);
  const vis = visibilityWhere(ctx);
  const mineOrVisible = can(ctx, PERMISSIONS.LEADS_VIEW_ALL) && req.query.scope !== 'me'
    ? taskVisibility(ctx)
    : { OR: [{ assignedToId: ctx.userId }, { assignedToId: null, contact: { assignedToId: ctx.userId } }] };
  const taskInclude = { contact: { select: { id: true, name: true, phone: true, leadStage: true, project: { select: { name: true } } } } };
  const [overdue, dueToday, newLeads, unread, visitsToday] = await Promise.all([
    prisma.task.findMany({ where: { AND: [mineOrVisible, { status: 'OPEN', dueAt: { lt: startOfDay() } }] }, include: taskInclude, orderBy: { dueAt: 'asc' }, take: 50 }),
    prisma.task.findMany({ where: { AND: [mineOrVisible, { status: 'OPEN', dueAt: { gte: startOfDay(), lte: endOfDay() } }] }, include: taskInclude, orderBy: { dueAt: 'asc' }, take: 50 }),
    prisma.contact.findMany({ where: { ...vis, leadStage: 'NEW', lastContactedAt: null }, select: LEAD_LIST_SELECT, orderBy: { createdAt: 'desc' }, take: 20 }),
    prisma.contact.findMany({ where: { ...vis, unreadCount: { gt: 0 } }, select: LEAD_LIST_SELECT, orderBy: { lastMessageAt: 'desc' }, take: 20 }),
    prisma.task.count({ where: { AND: [mineOrVisible, { status: 'OPEN', type: 'SITE_VISIT', dueAt: { gte: startOfDay(), lte: endOfDay() } }] } }),
  ]);
  const [newLeadsTotal, unreadTotal] = await Promise.all([
    prisma.contact.count({ where: { ...vis, leadStage: 'NEW', lastContactedAt: null } }),
    prisma.contact.count({ where: { ...vis, unreadCount: { gt: 0 } } }),
  ]);
  res.json({ overdue, dueToday, newLeads, newLeadsTotal, unread, unreadTotal, visitsToday, activation: await getActivation(ctx.workspaceId) });
}));

/**
 * Business dashboard for a date range. Salespeople see their own scope; owners/admins see the
 * team plus per-salesperson activity. Each metric includes the lead-list filter it came from.
 */
router.get('/', requirePermission(PERMISSIONS.LEADS_VIEW), ah(async (req, res) => {
  const ctx = ctxFromReq(req);
  const to = req.query.to ? new Date(req.query.to) : new Date();
  const from = req.query.from ? new Date(req.query.from) : new Date(Date.now() - 29 * 24 * 3600 * 1000);
  if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime()) || from > to) throw badRequest('Invalid date range');
  const range = { gte: startOfDay(from), lte: endOfDay(to) };
  const vis = visibilityWhere(ctx);
  const team = can(ctx, PERMISSIONS.ANALYTICS_TEAM);
  const fromIso = range.gte.toISOString();
  const toIso = range.lte.toISOString();

  const [newToday, activeLeads, followUpDue, unassigned, contactedInRange, newInRange, bookedInRange, lostInRange, visitsUpcoming, bySource, byProject, byStage] = await Promise.all([
    prisma.contact.count({ where: { ...vis, createdAt: { gte: startOfDay() } } }),
    prisma.contact.count({ where: { ...vis, leadStage: { in: OPEN_STAGES } } }),
    prisma.contact.count({ where: { ...vis, leadStage: { in: OPEN_STAGES }, nextFollowUpAt: { lte: endOfDay() } } }),
    prisma.contact.count({ where: { ...vis, assignedToId: null, leadStage: { in: OPEN_STAGES } } }),
    prisma.contact.count({ where: { ...vis, lastContactedAt: range } }),
    prisma.contact.count({ where: { ...vis, createdAt: range } }),
    prisma.activity.count({ where: { type: 'STAGE_CHANGE', createdAt: range, metadata: { path: ['to'], equals: 'BOOKED' }, contact: vis } }),
    prisma.activity.count({ where: { type: 'STAGE_CHANGE', createdAt: range, metadata: { path: ['to'], equals: 'LOST' }, contact: vis } }),
    prisma.task.count({ where: { AND: [taskVisibility(ctx), { status: 'OPEN', type: 'SITE_VISIT', dueAt: { gte: new Date() } }] } }),
    prisma.contact.groupBy({ by: ['source'], where: { ...vis, createdAt: range }, _count: { _all: true } }),
    prisma.contact.groupBy({ by: ['projectId'], where: { ...vis, createdAt: range }, _count: { _all: true } }),
    prisma.contact.groupBy({ by: ['leadStage'], where: vis, _count: { _all: true } }),
  ]);
  const projects = await prisma.project.findMany({ where: { id: { in: byProject.map((g) => g.projectId).filter(Boolean) } }, select: { id: true, name: true } });

  let salespeople = null;
  if (team) {
    const members = await basePrisma.membership.findMany({ where: { workspaceId: ctx.workspaceId }, include: { user: { select: { id: true, name: true, email: true } } } });
    const [acts, overdueTasks, assigned] = await Promise.all([
      prisma.activity.groupBy({ by: ['actorUserId', 'type'], where: { createdAt: range, actorUserId: { not: null } }, _count: { _all: true } }),
      prisma.task.groupBy({ by: ['assignedToId'], where: { status: 'OPEN', dueAt: { lt: new Date() } }, _count: { _all: true } }),
      prisma.contact.groupBy({ by: ['assignedToId'], where: { leadStage: { in: OPEN_STAGES }, mergedIntoId: null }, _count: { _all: true } }),
    ]);
    salespeople = members.map((m) => {
      const mine = acts.filter((a) => a.actorUserId === m.userId);
      const n = (t) => mine.filter((a) => t.includes(a.type)).reduce((s, a) => s + a._count._all, 0);
      return {
        userId: m.userId, name: m.user.name || m.user.email, role: m.role,
        openLeads: assigned.find((a) => a.assignedToId === m.userId)?._count._all || 0,
        calls: n(['CALL']), notes: n(['NOTE']), stageChanges: n(['STAGE_CHANGE']), followUpsDone: n(['TASK_DONE', 'SITE_VISIT']),
        overdueTasks: overdueTasks.find((o) => o.assignedToId === m.userId)?._count._all || 0,
      };
    });
  }

  const f = (filter) => ({ filter });
  res.json({
    range: { from: fromIso, to: toIso },
    scope: can(ctx, PERMISSIONS.LEADS_VIEW_ALL) ? 'workspace' : 'mine',
    metrics: {
      newToday: { value: newToday, ...f({ from: startOfDay().toISOString() }) },
      activeLeads: { value: activeLeads, ...f({ open: 'true' }) },
      followUpDue: { value: followUpDue, ...f({ followUp: 'due' }) },
      unassigned: { value: unassigned, ...f({ assignedTo: 'unassigned', open: 'true' }) },
      newInRange: { value: newInRange, ...f({ from: fromIso, to: toIso }) },
      contactedInRange: { value: contactedInRange },
      bookedInRange: { value: bookedInRange, ...f({ stage: 'BOOKED' }) },
      lostInRange: { value: lostInRange, ...f({ stage: 'LOST' }) },
      upcomingSiteVisits: { value: visitsUpcoming },
    },
    pipeline: STAGES.map((s) => ({ stage: s, count: byStage.find((g) => g.leadStage === s)?._count._all || 0, filter: { stage: s } })),
    sources: bySource.map((g) => ({ source: g.source, count: g._count._all, filter: { source: g.source, from: fromIso, to: toIso } })).sort((a, b) => b.count - a.count),
    projects: byProject.map((g) => ({ projectId: g.projectId, name: projects.find((p) => p.id === g.projectId)?.name || 'No project', count: g._count._all, filter: { projectId: g.projectId || 'none', from: fromIso, to: toIso } })).sort((a, b) => b.count - a.count),
    salespeople,
  });
}));

export default router;
