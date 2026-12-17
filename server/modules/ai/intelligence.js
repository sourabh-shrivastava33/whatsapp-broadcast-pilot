/**
 * Explainable lead signals and next-step suggestions computed from CRM data only (no LLM).
 * These are engagement indicators with reasons, NOT conversion probabilities.
 */

const DAY = 24 * 3600 * 1000;
const daysSince = (d, now) => (d ? (now - new Date(d).getTime()) / DAY : null);

const BROCHURE_RE = /\b(brochure|pdf|floor ?plan|price ?list|details|layout|catalog(?:ue)?)\b/i;
const CALLBACK_RE = /\b(call (?:me|back)|callback|call later|call tomorrow|give me a call|ring me)\b/i;
const VISIT_RE = /\b(site ?visit|visit the site|see the (?:flat|property|site)|come and see|show ?flat|sample flat)\b/i;
const PRICE_RE = /\b(price|cost|rate|how much|budget|emi|loan|discount|offer)\b/i;

/**
 * @param {object} lead getLeadDetail() shape (activities, tasks) plus optional `messages`
 *   (recent ChatMessage rows, oldest first).
 * @returns {{ engagement: 'HIGH'|'MEDIUM'|'LOW', score: number, reasons: string[], suggestions: {action:string, reason:string}[] }}
 */
export function computeLeadSignals(lead, now = Date.now()) {
  const reasons = [];
  let score = 0;
  const activities = lead.activities || [];
  const tasks = lead.tasks || [];
  const messages = lead.messages || [];

  const lastReplyDays = daysSince(lead.lastReplyAt, now);
  if (lastReplyDays != null && lastReplyDays <= 2) { score += 30; reasons.push('Replied on WhatsApp in the last 2 days'); }
  else if (lastReplyDays != null && lastReplyDays <= 7) { score += 15; reasons.push('Replied on WhatsApp this week'); }

  if (lead.budgetMin || lead.budgetMax) { score += 10; reasons.push('Budget is known'); }
  if (lead.projectId) { score += 10; reasons.push('Interested in a specific project'); }

  const visitDone = activities.some((a) => a.type === 'SITE_VISIT' && a.metadata?.visitOutcome === 'VISITED');
  const visitScheduled = tasks.some((t) => t.type === 'SITE_VISIT' && t.status === 'OPEN');
  if (visitDone) { score += 25; reasons.push('Has visited the site'); }
  else if (visitScheduled) { score += 15; reasons.push('Site visit scheduled'); }

  if (lead.leadStage === 'NEGOTIATION') { score += 20; reasons.push('In negotiation'); }

  const connectedCalls = activities.filter((a) => a.type === 'CALL' && a.metadata?.outcome === 'CONNECTED').length;
  if (connectedCalls >= 2) { score += 10; reasons.push(`${connectedCalls} connected calls`); }

  const lastTouch = Math.max(
    lead.lastContactedAt ? new Date(lead.lastContactedAt).getTime() : 0,
    lead.lastReplyAt ? new Date(lead.lastReplyAt).getTime() : 0,
  );
  const quietDays = lastTouch ? (now - lastTouch) / DAY : daysSince(lead.createdAt, now);
  if (quietDays != null && quietDays > 14) { score -= 20; reasons.push(`No contact for ${Math.floor(quietDays)} days`); }
  if (lead.optInStatus === 'opted_out') { score -= 30; reasons.push('Opted out of WhatsApp messages'); }

  score = Math.max(0, Math.min(100, score));
  const engagement = score >= 50 ? 'HIGH' : score >= 20 ? 'MEDIUM' : 'LOW';
  return { engagement, score, reasons, suggestions: suggestNextSteps(lead, now) };
}

/** Rule-based next steps with the reason each was suggested. */
export function suggestNextSteps(lead, now = Date.now()) {
  const out = [];
  if (['BOOKED', 'LOST'].includes(lead.leadStage)) return out;
  const messages = lead.messages || [];
  const activities = lead.activities || [];
  const tasks = lead.tasks || [];
  const inbound = messages.filter((m) => !m.fromMe && !m.isInternalNote);
  const outbound = messages.filter((m) => m.fromMe && !m.isInternalNote);
  const lastIn = inbound[inbound.length - 1];
  const lastOut = outbound[outbound.length - 1];

  if (lead.leadStage === 'NEW' && !lead.lastContactedAt) {
    const hrs = (now - new Date(lead.createdAt).getTime()) / 3600000;
    out.push({ action: 'Call this lead now', reason: hrs < 1 ? 'New enquiry: the first hour matters most' : `New enquiry waiting ${Math.floor(hrs)}h without contact` });
  }

  const askedBrochure = inbound.some((m) => BROCHURE_RE.test(m.body || ''));
  const sentDocument = outbound.some((m) => ['document', 'image'].includes(m.type));
  if (askedBrochure && !sentDocument) out.push({ action: 'Send the project brochure', reason: 'Customer asked for details or a brochure and none has been sent' });

  if (inbound.some((m) => CALLBACK_RE.test(m.body || '')) && !activities.some((a) => a.type === 'CALL' && lastIn && new Date(a.createdAt) > new Date(lastIn.timestamp))) {
    out.push({ action: 'Call back', reason: 'Customer asked for a call' });
  }

  const visitMentioned = inbound.some((m) => VISIT_RE.test(m.body || ''));
  const hasVisit = tasks.some((t) => t.type === 'SITE_VISIT') || activities.some((a) => a.type === 'SITE_VISIT');
  if (!hasVisit && (visitMentioned || ['CONTACTED'].includes(lead.leadStage) && (lead.projectId || lead.budgetMax))) {
    out.push({ action: 'Propose a site visit', reason: visitMentioned ? 'Customer mentioned visiting' : 'Requirements are known but no site visit is planned' });
  }

  if (inbound.some((m) => PRICE_RE.test(m.body || '')) && lead.leadStage === 'SITE_VISIT') {
    out.push({ action: 'Share pricing and payment plan', reason: 'Price questions after the site visit' });
  }

  if (lastOut && (!lastIn || new Date(lastOut.timestamp) > new Date(lastIn.timestamp))) {
    const d = (now - new Date(lastOut.timestamp).getTime()) / DAY;
    if (d >= 3) out.push({ action: 'Send a gentle follow-up', reason: `No reply for ${Math.floor(d)} days after your last message` });
  }

  if (lastIn && !lastIn.fromMe && (now - new Date(lastIn.timestamp).getTime()) < DAY && (!lastOut || new Date(lastOut.timestamp) < new Date(lastIn.timestamp))) {
    out.push({ action: 'Reply on WhatsApp', reason: 'Unanswered customer message (reply window is open)' });
  }

  if (!tasks.some((t) => t.status === 'OPEN') && out.length === 0) {
    out.push({ action: 'Schedule the next follow-up', reason: 'No follow-up is scheduled for this open lead' });
  }
  return out.slice(0, 4);
}
