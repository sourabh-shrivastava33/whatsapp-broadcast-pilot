import React, { useEffect, useRef, useState } from 'react';
import { Link, Navigate, useNavigate, useSearchParams } from 'react-router-dom';
import { APP_NAME, publicApi, Field } from '../lib';
import { useAuth } from '../../contexts/AuthContext';
import '../crm.css';
import './public.css';

const safeNext = (n) => (n && n.startsWith('/') && !n.startsWith('//') && !n.includes('\\') ? n : '/today');

function Frame({ title, children }) {
  useEffect(() => { document.title = `${title} · ${APP_NAME}`; }, [title]);
  return (
    <div className="crm-public">
      <div className="auth-wrap">
        <Link to="/" className="pub-brand">{APP_NAME}</Link>
        <h1>{title}</h1>
        {children}
      </div>
    </div>
  );
}

export function Login() {
  const { login, user } = useAuth();
  const [params] = useSearchParams();
  const nav = useNavigate();
  const [state, setState] = useState({ busy: false, error: null });
  if (user) return <Navigate to={safeNext(params.get('next'))} replace />;
  const submit = async (e) => {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    setState({ busy: true, error: null });
    try {
      const r = await login(fd.get('email'), fd.get('password'));
      if (!r.success) return setState({ busy: false, error: r.error || 'Could not sign in' });
      nav(safeNext(params.get('next')));
    } catch { setState({ busy: false, error: 'No internet connection. Check your network and try again.' }); }
  };
  return (
    <Frame title="Sign in">
      <form className="form" onSubmit={submit}>
        <Field label="Email"><input name="email" type="email" required autoComplete="email" autoFocus /></Field>
        <Field label="Password"><input name="password" type="password" required autoComplete="current-password" /></Field>
        {state.error && <div className="error-note">{state.error}</div>}
        <button className="btn primary block" disabled={state.busy}>{state.busy ? 'Signing in…' : 'Sign in'}</button>
      </form>
      <Link to="/forgot-password" className="small">Forgot your password?</Link>
      <p className="small">New here? <Link to={`/register${params.get('next') ? `?next=${encodeURIComponent(params.get('next'))}` : ''}`}>Create a free account</Link></p>
    </Frame>
  );
}

export function Register() {
  const { register, user } = useAuth();
  const [params] = useSearchParams();
  const nav = useNavigate();
  const [state, setState] = useState({ busy: false, error: null });
  if (user) return <Navigate to={safeNext(params.get('next'))} replace />;
  const submit = async (e) => {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    setState({ busy: true, error: null });
    try {
      const r = await register(fd.get('email'), fd.get('password'), fd.get('name'), fd.get('businessName'));
      if (!r.success) return setState({ busy: false, error: r.error || 'Could not create the account' });
      nav(params.get('next') ? safeNext(params.get('next')) : '/setup');
    } catch { setState({ busy: false, error: 'No internet connection. Check your network and try again.' }); }
  };
  return (
    <Frame title="Create your free account">
      <form className="form" onSubmit={submit}>
        <Field label="Your name"><input name="name" required autoComplete="name" autoFocus /></Field>
        <Field label="Business name" hint="You can change it later"><input name="businessName" placeholder="Sharma Realty" /></Field>
        <Field label="Email"><input name="email" type="email" required autoComplete="email" defaultValue={params.get('email') || ''} /></Field>
        <Field label="Password" hint="At least 8 characters"><input name="password" type="password" required minLength={8} autoComplete="new-password" /></Field>
        {state.error && <div className="error-note">{state.error}</div>}
        <button className="btn primary block" disabled={state.busy}>{state.busy ? 'Creating account…' : 'Create account'}</button>
        <p className="tiny muted">By creating an account you agree to use WhatsApp messaging only with customers who agreed to hear from you.</p>
      </form>
      <p className="small">Already have an account? <Link to={`/login${params.get('next') ? `?next=${encodeURIComponent(params.get('next'))}` : ''}`}>Sign in</Link></p>
    </Frame>
  );
}

export function ForgotPassword() {
  const [state, setState] = useState({ busy: false, error: null, done: null });
  const submit = async (e) => {
    e.preventDefault();
    setState({ busy: true, error: null, done: null });
    try { const r = await publicApi('/auth/password/forgot', { method: 'POST', body: { email: new FormData(e.currentTarget).get('email') } }); setState({ busy: false, error: null, done: r.message }); }
    catch (err) { setState({ busy: false, error: err.message, done: null }); }
  };
  return (
    <Frame title="Reset your password">
      {state.done ? <div className="info-note">{state.done}</div> : (
        <form className="form" onSubmit={submit}>
          <Field label="Email"><input name="email" type="email" required autoComplete="email" autoFocus /></Field>
          {state.error && <div className="error-note">{state.error}</div>}
          <button className="btn primary block" disabled={state.busy}>Send reset link</button>
        </form>
      )}
      <Link to="/login" className="small">Back to sign in</Link>
    </Frame>
  );
}

export function ResetPassword() {
  const [params] = useSearchParams();
  const [state, setState] = useState({ busy: false, error: null, done: null });
  const submit = async (e) => {
    e.preventDefault();
    setState({ busy: true, error: null, done: null });
    try { const r = await publicApi('/auth/password/reset', { method: 'POST', body: { token: params.get('token') || '', password: new FormData(e.currentTarget).get('password') } }); setState({ busy: false, error: null, done: r.message }); }
    catch (err) { setState({ busy: false, error: err.message, done: null }); }
  };
  return (
    <Frame title="Choose a new password">
      {state.done ? <><div className="info-note">{state.done}</div><Link className="btn primary" to="/login">Sign in</Link></> : (
        <form className="form" onSubmit={submit}>
          <Field label="New password" hint="At least 8 characters"><input name="password" type="password" required minLength={8} autoComplete="new-password" autoFocus /></Field>
          {state.error && <div className="error-note">{state.error}</div>}
          <button className="btn primary block" disabled={state.busy}>Save password</button>
        </form>
      )}
    </Frame>
  );
}

export function VerifyEmail() {
  const [params] = useSearchParams();
  const [state, setState] = useState({ loading: true, error: null, msg: null });
  const sent = useRef(false);
  useEffect(() => {
    if (sent.current) return; // tokens are single-use; avoid a double call in development StrictMode
    sent.current = true;
    publicApi('/auth/email/verify', { method: 'POST', body: { token: params.get('token') || '' } })
      .then((r) => setState({ loading: false, error: null, msg: r.message }), (e) => setState({ loading: false, error: e.message, msg: null }));
  }, [params]);
  return (
    <Frame title="Confirm your email">
      {state.loading && <div className="spinner" />}
      {state.msg && <div className="info-note">{state.msg}</div>}
      {state.error && <div className="error-note">{state.error}. Sign in and send a new confirmation email from Settings.</div>}
      <Link className="btn primary" to="/today">Continue</Link>
    </Frame>
  );
}
