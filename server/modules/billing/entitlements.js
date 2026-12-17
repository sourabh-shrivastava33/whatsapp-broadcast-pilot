import { basePrisma } from '../../db.js';
import { effectiveLimits, getPlan } from '../../config/plans.js';
import { HttpError } from '../../lib/http.js';
import { OPEN_STAGES } from '../leads/constants.js';

const period = () => new Date().toISOString().slice(0, 7);

export async function getUsage(workspaceId) {
  const [sub, seats, activeLeads, projects, aiRequests, aiIn, aiOut, waOut] = await Promise.all([
    basePrisma.subscription.findUnique({ where: { workspaceId } }),
    basePrisma.membership.count({ where: { workspaceId } }),
    basePrisma.contact.count({ where: { workspaceId, leadStage: { in: OPEN_STAGES }, mergedIntoId: null } }),
    basePrisma.project.count({ where: { workspaceId, status: 'ACTIVE' } }),
    ...['AI_REQUEST', 'AI_INPUT_TOKENS', 'AI_OUTPUT_TOKENS', 'WA_MESSAGE_OUT'].map((metric) =>
      basePrisma.usageRecord.aggregate({ where: { workspaceId, period: period(), metric }, _sum: { quantity: true } })
        .then((r) => r._sum.quantity || 0)),
  ]);
  const limits = effectiveLimits(sub);
  return {
    period: period(),
    plan: getPlan(sub?.planId || 'free'),
    subscription: sub,
    limits,
    usage: { seats, activeLeads, projects, aiActions: aiRequests, aiInputTokens: aiIn, aiOutputTokens: aiOut, whatsappMessagesSent: waOut },
  };
}

/** Throw 402 with an upgrade hint when a limit would be exceeded. */
export async function assertWithinLimit(workspaceId, key, adding = 1) {
  const { limits, usage } = await getUsage(workspaceId);
  const map = { seats: 'seats', activeLeads: 'activeLeads', projects: 'projects', aiActions: 'aiActionsPerMonth' };
  const limit = limits[map[key]];
  if (limit != null && usage[key] + adding > limit) {
    throw new HttpError(402, `Your plan allows ${limit} ${key === 'aiActions' ? 'AI actions this month' : key.replace(/([A-Z])/g, ' $1').toLowerCase()}. Upgrade to add more.`, 'PLAN_LIMIT', { key, limit, used: usage[key] });
  }
}
