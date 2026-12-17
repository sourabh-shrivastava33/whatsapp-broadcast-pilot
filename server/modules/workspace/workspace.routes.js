import express from 'express';
import { z } from 'zod';
import { basePrisma } from '../../db.js';
import { ah, parse, HttpError, notFound, forbidden } from '../../lib/http.js';
import { requirePermission, requireRole } from '../../middleware/rbac.js';
import { PERMISSIONS, ROLES, isRoleAtLeast, ROLE_LABELS } from '../../constants/permissions.js';
import { getSettings, DEFAULT_SETTINGS } from './settings.js';
import { randomToken, sha256 } from '../../lib/crypto.js';
import { sendMail, isEmailConfigured } from '../../lib/mailer.js';
import { APP_URL } from '../../config/env.js';
import { assertWithinLimit } from '../billing/entitlements.js';
import { trackActivation, getActivation } from '../activation/activation.service.js';
import { protect } from '../auth/auth.middleware.js';
import { logger } from '../../logger.js';

const router = express.Router();
const INVITE_TTL_MS = 7 * 24 * 3600 * 1000;

const view = (w, role) => ({
  id: w.id, name: w.name, businessType: w.businessType, city: w.city, phone: w.phone, isDemo: w.isDemo,
  settings: getSettings(w), onboarding: w.onboarding || { completedSteps: [], dismissed: false }, role,
});

router.get('/', requirePermission(PERMISSIONS.WORKSPACE_VIEW), ah(async (req, res) => {
  const w = await basePrisma.workspace.findUnique({ where: { id: req.workspaceId } });
  res.json({ ...view(w, req.membership.role), activation: await getActivation(w.id), roleLabels: ROLE_LABELS });
}));

router.patch('/', requirePermission(PERMISSIONS.WORKSPACE_EDIT), ah(async (req, res) => {
  const body = parse(z.object({
    name: z.string().trim().min(1).max(120).optional(),
    businessType: z.enum(['BROKER', 'BROKERAGE', 'CHANNEL_PARTNER', 'DEVELOPER']).optional(),
    city: z.string().trim().max(80).optional(),
    phone: z.string().trim().max(20).optional(),
    settings: z.object({
      newLeadFirstContactHours: z.number().int().min(1).max(72).optional(),
      inactiveLeadDays: z.number().int().min(2).max(60).optional(),
      dailySummary: z.boolean().optional(),
      aiEnabled: z.boolean().optional(),
      aiAutoReply: z.boolean().optional(),
    }).optional(),
  }), req.body);
  const current = await basePrisma.workspace.findUnique({ where: { id: req.workspaceId } });
  const { settings, ...rest } = body;
  if (settings?.aiAutoReply && req.membership.role !== ROLES.OWNER) throw forbidden('Only the owner can turn on automatic AI replies');
  const w = await basePrisma.workspace.update({
    where: { id: req.workspaceId },
    data: { ...rest, ...(settings ? { settings: { ...DEFAULT_SETTINGS, ...(current.settings || {}), ...settings } } : {}) },
  });
  if (settings) logger.audit('WORKSPACE_SETTINGS_CHANGED', 'Workspace', w.id, { changed: Object.keys(settings) });
  res.json(view(w, req.membership.role));
}));

/**
 * Permanently delete the workspace and all its data (leads, chats, projects, tasks, consent records).
 * Owner only; the owner must type the workspace name. Paid plans must be cancelled first so billing
 * never continues for a deleted workspace. An audit entry (ids only, no customer data) is kept.
 */
router.delete('/', requireRole(ROLES.OWNER), ah(async (req, res) => {
  const body = parse(z.object({ confirmName: z.string().max(120) }), req.body);
  const w = await basePrisma.workspace.findUnique({ where: { id: req.workspaceId }, include: { subscription: true } });
  if (body.confirmName.trim() !== w.name) throw new HttpError(400, 'Type the workspace name exactly to confirm', 'CONFIRMATION_MISMATCH');
  const sub = w.subscription;
  // Any provider subscription not confirmed cancelled could still charge the customer.
  if (sub && ((sub.providerSubscriptionId && sub.status !== 'CANCELLED') || (sub.planId !== 'free' && sub.status !== 'CANCELLED'))) {
    throw new HttpError(409, 'Cancel your paid plan before deleting the workspace', 'ACTIVE_SUBSCRIPTION');
  }
  await basePrisma.workspace.delete({ where: { id: w.id } });
  logger.audit('WORKSPACE_DELETED', 'Workspace', w.id, { workspaceId: null, deletedWorkspaceId: w.id });
  res.status(204).end();
}));

/** Onboarding progress: steps can be completed or skipped and revisited later. */
router.post('/onboarding', requirePermission(PERMISSIONS.WORKSPACE_VIEW), ah(async (req, res) => {
  const body = parse(z.object({ step: z.string().max(40).optional(), dismissed: z.boolean().optional() }), req.body);
  const w = await basePrisma.workspace.findUnique({ where: { id: req.workspaceId } });
  const ob = w.onboarding || { completedSteps: [], dismissed: false };
  if (body.step && !ob.completedSteps.includes(body.step)) ob.completedSteps.push(body.step);
  if (body.dismissed != null) ob.dismissed = body.dismissed;
  const updated = await basePrisma.workspace.update({ where: { id: w.id }, data: { onboarding: ob } });
  res.json(updated.onboarding);
}));

// ─── Team invitations ────────────────────────────────────────────

router.get('/invitations', requirePermission(PERMISSIONS.MEMBERS_VIEW), ah(async (req, res) => {
  const invites = await basePrisma.invitation.findMany({
    where: { workspaceId: req.workspaceId, acceptedAt: null, revokedAt: null, expiresAt: { gt: new Date() } },
    orderBy: { createdAt: 'desc' },
  });
  res.json(invites.map(({ tokenHash, ...i }) => i));
}));

/**
 * Invite by email. Returns a join link the admin can also share on WhatsApp. The invitee must
 * sign in (or sign up) with the same email to accept.
 */
router.post('/invitations', requirePermission(PERMISSIONS.MEMBERS_MANAGE), ah(async (req, res) => {
  const body = parse(z.object({
    email: z.string().trim().toLowerCase().email().max(254),
    role: z.enum([ROLES.ADMIN, ROLES.MEMBER, ROLES.VIEWER]).default(ROLES.MEMBER),
  }), req.body);
  if (!isRoleAtLeast(req.membership.role, body.role)) throw forbidden('You cannot invite someone with a higher role than yours');
  const pending = await basePrisma.invitation.count({ where: { workspaceId: req.workspaceId, acceptedAt: null, revokedAt: null, expiresAt: { gt: new Date() } } });
  await assertWithinLimit(req.workspaceId, 'seats', 1 + pending);
  const existingUser = await basePrisma.user.findUnique({ where: { email: body.email } });
  if (existingUser && await basePrisma.membership.findUnique({ where: { userId_workspaceId: { userId: existingUser.id, workspaceId: req.workspaceId } } })) {
    throw new HttpError(409, 'This person is already in your team', 'ALREADY_MEMBER');
  }
  const token = randomToken();
  const invite = await basePrisma.invitation.create({
    data: { workspaceId: req.workspaceId, email: body.email, role: body.role, tokenHash: sha256(token), invitedById: req.user.id, expiresAt: new Date(Date.now() + INVITE_TTL_MS) },
  });
  const ws = await basePrisma.workspace.findUnique({ where: { id: req.workspaceId } });
  const link = `${APP_URL()}/join/${token}`;
  const mail = await sendMail({ to: body.email, subject: `You're invited to ${ws.name}`, text: `You have been invited to join ${ws.name} as ${ROLE_LABELS[body.role]}.\n\nAccept the invitation (valid 7 days):\n${link}` });
  trackActivation(req.workspaceId, 'FIRST_TEAM_INVITE', req.user.id);
  logger.audit('MEMBER_INVITED', 'Invitation', invite.id, { role: body.role });
  res.status(201).json({ id: invite.id, email: invite.email, role: invite.role, expiresAt: invite.expiresAt, link, emailed: mail.delivered, emailConfigured: isEmailConfigured() });
}));

router.delete('/invitations/:id', requirePermission(PERMISSIONS.MEMBERS_MANAGE), ah(async (req, res) => {
  const { count } = await basePrisma.invitation.updateMany({ where: { id: req.params.id, workspaceId: req.workspaceId, acceptedAt: null }, data: { revokedAt: new Date() } });
  if (!count) throw notFound('Invitation');
  res.status(204).end();
}));

export default router;

/** Public-ish invitation endpoints (mounted outside the tenancy middleware). */
export const invitationRouter = express.Router();

async function loadInvite(token) {
  const inv = await basePrisma.invitation.findUnique({ where: { tokenHash: sha256(token || '') }, include: { workspace: { select: { id: true, name: true } } } });
  if (!inv || inv.revokedAt || inv.acceptedAt || inv.expiresAt < new Date()) throw new HttpError(404, 'This invitation is invalid or has expired', 'INVALID_INVITE');
  return inv;
}

invitationRouter.get('/:token', ah(async (req, res) => {
  const inv = await loadInvite(req.params.token);
  res.json({ workspace: inv.workspace.name, email: inv.email, role: ROLE_LABELS[inv.role] });
}));

invitationRouter.post('/:token/accept', protect, ah(async (req, res) => {
  const inv = await loadInvite(req.params.token);
  const user = await basePrisma.user.findUnique({ where: { id: req.user.id } });
  if (user.email.toLowerCase() !== inv.email.toLowerCase()) {
    throw new HttpError(403, `This invitation is for ${inv.email}. Sign in with that email to accept it.`, 'INVITE_EMAIL_MISMATCH');
  }
  await basePrisma.$transaction([
    basePrisma.membership.upsert({
      where: { userId_workspaceId: { userId: user.id, workspaceId: inv.workspaceId } },
      update: {},
      create: { userId: user.id, workspaceId: inv.workspaceId, role: inv.role },
    }),
    basePrisma.invitation.update({ where: { id: inv.id }, data: { acceptedAt: new Date() } }),
  ]);
  logger.audit('INVITATION_ACCEPTED', 'Invitation', inv.id, { workspaceId: inv.workspaceId, actorUserId: user.id });
  res.json({ workspaceId: inv.workspaceId, workspace: inv.workspace.name });
}));
