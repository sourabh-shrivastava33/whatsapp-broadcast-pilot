import express from 'express';
import { z } from 'zod';
import { basePrisma } from '../../db.js';
import { ah, parse, HttpError } from '../../lib/http.js';
import { requirePermission } from '../../middleware/rbac.js';
import { PERMISSIONS } from '../../constants/permissions.js';
import { getPlans, getPlan, ADD_ONS } from '../../config/plans.js';
import { getUsage } from './entitlements.js';
import { razorpayConfigured, createSubscription, verifyRazorpayWebhook, statusForEvent } from './razorpay.js';
import { logger } from '../../logger.js';

export const publicPlansHandler = (req, res) => res.json({ plans: getPlans(), addOns: ADD_ONS, currency: 'INR', gst: 'Prices exclude 18% GST', note: 'Introductory pricing; WhatsApp conversation charges are billed by Meta directly.' });

const router = express.Router();

router.get('/', requirePermission(PERMISSIONS.BILLING_VIEW), ah(async (req, res) => {
  res.json({ ...(await getUsage(req.workspaceId)), plans: getPlans(), addOns: ADD_ONS, paymentsConfigured: razorpayConfigured() });
}));

/** Start a Razorpay subscription checkout for a paid plan. Returns the hosted payment link. */
router.post('/checkout', requirePermission(PERMISSIONS.BILLING_MANAGE), ah(async (req, res) => {
  const body = parse(z.object({ planId: z.enum(['solo', 'team']), seats: z.coerce.number().int().min(1).max(50).default(1) }), req.body);
  if (!razorpayConfigured()) throw new HttpError(503, 'Online payments are not set up yet. Contact us to upgrade.', 'PAYMENTS_NOT_CONFIGURED');
  const existing = await basePrisma.subscription.findUnique({ where: { workspaceId: req.workspaceId } });
  if (existing?.providerSubscriptionId && existing.status !== 'CANCELLED' && existing.planId !== 'free') {
    throw new HttpError(409, 'You already have a paid subscription. Cancel it before switching plans.', 'SUBSCRIPTION_EXISTS');
  }
  const plan = getPlan(body.planId);
  const providerPlanId = process.env[plan.razorpayPlanEnv];
  if (!providerPlanId) throw new HttpError(503, `Plan ${plan.name} is not configured with the payment provider yet`, 'PLAN_NOT_CONFIGURED');
  const seats = plan.perSeat ? Math.max(body.seats, plan.minSeats || 1) : 1;
  const sub = await createSubscription({ planId: providerPlanId, quantity: seats, notes: { workspaceId: req.workspaceId, planId: plan.id } });
  await basePrisma.subscription.upsert({
    where: { workspaceId: req.workspaceId },
    // Stays on the current plan until the provider confirms payment via webhook.
    update: { provider: 'RAZORPAY', providerSubscriptionId: sub.id, lastPaymentError: null },
    create: { workspaceId: req.workspaceId, planId: 'free', status: 'ACTIVE', provider: 'RAZORPAY', providerSubscriptionId: sub.id },
  });
  logger.audit('BILLING_CHECKOUT_STARTED', 'Subscription', sub.id, { planId: plan.id, seats });
  res.json({ checkoutUrl: sub.shortUrl, subscriptionId: sub.id, pendingPlan: plan.id, seats });
}));

export default router;

/**
 * Razorpay webhook (mounted with express.raw). Idempotent on the event id; updates plan and status
 * only from verified provider events.
 */
export async function razorpayWebhook(req, res) {
  const raw = req.body;
  if (!verifyRazorpayWebhook(raw, req.headers['x-razorpay-signature'])) return res.status(401).json({ error: 'Invalid signature' });
  let evt;
  try { evt = JSON.parse(raw.toString('utf8')); } catch { return res.status(400).json({ error: 'Bad JSON' }); }
  const eventId = req.headers['x-razorpay-event-id'] || `${evt.event}:${evt.payload?.subscription?.entity?.id}:${evt.created_at}`;
  try {
    await basePrisma.billingEvent.create({ data: { provider: 'RAZORPAY', eventId: String(eventId), type: evt.event } });
  } catch (err) {
    if (err.code === 'P2002') return res.json({ ok: true, duplicate: true });
    throw err;
  }
  const entity = evt.payload?.subscription?.entity;
  const status = statusForEvent(evt.event);
  if (entity?.id) {
    const sub = await basePrisma.subscription.findUnique({ where: { providerSubscriptionId: entity.id } });
    if (sub) {
      const planId = entity.notes?.planId && getPlan(entity.notes.planId).id === entity.notes.planId ? entity.notes.planId : sub.planId;
      const data = {};
      if (status) data.status = status;
      if (status === 'ACTIVE') { data.planId = planId; data.seats = entity.quantity || sub.seats; data.lastPaymentError = null; }
      if (entity.current_end) data.currentPeriodEnd = new Date(entity.current_end * 1000);
      if (status === 'PAST_DUE' || status === 'HALTED') data.lastPaymentError = 'Payment failed. Update your payment method to keep your plan.';
      if (status === 'CANCELLED') data.planId = 'free';
      await basePrisma.subscription.update({ where: { id: sub.id }, data });
      logger.audit('BILLING_EVENT', 'Subscription', sub.id, { workspaceId: sub.workspaceId, event: evt.event, status: data.status });
    }
  } else if (evt.event === 'payment.failed') {
    const subId = evt.payload?.payment?.entity?.subscription_id;
    if (subId) await basePrisma.subscription.updateMany({ where: { providerSubscriptionId: subId }, data: { lastPaymentError: evt.payload.payment.entity.error_description || 'Payment failed' } });
  }
  res.json({ ok: true });
}
