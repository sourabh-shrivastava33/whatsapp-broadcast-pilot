import { prisma, basePrisma } from '../../db.js';
import { META_API_BASE_URL, META_API_VERSION } from '../../constants.js';
import { HttpError } from '../../lib/http.js';
import { getIO } from '../../socket.js';

const WINDOW_MS = 24 * 3600 * 1000;

export const isWindowOpen = (contact, now = Date.now()) =>
  Boolean(contact.lastReplyAt && now - new Date(contact.lastReplyAt).getTime() < WINDOW_MS);

/**
 * Messaging eligibility, shown in the UI and enforced on every send.
 * - Opted-out or blocklisted contacts cannot be messaged.
 * - Free-form messages only inside the 24h customer-service window.
 * - Outside it, only approved templates, and only with recorded opt-in.
 */
export function eligibility(contact) {
  if (contact.isBlocklisted) return { canSendText: false, canSendTemplate: false, reason: 'This contact is blocked.' };
  if (contact.optInStatus === 'opted_out') return { canSendText: false, canSendTemplate: false, reason: 'The customer opted out of WhatsApp messages.' };
  const open = isWindowOpen(contact);
  const optedIn = contact.optInStatus === 'opted_in';
  return {
    windowOpen: open,
    windowClosesAt: open ? new Date(new Date(contact.lastReplyAt).getTime() + WINDOW_MS) : null,
    canSendText: open,
    canSendTemplate: optedIn,
    reason: open ? null : optedIn
      ? 'More than 24 hours since the customer last wrote. Send an approved template to restart the conversation.'
      : 'No recorded WhatsApp opt-in, and the customer has not written in the last 24 hours. Call them or record their consent first.',
  };
}

/** Pick the WhatsApp number to send from: the one the customer last used, else the first active one. */
export async function pickAccount(contact) {
  if (contact.lastAccountId) {
    const a = await prisma.account.findUnique({ where: { id: contact.lastAccountId } });
    if (a && a.isActive && !a.isArchived) return a;
  }
  const a = await prisma.account.findFirst({ where: { isActive: true, isArchived: false }, orderBy: { createdAt: 'asc' } });
  if (!a) throw new HttpError(409, 'Connect a WhatsApp Business number first (Settings → Integrations).', 'NO_WHATSAPP_ACCOUNT');
  return a;
}

/** Low-level Cloud API call. `transport` is injectable for tests. */
export async function callCloudApi(account, payload, transport = fetch) {
  let res;
  try {
    res = await transport(`${META_API_BASE_URL}/${META_API_VERSION}/${account.phoneNumberId}/messages`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${account.accessToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ messaging_product: 'whatsapp', ...payload }),
      signal: AbortSignal.timeout(15000),
    });
  } catch {
    return { ok: false, error: 'Could not reach WhatsApp. Check your connection and retry.', retryable: true };
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const e = data.error || {};
    return { ok: false, error: `${e.message || 'WhatsApp rejected the message'}${e.code ? ` (${e.code})` : ''}`, retryable: res.status === 429 || res.status >= 500 };
  }
  return { ok: true, metaMessageId: data.messages?.[0]?.id };
}

const period = () => new Date().toISOString().slice(0, 7);

/**
 * Send and persist. Failed sends are stored with status "failed" and the provider error so the
 * salesperson sees it and can retry; nothing fails silently.
 */
export async function sendAndRecord(ctx, contact, { payload, type, body, mediaUrl = null, retryOf = null }, transport) {
  const account = await pickAccount(contact);
  // Demo workspaces use a clearly labelled demo number: nothing is sent to Meta.
  const r = account.accountMode === 'DEMO'
    ? { ok: true, demo: true, metaMessageId: null }
    : await callCloudApi(account, { to: contact.phone, ...payload }, transport);
  const data = {
    contactId: contact.id, accountId: account.id, fromMe: true, type, body, mediaUrl,
    sentByUserId: ctx.userId, status: r.demo ? 'demo' : r.ok ? 'sent' : 'failed', error: r.ok ? null : r.error,
    metaMessageId: r.ok ? r.metaMessageId : null,
  };
  const message = retryOf
    ? await prisma.chatMessage.update({ where: { id: retryOf }, data: { ...data, timestamp: new Date() } })
    : await prisma.chatMessage.create({ data });
  if (r.ok) {
    await prisma.contact.update({ where: { id: contact.id }, data: { lastMessageAt: new Date(), lastContactedAt: new Date(), unreadCount: 0 } });
    if (!r.demo) await basePrisma.usageRecord.create({ data: { workspaceId: ctx.workspaceId, metric: 'WA_MESSAGE_OUT', quantity: 1, period: period(), metadata: { type } } });
  }
  getIO().emit('new_message', { contactId: contact.id, messageId: message.id, fromMe: true });
  return { message, ok: r.ok, error: r.error, retryable: r.retryable };
}

/** Fill {{1}}, {{2}}… in a template body for the stored copy of what was sent. */
export function renderTemplate(body, vars = []) {
  return String(body || '').replace(/\{\{(\d+)\}\}/g, (m, n) => vars[Number(n) - 1] ?? m);
}

export function templatePayload(template, vars = []) {
  const components = [];
  const count = (template.body.match(/\{\{\d+\}\}/g) || []).length;
  if (count) components.push({ type: 'body', parameters: Array.from({ length: count }, (_, i) => ({ type: 'text', text: String(vars[i] ?? '') })) });
  if (template.headerType && ['IMAGE', 'VIDEO', 'DOCUMENT'].includes(template.headerType) && template.mediaUrl) {
    const k = template.headerType.toLowerCase();
    components.push({ type: 'header', parameters: [{ type: k, [k]: { link: template.mediaUrl } }] });
  }
  return { type: 'template', template: { name: template.name, language: { code: template.language }, ...(components.length ? { components } : {}) } };
}
