import { prisma, basePrisma } from '../../db.js';
import { hasPermission, PERMISSIONS } from '../../constants/permissions.js';
import { normalizePhone, phoneTail } from '../../lib/phone.js';
import { HttpError, badRequest, notFound, forbidden, conflict } from '../../lib/http.js';
import { trackActivation } from '../activation/activation.service.js';
import { STAGES, OPEN_STAGES } from './constants.js';
import { getIO } from '../../socket.js';

/** Request context passed to every service call. */
export const ctxFromReq = (req) => ({
  workspaceId: req.workspaceId,
  userId: req.user.id,
  role: req.membership.role,
});

export const can = (ctx, perm) => hasPermission(ctx.role, perm);

/**
 * Leads a user may see. Owners/admins see everything; salespeople see leads assigned to them
 * plus unassigned leads (so they can pick up new enquiries).
 */
/** True when this user may see the given lead record. */
export function canSeeLead(ctx, lead) {
  return can(ctx, PERMISSIONS.LEADS_VIEW_ALL) || !lead.assignedToId || lead.assignedToId === ctx.userId;
}

export function visibilityWhere(ctx) {
  const base = { mergedIntoId: null };
  if (can(ctx, PERMISSIONS.LEADS_VIEW_ALL)) return base;
  return { ...base, OR: [{ assignedToId: ctx.userId }, { assignedToId: null }] };
}

export const LEAD_LIST_SELECT = {
  id: true, name: true, phone: true, email: true, leadStage: true, temperature: true, source: true,
  budgetMin: true, budgetMax: true, preferredLocation: true, propertyType: true,
  nextFollowUpAt: true, lastContactedAt: true, lastMessageAt: true, unreadCount: true,
  createdAt: true, updatedAt: true, needsHuman: true, optInStatus: true, isBlocklisted: true,
  assignedTo: { select: { id: true, name: true, email: true } },
  project: { select: { id: true, name: true } },
};

export async function logActivity(ctx, contactId, type, body = null, metadata = null, { system = false } = {}) {
  return prisma.activity.create({
    data: { contactId, type, body, metadata, actorUserId: system ? null : ctx.userId },
  });
}

/** Load a lead the caller may see, or throw 404 (never 403, to avoid confirming existence). */
export async function getVisibleLead(ctx, id, include) {
  const lead = await prisma.contact.findFirst({ where: { id, ...visibilityWhere(ctx) }, include });
  if (!lead) throw notFound('Lead');
  return lead;
}

function startOfDay(d = new Date()) { const x = new Date(d); x.setHours(0, 0, 0, 0); return x; }
function endOfDay(d = new Date()) { const x = new Date(d); x.setHours(23, 59, 59, 999); return x; }

export function buildListWhere(ctx, q = {}) {
  const and = [visibilityWhere(ctx), { status: { not: 'merged' } }];
  if (q.q) {
    const term = String(q.q).trim().slice(0, 100);
    const digits = term.replace(/\D/g, '');
    const or = [
      { name: { contains: term, mode: 'insensitive' } },
      { email: { contains: term, mode: 'insensitive' } },
    ];
    if (digits.length >= 3) or.push({ phone: { contains: digits } });
    and.push({ OR: or });
  }
  if (q.stage) and.push({ leadStage: { in: String(q.stage).split(',').filter((s) => STAGES.includes(s)) } });
  if (q.open === 'true') and.push({ leadStage: { in: OPEN_STAGES } });
  if (q.source) and.push({ source: { in: String(q.source).split(',') } });
  if (q.projectId) and.push({ projectId: q.projectId === 'none' ? null : q.projectId });
  if (q.temperature) and.push({ temperature: q.temperature });
  if (q.assignedTo === 'me') and.push({ assignedToId: ctx.userId });
  else if (q.assignedTo === 'unassigned') and.push({ assignedToId: null });
  else if (q.assignedTo) and.push({ assignedToId: q.assignedTo });
  const now = new Date();
  if (q.followUp === 'today') and.push({ nextFollowUpAt: { gte: startOfDay(), lte: endOfDay() } });
  else if (q.followUp === 'overdue') and.push({ nextFollowUpAt: { lt: now } }, { leadStage: { in: OPEN_STAGES } });
  else if (q.followUp === 'due') and.push({ nextFollowUpAt: { lte: endOfDay() } }, { leadStage: { in: OPEN_STAGES } });
  else if (q.followUp === 'none') and.push({ nextFollowUpAt: null }, { leadStage: { in: OPEN_STAGES } });
  if (q.uncontacted === 'true') and.push({ lastContactedAt: null, leadStage: 'NEW' });
  if (q.from || q.to) {
    const createdAt = {};
    if (q.from) createdAt.gte = new Date(q.from);
    if (q.to) createdAt.lte = new Date(q.to);
    if (Object.values(createdAt).some((d) => Number.isNaN(d.getTime()))) throw badRequest('Invalid date filter');
    and.push({ createdAt });
  }
  return { AND: and };
}

const SORTS = {
  recent: [{ createdAt: 'desc' }],
  updated: [{ updatedAt: 'desc' }],
  followUp: [{ nextFollowUpAt: { sort: 'asc', nulls: 'last' } }, { createdAt: 'desc' }],
  name: [{ name: 'asc' }],
  activity: [{ lastMessageAt: { sort: 'desc', nulls: 'last' } }, { updatedAt: 'desc' }],
};

export async function listLeads(ctx, q, { take, skip }) {
  const where = buildListWhere(ctx, q);
  const [items, total] = await Promise.all([
    prisma.contact.findMany({ where, select: LEAD_LIST_SELECT, orderBy: SORTS[q.sort] || SORTS.recent, take, skip }),
    prisma.contact.count({ where }),
  ]);
  return { items, total };
}

async function assertMember(ctx, userId) {
  if (!userId) return null;
  const m = await basePrisma.membership.findUnique({
    where: { userId_workspaceId: { userId, workspaceId: ctx.workspaceId } },
  });
  if (!m) throw badRequest('That person is not a member of this workspace');
  return m;
}

async function assertProject(projectId) {
  if (!projectId) return null;
  const p = await prisma.project.findUnique({ where: { id: projectId } });
  if (!p) throw badRequest('Project not found');
  return p;
}

async function assertUnit(unitId, projectId) {
  if (!unitId) return null;
  const u = await prisma.unit.findUnique({ where: { id: unitId } });
  if (!u || (projectId && u.projectId !== projectId)) throw badRequest('Unit not found in that project');
  return u;
}

/**
 * Create a lead. Duplicate phone in the same workspace => 409 with the existing lead id, so the
 * UI can open it instead of silently creating a second record.
 */
export async function createLead(ctx, input, { source = 'MANUAL', system = false } = {}) {
  const phone = normalizePhone(input.phone);
  if (!phone) throw badRequest('Enter a valid phone number', [{ path: 'phone', message: 'Invalid phone number' }]);

  const existing = await prisma.contact.findUnique({ where: { workspaceId_phone: { workspaceId: ctx.workspaceId, phone } } });
  if (existing) {
    // Only reveal which lead it is to someone allowed to see it.
    if (system || canSeeLead(ctx, existing)) throw conflict('A lead with this phone number already exists', { existingLeadId: existing.id, name: existing.name });
    throw conflict('A teammate already has a lead with this phone number. Ask your admin to assign it to you.');
  }

  let assignedToId = input.assignedToId ?? null;
  if (assignedToId === 'me') assignedToId = ctx.userId;
  if (assignedToId && assignedToId !== ctx.userId && !can(ctx, PERMISSIONS.LEADS_ASSIGN)) {
    throw forbidden('Only admins can assign leads to other people');
  }
  // Manually created leads default to their creator (pass assignedToId: null to leave unassigned).
  if (!system && input.assignedToId === undefined) assignedToId = ctx.userId;
  await assertMember(ctx, assignedToId);
  await assertProject(input.projectId);
  await assertUnit(input.unitId, input.projectId);

  const lead = await prisma.contact.create({
    data: {
      name: input.name?.trim() || 'Unknown',
      phone,
      email: input.email?.toLowerCase() || null,
      source: input.source || source,
      sourceDetail: input.sourceDetail || null,
      budgetMin: input.budgetMin ?? null,
      budgetMax: input.budgetMax ?? null,
      preferredLocation: input.preferredLocation || null,
      propertyType: input.propertyType || null,
      projectId: input.projectId || null,
      unitId: input.unitId || null,
      notes: input.notes || null,
      assignedToId,
      nextFollowUpAt: input.nextFollowUpAt ? new Date(input.nextFollowUpAt) : null,
      leadStage: 'NEW',
      stageChangedAt: new Date(),
      tags: input.tags || [],
    },
    select: LEAD_LIST_SELECT,
  });

  await logActivity(ctx, lead.id, 'CREATED', null, { source: lead.source, sourceDetail: input.sourceDetail || null }, { system });
  if (input.notes) await logActivity(ctx, lead.id, 'NOTE', input.notes, null, { system });
  if (input.consent) await recordConsent(ctx, lead.id, input.consent, { system });
  if (input.nextFollowUpAt) {
    await prisma.task.create({
      data: {
        contactId: lead.id, assignedToId, createdById: system ? null : ctx.userId,
        type: 'FOLLOW_UP', title: `Follow up with ${lead.name}`, dueAt: new Date(input.nextFollowUpAt),
      },
    });
  }
  trackActivation(ctx.workspaceId, 'FIRST_LEAD', system ? null : ctx.userId);
  getIO().emit('lead_created', { id: lead.id });
  return lead;
}

/** Append a consent change and mirror the latest state on the lead. */
export async function recordConsent(ctx, contactId, { channel = 'WHATSAPP', action, source, purpose, evidence }, { system = false } = {}) {
  if (!['OPT_IN', 'OPT_OUT'].includes(action)) throw badRequest('Invalid consent action');
  const now = new Date();
  await prisma.consentEvent.create({
    data: { contactId, channel, action, source, purpose: purpose || null, evidence: evidence || null, actorUserId: system ? null : ctx.userId },
  });
  if (channel === 'WHATSAPP') {
    await prisma.contact.update({
      where: { id: contactId },
      data: action === 'OPT_IN'
        ? { optInStatus: 'opted_in', optInMethod: source.toLowerCase(), optInTimestamp: now }
        : { optInStatus: 'opted_out', optOutTimestamp: now, optOutReason: source },
    });
  }
  await logActivity(ctx, contactId, 'CONSENT', `${channel} ${action === 'OPT_IN' ? 'opt-in' : 'opt-out'} (${source.toLowerCase().replace(/_/g, ' ')})`, { channel, action, source }, { system });
}

const EDITABLE = ['name', 'email', 'budgetMin', 'budgetMax', 'preferredLocation', 'propertyType', 'projectId', 'unitId', 'notes', 'temperature', 'sourceDetail', 'tags'];

export async function updateLead(ctx, id, patch) {
  const lead = await getVisibleLead(ctx, id);
  const data = {};
  for (const k of EDITABLE) if (k in patch) data[k] = patch[k] === '' ? null : patch[k];
  if ('email' in data && data.email) data.email = data.email.toLowerCase();
  if ('projectId' in data) await assertProject(data.projectId);
  if ('unitId' in data) await assertUnit(data.unitId, data.projectId ?? lead.projectId);
  if ('phone' in patch) {
    const phone = normalizePhone(patch.phone);
    if (!phone) throw badRequest('Enter a valid phone number');
    if (phone !== lead.phone) {
      const clash = await prisma.contact.findUnique({ where: { workspaceId_phone: { workspaceId: ctx.workspaceId, phone } } });
      if (clash) throw conflict('Another lead already has this phone number', canSeeLead(ctx, clash) ? { existingLeadId: clash.id } : undefined);
      data.phone = phone;
    }
  }
  const updated = await prisma.contact.update({ where: { id }, data, select: LEAD_LIST_SELECT });
  const changed = Object.keys(data).filter((k) => String(lead[k] ?? '') !== String(data[k] ?? ''));
  if (changed.length) await logActivity(ctx, id, 'SYSTEM', `Updated ${changed.join(', ')}`, { fields: changed });
  return updated;
}

export async function changeStage(ctx, id, stage, { lostReason } = {}) {
  if (!STAGES.includes(stage)) throw badRequest('Unknown stage');
  const lead = await getVisibleLead(ctx, id);
  if (lead.leadStage === stage) return lead;
  if (stage === 'LOST' && !lostReason) throw badRequest('Choose a reason for marking this lead lost');
  const now = new Date();
  const updated = await prisma.contact.update({
    where: { id },
    data: {
      leadStage: stage,
      stageChangedAt: now,
      lostReason: stage === 'LOST' ? lostReason : null,
      ...(stage === 'CONTACTED' && !lead.lastContactedAt ? { lastContactedAt: now } : {}),
    },
    select: LEAD_LIST_SELECT,
  });
  await logActivity(ctx, id, 'STAGE_CHANGE', stage === 'LOST' ? lostReason : null, { from: lead.leadStage, to: stage });
  if (['BOOKED', 'LOST'].includes(stage)) {
    // Closed leads should not keep nagging anyone.
    await prisma.task.updateMany({ where: { contactId: id, status: 'OPEN', type: 'FOLLOW_UP' }, data: { status: 'CANCELLED' } });
    await recomputeNextFollowUp(id);
  }
  getIO().emit('lead_updated', { id });
  return updated;
}

/** Assign leads. Admins can assign to anyone; salespeople can only claim unassigned leads. */
export async function assignLeads(ctx, ids, assignedToId) {
  if (!Array.isArray(ids) || ids.length === 0 || ids.length > 500) throw badRequest('Select between 1 and 500 leads');
  if (assignedToId === 'me') assignedToId = ctx.userId;
  const isAdmin = can(ctx, PERMISSIONS.LEADS_ASSIGN);
  if (!isAdmin && assignedToId !== ctx.userId) throw forbidden('Only admins can assign leads to other people');
  await assertMember(ctx, assignedToId);
  const leads = await prisma.contact.findMany({ where: { id: { in: ids }, ...visibilityWhere(ctx) }, select: { id: true, assignedToId: true } });
  if (leads.length !== ids.length) throw notFound('One or more leads');
  if (!isAdmin && leads.some((l) => l.assignedToId && l.assignedToId !== ctx.userId)) {
    throw forbidden('You can only claim unassigned leads');
  }
  const assignee = assignedToId ? await basePrisma.user.findUnique({ where: { id: assignedToId }, select: { name: true, email: true } }) : null;
  await prisma.contact.updateMany({ where: { id: { in: ids } }, data: { assignedToId: assignedToId || null } });
  await prisma.task.updateMany({ where: { contactId: { in: ids }, status: 'OPEN' }, data: { assignedToId: assignedToId || null } });
  await prisma.activity.createMany({
    data: leads.map((l) => ({
      contactId: l.id, type: 'ASSIGNMENT', actorUserId: ctx.userId,
      body: assignee ? `Assigned to ${assignee.name || assignee.email}` : 'Unassigned',
      metadata: { from: l.assignedToId, to: assignedToId || null },
    })),
  });
  getIO().emit('lead_updated', { ids });
  return { updated: leads.length };
}

export async function addNote(ctx, id, body) {
  await getVisibleLead(ctx, id);
  if (!body?.trim()) throw badRequest('Note cannot be empty');
  return logActivity(ctx, id, 'NOTE', body.trim().slice(0, 5000));
}

/**
 * Log a call the salesperson made. A logged human contact moves a NEW lead to CONTACTED
 * (a human action, recorded in the timeline), and updates lastContactedAt.
 */
export async function logCall(ctx, id, { outcome, notes }) {
  const lead = await getVisibleLead(ctx, id);
  const now = new Date();
  const advance = lead.leadStage === 'NEW' && outcome !== 'NO_ANSWER';
  await prisma.contact.update({
    where: { id },
    data: { lastContactedAt: now, ...(advance ? { leadStage: 'CONTACTED', stageChangedAt: now } : {}) },
  });
  await logActivity(ctx, id, 'CALL', notes || null, { outcome });
  if (advance) await logActivity(ctx, id, 'STAGE_CHANGE', null, { from: 'NEW', to: 'CONTACTED', reason: 'call_logged' });
  return { advancedTo: advance ? 'CONTACTED' : null };
}

export async function recomputeNextFollowUp(contactId) {
  const next = await prisma.task.findFirst({
    where: { contactId, status: 'OPEN' }, orderBy: { dueAt: 'asc' }, select: { dueAt: true },
  });
  await prisma.contact.update({ where: { id: contactId }, data: { nextFollowUpAt: next?.dueAt ?? null } });
}

export async function getLeadDetail(ctx, id) {
  const lead = await getVisibleLead(ctx, id, {
    assignedTo: { select: { id: true, name: true, email: true } },
    project: { select: { id: true, name: true, slug: true, isPublic: true, brochureUrl: true } },
    unit: { select: { id: true, label: true, type: true, price: true, status: true } },
  });
  const [tasks, activities, consent, messageCount] = await Promise.all([
    prisma.task.findMany({ where: { contactId: id, status: 'OPEN' }, orderBy: { dueAt: 'asc' } }),
    prisma.activity.findMany({ where: { contactId: id }, orderBy: { createdAt: 'desc' }, take: 100 }),
    prisma.consentEvent.findMany({ where: { contactId: id }, orderBy: { createdAt: 'desc' }, take: 20 }),
    prisma.chatMessage.count({ where: { contactId: id } }),
  ]);
  const actorIds = [...new Set(activities.map((a) => a.actorUserId).filter(Boolean))];
  const actors = actorIds.length
    ? await basePrisma.user.findMany({ where: { id: { in: actorIds } }, select: { id: true, name: true, email: true } })
    : [];
  const byId = Object.fromEntries(actors.map((a) => [a.id, a.name || a.email]));
  const { aiSessionState, qualificationData, ...safe } = lead;
  const isWindowOpen = Boolean(lead.lastReplyAt && Date.now() - new Date(lead.lastReplyAt).getTime() < 24 * 3600 * 1000);
  return {
    ...safe,
    qualification: qualificationData || null,
    isWindowOpen,
    messageCount,
    tasks,
    consent,
    activities: activities.map((a) => ({ ...a, actorName: a.actorUserId ? byId[a.actorUserId] || 'Teammate' : 'System' })),
  };
}

export async function deleteLeads(ctx, ids) {
  if (!can(ctx, PERMISSIONS.LEADS_DELETE)) throw forbidden();
  const { count } = await prisma.contact.deleteMany({ where: { id: { in: ids } } });
  return { deleted: count };
}

export async function bulkStage(ctx, ids, stage, lostReason) {
  if (!Array.isArray(ids) || !ids.length || ids.length > 500) throw badRequest('Select between 1 and 500 leads');
  let updated = 0;
  for (const id of ids) {
    await changeStage(ctx, id, stage, { lostReason });
    updated++;
  }
  return { updated };
}

/**
 * Possible duplicates for human review: same email on different records, or same last-10 phone
 * digits stored in different formats. Exact phone duplicates cannot exist (unique constraint).
 */
export async function findDuplicates(ctx) {
  const leads = await prisma.contact.findMany({
    where: { ...visibilityWhere(ctx), status: { not: 'merged' } },
    select: { id: true, name: true, phone: true, email: true, createdAt: true, leadStage: true, source: true },
    take: 10000,
  });
  const groups = new Map();
  const add = (key, lead) => { if (!groups.has(key)) groups.set(key, []); groups.get(key).push(lead); };
  for (const l of leads) {
    if (l.email) add(`email:${l.email.toLowerCase()}`, l);
    const tail = phoneTail(l.phone);
    if (tail.length === 10) add(`phone:${tail}`, l);
  }
  const seen = new Set();
  const out = [];
  for (const [key, list] of groups) {
    if (list.length < 2) continue;
    const sig = list.map((l) => l.id).sort().join(',');
    if (seen.has(sig)) continue;
    seen.add(sig);
    out.push({ reason: key.startsWith('email') ? 'Same email' : 'Same phone number', leads: list });
  }
  return out;
}

/**
 * Merge `secondaryId` into `primaryId` in one transaction. Conversation, timeline, tasks and consent
 * move to the primary; empty fields on the primary are filled from the secondary; the secondary is
 * kept (status=merged, mergedIntoId) for traceability rather than deleted.
 */
export async function mergeLeads(ctx, primaryId, secondaryId) {
  if (!can(ctx, PERMISSIONS.LEADS_DELETE)) throw forbidden('Only admins can merge leads');
  if (primaryId === secondaryId) throw badRequest('Choose two different leads');
  const [a, b] = await Promise.all([getVisibleLead(ctx, primaryId), getVisibleLead(ctx, secondaryId)]);
  const fill = {};
  for (const k of ['email', 'budgetMin', 'budgetMax', 'preferredLocation', 'propertyType', 'projectId', 'unitId', 'assignedToId', 'temperature', 'lastContactedAt', 'lastReplyAt', 'lastMessageAt']) {
    if (a[k] == null && b[k] != null) fill[k] = b[k];
  }
  if (b.notes) fill.notes = [a.notes, b.notes].filter(Boolean).join('\n---\n');
  const ws = ctx.workspaceId;
  await basePrisma.$transaction([
    basePrisma.chatMessage.updateMany({ where: { workspaceId: ws, contactId: b.id }, data: { contactId: a.id } }),
    basePrisma.activity.updateMany({ where: { workspaceId: ws, contactId: b.id }, data: { contactId: a.id } }),
    basePrisma.task.updateMany({ where: { workspaceId: ws, contactId: b.id }, data: { contactId: a.id } }),
    basePrisma.consentEvent.updateMany({ where: { workspaceId: ws, contactId: b.id }, data: { contactId: a.id } }),
    basePrisma.messageLog.updateMany({ where: { workspaceId: ws, contactId: b.id }, data: { contactId: a.id } }),
    basePrisma.contact.update({ where: { id: a.id }, data: fill }),
    basePrisma.contact.update({ where: { id: b.id }, data: { status: 'merged', mergedIntoId: a.id, assignedToId: null } }),
    basePrisma.activity.create({
      data: { workspaceId: ws, contactId: a.id, type: 'MERGE', actorUserId: ctx.userId, body: `Merged ${b.name} (${b.phone})`, metadata: { mergedLeadId: b.id } },
    }),
  ]);
  await recomputeNextFollowUp(a.id);
  return getLeadDetail(ctx, a.id);
}

export { HttpError };
