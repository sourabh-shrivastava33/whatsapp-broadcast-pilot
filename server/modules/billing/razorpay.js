import { HttpError } from '../../lib/http.js';
import crypto from 'crypto';
import { safeEqual } from '../../lib/crypto.js';

/**
 * Razorpay Subscriptions adapter. Only active when RAZORPAY_KEY_ID / RAZORPAY_KEY_SECRET are set.
 * Live keys (rzp_live_) are refused unless RAZORPAY_ALLOW_LIVE=true is set explicitly.
 */
export const razorpayConfigured = () => Boolean(process.env.RAZORPAY_KEY_ID && process.env.RAZORPAY_KEY_SECRET);

export function assertSafeMode() {
  const live = String(process.env.RAZORPAY_KEY_ID || '').startsWith('rzp_live_');
  if (live && process.env.RAZORPAY_ALLOW_LIVE !== 'true') {
    throw new HttpError(503, 'Payments are not enabled on this server yet', 'PAYMENTS_LIVE_DISABLED');
  }
}

export async function createSubscription({ planId, quantity, notes, transport = fetch }) {
  assertSafeMode();
  const auth = Buffer.from(`${process.env.RAZORPAY_KEY_ID}:${process.env.RAZORPAY_KEY_SECRET}`).toString('base64');
  const res = await transport('https://api.razorpay.com/v1/subscriptions', {
    method: 'POST',
    headers: { Authorization: `Basic ${auth}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ plan_id: planId, total_count: 120, quantity, customer_notify: 1, notes }),
    signal: AbortSignal.timeout(15000),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    // Provider text is not shown to users; it can contain internal details.
    throw new HttpError(502, 'The payment provider could not start checkout. Please try again.', 'PAYMENT_PROVIDER_ERROR');
  }
  return { id: data.id, shortUrl: data.short_url, status: data.status };
}

/** Razorpay webhook signature: hex HMAC-SHA256 of the raw body with the webhook secret. */
export function verifyRazorpayWebhook(rawBody, signature, secret = process.env.RAZORPAY_WEBHOOK_SECRET) {
  if (!secret || !signature || !rawBody) return false;
  const expected = crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
  return safeEqual(signature, expected);
}

/** Map a Razorpay subscription event to our subscription status. */
export function statusForEvent(event) {
  return {
    'subscription.authenticated': 'PENDING',
    'subscription.activated': 'ACTIVE',
    'subscription.charged': 'ACTIVE',
    'subscription.resumed': 'ACTIVE',
    'subscription.pending': 'PAST_DUE',
    'subscription.halted': 'HALTED',
    'subscription.paused': 'HALTED',
    'subscription.cancelled': 'CANCELLED',
    'subscription.completed': 'CANCELLED',
  }[event] || null;
}
