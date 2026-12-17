# Architecture

```
Browser (React SPA, PWA shell)          Meta (WhatsApp Cloud API, Lead Ads)   Google Ads   Email forwarder   Razorpay
        |  REST + Socket.IO                      | webhooks (HMAC)              | key        | key              | HMAC
        v                                        v                              v            v                  v
  Express API (server/index.js + server/modules/*) ---------------------------------------------------------------
        |  tenancy middleware -> AsyncLocalStorage context -> tenant-scoped Prisma client (fails closed)
        v
  PostgreSQL (Prisma 7, pg adapter)        Redis (BullMQ: broadcasts, AI auto-reply)       node-cron (follow-up sweep)
```

## Request flow
1. `protect` verifies the JWT (HS256, issuer/audience, token version for sign-out-everywhere). Cookie-authenticated
   writes need `X-Workspace-Id` or `X-Requested-With` (CSRF guard).
2. `tenancy` picks the workspace from `X-Workspace-Id` only if the user is a member (else 403), then runs the
   rest of the request inside `tenantContext`.
3. `requirePermission` checks the role's permission set (`server/constants/permissions.js`).
4. Handlers use `prisma` (adds `workspaceId` to every where/create) and lead visibility helpers.

## Tenancy model
- Workspace is the tenant. Global models: Workspace, User, Membership, AuditLog, SystemConfig, AuthToken,
  BillingEvent, Invitation (accessed with `basePrisma` and explicit workspace filters).
- Every other model carries `workspaceId` with `onDelete: Cascade`.
- Webhooks find the tenant from the payload (phone number id, page id, connection id) and then run inside
  `runAsTenant`. Workers do the same per job.
- Socket.IO: JWT on handshake, joins `ws:<id>` rooms for the user's memberships; emits go to the current
  tenant's room and carry ids only.

## Data model (main entities)
Contact (= lead) -> ChatMessage, Activity (timeline), Task (follow-ups), ConsentEvent, Project/Unit links.
Project -> Unit, LeadForm. IntegrationConnection (lead sources, secrets hashed, tokens AES-256-GCM encrypted).
Subscription, UsageRecord, BillingEvent (idempotency), ActivationEvent.

## Lead intake
All automatic sources call `intakeLead(workspaceId, fields, {source, consent})`: normalise phone (+91 default),
find existing lead by phone tail (follows merges), add an "enquired again" activity or create the lead, record
consent evidence when given.

## AI
`modules/ai/provider.js` is the only place that talks to a model vendor (OpenAI or Anthropic via HTTPS).
Requests have timeouts, JSON output validated with zod, token usage recorded per workspace. Conversation text is
scrubbed of phone numbers and emails and wrapped as data. No AI provider configured -> 503 with a clear code;
the rest of the CRM is unaffected.

## Frontend
- `src/App.jsx` routes. CRM pages lazy-loaded; legacy WhatsApp tools load their own providers and CSS only when
  opened. Auth state in `AuthContext` (token in localStorage plus httpOnly cookie, see DECISIONS).
- `public/sw.js` caches the app shell only; API responses are never cached.

## Deployment
- Frontend: static build (Vercel config rewrites `/api` to the backend). Backend: Render web service
  (`render.yaml`), `npm start` runs `prisma migrate deploy` then the server. Workers run in-process unless
  `RUN_WORKERS=false` (then `npm run workers` as a separate process).
- Production refuses to start without DATABASE_URL, META_APP_SECRET, ALLOWED_ORIGIN, ENCRYPTION_KEY and a
  32+ character JWT_SECRET.
