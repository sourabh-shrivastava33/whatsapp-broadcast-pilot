import { prisma } from '../../db.js';
import { normalizePhone } from '../../lib/phone.js';
import { getIO } from '../../socket.js';
import { logger } from '../../logger.js';
import { trackActivation } from '../activation/activation.service.js';
import { getWhatsAppMediaUrl } from '../../whatsapp.js';

/** Keywords that mean "stop messaging me" (English + common Hindi transliterations). */
export const OPT_OUT_RE = /^\s*(stop|unsubscribe|opt ?out|stop messages|band karo|mat bhejo|cancel)\s*[.!]*\s*$/i;
export const OPT_IN_RE = /^\s*(start|subscribe|opt ?in)\s*[.!]*\s*$/i;

const STATUS_RANK = { failed: -1, sent: 1, delivered: 2, read: 3 };

/** Extract display text and media id from a Cloud API message object. */
export function parseMessageContent(msg) {
  const t = msg.type;
  switch (t) {
    case 'text': return { body: msg.text?.body || '', mediaId: null };
    case 'image': return { body: msg.image?.caption || '', mediaId: msg.image?.id };
    case 'video': return { body: msg.video?.caption || '', mediaId: msg.video?.id };
    case 'audio': return { body: '', mediaId: msg.audio?.id };
    case 'document': return { body: msg.document?.caption || msg.document?.filename || 'Document', mediaId: msg.document?.id };
    case 'sticker': return { body: '[Sticker]', mediaId: null };
    case 'location': return { body: `[Location] ${msg.location?.name || ''} ${msg.location?.latitude},${msg.location?.longitude}`.trim(), mediaId: null };
    case 'button': return { body: msg.button?.text || '', mediaId: null };
    case 'interactive': return { body: msg.interactive?.button_reply?.title || msg.interactive?.list_reply?.title || '[Interactive]', mediaId: null };
    case 'contacts': return { body: '[Contact card]', mediaId: null };
    default: return { body: `[${t}]`, mediaId: null };
  }
}

/**
 * Persist one inbound WhatsApp message. Must run inside runAsTenant(account.workspaceId).
 * Idempotent on the Meta message id (unique constraint), so Meta retries are harmless.
 * Creates the lead when the number is new, honours STOP/START keywords, and never changes
 * owner or pipeline stage.
 * @returns {{ duplicate: boolean, contact?: object, message?: object, created?: boolean }}
 */
export async function processInboundMessage({ account, msg, profileName, resolveMedia = getWhatsAppMediaUrl }) {
  const phone = normalizePhone(msg.from, '91');
  if (!phone || !msg.id) return { duplicate: false, skipped: 'invalid' };

  const already = await prisma.chatMessage.findUnique({ where: { metaMessageId: msg.id } });
  if (already) return { duplicate: true };

  const now = msg.timestamp ? new Date(Number(msg.timestamp) * 1000) : new Date();
  let contact = await prisma.contact.findUnique({ where: { workspaceId_phone: { workspaceId: account.workspaceId, phone } } });
  if (contact?.mergedIntoId) {
    contact = (await prisma.contact.findUnique({ where: { id: contact.mergedIntoId } })) || contact;
  }
  let created = false;
  if (!contact) {
    try {
      contact = await prisma.contact.create({
        data: {
          name: profileName || 'WhatsApp lead', phone, source: 'WHATSAPP', sourceDetail: account.displayPhoneNumber || account.displayName,
          leadStage: 'NEW', stageChangedAt: now, tags: [],
          optInStatus: 'opted_in', optInMethod: 'whatsapp_inbound', optInTimestamp: now, lastAccountId: account.id,
        },
      });
      created = true;
      await prisma.activity.create({ data: { contactId: contact.id, type: 'CREATED', body: 'First message on WhatsApp', metadata: { source: 'WHATSAPP' } } });
      await prisma.consentEvent.create({
        data: { contactId: contact.id, channel: 'WHATSAPP', action: 'OPT_IN', source: 'WHATSAPP_INBOUND', purpose: 'Reply to customer-initiated conversation', evidence: { metaMessageId: msg.id } },
      });
      trackActivation(account.workspaceId, 'FIRST_LEAD');
    } catch (err) {
      if (err.code !== 'P2002') throw err;
      contact = await prisma.contact.findUnique({ where: { workspaceId_phone: { workspaceId: account.workspaceId, phone } } });
    }
  }

  const { body, mediaId } = parseMessageContent(msg);
  let mediaUrl = null;
  if (mediaId) {
    const r = await resolveMedia({ account, mediaId }).catch(() => ({ success: false }));
    if (r.success) mediaUrl = r.url;
  }

  let message;
  try {
    message = await prisma.chatMessage.create({
      data: { contactId: contact.id, accountId: account.id, fromMe: false, type: msg.type, body, mediaUrl, metaMessageId: msg.id, timestamp: now },
    });
  } catch (err) {
    if (err.code === 'P2002') return { duplicate: true };
    throw err;
  }

  const update = { unreadCount: { increment: 1 }, lastMessageAt: now, lastReplyAt: now, lastAccountId: account.id };
  if (msg.type === 'text' && OPT_OUT_RE.test(body)) {
    Object.assign(update, { optInStatus: 'opted_out', optOutTimestamp: now, optOutReason: 'KEYWORD' });
    await prisma.consentEvent.create({ data: { contactId: contact.id, channel: 'WHATSAPP', action: 'OPT_OUT', source: 'KEYWORD', evidence: { metaMessageId: msg.id, text: body.slice(0, 50) } } });
    await prisma.activity.create({ data: { contactId: contact.id, type: 'CONSENT', body: 'Opted out of WhatsApp messages (replied STOP)', metadata: { action: 'OPT_OUT', source: 'KEYWORD' } } });
  } else if (msg.type === 'text' && OPT_IN_RE.test(body) && contact.optInStatus === 'opted_out') {
    Object.assign(update, { optInStatus: 'opted_in', optInMethod: 'keyword', optInTimestamp: now });
    await prisma.consentEvent.create({ data: { contactId: contact.id, channel: 'WHATSAPP', action: 'OPT_IN', source: 'KEYWORD', evidence: { metaMessageId: msg.id } } });
  } else if (!created && contact.optInStatus !== 'opted_out' && contact.optInStatus !== 'opted_in' && !contact.isBlocklisted) {
    // A customer-initiated message is consent to reply about their enquiry.
    Object.assign(update, { optInStatus: 'opted_in', optInMethod: 'whatsapp_inbound', optInTimestamp: contact.optInTimestamp || now });
  }
  const updated = await prisma.contact.update({ where: { id: contact.id }, data: update });

  trackActivation(account.workspaceId, 'FIRST_CONVERSATION');
  // Minimal payload: the room is workspace-wide but lead visibility is per salesperson, so clients refetch via the API.
  getIO().emit('new_message', { contactId: updated.id, messageId: message.id, fromMe: false, assignedToId: updated.assignedToId });
  logger.info('Inbound WhatsApp message stored', { contactId: contact.id, created });
  return { duplicate: false, contact: updated, message, created };
}

/**
 * Apply a delivery status from Meta to outbound chat messages. Only moves forward
 * (sent → delivered → read), except failures which are always recorded.
 */
export async function processStatus(statusObj) {
  const { id: metaId, status } = statusObj;
  const msg = await prisma.chatMessage.findUnique({ where: { metaMessageId: metaId } });
  if (!msg) return false;
  const cur = STATUS_RANK[msg.status] ?? 0;
  const next = STATUS_RANK[status] ?? 0;
  if (status === 'failed') {
    const e = statusObj.errors?.[0];
    await prisma.chatMessage.update({ where: { id: msg.id }, data: { status: 'failed', error: e ? `${e.title || e.message || 'Failed'}${e.code ? ` (${e.code})` : ''}` : 'Failed' } });
  } else if (next > cur) {
    await prisma.chatMessage.update({ where: { id: msg.id }, data: { status } });
  } else {
    return false;
  }
  getIO().emit('message_status', { id: msg.id, contactId: msg.contactId, status });
  return true;
}
