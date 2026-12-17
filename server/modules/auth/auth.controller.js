import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { z } from 'zod';
import { basePrisma as db } from '../../db.js';
import { getJwtSecret, IS_PRODUCTION, APP_URL } from '../../config/env.js';
import { sha256, randomToken } from '../../lib/crypto.js';
import { sendMail, isEmailConfigured } from '../../lib/mailer.js';
import { parse, HttpError } from '../../lib/http.js';
import { logger } from '../../logger.js';
import { slugify } from '../../lib/slug.js';

export const SESSION_TTL_SECONDS = 7 * 24 * 60 * 60; // 7 days; revocable via tokenVersion
const RESET_TTL_MS = 30 * 60 * 1000;
const VERIFY_TTL_MS = 3 * 24 * 60 * 60 * 1000;

export const cookieOptions = () => ({
  httpOnly: true,
  secure: IS_PRODUCTION,
  maxAge: SESSION_TTL_SECONDS * 1000,
  // Frontend and API are on different sites in the default deploy, so "none" is needed in production
  // for the cookie to be sent at all; CSRF is mitigated because state-changing requests require the
  // Authorization header or the X-Workspace-Id custom header (see auth.middleware.js).
  sameSite: IS_PRODUCTION ? 'none' : 'lax',
  path: '/',
});

const email = z.string().trim().toLowerCase().email('Enter a valid email address').max(254);
const password = z.string().min(8, 'Use at least 8 characters').max(128);

const registerSchema = z.object({
  email,
  password,
  name: z.string().trim().min(1, 'Enter your name').max(100),
  businessName: z.string().trim().max(120).optional(),
});
const loginSchema = z.object({ email, password: z.string().min(1).max(128) });

export function signSession(user) {
  return jwt.sign({ id: user.id, v: user.tokenVersion ?? 0 }, getJwtSecret(), {
    algorithm: 'HS256',
    expiresIn: SESSION_TTL_SECONDS,
    issuer: 'broker-crm',
    audience: 'broker-crm-app',
  });
}

const publicUser = (u) => ({ id: u.id, email: u.email, name: u.name, emailVerified: Boolean(u.emailVerifiedAt) });

export async function createWorkspaceForUser(tx, userId, name, extra = {}) {
  return tx.workspace.create({
    data: {
      name,
      slug: `${slugify(name)}-${randomToken(4).toLowerCase()}`,
      ...extra,
      memberships: { create: { userId, role: 'OWNER' } },
      subscription: { create: { planId: 'free', status: 'ACTIVE' } },
    },
  });
}

async function issueToken(userId, purpose, ttlMs) {
  const token = randomToken();
  await db.authToken.create({
    data: { userId, purpose, tokenHash: sha256(token), expiresAt: new Date(Date.now() + ttlMs) },
  });
  return token;
}

async function sendVerification(user) {
  const token = await issueToken(user.id, 'EMAIL_VERIFY', VERIFY_TTL_MS);
  return sendMail({
    to: user.email,
    subject: 'Confirm your email',
    text: `Hi ${user.name || ''},\n\nConfirm your email to secure your account:\n${APP_URL()}/verify-email?token=${token}\n\nIf you did not sign up, ignore this email.`,
  });
}

function startSession(res, user) {
  const token = signSession(user);
  res.cookie('token', token, cookieOptions());
  return token;
}

export const register = async (req, res) => {
  const body = parse(registerSchema, req.body);
  const existing = await db.user.findUnique({ where: { email: body.email } });
  if (existing) {
    // Generic message: do not confirm which emails have accounts beyond what signup inherently reveals.
    throw new HttpError(409, 'An account with this email already exists. Try signing in.', 'EMAIL_TAKEN');
  }
  const passwordHash = await bcrypt.hash(body.password, 12);
  const { user, workspace } = await db.$transaction(async (tx) => {
    const user = await tx.user.create({ data: { email: body.email, passwordHash, name: body.name } });
    const workspace = await createWorkspaceForUser(tx, user.id, body.businessName || `${body.name.split(' ')[0]}'s Brokerage`);
    return { user, workspace };
  });
  await sendVerification(user).catch(() => {});
  logger.audit('USER_REGISTERED', 'User', user.id, { workspaceId: workspace.id, actorUserId: user.id });
  const token = startSession(res, user);
  res.status(201).json({ user: publicUser(user), token, workspaceId: workspace.id });
};

export const login = async (req, res) => {
  const body = parse(loginSchema, req.body);
  const user = await db.user.findUnique({ where: { email: body.email } });
  // Always run bcrypt to keep timing similar for unknown emails.
  const ok = await bcrypt.compare(body.password, user?.passwordHash || '$2a$12$invalidinvalidinvalidinvalidinvalidinvalidinvalidinv');
  if (!user || !ok) throw new HttpError(401, 'Incorrect email or password', 'INVALID_CREDENTIALS');
  const token = startSession(res, user);
  res.json({ user: publicUser(user), token });
};

export const logout = async (req, res) => {
  res.clearCookie('token', { ...cookieOptions(), maxAge: undefined });
  res.json({ message: 'Logged out' });
};

/** Revoke every session of the current user (all devices). */
export const logoutAll = async (req, res) => {
  await db.user.update({ where: { id: req.user.id }, data: { tokenVersion: { increment: 1 } } });
  res.clearCookie('token', { ...cookieOptions(), maxAge: undefined });
  res.json({ message: 'Signed out on all devices' });
};

export const getMe = async (req, res) => {
  const user = await db.user.findUnique({ where: { id: req.user.id } });
  if (!user) throw new HttpError(401, 'Session expired', 'UNAUTHENTICATED');
  res.json({ ...publicUser(user), createdAt: user.createdAt, emailConfigured: isEmailConfigured() });
};

export const updateMe = async (req, res) => {
  const body = parse(z.object({ name: z.string().trim().min(1).max(100) }), req.body);
  const user = await db.user.update({ where: { id: req.user.id }, data: { name: body.name } });
  res.json(publicUser(user));
};

export const changePassword = async (req, res) => {
  const body = parse(z.object({ currentPassword: z.string().min(1), newPassword: password }), req.body);
  const user = await db.user.findUnique({ where: { id: req.user.id } });
  if (!user || !(await bcrypt.compare(body.currentPassword, user.passwordHash))) {
    throw new HttpError(400, 'Current password is incorrect', 'INVALID_PASSWORD');
  }
  const updated = await db.user.update({
    where: { id: user.id },
    data: { passwordHash: await bcrypt.hash(body.newPassword, 12), tokenVersion: { increment: 1 } },
  });
  const token = startSession(res, updated);
  res.json({ message: 'Password changed. Other devices were signed out.', token });
};

export const requestPasswordReset = async (req, res) => {
  const body = parse(z.object({ email }), req.body);
  const user = await db.user.findUnique({ where: { email: body.email } });
  if (user) {
    const token = await issueToken(user.id, 'PASSWORD_RESET', RESET_TTL_MS);
    await sendMail({
      to: user.email,
      subject: 'Reset your password',
      text: `Reset your password (valid for 30 minutes):\n${APP_URL()}/reset-password?token=${token}\n\nIf you did not ask for this, ignore this email.`,
    });
  }
  // Same response whether or not the account exists.
  res.json({
    message: 'If an account exists for that email, a reset link has been sent.',
    emailConfigured: isEmailConfigured(),
  });
};

async function consumeToken(token, purpose) {
  const row = await db.authToken.findUnique({ where: { tokenHash: sha256(token || '') } });
  if (!row || row.purpose !== purpose || row.usedAt || row.expiresAt < new Date()) {
    throw new HttpError(400, 'This link is invalid or has expired', 'INVALID_TOKEN');
  }
  const { count } = await db.authToken.updateMany({ where: { id: row.id, usedAt: null }, data: { usedAt: new Date() } });
  if (count !== 1) throw new HttpError(400, 'This link has already been used', 'INVALID_TOKEN');
  return row;
}

export const resetPassword = async (req, res) => {
  const body = parse(z.object({ token: z.string().min(10), password }), req.body);
  const row = await consumeToken(body.token, 'PASSWORD_RESET');
  await db.user.update({
    where: { id: row.userId },
    data: { passwordHash: await bcrypt.hash(body.password, 12), tokenVersion: { increment: 1 } },
  });
  logger.audit('PASSWORD_RESET', 'User', row.userId, { actorUserId: row.userId });
  res.json({ message: 'Password updated. Please sign in.' });
};

export const verifyEmail = async (req, res) => {
  const body = parse(z.object({ token: z.string().min(10) }), req.body);
  const row = await consumeToken(body.token, 'EMAIL_VERIFY');
  await db.user.update({ where: { id: row.userId }, data: { emailVerifiedAt: new Date() } });
  res.json({ message: 'Email confirmed' });
};

export const resendVerification = async (req, res) => {
  const user = await db.user.findUnique({ where: { id: req.user.id } });
  if (user.emailVerifiedAt) return res.json({ message: 'Email already confirmed' });
  const r = await sendVerification(user);
  res.json({ message: r.delivered ? 'Confirmation email sent' : 'Email delivery is not configured yet', delivered: r.delivered });
};

export const getWorkspaces = async (req, res) => {
  const memberships = await db.membership.findMany({
    where: { userId: req.user.id },
    include: { workspace: true },
    orderBy: { createdAt: 'asc' },
  });
  res.json(memberships.map((m) => ({
    id: m.workspace.id,
    name: m.workspace.name,
    slug: m.workspace.slug,
    isDemo: m.workspace.isDemo,
    businessType: m.workspace.businessType,
    city: m.workspace.city,
    onboarding: m.workspace.onboarding,
    role: m.role,
  })));
};

export const createWorkspace = async (req, res) => {
  const body = parse(z.object({ name: z.string().trim().min(1).max(120) }), req.body);
  const workspace = await db.$transaction((tx) => createWorkspaceForUser(tx, req.user.id, body.name));
  res.status(201).json({ ...workspace, role: 'OWNER' });
};
