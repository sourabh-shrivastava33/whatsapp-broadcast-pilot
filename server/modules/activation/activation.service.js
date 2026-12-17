import { basePrisma } from '../../db.js';

export const ACTIVATION_EVENTS = [
  'FIRST_PROJECT', 'FIRST_LEAD', 'FIRST_IMPORT', 'FIRST_WHATSAPP_CONNECTION',
  'FIRST_CONVERSATION', 'FIRST_FOLLOW_UP_DONE', 'FIRST_TEAM_INVITE',
];

/**
 * Record a first-time activation milestone for a workspace. Idempotent; never throws.
 * Stores only the event name, workspace and user id (privacy-conscious: no lead data).
 */
export async function trackActivation(workspaceId, event, userId = null) {
  if (!workspaceId || !ACTIVATION_EVENTS.includes(event)) return;
  try {
    await basePrisma.activationEvent.create({ data: { workspaceId, event, userId } });
  } catch (err) {
    if (err?.code !== 'P2002') console.warn('[activation] failed', err.message);
  }
}

export async function getActivation(workspaceId) {
  const rows = await basePrisma.activationEvent.findMany({ where: { workspaceId } });
  const done = Object.fromEntries(rows.map((r) => [r.event, r.createdAt]));
  return ACTIVATION_EVENTS.map((e) => ({ event: e, completedAt: done[e] || null }));
}
