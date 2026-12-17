/**
 * Commercial plans. PRICES ARE HYPOTHESES to validate with the first pilot customers,
 * not final pricing. Change them here (or override with PLANS_JSON) — nothing else in the
 * codebase hardcodes a price. All prices INR per month, exclusive of GST.
 *
 * WhatsApp conversation charges are billed by Meta directly to the customer's WhatsApp
 * Business account; we do not mark them up. AI usage beyond the included quota is an add-on.
 */
const DEFAULT_PLANS = [
  {
    id: 'free',
    name: 'Starter',
    priceInr: 0,
    billing: 'free',
    tagline: 'For trying it out with your own leads',
    limits: { seats: 1, activeLeads: 100, projects: 1, aiActionsPerMonth: 20, whatsappNumbers: 1 },
    features: ['Lead inbox & pipeline', 'Follow-up reminders', 'WhatsApp inbox (1 number)', 'Web enquiry form', '20 AI actions / month'],
  },
  {
    id: 'solo',
    name: 'Solo',
    priceInr: 499,
    billing: 'monthly',
    tagline: 'For an independent broker or channel partner',
    limits: { seats: 1, activeLeads: 5000, projects: 25, aiActionsPerMonth: 300, whatsappNumbers: 1 },
    features: ['Everything in Starter', 'Up to 5,000 active leads', 'CSV import & duplicate merge', 'Meta & Google lead forms', '300 AI actions / month'],
    razorpayPlanEnv: 'RAZORPAY_PLAN_SOLO',
  },
  {
    id: 'team',
    name: 'Team',
    priceInr: 399,
    perSeat: true,
    minSeats: 2,
    billing: 'monthly',
    tagline: 'For brokerages with 2–10 salespeople. No 5-seat minimum.',
    limits: { seats: 10, activeLeads: 25000, projects: 100, aiActionsPerMonth: 300, aiActionsPerSeat: true, whatsappNumbers: 3 },
    features: ['Everything in Solo', 'Lead assignment & team pipeline', 'Manager dashboard', 'Roles: owner, admin, salesperson', '300 AI actions / seat / month'],
    razorpayPlanEnv: 'RAZORPAY_PLAN_TEAM',
  },
];

export const ADD_ONS = [
  { id: 'ai_1000', name: 'Extra AI actions', priceInr: 299, unit: '1,000 AI actions', available: false, note: 'Coming soon' },
  { id: 'voice_ai', name: 'AI calling assistant', priceInr: null, unit: 'per minute', available: false, note: 'Planned add-on' },
];

export function getPlans() {
  if (process.env.PLANS_JSON) {
    try { return JSON.parse(process.env.PLANS_JSON); } catch { console.warn('Invalid PLANS_JSON, using defaults'); }
  }
  return DEFAULT_PLANS;
}

export const getPlan = (id) => getPlans().find((p) => p.id === id) || getPlans()[0];

/** Effective limits for a subscription (per-seat AI quotas multiplied out). */
export function effectiveLimits(subscription) {
  const plan = getPlan(subscription?.planId || 'free');
  const active = !subscription || ['ACTIVE', 'PENDING'].includes(subscription.status);
  const base = active ? plan : getPlan('free');
  const seats = base.perSeat ? Math.max(subscription?.seats || 1, base.minSeats || 1) : base.limits.seats;
  return {
    ...base.limits,
    seats: base.perSeat ? Math.min(seats, base.limits.seats) : base.limits.seats,
    aiActionsPerMonth: base.limits.aiActionsPerSeat ? base.limits.aiActionsPerMonth * seats : base.limits.aiActionsPerMonth,
  };
}
