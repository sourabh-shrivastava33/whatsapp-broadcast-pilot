import express from 'express';
import { z } from 'zod';
import { prisma } from '../../db.js';
import { ah, parse, notFound } from '../../lib/http.js';
import { requirePermission } from '../../middleware/rbac.js';
import { PERMISSIONS } from '../../constants/permissions.js';
import { slugify } from '../../lib/slug.js';
import { randomToken } from '../../lib/crypto.js';
import { assertWithinLimit } from '../billing/entitlements.js';
import { trackActivation } from '../activation/activation.service.js';
import { ctxFromReq, visibilityWhere } from '../leads/leads.service.js';

const router = express.Router();
const P = PERMISSIONS;
const url = z.string().trim().url().max(1000).refine((u) => /^https:\/\//.test(u) || process.env.NODE_ENV !== 'production', 'Use an https link');
const inr = z.coerce.number().int().min(0).max(1e11).nullable().optional();

const projectInput = z.object({
  name: z.string().trim().min(1).max(120),
  location: z.string().trim().max(200).optional().nullable(),
  city: z.string().trim().max(80).optional().nullable(),
  developerName: z.string().trim().max(120).optional().nullable(),
  description: z.string().max(5000).optional().nullable(),
  reraId: z.string().trim().max(80).optional().nullable(),
  priceMin: inr, priceMax: inr,
  amenities: z.array(z.string().trim().max(60)).max(40).optional(),
  images: z.array(url).max(12).optional(),
  brochureUrl: url.optional().nullable().or(z.literal('')),
  isPublic: z.boolean().optional(),
  status: z.enum(['ACTIVE', 'ARCHIVED']).optional(),
});

const unitInput = z.object({
  label: z.string().trim().min(1).max(60),
  type: z.enum(['APARTMENT', 'VILLA', 'PLOT', 'COMMERCIAL']).default('APARTMENT'),
  bhk: z.coerce.number().int().min(0).max(20).nullable().optional(),
  areaSqft: z.coerce.number().int().min(0).max(1e7).nullable().optional(),
  floor: z.coerce.number().int().min(-5).max(200).nullable().optional(),
  price: inr,
  status: z.enum(['AVAILABLE', 'HOLD', 'BOOKED', 'SOLD']).default('AVAILABLE'),
});

router.get('/', requirePermission(P.PROJECTS_VIEW), ah(async (req, res) => {
  const ctx = ctxFromReq(req);
  const projects = await prisma.project.findMany({
    where: { status: req.query.status || 'ACTIVE' },
    orderBy: { createdAt: 'desc' },
    include: { _count: { select: { units: true } } },
  });
  const counts = await prisma.contact.groupBy({ by: ['projectId'], where: { ...visibilityWhere(ctx), projectId: { in: projects.map((p) => p.id) } }, _count: { _all: true } });
  const avail = await prisma.unit.groupBy({ by: ['projectId'], where: { projectId: { in: projects.map((p) => p.id) }, status: 'AVAILABLE' }, _count: { _all: true } });
  res.json(projects.map((p) => ({
    ...p,
    leadCount: counts.find((c) => c.projectId === p.id)?._count._all || 0,
    availableUnits: avail.find((c) => c.projectId === p.id)?._count._all || 0,
  })));
}));

router.post('/', requirePermission(P.PROJECTS_MANAGE), ah(async (req, res) => {
  const body = parse(projectInput, req.body);
  await assertWithinLimit(req.workspaceId, 'projects');
  const project = await prisma.project.create({
    data: { ...body, brochureUrl: body.brochureUrl || null, slug: `${slugify(body.name)}-${randomToken(5).toLowerCase().replace(/[^a-z0-9]/g, '')}` },
  });
  trackActivation(req.workspaceId, 'FIRST_PROJECT', req.user.id);
  res.status(201).json(project);
}));

router.get('/:id', requirePermission(P.PROJECTS_VIEW), ah(async (req, res) => {
  const project = await prisma.project.findUnique({
    where: { id: req.params.id },
    include: { units: { orderBy: [{ status: 'asc' }, { label: 'asc' }] }, leadForms: { select: { id: true, name: true, token: true, isActive: true, submissions: true } } },
  });
  if (!project) throw notFound('Project');
  const leadsByStage = await prisma.contact.groupBy({ by: ['leadStage'], where: { ...visibilityWhere(ctxFromReq(req)), projectId: project.id }, _count: { _all: true } });
  res.json({ ...project, leadsByStage: Object.fromEntries(leadsByStage.map((g) => [g.leadStage, g._count._all])) });
}));

router.patch('/:id', requirePermission(P.PROJECTS_MANAGE), ah(async (req, res) => {
  const body = parse(projectInput.partial(), req.body);
  if (!(await prisma.project.findUnique({ where: { id: req.params.id } }))) throw notFound('Project');
  res.json(await prisma.project.update({ where: { id: req.params.id }, data: { ...body, ...(body.brochureUrl === '' ? { brochureUrl: null } : {}) } }));
}));

router.post('/:id/units', requirePermission(P.PROJECTS_MANAGE), ah(async (req, res) => {
  if (!(await prisma.project.findUnique({ where: { id: req.params.id } }))) throw notFound('Project');
  const body = parse(z.union([unitInput, z.array(unitInput).max(500)]), req.body);
  const list = Array.isArray(body) ? body : [body];
  await prisma.unit.createMany({ data: list.map((u) => ({ ...u, projectId: req.params.id })) });
  res.status(201).json(await prisma.unit.findMany({ where: { projectId: req.params.id }, orderBy: { label: 'asc' } }));
}));

router.patch('/:id/units/:unitId', requirePermission(P.PROJECTS_MANAGE), ah(async (req, res) => {
  const unit = await prisma.unit.findUnique({ where: { id: req.params.unitId } });
  if (!unit || unit.projectId !== req.params.id) throw notFound('Unit');
  res.json(await prisma.unit.update({ where: { id: unit.id }, data: parse(unitInput.partial(), req.body) }));
}));

router.delete('/:id/units/:unitId', requirePermission(P.PROJECTS_MANAGE), ah(async (req, res) => {
  const unit = await prisma.unit.findUnique({ where: { id: req.params.unitId } });
  if (!unit || unit.projectId !== req.params.id) throw notFound('Unit');
  await prisma.unit.delete({ where: { id: unit.id } });
  res.status(204).end();
}));

export default router;
