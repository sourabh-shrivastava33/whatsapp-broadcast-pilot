/**
 * Normalize a phone number to digits with country code (E.164 without '+').
 * Indian 10-digit mobiles get the default country code. Returns null when not plausible.
 */
export function normalizePhone(input, defaultCountryCode = '91') {
  if (input == null) return null;
  let s = String(input).trim();
  const hadPlus = s.startsWith('+');
  let d = s.replace(/\D/g, '');
  if (!d) return null;
  if (!hadPlus && d.startsWith('00')) d = d.slice(2);
  else if (!hadPlus && d.length === 11 && d.startsWith('0')) d = d.slice(1); // 0 98765 43210
  if (!hadPlus && d.length === 10) d = defaultCountryCode + d;
  if (d.length < 8 || d.length > 15) return null;
  return d;
}

/** Last 10 digits, used to spot duplicates stored with/without country code. */
export const phoneTail = (p) => String(p || '').replace(/\D/g, '').slice(-10);

/** Pretty display: +91 98765 43210 */
export function formatPhone(p) {
  const d = String(p || '');
  if (d.length === 12 && d.startsWith('91')) return `+91 ${d.slice(2, 7)} ${d.slice(7)}`;
  return d ? `+${d}` : '';
}
