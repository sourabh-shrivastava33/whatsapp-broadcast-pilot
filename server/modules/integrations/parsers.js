/**
 * Parse a property-portal enquiry email (99acres, MagicBricks, Housing.com, NoBroker, etc.)
 * into lead fields. Portals change formats often, so this is a tolerant, label-based parser;
 * anything it cannot read is left empty and the raw text is kept in the lead note.
 */
const PORTALS = [
  { re: /99acres/i, name: '99acres' },
  { re: /magicbricks/i, name: 'MagicBricks' },
  { re: /housing\.com|housing/i, name: 'Housing.com' },
  { re: /nobroker/i, name: 'NoBroker' },
  { re: /squareyards/i, name: 'Square Yards' },
  { re: /commonfloor/i, name: 'CommonFloor' },
];

export function detectPortal(from = '', subject = '', text = '') {
  const hay = `${from} ${subject} ${text.slice(0, 500)}`;
  return PORTALS.find((p) => p.re.test(hay))?.name || null;
}

const label = (text, ...names) => {
  for (const n of names) {
    const m = text.match(new RegExp(`(?:^|\\n)\\s*${n}\\s*[:\\-]\\s*(.+)`, 'i'));
    if (m) return m[1].trim().slice(0, 200);
  }
  return null;
};

export function parsePortalEmail({ from = '', subject = '', text = '' }) {
  const body = String(text).replace(/\r/g, '');
  const phoneLabel = label(body, 'mobile(?: no\\.?| number)?', 'phone(?: no\\.?| number)?', 'contact(?: no\\.?| number)?');
  const phoneAny = body.match(/(?:\+?91[\s-]?)?[6-9]\d{4}[\s-]?\d{5}/);
  const emailLabel = label(body, 'e-?mail(?: id)?');
  const emailAny = body.match(/[\w.+-]+@[\w-]+\.[\w.]+/g)?.find((e) => !/99acres|magicbricks|housing|nobroker|noreply|no-reply/i.test(e));
  return {
    name: label(body, 'name', 'buyer name', 'customer name', 'contact person') || null,
    phone: phoneLabel || phoneAny?.[0] || null,
    email: (emailLabel?.match(/[\w.+-]+@[\w-]+\.[\w.]+/)?.[0]) || emailAny || null,
    preferredLocation: label(body, 'location', 'locality', 'city'),
    propertyType: label(body, 'property type', 'property'),
    notes: [subject, label(body, 'message', 'requirement', 'query')].filter(Boolean).join(' — ').slice(0, 1000) || null,
    portal: detectPortal(from, subject, body),
  };
}

/** Google Ads lead form webhook payload → lead fields. */
export function parseGoogleLead(payload) {
  const cols = Object.fromEntries((payload.user_column_data || []).map((c) => [c.column_id, c.string_value]));
  return {
    name: cols.FULL_NAME || [cols.FIRST_NAME, cols.LAST_NAME].filter(Boolean).join(' ') || null,
    phone: cols.PHONE_NUMBER || null,
    email: cols.EMAIL || null,
    preferredLocation: cols.CITY || null,
  };
}

/** Meta Lead Ads Graph API lead → lead fields. */
export function parseMetaLead(lead) {
  const f = Object.fromEntries((lead.field_data || []).map((x) => [String(x.name).toLowerCase(), x.values?.[0]]));
  return {
    name: f.full_name || [f.first_name, f.last_name].filter(Boolean).join(' ') || null,
    phone: f.phone_number || f.phone || null,
    email: f.email || null,
    preferredLocation: f.city || null,
  };
}
