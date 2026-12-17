# PRD: Sitewise v1

Status: built in this branch unless marked "Not built".

## A. Accounts, workspaces, roles
- Email + password signup creates a workspace (you are Owner) on the free plan. Email confirmation and password
  reset by email (needs RESEND_API_KEY; the UI says when email is not configured).
- Roles: Owner (everything, billing, deletion), Admin (all leads, team, projects, sources), Salesperson (own and
  unassigned leads), Viewer (read only).
- Invitations by link (7 days, single use, must match the invited email); shareable on WhatsApp.
- Sign out on all devices; password change signs other devices out.
- Owner can delete the workspace and all its data (typed confirmation; paid plan must be cancelled first).

## B. Leads
- Sources: manual, CSV import (up to 5,000 rows, per-row report, in-file and existing duplicates), web/project
  forms, Facebook/Instagram lead ads (page webhook), Google Ads lead forms (webhook + key), portal emails
  (forwarded email webhook), WhatsApp inbound.
- Duplicate rule: same last 10 digits of phone, or same email. Repeat enquiries attach to the existing lead.
- Merge two leads (moves chats, activities, tasks, consent).
- Fields: name, phone, email, budget range (accepts 45L / 1.2Cr), location, property type, project, unit,
  interest (hot/warm/cold), assignee, source, next follow-up.
- Notes, call log with outcome, timeline, bulk stage/assign/delete, CSV export (audited).

## C. Pipeline
- Stages New, Contacted, Site visit, Negotiation, Booked, Lost. Lost requires a reason; Booked/Lost cancel open
  follow-ups. Stage history is in the timeline. Logging a connected call moves New to Contacted.
- Desktop: kanban with drag and drop. Phone: stage tabs with a list.

## D. WhatsApp inbox
- Official Cloud API. Webhook signatures verified (X-Hub-Signature-256), idempotent on message id.
- Free-text replies only inside 24h of the customer's last message; otherwise approved templates for opted-in
  customers. STOP/unsubscribe keywords opt out; START opts back in.
- Message statuses (sent, delivered, read, failed with error), retry of failed text, internal notes, unread counts.
- Usage of outbound messages is recorded per month.

## E. Follow-up automation
- Every 15 minutes: new leads not contacted within N hours get a "first contact" call task; open leads quiet for
  N days get a weekly follow-up task. Idempotent. Never changes owner or stage.

## F. Projects and inventory
- Projects with price range, RERA id, amenities, brochure link; units with type/BHK/area/price/status.
- Public project page (configurations summarised, unit numbers private) with enquiry form and consent capture.

## G. AI (optional)
- Chat summary (requirements, budget, questions, objections, commitments, next step) with schema validation,
  timeout, usage tracking, PII scrubbing, prompt-injection framing. Stored as a suggestion.
- Lead signals and next-step suggestions are rule-based and show their reasons.
- Assistant answers fixed questions from database queries (no generated numbers).
- Auto-reply on WhatsApp exists from the original product; off by default, owner-only switch.

## Commercial
- Plans and limits enforced server-side (seats, open leads, projects, AI actions).
- Razorpay subscriptions in test mode; live keys refused unless RAZORPAY_ALLOW_LIVE=true. Webhook verified and
  idempotent; plan changes only after the provider confirms payment.
- Demo workspace with sample data, clearly labelled, resettable; demo WhatsApp account never calls Meta.
- Public landing and pricing pages.

## Not built yet
- Daily summary email and web push notifications.
- Offline data sync (only the app shell and unsaved note drafts work offline).
- Self-serve plan cancellation in-app (cancel via Razorpay; webhook downgrades).
- Field-level edit history beyond the activity timeline.
