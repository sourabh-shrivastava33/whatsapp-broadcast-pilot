import { basePrisma, prisma } from '../../db.js';
import { runAsTenant } from '../../context.js';
import { getSettings } from '../workspace/settings.js';
import { OPEN_STAGES } from '../leads/constants.js';
import { logger } from '../../logger.js';
import { getIO } from '../../socket.js';

const isoWeek = (d) => {
  const x = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  const day = x.getUTCDay() || 7; x.setUTCDate(x.getUTCDate() + 4 - day);
  const y = new Date(Date.UTC(x.getUTCFullYear(), 0, 1));
  return `${x.getUTCFullYear()}-W${Math.ceil(((x - y) / 86400000 + 1) / 7)}`;
};

async function createAutoTask(lead, key, title, type, dueAt) {
  try {
    const task = await prisma.task.create({
      data: { contactId: lead.id, assignedToId: lead.assignedToId, type, title, dueAt, source: 'AUTOMATION', automationKey: key },
    });
    await prisma.activity.create({ data: { contactId: lead.id, type: 'SYSTEM', body: `Reminder created: ${title}`, metadata: { automation: key.split(':')[0], taskId: task.id } } });
    const next = await prisma.task.findFirst({ where: { contactId: lead.id, status: 'OPEN' }, orderBy: { dueAt: 'asc' } });
    await prisma.contact.update({ where: { id: lead.id }, data: { nextFollowUpAt: next?.dueAt ?? null } });
    return task;
  } catch (err) {
    if (err.code === 'P2002') return null; // already created by an earlier sweep
    throw err;
  }
}

/**
 * Follow-up automation for one workspace. Idempotent (automationKey) and traceable (activity rows).
 * It only creates reminder tasks: it never changes owner, stage, or sends messages.
 */
export async function runFollowUpSweep(workspaceId, now = new Date()) {
  const ws = await basePrisma.workspace.findUnique({ where: { id: workspaceId } });
  if (!ws) return null;
  const s = getSettings(ws);
  return runAsTenant(workspaceId, async () => {
    const result = { firstContact: 0, inactive: 0 };

    // 1) New leads not contacted within N hours and with no open task.
    const cutoff = new Date(now.getTime() - s.newLeadFirstContactHours * 3600 * 1000);
    const uncontacted = await prisma.contact.findMany({
      where: { mergedIntoId: null, leadStage: 'NEW', lastContactedAt: null, createdAt: { lte: cutoff }, tasks: { none: { status: 'OPEN' } } },
      select: { id: true, name: true, assignedToId: true }, take: 500,
    });
    for (const lead of uncontacted) {
      if (await createAutoTask(lead, `first-contact:${lead.id}`, `Call new lead ${lead.name}`, 'CALL', now)) result.firstContact++;
    }

    // 2) Open leads with no follow-up scheduled and no activity for N days (once per week per lead).
    const quiet = new Date(now.getTime() - s.inactiveLeadDays * 24 * 3600 * 1000);
    const inactive = await prisma.contact.findMany({
      where: {
        mergedIntoId: null, leadStage: { in: OPEN_STAGES }, createdAt: { lte: quiet },
        tasks: { none: { status: 'OPEN' } },
        activities: { none: { createdAt: { gt: quiet } } },
        OR: [{ lastMessageAt: null }, { lastMessageAt: { lte: quiet } }],
      },
      select: { id: true, name: true, assignedToId: true }, take: 500,
    });
    for (const lead of inactive) {
      if (await createAutoTask(lead, `inactive:${lead.id}:${isoWeek(now)}`, `Re-engage ${lead.name} (no activity for ${s.inactiveLeadDays}+ days)`, 'FOLLOW_UP', now)) result.inactive++;
    }

    if (result.firstContact || result.inactive) getIO().emit('tasks_changed', result);
    return result;
  });
}

export async function runAllFollowUpSweeps(now = new Date()) {
  const workspaces = await basePrisma.workspace.findMany({ select: { id: true } });
  for (const w of workspaces) {
    try { await runFollowUpSweep(w.id, now); } catch (err) { logger.warn('Follow-up sweep failed', { workspaceId: w.id, error: err.message }); }
  }
}
