import React, { useState } from 'react';
import { useAuth } from '../../contexts/AuthContext';
import { APP_NAME, Field } from '../lib';
import '../public/public.css';

/** Shown when the user belongs to no workspace (e.g. after deleting their last one). */
export default function NoWorkspace() {
  const { createWorkspace, logout, user } = useAuth();
  const [state, setState] = useState({ busy: false, error: null });
  const submit = async (e) => {
    e.preventDefault();
    setState({ busy: true, error: null });
    const r = await createWorkspace(new FormData(e.currentTarget).get('name'));
    if (!r.success) return setState({ busy: false, error: r.error || 'Could not create the workspace' });
    window.location.assign('/setup');
  };
  return (
    <div className="crm-public">
      <div className="auth-wrap">
        <span className="pub-brand">{APP_NAME}</span>
        <h1>Create a workspace</h1>
        <p className="muted">{user?.email} is not part of any workspace yet. Create one, or ask your team owner for an invitation link.</p>
        <form className="form" onSubmit={submit}>
          <Field label="Business name"><input name="name" required autoFocus /></Field>
          {state.error && <div className="error-note">{state.error}</div>}
          <button className="btn primary block" disabled={state.busy}>Create workspace</button>
        </form>
        <button className="btn ghost" onClick={() => logout().then(() => window.location.assign('/login'))}>Sign out</button>
      </div>
    </div>
  );
}
