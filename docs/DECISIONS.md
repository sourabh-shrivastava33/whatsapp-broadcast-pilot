# Decisions

Reversible engineering choices made without asking, with the reason. Newest last.

1. **Extend the existing repo instead of starting over.** It already had Meta Cloud API, BullMQ, Socket.IO and
   multi-workspace auth. Broadcast tools kept under `/wa` so nothing that worked was removed.
2. **Contact = Lead.** The Contact table gained lead fields (stage, temperature, source, budget, assignee,
   follow-up). Avoids a second person table and keeps WhatsApp history attached.
3. **Legacy stages mapped in the migration.** HOT/WARM/COLD -> NEW + temperature; VISIT_BOOKED -> SITE_VISIT;
   HUMAN_NEEDED -> NEW + needsHuman; CLOSED -> LOST with reason "Legacy stage CLOSED (review)".
4. **Role MEMBER is shown as "Salesperson".** No enum rename, no data migration.
5. **Salespeople see own + unassigned leads.** Lets small teams pick up new leads without an admin.
6. **Logging a connected call moves New -> Contacted.** Removes a tap; documented in the UI.
7. **Tenant isolation enforced in the data layer** (fail-closed Prisma extension), not only in handlers.
8. **AI auto-reply off by default, owner-only switch.** Sending AI text to customers is a business decision.
9. **Assistant answers from fixed queries, not an LLM.** Numbers must be traceable.
10. **Socket events carry ids only.** Rooms are per workspace but lead visibility is per salesperson.
11. **Session token kept in localStorage as well as the httpOnly cookie.** The legacy app and Socket.IO depend on
    it. Risk: XSS could read it. Mitigations: no `dangerouslySetInnerHTML` in new code, helmet, short 7-day TTL,
    token version for sign-out-everywhere. Revisit: cookie-only sessions.
12. **Meta app subscription is the platform operator's job.** Tenants connect numbers; the platform webhook URL
    and verify token are global (per-tenant tokens still accepted for old setups).
13. **Prices are hypotheses** in `server/config/plans.js` (override with PLANS_JSON). No 5-seat minimum.
14. **Razorpay live mode needs RAZORPAY_ALLOW_LIVE=true.** Plans change only after the verified webhook.
15. **Workspace deletion is self-serve for owners** (typed confirmation, blocked while a paid plan is active).
    Audit log keeps ids only.
16. **General API rate limit raised to 1,500 requests per 15 minutes per IP** (`API_RATE_LIMIT_PER_15M`).
    Offices share an IP and each screen makes several calls; credentials, sends and forms have tight limits.
17. **Working product name "Sitewise"** in one constant (`APP_NAME` in `src/crm/lib.jsx`) plus index.html and
    manifest. Rename freely.
18. **Excel files must be saved as CSV** for import. Avoids a heavy spreadsheet parser dependency.
19. **Offline scope is honest:** app shell + unsaved note drafts only. No offline queue of CRM writes.
20. **Salespeople lost the legacy contacts/segments/broadcast permissions** (security review). Those routes see
    the whole workspace; salespeople use the visibility-filtered CRM routes instead. Broadcasts are admin-only.
21. **Duplicate-phone errors only name the existing lead if the user may see it**, and imports never modify
    leads the importer cannot see.
22. **Workspace deletion is blocked while any provider subscription is not cancelled**, and a second checkout
    is refused while a paid subscription exists, so customers are never billed for a deleted workspace.
23. **Production migrations must be re-runnable.** Prisma 7 runs a migration's statements without a surrounding
    transaction, so a failure part-way leaves the earlier statements applied (seen on 17 Dec 2026 when
    `20261217000000_crm_foundation` failed on Neon). Guard DDL with `IF NOT EXISTS` (constraints via a
    `pg_constraint` check) and keep data updates idempotent, so recovery is `prisma migrate resolve
    --rolled-back <name>` and a redeploy. Do not add BEGIN/COMMIT to a migration: Prisma then cannot record
    the real error. Migrations use `DIRECT_URL` (non-pooled) when set.
    Production also carries an out-of-repo migration, `20260603103404_add_lead_flow_schema` (empty tables
    Project, ContactProject, LeadFlowEvent, LeadFlowAudit). crm_foundation upgrades that `Project` in place;
    the other three are unused leftovers and can be dropped later.
