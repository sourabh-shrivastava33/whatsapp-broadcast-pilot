# QA checklist

Run on a 360–414 px phone viewport and on desktop. Automated: `cd server && npm test` (148 tests).

## Signup and setup
- [ ] Register with name, business, email, password -> lands on Setup; business step saves; demo workspace opens and is labelled.
- [ ] Forgot password: same message for known/unknown email; reset link works once; old sessions signed out.
- [ ] Email confirmation link works once; resend from Settings says if email is not configured.

## Leads
- [ ] Quick add from Today/Leads (phone required, budget "72L" parsed); duplicate phone shows "open existing lead".
- [ ] Filters (quick chips, project, source, assignee) and search by name/phone; "Show more" paginates.
- [ ] Bulk stage change (Lost needs reason), bulk assign (admin), bulk delete (owner/admin, confirmation).
- [ ] CSV export downloads only visible leads.
- [ ] Import: sample CSV, preview, skip vs update duplicates, per-row errors, consent checkbox respected.

## Lead detail
- [ ] Call opens dialer, then the outcome sheet; connected call on New moves to Contacted.
- [ ] Note draft survives closing the sheet / reload; saves to timeline.
- [ ] Follow-up scheduling and completion (site visit outcome; next follow-up created).
- [ ] Stage track: each stage, Lost requires reason, Booked/Lost cancel open follow-ups.
- [ ] Edit details; consent update recorded with note; delete lead (permission + confirmation).
- [ ] AI summary hidden when AI not configured; clear error when provider fails.

## Pipeline
- [ ] Desktop drag and drop between columns; drop on Lost asks for reason; failure reverts.
- [ ] Phone: stage tabs show counts and lists.

## Chats
- [ ] Inbound message (or demo "simulate") appears live with unread badge; opening marks read.
- [ ] Reply inside 24h; outside window composer disabled with reason; template picker for opted-in leads.
- [ ] Failed message shows error and Retry; internal note never sent.
- [ ] STOP from customer opts out and blocks sending.

## Projects and public pages
- [ ] Create project, add units in bulk, change unit status, archive.
- [ ] Share on WhatsApp / copy link; public page hides unit numbers; enquiry form needs consent and creates a lead tagged to the project; repeat enquiry attaches to existing lead.

## Team and roles
- [ ] Invite link (WhatsApp share), accept with matching email only, revoke.
- [ ] Salesperson sees only own + unassigned leads, cannot export/delete/assign others.
- [ ] Viewer cannot change anything.

## Settings, billing, deletion
- [ ] Follow-up rules save; AI auto-reply only owner.
- [ ] Billing shows real usage vs limits; checkout hidden when payments not configured.
- [ ] Workspace deletion: owner only, typed name, blocked on active paid plan.
- [ ] Sign out on all devices invalidates other sessions.

## Non-functional
- [ ] No horizontal scroll at 360 px except boards/tables; tap targets >= 44 px; keyboard focus visible.
- [ ] Reduced motion respected; app shell loads offline after first visit (production build).
