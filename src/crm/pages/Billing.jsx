import React, { useState } from 'react';
import { Shell } from '../Shell';
import { useApi, useLoad, useAction, useCan, Spinner, LoadError, inr } from '../lib';
import { PERMISSIONS as P } from '../../constants/permissions';

const LIMIT_LABELS = { seats: 'Team members', activeLeads: 'Open leads', projects: 'Active projects', aiActions: 'AI actions this month' };
const LIMIT_KEYS = { seats: 'seats', activeLeads: 'activeLeads', projects: 'projects', aiActions: 'aiActionsPerMonth' };

export default function Billing() {
  const api = useApi();
  const can = useCan();
  const { data, error, loading, reload } = useLoad(() => api('/billing'), [api]);
  const [seats, setSeats] = useState(2);
  const [run, busy] = useAction();
  const checkout = (planId) => run(async () => {
    const r = await api('/billing/checkout', { method: 'POST', body: { planId, seats } });
    window.location.assign(r.checkoutUrl);
  });
  return (
    <Shell title="Plan & billing">
      <div className="crm-page narrow">
        <LoadError error={error} onRetry={reload} />
        {loading && !data && <Spinner />}
        {data && (
          <>
            <section className="panel panel-pad stack">
              <div className="row between"><h2>{data.plan.name} plan</h2>{data.subscription?.status && data.subscription.status !== 'ACTIVE' && <span className="pill due">{data.subscription.status.toLowerCase().replace('_', ' ')}</span>}</div>
              {data.subscription?.lastPaymentError && <div className="warn-note small">Last payment problem: {data.subscription.lastPaymentError}</div>}
              {Object.entries(LIMIT_LABELS).map(([k, label]) => {
                const limit = data.limits[LIMIT_KEYS[k]]; const used = data.usage[k];
                return (
                  <div key={k} className="stack" style={{ gap: 4 }}>
                    <div className="row between small"><span>{label}</span><strong>{used}{limit != null ? ` of ${limit}` : ''}</strong></div>
                    {limit != null && <div className="bar"><i style={{ width: `${Math.min(100, (used / Math.max(limit, 1)) * 100)}%`, background: used >= limit ? 'var(--marigold)' : undefined }} /></div>}
                  </div>
                );
              })}
              <p className="tiny muted">WhatsApp messages sent this month: {data.usage.whatsappMessagesSent}. Meta bills WhatsApp conversation charges to your WhatsApp Business account directly.</p>
            </section>
            <h2>Plans</h2>
            {!data.paymentsConfigured && <div className="info-note small">Online payment is not switched on yet. To upgrade, contact us and we will set up your plan.</div>}
            <div className="stack">
              {data.plans.map((p) => (
                <section key={p.id} className="panel panel-pad stack">
                  <div className="row between"><h3>{p.name}</h3><span className="strong">{p.priceInr === 0 ? 'Free' : `${inr(p.priceInr)}${p.perSeat ? ' per user' : ''} / month`}</span></div>
                  {p.tagline && <p className="small muted">{p.tagline}</p>}
                  {p.features?.length > 0 && <ul className="signal-list small">{p.features.map((f) => <li key={f}>{f}</li>)}</ul>}
                  {p.perSeat && p.id !== data.plan.id && can(P.BILLING_MANAGE) && data.paymentsConfigured && (
                    <label className="row small">Users <input type="number" min={p.minSeats || 1} max={p.maxSeats || 50} value={seats} onChange={(e) => setSeats(Number(e.target.value))} style={{ width: 90 }} /></label>
                  )}
                  {p.id === data.plan.id ? <span className="pill soft">Current plan</span>
                    : p.priceInr > 0 && can(P.BILLING_MANAGE) && data.paymentsConfigured && <button className="btn primary small" disabled={busy} onClick={() => checkout(p.id)}>Upgrade to {p.name}</button>}
                </section>
              ))}
            </div>
            <p className="tiny muted">Prices exclude 18% GST. Pricing is introductory and may change; you will be told before any change applies to you.</p>
          </>
        )}
      </div>
    </Shell>
  );
}
