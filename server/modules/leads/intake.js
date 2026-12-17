import { prisma } from '../../db.js';
import { runAsTenant } from '../../context.js';
import { normalizePhone } from '../../lib/phone.js';
import { createLead, recordConsent } from './leads.service.js';
import { getIO } from '../../socket.js';

/**
 * Shared entry point for leads arriving from outside (web forms, ad platforms, portal emails).
 * Runs in the workspace's tenancy context. Existing phone => logs a repeat enquiry on that lead
 * (and fills empty fields) instead of creating a duplicate. Never changes owner or stage.
 */
export async function intakeLead(workspaceId, input, { source, sourceDetail, consent } = {}) {
  return runAsTenant(workspaceId, async () => {
    const ctx = { workspaceId, userId: null, role: 'OWNER' };
    const phone = normalizePhone(input.phone);
    if (!phone) return { status: 'rejected', reason: 'invalid_phone' };
    const existing = await prisma.contact.findUnique({ where: { workspaceId_phone: { workspaceId, phone } } });
    if (existing) {
      const target = existing.mergedIntoId ? await prisma.contact.findUnique({ where: { id: existing.mergedIntoId } }) || existing : existing;
      const fill = {};
      for (const k of ['email', 'budgetMin', 'budgetMax', 'preferredLocation', 'propertyType', 'projectId']) {
        if (input[k] != null && input[k] !== '' && target[k] == null) fill[k] = input[k];
      }
      if (Object.keys(fill).length) await prisma.contact.update({ where: { id: target.id }, data: fill });
      await prisma.activity.create({
        data: { contactId: target.id, type: 'SYSTEM', body: `Enquired again via ${source.replace(/_/g, ' ').toLowerCase()}${sourceDetail ? ` (${sourceDetail})` : ''}`, metadata: { source, sourceDetail, message: input.notes || null } },
      });
      if (consent) await recordConsent(ctx, target.id, consent, { system: true });
      getIO().emit('lead_updated', { id: target.id });
      return { status: 'existing', leadId: target.id };
    }
    const lead = await createLead(ctx, { ...input, source, sourceDetail, consent }, { source, system: true });
    return { status: 'created', leadId: lead.id };
  });
}
