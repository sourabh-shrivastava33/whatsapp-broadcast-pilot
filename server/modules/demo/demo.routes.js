import express from 'express';
import { z } from 'zod';
import { basePrisma, prisma } from '../../db.js';
import { ah, parse, HttpError } from '../../lib/http.js';
import { createWorkspaceForUser } from '../auth/auth.controller.js';
import { seedDemoWorkspace } from './demo.seed.js';
import { runAsTenant } from '../../context.js';
import { processInboundMessage } from '../messaging/inbound.js';
import { requireRole } from '../../middleware/rbac.js';
import { ctxFromReq, getVisibleLead } from '../leads/leads.service.js';

/** Create (or reuse) the user's clearly labelled demo workspace. Mounted after auth only. */
export const demoCreateRouter = express.Router();
demoCreateRouter.post('/', ah(async (req, res) => {
  const existing = await basePrisma.membership.findFirst({ where: { userId: req.user.id, role: 'OWNER', workspace: { isDemo: true } }, include: { workspace: true } });
  if (existing) return res.json({ workspaceId: existing.workspaceId, created: false });
  const ws = await basePrisma.$transaction((tx) => createWorkspaceForUser(tx, req.user.id, 'Demo · Skyline Realty (sample data)', { isDemo: true, businessType: 'BROKERAGE', city: 'Pune', onboarding: { completedSteps: ['business', 'project', 'import', 'whatsapp', 'team'], dismissed: true } }));
  await seedDemoWorkspace(ws.id, req.user.id);
  res.status(201).json({ workspaceId: ws.id, created: true });
}));

/** Demo-only actions, inside the tenancy middleware. */
const router = express.Router();

async function assertDemo(req) {
  const ws = await basePrisma.workspace.findUnique({ where: { id: req.workspaceId } });
  if (!ws?.isDemo) throw new HttpError(403, 'This action is only available in a demo workspace', 'NOT_DEMO');
}

router.post('/reset', requireRole('OWNER'), ah(async (req, res) => {
  await assertDemo(req);
  await seedDemoWorkspace(req.workspaceId, req.user.id);
  res.json({ ok: true });
}));

/** Simulate a customer's WhatsApp reply in the demo workspace (nothing is sent or received from Meta). */
router.post('/simulate-inbound', ah(async (req, res) => {
  await assertDemo(req);
  const body = parse(z.object({ contactId: z.string().uuid().optional(), phone: z.string().max(20).optional(), name: z.string().max(80).optional(), text: z.string().trim().min(1).max(1000) }), req.body);
  const result = await runAsTenant(req.workspaceId, async () => {
    const account = await prisma.account.findFirst({ where: { accountMode: 'DEMO' } });
    if (!account) throw new HttpError(409, 'Reset the demo workspace first', 'NO_DEMO_ACCOUNT');
    let from = body.phone;
    if (body.contactId) from = (await getVisibleLead(ctxFromReq(req), body.contactId)).phone;
    if (!from) from = `9190000${String(Math.floor(Math.random() * 90000) + 10000)}`;
    return processInboundMessage({
      account, profileName: body.name || 'Demo customer',
      msg: { id: `demo.${Date.now()}.${Math.random().toString(36).slice(2)}`, from, type: 'text', text: { body: body.text }, timestamp: String(Math.floor(Date.now() / 1000)) },
      resolveMedia: async () => ({ success: false }),
    });
  });
  res.status(201).json({ contactId: result.contact?.id, created: result.created });
}));

export default router;
