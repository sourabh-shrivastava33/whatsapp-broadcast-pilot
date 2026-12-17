import React, { useState } from 'react';
import { Shell } from '../Shell';
import { useApi, useLoad, useAction, useCan, useToast, Spinner, LoadError, Sheet, Field, ROLE_LABELS, waHref, when } from '../lib';
import { useAuth } from '../../contexts/AuthContext';
import { PERMISSIONS as P } from '../../constants/permissions';

export default function Team() {
  const api = useApi();
  const can = useCan();
  const toast = useToast();
  const { user, userRole } = useAuth();
  const members = useLoad(() => api('/members'), [api]);
  const invites = useLoad(() => (can(P.MEMBERS_MANAGE) ? api('/workspace/invitations') : Promise.resolve([])), [api]);
  const [inviting, setInviting] = useState(false);
  const [created, setCreated] = useState(null);
  const [run, busy] = useAction();
  const manage = can(P.MEMBERS_MANAGE);

  return (
    <Shell title="Team">
      <div className="crm-page narrow">
        <div className="row between"><h1>Team</h1>{manage && <button className="btn primary small" onClick={() => setInviting(true)}>Invite someone</button>}</div>
        <p className="muted small">Salespeople see the leads assigned to them and unassigned leads. Owners and admins see everything.</p>
        <LoadError error={members.error} onRetry={members.reload} />
        {members.loading && !members.data && <Spinner />}
        {members.data && (
          <div className="list">
            {members.data.map((m) => (
              <div key={m.id} className="list-row">
                <div className="grow"><div className="title">{m.user.name || m.user.email}{m.userId === user?.id ? ' (you)' : ''}</div><div className="sub">{m.user.email}</div></div>
                {manage && m.role !== 'OWNER' && m.userId !== user?.id ? (
                  <select style={{ width: 'auto', minHeight: 36 }} value={m.role} aria-label="Role" onChange={(e) => run(() => api(`/members/${m.id}/role`, { method: 'PATCH', body: { role: e.target.value } }).then(members.reload), 'Role changed')}>
                    {['ADMIN', 'MEMBER', 'VIEWER'].filter((r) => userRole === 'OWNER' || r !== 'ADMIN' || m.role === 'ADMIN').map((r) => <option key={r} value={r}>{ROLE_LABELS[r]}</option>)}
                  </select>
                ) : <span className="pill soft">{ROLE_LABELS[m.role]}</span>}
                {manage && m.role !== 'OWNER' && m.userId !== user?.id && <button className="btn small danger" disabled={busy} onClick={() => window.confirm(`Remove ${m.user.name || m.user.email} from this workspace? Their leads stay in the workspace; reassign them from the Leads list.`) && run(() => api(`/members/${m.id}`, { method: 'DELETE' }).then(members.reload), 'Removed')}>Remove</button>}
              </div>
            ))}
          </div>
        )}
        {manage && invites.data?.filter((i) => !i.acceptedAt && !i.revokedAt).length > 0 && (
          <section className="section">
            <h2>Pending invitations</h2>
            <div className="list">
              {invites.data.filter((i) => !i.acceptedAt && !i.revokedAt).map((i) => (
                <div key={i.id} className="list-row">
                  <div className="grow"><div className="title">{i.email}</div><div className="sub">{ROLE_LABELS[i.role]} · expires {when(i.expiresAt)}</div></div>
                  <button className="btn small" disabled={busy} onClick={() => run(() => api(`/workspace/invitations/${i.id}`, { method: 'DELETE' }).then(invites.reload), 'Invitation cancelled')}>Cancel</button>
                </div>
              ))}
            </div>
          </section>
        )}
      </div>
      {inviting && <InviteSheet onClose={() => setInviting(false)} onCreated={(r) => { setInviting(false); setCreated(r); invites.reload(); }} />}
      {created && (
        <Sheet title="Invitation ready" onClose={() => setCreated(null)}>
          <p>{created.emailed ? `We emailed ${created.email}. You can also send the link on WhatsApp.` : `Send this link to ${created.email}. It works once and expires in 7 days.`}</p>
          <div className="code-box">{created.link}</div>
          <div className="row wrap">
            <a className="btn wa" target="_blank" rel="noreferrer" href={waHref('', `Join our team on Sitewise: ${created.link}`)}>Send on WhatsApp</a>
            <button className="btn" onClick={() => navigator.clipboard?.writeText(created.link).then(() => toast('Link copied'))}>Copy link</button>
          </div>
        </Sheet>
      )}
    </Shell>
  );
}

function InviteSheet({ onClose, onCreated }) {
  const api = useApi();
  const { userRole } = useAuth();
  const [run, busy] = useAction();
  const [email, setEmail] = useState('');
  const [role, setRole] = useState('MEMBER');
  return (
    <Sheet title="Invite a teammate" onClose={onClose}>
      <form className="form" onSubmit={(e) => { e.preventDefault(); run(() => api('/workspace/invitations', { method: 'POST', body: { email, role } }).then(onCreated)); }}>
        <Field label="Their email"><input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} autoFocus /></Field>
        <Field label="Role">
          <select value={role} onChange={(e) => setRole(e.target.value)}>
            <option value="MEMBER">Salesperson: works their own leads</option>
            {userRole === 'OWNER' && <option value="ADMIN">Admin: sees all leads, manages team and projects</option>}
            <option value="VIEWER">Viewer: read only</option>
          </select>
        </Field>
        <button className="btn primary block" disabled={busy}>Create invitation</button>
      </form>
    </Sheet>
  );
}
