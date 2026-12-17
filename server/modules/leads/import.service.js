import { prisma, basePrisma } from '../../db.js';
import { normalizePhone } from '../../lib/phone.js';
import { badRequest, forbidden } from '../../lib/http.js';
import { PERMISSIONS } from '../../constants/permissions.js';
import { trackActivation } from '../activation/activation.service.js';
import { can, canSeeLead } from './leads.service.js';
import { STAGES } from './constants.js';

export const MAX_IMPORT_ROWS = 5000;

const pick = (row, ...keys) => {
  for (const k of keys) {
    const v = row[k];
    if (v != null && String(v).trim() !== '') return String(v).trim();
  }
  return null;
};

/** Parse "50L", "1.2 Cr", "7500000", "75,00,000" into INR. */
export function parseInr(value) {
  if (value == null || value === '') return null;
  const s = String(value).toLowerCase().replace(/[,₹\s]/g, '').replace(/rs\.?|inr/g, '');
  const m = s.match(/^(\d+(?:\.\d+)?)(cr|crore|crores|l|lac|lakh|lakhs|k)?$/);
  if (!m) return null;
  const n = parseFloat(m[1]);
  const unit = m[2] || '';
  const mult = unit.startsWith('c') ? 1e7 : unit.startsWith('l') ? 1e5 : unit === 'k' ? 1e3 : 1;
  const v = Math.round(n * mult);
  return v > 0 && v < 1e11 ? v : null;
}

/** Map a loosely-named CSV row (header variants from portals/Excel) to lead fields. */
export function mapRow(row) {
  const lower = Object.fromEntries(Object.entries(row || {}).map(([k, v]) => [String(k).toLowerCase().replace(/[^a-z0-9]/g, ''), v]));
  const budget = pick(lower, 'budget', 'budgetmax', 'maxbudget');
  return {
    name: pick(lower, 'name', 'fullname', 'customername', 'leadname', 'clientname'),
    phone: pick(lower, 'phone', 'mobile', 'mobileno', 'mobilenumber', 'phoneno', 'phonenumber', 'contact', 'contactno', 'contactnumber', 'whatsapp', 'whatsappnumber', 'whatsappno'),
    email: pick(lower, 'email', 'emailid', 'emailaddress'),
    budgetMin: parseInr(pick(lower, 'budgetmin', 'minbudget')),
    budgetMax: parseInr(budget),
    preferredLocation: pick(lower, 'location', 'preferredlocation', 'locality', 'city', 'area'),
    propertyType: pick(lower, 'propertytype', 'type', 'configuration'),
    notes: pick(lower, 'notes', 'note', 'remarks', 'comments', 'requirement'),
    sourceDetail: pick(lower, 'source', 'leadsource', 'portal', 'campaign'),
    stage: (pick(lower, 'stage', 'status', 'leadstage') || '').toUpperCase().replace(/\s+/g, '_'),
    consent: (pick(lower, 'consent', 'whatsappconsent', 'optin') || '').toLowerCase(),
  };
}

/**
 * Import rows (already parsed from CSV on the client). Validates and normalizes every row,
 * de-duplicates within the file and against existing leads, and returns a per-row report.
 * onDuplicate: 'skip' (default) or 'update' (fill empty fields only; never overwrites data).
 */
export async function importLeads(ctx, rows, { onDuplicate = 'skip', projectId = null, assignedToId = null, consentAttested = false } = {}) {
  if (!can(ctx, PERMISSIONS.LEADS_IMPORT)) throw forbidden();
  if (!Array.isArray(rows) || rows.length === 0) throw badRequest('The file has no rows');
  if (rows.length > MAX_IMPORT_ROWS) throw badRequest(`Import up to ${MAX_IMPORT_ROWS} rows at a time`);
  if (assignedToId === 'me') assignedToId = ctx.userId;
  if (assignedToId && assignedToId !== ctx.userId && !can(ctx, PERMISSIONS.LEADS_ASSIGN)) throw forbidden('Only admins can assign leads to others');
  if (!assignedToId && !can(ctx, PERMISSIONS.LEADS_VIEW_ALL)) assignedToId = ctx.userId;
  // Solo workspaces: everything belongs to the one user.
  if (!assignedToId && (await basePrisma.membership.count({ where: { workspaceId: ctx.workspaceId } })) === 1) assignedToId = ctx.userId;
  if (assignedToId) {
    const m = await basePrisma.membership.findUnique({ where: { userId_workspaceId: { userId: assignedToId, workspaceId: ctx.workspaceId } } });
    if (!m) throw badRequest('Assignee is not a member of this workspace');
  }
  if (projectId && !(await prisma.project.findUnique({ where: { id: projectId } }))) throw badRequest('Project not found');

  const report = { total: rows.length, created: 0, updated: 0, skipped: 0, errors: [] };
  const seen = new Set();
  const parsed = [];
  rows.forEach((raw, i) => {
    const r = mapRow(raw);
    const phone = normalizePhone(r.phone);
    if (!phone) return report.errors.push({ row: i + 2, reason: r.phone ? `Invalid phone "${r.phone}"` : 'Missing phone' });
    if (seen.has(phone)) { report.skipped++; return report.errors.push({ row: i + 2, reason: 'Duplicate of an earlier row in this file' }); }
    seen.add(phone);
    parsed.push({ ...r, phone, row: i + 2 });
  });

  const existing = await prisma.contact.findMany({ where: { phone: { in: parsed.map((p) => p.phone) } } });
  const byPhone = new Map(existing.map((c) => [c.phone, c]));

  for (const r of parsed) {
    const current = byPhone.get(r.phone);
    const fields = {
      email: r.email?.toLowerCase() || null,
      budgetMin: r.budgetMin, budgetMax: r.budgetMax,
      preferredLocation: r.preferredLocation, propertyType: r.propertyType,
    };
    if (current) {
      // Never modify a lead the importer cannot see (another salesperson's lead).
      if (onDuplicate !== 'update' || !canSeeLead(ctx, current)) { report.skipped++; continue; }
      const fill = {};
      for (const [k, v] of Object.entries(fields)) if (v != null && current[k] == null) fill[k] = v;
      if (projectId && !current.projectId) fill.projectId = projectId;
      if (Object.keys(fill).length) {
        await prisma.contact.update({ where: { id: current.id }, data: fill });
        await prisma.activity.create({ data: { contactId: current.id, type: 'IMPORT', actorUserId: ctx.userId, body: 'Filled empty fields from import', metadata: { fields: Object.keys(fill) } } });
        report.updated++;
      } else report.skipped++;
      continue;
    }
    const stage = STAGES.includes(r.stage) ? r.stage : 'NEW';
    const lead = await prisma.contact.create({
      data: {
        name: r.name || 'Unknown', phone: r.phone, ...fields, notes: r.notes,
        source: 'CSV_IMPORT', sourceDetail: r.sourceDetail, projectId, assignedToId,
        leadStage: stage, stageChangedAt: new Date(),
        lostReason: stage === 'LOST' ? 'Imported as lost' : null,
        tags: [],
      },
    });
    await prisma.activity.create({ data: { contactId: lead.id, type: 'IMPORT', actorUserId: ctx.userId, body: 'Imported from CSV', metadata: { row: r.row } } });
    const consentYes = ['yes', 'y', 'true', '1', 'opted_in', 'optin'].includes(r.consent);
    if (consentYes && consentAttested) {
      await prisma.consentEvent.create({
        data: {
          contactId: lead.id, channel: 'WHATSAPP', action: 'OPT_IN', source: 'IMPORT', actorUserId: ctx.userId,
          purpose: 'Property enquiry follow-up', evidence: { attestedBy: ctx.userId, row: r.row },
        },
      });
      await prisma.contact.update({ where: { id: lead.id }, data: { optInStatus: 'opted_in', optInMethod: 'import', optInTimestamp: new Date() } });
    }
    report.created++;
  }
  if (report.created > 0) trackActivation(ctx.workspaceId, 'FIRST_IMPORT', ctx.userId);
  if (report.created > 0) trackActivation(ctx.workspaceId, 'FIRST_LEAD', ctx.userId);
  return report;
}
