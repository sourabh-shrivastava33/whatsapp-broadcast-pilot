import { basePrisma } from '../../db.js';
import { decryptSecret } from '../../lib/crypto.js';
import { META_API_BASE_URL, META_API_VERSION } from '../../constants.js';
import { fetchWithTimeout } from '../../utils.js';
import { intakeLead } from '../leads/intake.js';
import { parseMetaLead } from './parsers.js';
import { logger } from '../../logger.js';

/**
 * Handle a `leadgen` change from a Facebook Page webhook: look up the connected page, fetch the
 * lead from the Graph API with that page's token, and create/update the CRM lead.
 * Several pages/ad accounts per workspace are supported (one IntegrationConnection per page).
 */
export async function handleLeadgenChange(value, { transport } = {}) {
  const pageId = String(value?.page_id || '');
  const leadgenId = String(value?.leadgen_id || '');
  if (!pageId || !leadgenId) return { status: 'ignored' };
  const conn = await basePrisma.integrationConnection.findUnique({ where: { provider_externalId: { provider: 'META_LEAD_ADS', externalId: pageId } } });
  if (!conn || conn.status === 'DISCONNECTED' || !conn.credentials) return { status: 'no_connection' };
  try {
    const { pageAccessToken } = JSON.parse(decryptSecret(conn.credentials));
    const url = `${META_API_BASE_URL}/${META_API_VERSION}/${encodeURIComponent(leadgenId)}?fields=field_data,created_time,form_id,ad_name,campaign_name&access_token=${encodeURIComponent(pageAccessToken)}`;
    const res = transport ? await transport(url) : await fetchWithTimeout(url, {}, 15000);
    const data = await res.json();
    if (!res.ok) throw new Error(data.error?.message || `Graph API ${res.status}`);
    const fields = parseMetaLead(data);
    const r = await intakeLead(conn.workspaceId, fields, { source: 'META_LEAD_AD', sourceDetail: data.campaign_name || data.ad_name || `Form ${data.form_id || value.form_id || ''}`.trim() });
    await basePrisma.integrationConnection.update({ where: { id: conn.id }, data: { status: 'CONNECTED', lastEventAt: new Date(), lastError: r.status === 'rejected' ? 'Lead had no valid phone number' : null } });
    return r;
  } catch (err) {
    logger.warn('Meta lead fetch failed', { connectionId: conn.id, error: err.message });
    await basePrisma.integrationConnection.update({ where: { id: conn.id }, data: { status: 'ERROR', lastError: String(err.message).slice(0, 300) } });
    return { status: 'error' };
  }
}
