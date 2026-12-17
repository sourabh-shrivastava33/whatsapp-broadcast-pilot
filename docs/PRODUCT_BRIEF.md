# Product brief

## Who it is for
Independent brokers, channel partners and small brokerages (1–10 salespeople) in Indian cities, plus small
developers who sell through them. They work from a phone, most enquiries arrive on WhatsApp, portals
(99acres, MagicBricks, Housing) and Facebook/Instagram ads, and follow-up discipline decides who closes.

## The problem
Leads are scattered across WhatsApp chats, portal emails, ad dashboards and notebooks. Follow-ups are missed,
the same buyer is called by two people, and owners cannot see what their team did. Enterprise real estate CRMs
are built for large developers: demo-led sales, minimum seat counts, desktop-first screens.

## What we are building
A self-serve CRM that a broker can set up in about ten minutes and use from a 360-pixel phone:
- One lead list from every source, with duplicates caught by phone number.
- A Today screen that says who to call next and why.
- A WhatsApp inbox on the official Cloud API, tied to the lead.
- A simple pipeline: New, Contacted, Site visit, Negotiation, Booked, Lost.
- Projects with units, a shareable project page and an enquiry form that records consent.
- Owner visibility into team activity, with every number traceable to the leads behind it.
- Optional AI that summarises chats and explains its suggestions. Everything works without AI.

## What we are not building (now)
ERP features: payment schedules, demand letters, construction tracking, accounting. Unofficial WhatsApp automation.
Mass cold messaging. A clone of any existing product.

## How we will know it works
Activation events are tracked per workspace: first project, first lead, first import, WhatsApp connected,
first conversation, first follow-up done, first team invite. Pilot goal: a new broker reaches "first follow-up
done" on day one. Retention is measured by weekly follow-ups completed per active user.

## Pricing (hypotheses to test)
Starter free (1 user, 100 open leads), Solo ₹499/month, Team ₹399/user/month (2–10 users, no 5-seat minimum),
prices excluding GST. AI and voice add-ons later. Configured in `server/config/plans.js` or `PLANS_JSON`.
