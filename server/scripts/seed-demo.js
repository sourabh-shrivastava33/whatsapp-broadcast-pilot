// Seeds a labelled demo workspace for an existing user (local development only).
// Usage: node scripts/seed-demo.js owner@example.com
import { basePrisma } from '../db.js';
import { assertLocalDatabase } from './guard-local.js';
import { createWorkspaceForUser } from '../modules/auth/auth.controller.js';
import { seedDemoWorkspace } from '../modules/demo/demo.seed.js';

assertLocalDatabase('seed-demo');
const email = (process.argv[2] || '').toLowerCase();
if (!email) { console.error('Usage: node scripts/seed-demo.js <owner-email>'); process.exit(1); }
const user = await basePrisma.user.findUnique({ where: { email } });
if (!user) { console.error('No user with that email. Register first.'); process.exit(1); }
const ws = await basePrisma.$transaction((tx) => createWorkspaceForUser(tx, user.id, 'Demo · Skyline Realty (sample data)', { isDemo: true, businessType: 'BROKERAGE', city: 'Pune' }));
await seedDemoWorkspace(ws.id, user.id);
console.log(`Demo workspace ${ws.id} created for ${email}`);
process.exit(0);
