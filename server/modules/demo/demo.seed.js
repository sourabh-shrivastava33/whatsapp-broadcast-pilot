import { basePrisma } from '../../db.js';
import { runAsTenant } from '../../context.js';
import { prisma } from '../../db.js';
import { randomToken } from '../../lib/crypto.js';

/**
 * Synthetic demo data. Every name is fictional and every phone number is in the 90000 0xxxx
 * range so it can never be mistaken for a real customer. No testimonials or business claims.
 */
const FIRST = ['Aarav', 'Diya', 'Rohan', 'Ananya', 'Vikram', 'Isha', 'Karan', 'Meera', 'Arjun', 'Priya', 'Sahil', 'Neha', 'Aditya', 'Kavya', 'Rahul', 'Sneha', 'Yash', 'Pooja', 'Nikhil', 'Riya', 'Siddharth', 'Tanvi', 'Manish', 'Aisha'];
const LAST = ['Sharma', 'Patel', 'Iyer', 'Reddy', 'Gupta', 'Nair', 'Joshi', 'Kulkarni', 'Mehta', 'Singh', 'Desai', 'Rao'];
const LOCS = ['Wakad', 'Hinjewadi', 'Baner', 'Kharadi', 'Wagholi', 'Hadapsar'];
const SOURCES = ['WHATSAPP', 'WEB_FORM', 'META_LEAD_AD', 'PORTAL_EMAIL', 'REFERRAL', 'MANUAL', 'GOOGLE_LEAD_FORM'];
const STAGE_PLAN = ['NEW', 'NEW', 'NEW', 'NEW', 'CONTACTED', 'CONTACTED', 'CONTACTED', 'CONTACTED', 'CONTACTED', 'SITE_VISIT', 'SITE_VISIT', 'SITE_VISIT', 'NEGOTIATION', 'NEGOTIATION', 'BOOKED', 'LOST', 'LOST', 'CONTACTED', 'NEW', 'SITE_VISIT'];

const H = 3600 * 1000;
const D = 24 * H;

const CONVOS = [
  [['c', 'Hi, I saw the ad for Skyline Heights. Is 2 BHK available?'], ['a', 'Hello! Yes, 2 BHK units are available from ₹78L. Shall I share the brochure?'], ['c', 'Yes please send brochure and floor plan'], ['c', 'Also what is the possession date?']],
  [['c', 'Looking for 3 BHK near Baner, budget around 1.2 Cr'], ['a', 'We have Green Meadows in Baner, 3 BHK from ₹1.15 Cr. Would you like to visit this weekend?'], ['c', 'Sunday 11am works. Is parking included?'], ['a', 'Yes, one covered parking is included. Booked you for Sunday 11am.']],
  [['c', 'Price is too high compared to other projects in Wakad'], ['a', 'I understand. There is a festive offer with no floor-rise charges till month end.'], ['c', 'Ok call me tomorrow evening to discuss']],
  [['a', 'Hi, following up on your enquiry for Riverside Plots. Are you still looking?'], ['c', 'Yes, what is the price per sq ft?'], ['a', '₹4,200 per sq ft. Plots from 1,200 sq ft.']],
];

export async function seedDemoWorkspace(workspaceId, userId) {
  await clearWorkspaceData(workspaceId);
  return runAsTenant(workspaceId, async () => {
    const now = Date.now();
    const account = await prisma.account.create({
      data: { displayName: 'Demo WhatsApp number', phoneNumberId: `demo-${workspaceId}`, displayPhoneNumber: '+91 90000 00000', accessToken: 'demo', isActive: true, accountMode: 'DEMO', qualityRating: 'GREEN' },
    });
    const projects = [];
    for (const p of [
      { name: 'Skyline Heights', location: 'Wakad, Pune', city: 'Pune', developerName: 'Demo Developers Pvt Ltd', priceMin: 7800000, priceMax: 12500000, reraId: 'DEMO-RERA-0001', amenities: ['Clubhouse', 'Swimming pool', 'Gym', 'Kids play area', 'EV charging'], description: 'Sample project for the demo workspace. 2 & 3 BHK apartments near the IT park.' },
      { name: 'Green Meadows', location: 'Baner, Pune', city: 'Pune', developerName: 'Demo Developers Pvt Ltd', priceMin: 11500000, priceMax: 18000000, reraId: 'DEMO-RERA-0002', amenities: ['Garden', 'Jogging track', 'Co-working lounge'], description: 'Sample project: premium 3 BHK residences.' },
      { name: 'Riverside Plots', location: 'Wagholi, Pune', city: 'Pune', developerName: 'Demo Land LLP', priceMin: 5040000, priceMax: 9000000, amenities: ['Gated community', 'Internal roads'], description: 'Sample project: NA plots from 1,200 sq ft.' },
    ]) {
      projects.push(await prisma.project.create({ data: { ...p, isPublic: true, slug: `demo-${p.name.toLowerCase().replace(/\s+/g, '-')}-${randomToken(4).toLowerCase().replace(/[^a-z0-9]/g, '')}` } }));
    }
    const units = [];
    for (let i = 1; i <= 12; i++) {
      units.push({ projectId: projects[0].id, label: `A-${100 * (1 + (i % 6)) + i}`, type: 'APARTMENT', bhk: i % 3 === 0 ? 3 : 2, areaSqft: i % 3 === 0 ? 1250 : 890, floor: 1 + (i % 6), price: i % 3 === 0 ? 12000000 : 7900000 + i * 50000, status: i <= 3 ? 'BOOKED' : i === 4 ? 'HOLD' : 'AVAILABLE' });
    }
    for (let i = 1; i <= 6; i++) units.push({ projectId: projects[1].id, label: `T${i}-0${i}`, type: 'APARTMENT', bhk: 3, areaSqft: 1480, floor: i * 2, price: 11500000 + i * 300000, status: i === 1 ? 'SOLD' : 'AVAILABLE' });
    for (let i = 1; i <= 8; i++) units.push({ projectId: projects[2].id, label: `Plot ${i}`, type: 'PLOT', areaSqft: 1200 + i * 150, price: (1200 + i * 150) * 4200, status: i <= 2 ? 'BOOKED' : 'AVAILABLE' });
    await prisma.unit.createMany({ data: units });
    await prisma.leadForm.create({ data: { name: 'Skyline Heights enquiry form', projectId: projects[0].id, token: randomToken(12), consentText: 'I agree to be contacted about this property by phone and WhatsApp. I can opt out any time by replying STOP.' } });

    for (let i = 0; i < STAGE_PLAN.length + 4; i++) {
      const stage = STAGE_PLAN[i % STAGE_PLAN.length];
      const created = new Date(now - (i * 1.7 + 0.2) * D);
      const project = projects[i % 3];
      const name = `${FIRST[i % FIRST.length]} ${LAST[(i * 7) % LAST.length]}`;
      const source = SOURCES[i % SOURCES.length];
      const contacted = stage !== 'NEW';
      const lead = await prisma.contact.create({
        data: {
          name, phone: `9190000${String(10000 + i).slice(-5)}`, email: i % 3 === 0 ? `${FIRST[i % FIRST.length].toLowerCase()}@example.com` : null,
          source, sourceDetail: source === 'PORTAL_EMAIL' ? 'Sample portal' : null,
          leadStage: stage, stageChangedAt: new Date(created.getTime() + D), lostReason: stage === 'LOST' ? 'Budget mismatch' : null,
          budgetMin: project.priceMin, budgetMax: project.priceMin + 2000000, preferredLocation: LOCS[i % LOCS.length],
          propertyType: project.name === 'Riverside Plots' ? 'PLOT' : 'APARTMENT', projectId: project.id,
          assignedToId: i % 4 === 3 ? null : userId, temperature: ['HOT', 'WARM', 'COLD'][i % 3],
          lastContactedAt: contacted ? new Date(created.getTime() + 3 * H) : null,
          optInStatus: ['WHATSAPP', 'WEB_FORM', 'META_LEAD_AD'].includes(source) ? 'opted_in' : 'unknown',
          optInMethod: source === 'WHATSAPP' ? 'whatsapp_inbound' : source === 'WEB_FORM' ? 'web_form' : null,
          createdAt: created, tags: [], lastAccountId: account.id,
        },
      });
      await prisma.activity.create({ data: { contactId: lead.id, type: 'CREATED', metadata: { source }, createdAt: created } });
      if (contacted) await prisma.activity.create({ data: { contactId: lead.id, actorUserId: userId, type: 'CALL', body: 'Discussed requirements and budget', metadata: { outcome: 'CONNECTED' }, createdAt: new Date(created.getTime() + 3 * H) } });
      if (stage !== 'NEW') await prisma.activity.create({ data: { contactId: lead.id, actorUserId: userId, type: 'STAGE_CHANGE', metadata: { from: 'NEW', to: stage }, body: stage === 'LOST' ? 'Budget mismatch' : null, createdAt: new Date(created.getTime() + D) } });
      if (['SITE_VISIT', 'NEGOTIATION', 'BOOKED'].includes(stage) && i % 2 === 0) {
        await prisma.activity.create({ data: { contactId: lead.id, actorUserId: userId, type: 'SITE_VISIT', body: 'Site visit: visited', metadata: { visitOutcome: 'VISITED' }, createdAt: new Date(created.getTime() + 2 * D) } });
      }

      const convo = CONVOS[i % CONVOS.length];
      if (i < 12) {
        const base = i < 4 ? now - (i + 1) * 2 * H : created.getTime() + 4 * H;
        let t = base;
        for (const [who, text] of convo) {
          t += 7 * 60 * 1000;
          await prisma.chatMessage.create({ data: { contactId: lead.id, accountId: account.id, fromMe: who === 'a', type: 'text', body: text, status: who === 'a' ? 'read' : null, timestamp: new Date(t) } });
        }
        const lastIn = convo.filter(([w]) => w === 'c').length ? new Date(base + convo.length * 7 * 60 * 1000) : null;
        await prisma.contact.update({ where: { id: lead.id }, data: { lastMessageAt: new Date(t), lastReplyAt: lastIn, unreadCount: i < 3 ? 1 : 0 } });
      }

      if (['CONTACTED', 'SITE_VISIT', 'NEGOTIATION'].includes(stage)) {
        const offset = [-1.5 * D, -2 * H, 3 * H, 1 * D, 2 * D][i % 5];
        const type = stage === 'CONTACTED' && i % 3 === 0 ? 'SITE_VISIT' : 'FOLLOW_UP';
        const dueAt = new Date(now + offset);
        await prisma.task.create({ data: { contactId: lead.id, assignedToId: lead.assignedToId, createdById: userId, type, title: `${type === 'SITE_VISIT' ? 'Site visit' : 'Follow up'}: ${name}`, dueAt } });
        await prisma.contact.update({ where: { id: lead.id }, data: { nextFollowUpAt: dueAt } });
      }
    }
    return { projects: projects.length };
  });
}

/** Delete all tenant data in a workspace (used only for demo workspaces). */
export async function clearWorkspaceData(workspaceId) {
  const where = { workspaceId };
  await basePrisma.$transaction([
    basePrisma.activity.deleteMany({ where }),
    basePrisma.task.deleteMany({ where }),
    basePrisma.consentEvent.deleteMany({ where }),
    basePrisma.chatMessage.deleteMany({ where }),
    basePrisma.messageLog.deleteMany({ where }),
    basePrisma.broadcast.deleteMany({ where }),
    basePrisma.contact.deleteMany({ where }),
    basePrisma.leadForm.deleteMany({ where }),
    basePrisma.unit.deleteMany({ where }),
    basePrisma.project.deleteMany({ where }),
    basePrisma.integrationConnection.deleteMany({ where }),
    basePrisma.usageRecord.deleteMany({ where }),
    basePrisma.account.deleteMany({ where }),
  ]);
}
