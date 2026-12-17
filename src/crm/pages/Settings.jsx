import React, { useState } from 'react';
import { Shell } from '../Shell';
import { useApi, useLoad, useAction, useCan, Spinner, LoadError, Field } from '../lib';
import { useAuth } from '../../contexts/AuthContext';
import { PERMISSIONS as P } from '../../constants/permissions';

export default function Settings() {
  const api = useApi();
  const can = useCan();
  const { user, userRole, refreshUser, setSessionToken, logout } = useAuth();
  const { data: ws, error, loading, reload } = useLoad(() => api('/workspace'), [api]);
  const [run, busy] = useAction();
  const edit = can(P.WORKSPACE_EDIT);

  const saveWs = (e) => {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    run(() => api('/workspace', { method: 'PATCH', body: {
      name: fd.get('name'), city: fd.get('city') || undefined, phone: fd.get('phone') || undefined, businessType: fd.get('businessType') || undefined,
      settings: {
        newLeadFirstContactHours: Number(fd.get('firstHours')), inactiveLeadDays: Number(fd.get('inactiveDays')),
        aiEnabled: fd.get('aiEnabled') === 'on', ...(userRole === 'OWNER' ? { aiAutoReply: fd.get('aiAutoReply') === 'on' } : {}),
      },
    } }).then(reload), 'Settings saved');
  };

  return (
    <Shell title="Settings">
      <div className="crm-page narrow">
        <LoadError error={error} onRetry={reload} />
        {loading && !ws && <Spinner />}
        {ws && (
          <form className="panel panel-pad form" onSubmit={saveWs}>
            <h2>Business</h2>
            <fieldset disabled={!edit} style={{ border: 0, padding: 0, margin: 0 }} className="form">
              <Field label="Business name"><input name="name" required defaultValue={ws.name} /></Field>
              <div className="grid-2">
                <Field label="City"><input name="city" defaultValue={ws.city || ''} /></Field>
                <Field label="Business phone" hint="Shown on your public project pages"><input name="phone" type="tel" defaultValue={ws.phone || ''} /></Field>
              </div>
              <Field label="You are a">
                <select name="businessType" defaultValue={ws.businessType || ''}>
                  <option value="">Choose</option><option value="BROKER">Independent broker</option><option value="CHANNEL_PARTNER">Channel partner</option><option value="BROKERAGE">Brokerage with a team</option><option value="DEVELOPER">Developer</option>
                </select>
              </Field>
              <h2>Follow-up rules</h2>
              <div className="grid-2">
                <Field label="Contact new leads within (hours)" hint="A call task is created for new leads"><input name="firstHours" type="number" min="1" max="72" defaultValue={ws.settings.newLeadFirstContactHours} /></Field>
                <Field label="Remind me about quiet leads after (days)"><input name="inactiveDays" type="number" min="2" max="60" defaultValue={ws.settings.inactiveLeadDays} /></Field>
              </div>
              <p className="tiny muted">Automatic reminders only create follow-up tasks. They never change a lead's owner or stage.</p>
              <h2>AI</h2>
              <label className="check"><input type="checkbox" name="aiEnabled" defaultChecked={ws.settings.aiEnabled} /><span>Allow AI summaries of WhatsApp chats. Phone numbers and emails are removed before text is sent to the AI provider.</span></label>
              <label className="check"><input type="checkbox" name="aiAutoReply" defaultChecked={ws.settings.aiAutoReply} disabled={userRole !== 'OWNER'} /><span>Let AI reply to customers on WhatsApp automatically (owner only; off by default). Replies stop when a customer asks for a person.</span></label>
              {edit && <button className="btn primary" disabled={busy}>Save settings</button>}
            </fieldset>
          </form>
        )}

        <form className="panel panel-pad form" onSubmit={(e) => { e.preventDefault(); const name = new FormData(e.currentTarget).get('name'); run(() => api('/auth/me', { method: 'PATCH', body: { name } }).then(refreshUser), 'Profile saved'); }}>
          <h2>Your profile</h2>
          <Field label="Name"><input name="name" required defaultValue={user?.name || ''} /></Field>
          <p className="small muted">{user?.email}{user?.emailVerified ? ' · confirmed' : ' · not confirmed yet'}</p>
          {!user?.emailVerified && <button type="button" className="btn small" disabled={busy} onClick={() => run(() => api('/auth/email/resend', { method: 'POST' }).then((r) => { if (!r.delivered) throw new Error(r.message); }), 'Confirmation email sent')}>Send confirmation email</button>}
          <button className="btn" disabled={busy}>Save profile</button>
        </form>

        <form className="panel panel-pad form" onSubmit={(e) => {
          e.preventDefault();
          const fd = new FormData(e.currentTarget); const form = e.currentTarget;
          run(() => api('/auth/password/change', { method: 'POST', body: { currentPassword: fd.get('current'), newPassword: fd.get('next') } }).then((r) => { setSessionToken(r.token); form.reset(); }), 'Password changed. Other devices were signed out.');
        }}>
          <h2>Password</h2>
          <Field label="Current password"><input name="current" type="password" required autoComplete="current-password" /></Field>
          <Field label="New password" hint="At least 8 characters"><input name="next" type="password" required minLength={8} autoComplete="new-password" /></Field>
          <button className="btn" disabled={busy}>Change password</button>
        </form>

        <section className="panel panel-pad stack">
          <h2>Security and data</h2>
          <button className="btn" disabled={busy} onClick={() => run(() => api('/auth/logout-all', { method: 'POST' }).then(() => logout()).then(() => window.location.assign('/login')))}>Sign out on all devices</button>
          {can(P.LEADS_EXPORT) && <p className="small">Export your leads any time from the Leads list (download button). Your data is yours.</p>}
        </section>
        {userRole === 'OWNER' && ws && <DeleteWorkspace name={ws.name} />}
      </div>
    </Shell>
  );
}

function DeleteWorkspace({ name }) {
  const api = useApi();
  const { refreshWorkspaces } = useAuth();
  const [typed, setTyped] = useState('');
  const [run, busy] = useAction();
  return (
    <section className="panel panel-pad stack" style={{ borderColor: '#E3B7AE' }}>
      <h2>Delete workspace</h2>
      <p className="small">This permanently deletes {name} with all leads, chats, projects, follow-ups and consent records. It cannot be undone. Export your leads first if you need them. A paid plan has to be cancelled before deletion.</p>
      <Field label={`Type "${name}" to confirm`}><input value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" /></Field>
      <button className="btn danger" disabled={busy || typed.trim() !== name} onClick={() => run(async () => {
        await api('/workspace', { method: 'DELETE', body: { confirmName: typed.trim() } });
        localStorage.removeItem('activeWorkspaceId');
        await refreshWorkspaces();
        window.location.assign('/today');
      }, 'Workspace deleted')}>Delete permanently</button>
    </section>
  );
}
