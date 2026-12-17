import React, { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Shell } from '../Shell';
import { useApi, useLoad, useAction, useToast, Spinner, LoadError, Field } from '../lib';
import { useAuth } from '../../contexts/AuthContext';

const STEPS = [
  { id: 'business', title: 'Tell us about your business', done: (ws) => ws.onboarding.completedSteps.includes('business') },
  { id: 'project', title: 'Add a project you sell', event: 'FIRST_PROJECT', to: '/projects?new=1', why: 'Each project gets a share page and an enquiry form.' },
  { id: 'leads', title: 'Bring in your leads', event: 'FIRST_LEAD', to: '/import', why: 'Import a CSV or add leads by hand. Duplicates are caught by phone number.' },
  { id: 'whatsapp', title: 'Connect WhatsApp Business', event: 'FIRST_WHATSAPP_CONNECTION', to: '/integrations', why: 'Customers who message you become leads and you reply from Chats. Optional; you can do this later.' },
  { id: 'team', title: 'Invite your team', event: 'FIRST_TEAM_INVITE', to: '/team', why: 'Optional. Salespeople only see the leads assigned to them.' },
];

/** About ten minutes from signup to a working CRM. Every step can be skipped and revisited. */
export default function Setup() {
  const api = useApi();
  const nav = useNavigate();
  const { refreshWorkspaces, activeWorkspace } = useAuth();
  const { data: ws, error, loading, reload } = useLoad(() => api('/workspace'), [api]);
  const [run, busy] = useAction();
  const [demoBusy, setDemoBusy] = useState(false);
  const toast = useToast();

  if (loading && !ws) return <Shell title="Setup"><Spinner /></Shell>;
  if (!ws) return <Shell title="Setup"><div className="crm-page narrow"><LoadError error={error} onRetry={reload} /></div></Shell>;

  const doneIds = new Set(ws.onboarding.completedSteps);
  const evDone = (e) => ws.activation.some((a) => a.event === e && a.completedAt);
  const isDone = (s) => doneIds.has(s.id) || (s.event && evDone(s.event));
  const businessDone = doneIds.has('business');

  const saveBusiness = (e) => {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    run(async () => {
      await api('/workspace', { method: 'PATCH', body: { name: fd.get('name'), businessType: fd.get('businessType') || undefined, city: fd.get('city') || undefined, phone: fd.get('phone') || undefined } });
      await api('/workspace/onboarding', { method: 'POST', body: { step: 'business' } });
      await refreshWorkspaces(activeWorkspace?.id);
      reload();
    });
  };
  const finish = () => run(async () => { await api('/workspace/onboarding', { method: 'POST', body: { dismissed: true } }); await refreshWorkspaces(activeWorkspace?.id); nav('/today'); });
  const openDemo = async () => {
    setDemoBusy(true);
    try { const r = await api('/demo-workspace', { method: 'POST' }); await refreshWorkspaces(r.workspaceId); window.location.assign('/today'); }
    catch (e) { setDemoBusy(false); toast(e.message, 'error'); }
  };

  return (
    <Shell title="Get set up">
      <div className="crm-page narrow">
        <div><h1>Get set up</h1><p className="muted">Five short steps. Skip anything and come back from this page later.</p></div>
        {!businessDone ? (
          <form className="panel panel-pad form" onSubmit={saveBusiness}>
            <h2>Tell us about your business</h2>
            <Field label="Business name"><input name="name" required defaultValue={ws.name} /></Field>
            <Field label="You are a">
              <select name="businessType" defaultValue={ws.businessType || ''} required>
                <option value="">Choose</option><option value="BROKER">Independent broker</option><option value="CHANNEL_PARTNER">Channel partner</option><option value="BROKERAGE">Brokerage with a team</option><option value="DEVELOPER">Developer</option>
              </select>
            </Field>
            <div className="grid-2">
              <Field label="City"><input name="city" defaultValue={ws.city || ''} placeholder="Pune" /></Field>
              <Field label="Business phone" hint="Shown on project pages you share"><input name="phone" type="tel" defaultValue={ws.phone || ''} /></Field>
            </div>
            <button className="btn primary" disabled={busy}>Continue</button>
          </form>
        ) : (
          <div className="steps">
            {STEPS.map((s, i) => (
              <Link key={s.id} to={s.to || '/settings'} className={`step ${isDone(s) ? 'done' : ''}`}>
                <span className="tick">{isDone(s) ? '✓' : i + 1}</span>
                <span className="grow"><span className="title strong">{s.title}</span>{s.why && <span className="small muted" style={{ display: 'block' }}>{s.why}</span>}</span>
              </Link>
            ))}
          </div>
        )}
        <section className="panel panel-pad stack">
          <h2>Want to look around first?</h2>
          <p className="small muted">Open a separate demo workspace filled with sample leads, chats and projects. It is clearly labelled, sends no real messages, and you can reset it any time.</p>
          <button className="btn" onClick={openDemo} disabled={demoBusy}>{demoBusy ? 'Preparing demo…' : 'Open the demo workspace'}</button>
        </section>
        {businessDone && <button className="btn primary" onClick={finish} disabled={busy}>Go to Today</button>}
      </div>
    </Shell>
  );
}
