# CLAUDE.md

Working notes for anyone (human or AI) changing this repo. Read docs/DECISIONS.md before changing behaviour.

## What this is
Sitewise (working name): a WhatsApp-first, mobile-first CRM for Indian real estate brokers, channel
partners and small developers. Self-serve, affordable, works without AI. It grew out of a WhatsApp
broadcast tool; the broadcast/template tools still exist under the "WhatsApp tools" area (`/wa`, dark UI).

## Layout
- `src/crm/` new CRM UI (mobile-first). `crm.css` is the design system; `lib.jsx` has the API client,
  formatting, toasts and small components. Pages in `src/crm/pages`, public site and auth in `src/crm/public`.
- `src/pages`, `src/components`, `src/store` legacy WhatsApp tools UI, loaded lazily via `src/LegacyShell.jsx`.
  Its global CSS only applies under `body.legacy-ui`.
- `server/` Express 5 + Prisma 7 (Postgres) + BullMQ (Redis) + Socket.IO.
  - `server/modules/<area>/` new code: leads, tasks, projects, forms, public, integrations, messaging,
    dashboard, ai, billing, workspace, demo, automation, activation, auth, membership.
  - `server/index.js` still holds legacy routes (templates, broadcasts, media, accounts, webhooks).
  - `server/db.js` exports `prisma` (tenant-scoped, fails closed) and `basePrisma` (unscoped, for global models only).

## Rules that must hold
- Tenant isolation: never trust a client-sent workspace id. `middleware/tenancy.js` resolves membership and runs
  the request in `runAsTenant`. Use `prisma` for tenant models; `basePrisma` only for global models or with an
  explicit `workspaceId` in the where clause. Background jobs must wrap work in `runAsTenant(workspaceId, ...)`.
- Salesperson (role MEMBER) sees own + unassigned leads only: use `visibilityWhere(ctx)` / `getVisibleLead`.
- Socket events carry ids only (no names, phones or message text): clients refetch through the API.
- WhatsApp: official Cloud API only. Free text only inside the 24h window; templates need opt-in; STOP opts out.
- Automations create tasks only. They never change owner, stage, or mark a lead booked.
- AI is optional: features must work and say so clearly when AI is not configured. AI output is stored as a
  suggestion (Activity) and never overwrites CRM fields except the cached summary text.
- No fabricated data: dashboard numbers come from queries and link to the list they count.
- Don't log PII or secrets (`logger.redact` covers common keys). Error responses for 5xx are generic unless
  thrown as `HttpError` with a user-safe message.

## Commands
- Frontend: `npm run dev` (Vite on :3000, proxies /api to :10000), `npx vite build`.
- Backend: `cd server && node index.js` (needs Postgres + Redis, env in repo-root `.env`, see `.env.example`).
- Tests: `cd server && DATABASE_URL=postgresql://USER:PASS@localhost:5432/crm_test npm test`
  (real Postgres; the helper refuses non-test database names and truncates all tables).
- Migrations: `cd server && npx prisma migrate dev --name <change>`; deploy runs `prisma migrate deploy`.
- Demo data (local only): `cd server && npm run seed:demo -- owner@example.com`.

## Before you push
Run the server test suite and `npx vite build`. Update docs/DECISIONS.md for behaviour changes and
docs/QA_CHECKLIST.md for new user flows.
