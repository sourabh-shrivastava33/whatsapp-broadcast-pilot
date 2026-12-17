import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { useAuth } from '../contexts/AuthContext';
import config from '../config';
import { hasPermission } from '../constants/permissions';

export const APP_NAME = 'Sitewise';

/* ---------- API ---------- */

export class ApiError extends Error {
  constructor(message, status, code, details) { super(message); this.status = status; this.code = code; this.details = details; }
}

/** JSON API client bound to the signed-in user and active workspace. Throws ApiError with the server's message. */
/** Message for a fetch that never got a response: offline, server down or starting, or blocked by CORS. */
export function networkErrorMessage() {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return 'No internet connection. Check your network and try again.';
  return "Couldn't reach the server. It may be starting up, so try again in a minute.";
}

export function useApi() {
  const { authFetch } = useAuth();
  return useCallback(async (path, { method = 'GET', body, raw } = {}) => {
    const opts = { method, headers: { 'X-Requested-With': 'fetch' } };
    if (body !== undefined) { opts.headers['Content-Type'] = 'application/json'; opts.body = JSON.stringify(body); }
    let res;
    try { res = await authFetch(`${config.API_URL}${path}`, opts); }
    catch { throw new ApiError(networkErrorMessage(), 0, 'NETWORK'); }
    if (raw) return res;
    if (res.status === 204) return null;
    const data = await res.json().catch(() => null);
    if (!res.ok) throw new ApiError(data?.error || `Request failed (${res.status})`, res.status, data?.code, data?.details);
    return data;
  }, [authFetch]);
}

/** Unauthenticated JSON call (public pages, auth flows). */
export async function publicApi(path, { method = 'GET', body } = {}) {
  let res;
  try {
    res = await fetch(`${config.API_URL}${path}`, {
      method, credentials: 'include',
      headers: { 'X-Requested-With': 'fetch', ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch { throw new ApiError(networkErrorMessage(), 0, 'NETWORK'); }
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new ApiError(data?.error || `Request failed (${res.status})`, res.status, data?.code, data?.details);
  return data;
}

/** Load data for a page. Returns { data, error, loading, reload, setData }. */
export function useLoad(fn, deps = []) {
  const [state, setState] = useState({ data: null, error: null, loading: true });
  const seq = useRef(0);
  const run = useCallback(async () => {
    const my = ++seq.current;
    setState((s) => ({ ...s, loading: true, error: null }));
    try {
      const data = await fn();
      if (my === seq.current) setState({ data, error: null, loading: false });
    } catch (error) {
      if (my === seq.current) setState((s) => ({ ...s, error, loading: false }));
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  useEffect(() => { run(); }, [run]);
  return { ...state, reload: run, setData: (d) => setState((s) => ({ ...s, data: typeof d === 'function' ? d(s.data) : d })) };
}

/* ---------- Toasts ---------- */

const ToastCtx = createContext(() => {});
export function ToastHost({ children }) {
  const [items, setItems] = useState([]);
  const push = useCallback((text, kind = 'ok') => {
    const id = Math.random().toString(36).slice(2);
    setItems((x) => [...x, { id, text, kind }]);
    setTimeout(() => setItems((x) => x.filter((i) => i.id !== id)), kind === 'error' ? 6000 : 3500);
  }, []);
  return (
    <ToastCtx.Provider value={push}>
      {children}
      <div className="toast-wrap" role="status" aria-live="polite">
        {items.map((t) => <div key={t.id} className={`toast ${t.kind === 'error' ? 'error' : ''}`}>{t.text}</div>)}
      </div>
    </ToastCtx.Provider>
  );
}
export const useToast = () => useContext(ToastCtx);

/* ---------- Labels & formatting ---------- */

export const STAGE_LABELS = { NEW: 'New', CONTACTED: 'Contacted', SITE_VISIT: 'Site visit', NEGOTIATION: 'Negotiation', BOOKED: 'Booked', LOST: 'Lost' };
export const STAGES = Object.keys(STAGE_LABELS);
export const SOURCE_LABELS = {
  MANUAL: 'Added by hand', CSV_IMPORT: 'Imported', WEB_FORM: 'Website form', META_LEAD_AD: 'Facebook/Instagram ad',
  GOOGLE_LEAD_FORM: 'Google ad', WHATSAPP: 'WhatsApp', PORTAL_EMAIL: 'Property portal', REFERRAL: 'Referral', WALK_IN: 'Walk-in', OTHER: 'Other',
};
export const TASK_LABELS = { FOLLOW_UP: 'Follow up', CALL: 'Call', SITE_VISIT: 'Site visit', MEETING: 'Meeting', OTHER: 'Task' };
export const ROLE_LABELS = { OWNER: 'Owner', ADMIN: 'Admin', MEMBER: 'Salesperson', VIEWER: 'Viewer' };

/** ₹ in Indian units: 45 L, 1.2 Cr. */
export function inr(n) {
  if (n == null || n === '') return '';
  const v = Number(n);
  if (v >= 1e7) return `₹${+(v / 1e7).toFixed(2)} Cr`;
  if (v >= 1e5) return `₹${+(v / 1e5).toFixed(1)} L`;
  return `₹${v.toLocaleString('en-IN')}`;
}
export function budget(min, max) {
  if (!min && !max) return '';
  if (min && max && min !== max) return `${inr(min)} – ${inr(max)}`;
  return inr(max || min);
}
/** Parse "45L", "1.2 cr", "4500000" into rupees. Returns null when empty, NaN when invalid. */
export function parseInr(s) {
  if (s == null) return null;
  const t = String(s).trim().toLowerCase().replace(/[,₹\s]/g, '');
  if (!t) return null;
  const m = t.match(/^(\d+(?:\.\d+)?)(cr|crore|l|lac|lakh|lakhs|k)?$/);
  if (!m) return NaN;
  const mult = { cr: 1e7, crore: 1e7, l: 1e5, lac: 1e5, lakh: 1e5, lakhs: 1e5, k: 1e3 }[m[2]] || 1;
  return Math.round(parseFloat(m[1]) * mult);
}

export function phoneDisplay(p) {
  if (!p) return '';
  const d = String(p).replace(/\D/g, '');
  if (d.length === 12 && d.startsWith('91')) return `+91 ${d.slice(2, 7)} ${d.slice(7)}`;
  return `+${d}`;
}
export const telHref = (p) => `tel:+${String(p).replace(/\D/g, '')}`;
export const waHref = (p, text) => `https://wa.me/${String(p).replace(/\D/g, '')}${text ? `?text=${encodeURIComponent(text)}` : ''}`;

export function initials(name, phone) {
  const n = (name || '').trim();
  if (!n) return (phone || '#').slice(-2);
  return n.split(/\s+/).slice(0, 2).map((w) => w[0]).join('').toUpperCase();
}

const DAY = 86400000;
export function when(d) {
  if (!d) return '';
  const t = new Date(d);
  const now = new Date();
  const startToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const diffDays = Math.floor((t.getTime() - startToday) / DAY);
  const time = t.toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' });
  if (diffDays === 0) return `Today ${time}`;
  if (diffDays === -1) return `Yesterday ${time}`;
  if (diffDays === 1) return `Tomorrow ${time}`;
  return t.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', ...(t.getFullYear() !== now.getFullYear() ? { year: 'numeric' } : {}) });
}
export function ago(d) {
  if (!d) return '';
  const s = (Date.now() - new Date(d).getTime()) / 1000;
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  if (s < 7 * 86400) return `${Math.floor(s / 86400)} d ago`;
  return when(d);
}
export const isOverdue = (d) => d && new Date(d).getTime() < Date.now();

/** "YYYY-MM-DDTHH:mm" for datetime-local inputs. */
export function toLocalInput(d) {
  const t = new Date(d);
  const pad = (n) => String(n).padStart(2, '0');
  return `${t.getFullYear()}-${pad(t.getMonth() + 1)}-${pad(t.getDate())}T${pad(t.getHours())}:${pad(t.getMinutes())}`;
}
export function presetDate(kind) {
  const d = new Date();
  if (kind === 'later') { d.setHours(d.getHours() + 3, 0, 0, 0); }
  if (kind === 'tomorrow') { d.setDate(d.getDate() + 1); d.setHours(11, 0, 0, 0); }
  if (kind === '3days') { d.setDate(d.getDate() + 3); d.setHours(11, 0, 0, 0); }
  if (kind === 'week') { d.setDate(d.getDate() + 7); d.setHours(11, 0, 0, 0); }
  return d;
}

/* ---------- Small UI ---------- */

export function Spinner() { return <div className="center"><div className="spinner" aria-label="Loading" /></div>; }

export function LoadError({ error, onRetry }) {
  if (!error) return null;
  return (
    <div className="error-note row between wrap">
      <span>{error.message}</span>
      {onRetry && <button className="btn small" onClick={onRetry}>Try again</button>}
    </div>
  );
}

export function Empty({ title, children, action }) {
  return (
    <div className="empty">
      <h3>{title}</h3>
      {children && <p>{children}</p>}
      {action}
    </div>
  );
}

export function StagePill({ stage }) {
  return <span className={`pill stage stage-${stage}`}>{STAGE_LABELS[stage] || stage}</span>;
}
export function TempPill({ t }) {
  if (!t) return null;
  return <span className={`pill temp-${t}`}>{t === 'HOT' ? 'Hot' : t === 'WARM' ? 'Warm' : 'Cold'}</span>;
}

export function Sheet({ title, onClose, children }) {
  useEffect(() => {
    const k = (e) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', k);
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { window.removeEventListener('keydown', k); document.body.style.overflow = prev; };
  }, [onClose]);
  return (
    <div className="sheet-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="sheet" role="dialog" aria-modal="true" aria-label={title}>
        <div className="sheet-head">
          <h2>{title}</h2>
          <button className="icon-btn" onClick={onClose} aria-label="Close">✕</button>
        </div>
        {children}
      </div>
    </div>
  );
}

export function Field({ label, hint, children }) {
  return (
    <label className="field">
      <span>{label}</span>
      {children}
      {hint && <span className="hint">{hint}</span>}
    </label>
  );
}

/** Wrap an async action: disables the button while running and toasts errors. */
export function useAction() {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const run = useCallback(async (fn, okText) => {
    setBusy(true);
    try {
      const r = await fn();
      if (okText) toast(okText);
      return r;
    } catch (e) {
      toast(e.message || 'Something went wrong', 'error');
      return undefined;
    } finally { setBusy(false); }
  }, [toast]);
  return [run, busy];
}

export function useCan() {
  const { userRole } = useAuth();
  return (perm) => hasPermission(userRole, perm);
}

/** "Site visit: show sample flat"; drops auto-generated titles that only repeat the type and the lead's name. */
export function taskWhy(t) {
  const label = TASK_LABELS[t.type] || 'Follow up';
  const name = t.contact?.name || '';
  const title = (t.title || '').trim();
  const redundant = !title || title.toLowerCase().startsWith(label.toLowerCase()) && (!name || title.includes(name));
  return redundant ? label : `${label}: ${title}`;
}
