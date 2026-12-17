import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import { Shell } from '../Shell';
import { useApi, useLoad, useAction, useCan, useToast, Spinner, LoadError, Sheet, Field, when } from '../lib';
import { PERMISSIONS as P } from '../../constants/permissions';

const STATUS = {
  CONNECTED: ['Connected', 'wa'], PENDING: ['Waiting for the first lead', 'soft'], ERROR: ['Needs attention', 'due'],
  NOT_CONNECTED: ['Not connected', 'soft'], NOT_CONFIGURED: ['Not set up on the server', 'soft'], DISCONNECTED: ['Disconnected', 'soft'],
};
const Status = ({ s }) => <span className={`pill ${STATUS[s]?.[1] || 'soft'}`}>{STATUS[s]?.[0] || s}</span>;
const PROVIDER = { GOOGLE_LEAD_FORM: 'Google Ads lead form', PORTAL_EMAIL: 'Property portal emails', META_LEAD_ADS: 'Facebook & Instagram lead ads' };

/** Lead sources. Every status here comes from the server; nothing is shown as connected unless a real event arrived. */
export default function Integrations() {
  const api = useApi();
  const can = useCan();
  const { data, error, loading, reload } = useLoad(() => api('/integrations'), [api]);
  const forms = useLoad(() => api('/forms'), [api]);
  const [adding, setAdding] = useState(null);
  const [secret, setSecret] = useState(null);
  const [run, busy] = useAction();
  const manage = can(P.INTEGRATIONS_MANAGE);
  const conns = (data?.connections || []).filter((c) => c.status !== 'DISCONNECTED');

  return (
    <Shell title="Lead sources">
      <div className="crm-page narrow">
        <h1>Lead sources</h1>
        <p className="muted">Connect the places your enquiries come from. New enquiries become leads automatically, and repeat enquiries are added to the existing lead.</p>
        <LoadError error={error} onRetry={reload} />
        {loading && !data && <Spinner />}
        {data && (
          <>
            <section className="panel panel-pad stack">
              <div className="row between"><h2>WhatsApp Business</h2><Status s={data.whatsapp.status} /></div>
              <p className="small muted">Uses the official WhatsApp Cloud API. Customers who message your number become leads, and you reply from Chats.</p>
              {data.whatsapp.accounts.map((a) => <p key={a.id} className="small">{a.displayName || 'Number'} {a.displayPhoneNumber}{a.accountMode === 'DEMO' ? ' (demo, nothing is sent)' : ''}{a.qualityRating ? ` · quality ${a.qualityRating.toLowerCase()}` : ''}</p>)}
              {data.whatsapp.lastInboundAt && <p className="small muted">Last message received {when(data.whatsapp.lastInboundAt)}</p>}
              {data.whatsapp.issues.map((i) => <div key={i} className="warn-note small">{i}</div>)}
              {manage && <Link className="btn small" to="/accounts">{data.whatsapp.accounts.length ? 'Manage numbers' : 'Connect a WhatsApp number'}</Link>}
            </section>

            <section className="panel panel-pad stack">
              <div className="row between"><h2>Website and project forms</h2><Status s={data.webForms.status} /></div>
              <p className="small muted">Each project can have a share page and an enquiry form. Form submissions record the customer's consent.</p>
              {(forms.data || []).map((f) => <FormRow key={f.id} form={f} manage={manage} onChange={forms.reload} />)}
              {manage && <Link className="btn small" to="/projects">Create forms from a project</Link>}
            </section>

            {conns.map((c) => (
              <section key={c.id} className="panel panel-pad stack">
                <div className="row between"><h2>{c.label || PROVIDER[c.provider]}</h2><Status s={c.status} /></div>
                <p className="small muted">{PROVIDER[c.provider]}{c.lastEventAt ? ` · last lead ${when(c.lastEventAt)}` : ''}</p>
                {c.lastError && <div className="warn-note small">{c.lastError}</div>}
                {c.inboundUrl && <><span className="small strong">Webhook address</span><div className="code-box">{c.inboundUrl}</div></>}
                {manage && <button className="btn small danger" disabled={busy} onClick={() => run(() => api(`/integrations/${c.id}`, { method: 'DELETE' }).then(reload), 'Disconnected')}>Disconnect</button>}
              </section>
            ))}

            {manage && (
              <section className="section">
                <h2>Add a source</h2>
                <div className="list">
                  <button className="list-row" style={btnRow} onClick={() => setAdding('META_LEAD_ADS')}><span className="title grow">Facebook & Instagram lead ads</span>›</button>
                  <button className="list-row" style={btnRow} onClick={() => setAdding('GOOGLE_LEAD_FORM')}><span className="title grow">Google Ads lead forms</span>›</button>
                  <button className="list-row" style={btnRow} onClick={() => setAdding('PORTAL_EMAIL')}><span className="title grow">Property portal emails (99acres, MagicBricks, Housing)</span>›</button>
                </div>
              </section>
            )}

            <section className="panel panel-pad stack">
              <h2>Other services</h2>
              <p className="small">AI assistance: <Status s={data.ai.status} /></p>
              <p className="small">Email (verification, invitations): <Status s={data.email.status} /></p>
              <p className="small">Online payments: <Status s={data.payments.status} />{data.payments.status === 'CONNECTED' && data.payments.mode === 'test' ? ' (test mode)' : ''}</p>
            </section>
          </>
        )}
      </div>
      {adding && <AddSource provider={adding} onClose={() => setAdding(null)} onAdded={(r) => { setAdding(null); if (r.secret) setSecret(r); reload(); }} />}
      {secret && <SecretSheet conn={secret} onClose={() => setSecret(null)} />}
    </Shell>
  );
}
const btnRow = { width: '100%', border: 0, borderTop: '1px solid var(--line)', background: 'transparent', font: 'inherit', textAlign: 'left', cursor: 'pointer' };

function FormRow({ form, manage, onChange }) {
  const api = useApi();
  const toast = useToast();
  const [run, busy] = useAction();
  const url = `${window.location.origin}/f/${form.token}`;
  return (
    <div className="row wrap between" style={{ borderTop: '1px solid var(--line)', paddingTop: 8 }}>
      <div className="grow"><div className="strong small">{form.name}</div><div className="tiny muted">{form.project?.name || 'No project'} · {form.submissions} submissions{form.isActive ? '' : ' · turned off'}</div></div>
      <button className="btn small" onClick={() => navigator.clipboard?.writeText(url).then(() => toast('Form link copied'))}>Copy link</button>
      {manage && <button className="btn small ghost" disabled={busy} onClick={() => run(() => api(`/forms/${form.id}`, { method: 'PATCH', body: { isActive: !form.isActive } }).then(onChange))}>{form.isActive ? 'Turn off' : 'Turn on'}</button>}
    </div>
  );
}

function AddSource({ provider, onClose, onAdded }) {
  const api = useApi();
  const [run, busy] = useAction();
  const [label, setLabel] = useState('');
  const [pageId, setPageId] = useState('');
  const [token, setToken] = useState('');
  const submit = (e) => {
    e.preventDefault();
    run(() => api('/integrations', { method: 'POST', body: provider === 'META_LEAD_ADS' ? { provider, label: label || undefined, pageId, pageAccessToken: token } : { provider, label: label || undefined } }).then(onAdded));
  };
  return (
    <Sheet title={PROVIDER[provider]} onClose={onClose}>
      <form className="form" onSubmit={submit}>
        {provider === 'META_LEAD_ADS' && (
          <>
            <p className="small muted">You need your Facebook Page ID and a Page access token with the leads_retrieval permission. The token is stored encrypted and checked with Facebook now.</p>
            <Field label="Facebook Page ID"><input inputMode="numeric" required value={pageId} onChange={(e) => setPageId(e.target.value.trim())} /></Field>
            <Field label="Page access token"><input required value={token} onChange={(e) => setToken(e.target.value.trim())} autoComplete="off" /></Field>
          </>
        )}
        {provider === 'GOOGLE_LEAD_FORM' && <p className="small muted">You get a webhook address and a key. Paste both into the lead form extension in Google Ads, then send a test lead.</p>}
        {provider === 'PORTAL_EMAIL' && <p className="small muted">You get an address that accepts enquiry emails from an email forwarding service. Forward your portal enquiry emails to it and each enquiry becomes a lead.</p>}
        <Field label="Name (optional)"><input value={label} onChange={(e) => setLabel(e.target.value)} placeholder={provider === 'PORTAL_EMAIL' ? '99acres enquiries' : ''} /></Field>
        <button className="btn primary block" disabled={busy}>{provider === 'META_LEAD_ADS' ? 'Connect page' : 'Create'}</button>
      </form>
    </Sheet>
  );
}

function SecretSheet({ conn, onClose }) {
  const toast = useToast();
  const copy = (t) => navigator.clipboard?.writeText(t).then(() => toast('Copied'));
  return (
    <Sheet title="Copy these now" onClose={onClose}>
      <div className="warn-note small">The key is shown only once. If you lose it, disconnect and create a new source.</div>
      <span className="small strong">Webhook address</span>
      <div className="code-box">{conn.inboundUrl}</div>
      <button className="btn small" onClick={() => copy(conn.inboundUrl)}>Copy address</button>
      <span className="small strong">{conn.provider === 'GOOGLE_LEAD_FORM' ? 'Key (google_key)' : 'Key (send as ?key= or the X-Integration-Key header)'}</span>
      <div className="code-box">{conn.secret}</div>
      <button className="btn small" onClick={() => copy(conn.secret)}>Copy key</button>
    </Sheet>
  );
}
