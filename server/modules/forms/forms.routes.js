import express from 'express';
import { z } from 'zod';
import { prisma } from '../../db.js';
import { ah, parse, notFound } from '../../lib/http.js';
import { requirePermission } from '../../middleware/rbac.js';
import { PERMISSIONS } from '../../constants/permissions.js';
import { randomToken } from '../../lib/crypto.js';

const router = express.Router();
export const DEFAULT_CONSENT_TEXT = 'I agree to be contacted about this property by phone and WhatsApp. I can opt out any time by replying STOP.';

router.get('/', requirePermission(PERMISSIONS.LEADS_VIEW), ah(async (req, res) => {
  res.json(await prisma.leadForm.findMany({ orderBy: { createdAt: 'desc' }, include: { project: { select: { id: true, name: true } } } }));
}));

router.post('/', requirePermission(PERMISSIONS.INTEGRATIONS_MANAGE), ah(async (req, res) => {
  const body = parse(z.object({
    name: z.string().trim().min(1).max(120),
    projectId: z.string().uuid().nullable().optional(),
    consentText: z.string().trim().min(20).max(500).optional(),
  }), req.body);
  if (body.projectId && !(await prisma.project.findUnique({ where: { id: body.projectId } }))) throw notFound('Project');
  const form = await prisma.leadForm.create({
    data: { name: body.name, projectId: body.projectId || null, consentText: body.consentText || DEFAULT_CONSENT_TEXT, token: randomToken(12) },
  });
  res.status(201).json(form);
}));

router.patch('/:id', requirePermission(PERMISSIONS.INTEGRATIONS_MANAGE), ah(async (req, res) => {
  const body = parse(z.object({ name: z.string().trim().min(1).max(120).optional(), isActive: z.boolean().optional() }), req.body);
  if (!(await prisma.leadForm.findUnique({ where: { id: req.params.id } }))) throw notFound('Form');
  res.json(await prisma.leadForm.update({ where: { id: req.params.id }, data: body }));
}));

export default router;
