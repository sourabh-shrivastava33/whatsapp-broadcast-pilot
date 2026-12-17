import React, { useEffect, useState } from 'react';
import { NavLink, Link, useLocation, useNavigate } from 'react-router-dom';
import { Sun, Users, MessageCircle, Building2, Menu, KanbanSquare, CheckSquare, BarChart3, Settings, Plug, UserPlus, CreditCard, Upload, Megaphone } from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { socket, connectSocket } from '../lib/socket';
import { APP_NAME, useApi, useAction, useToast } from './lib';
import './crm.css';

function useUnreadCount() {
  const api = useApi();
  const { activeWorkspace } = useAuth();
  const [n, setN] = useState(0);
  useEffect(() => {
    if (!activeWorkspace) return undefined;
    let alive = true;
    const load = () => api('/inbox?filter=unread&limit=1').then((d) => alive && setN(d.total)).catch(() => {});
    load();
    connectSocket();
    socket.on('new_message', load);
    socket.on('connect', load);
    return () => { alive = false; socket.off('new_message', load); socket.off('connect', load); };
  }, [api, activeWorkspace]);
  return n;
}

function DemoBanner() {
  const { activeWorkspace, workspaces, selectWorkspace, userRole } = useAuth();
  const api = useApi();
  const [run, busy] = useAction();
  if (!activeWorkspace?.isDemo) return null;
  const real = workspaces.find((w) => !w.isDemo);
  return (
    <div className="demo-banner">
      <span>You are in the demo workspace. Everything here is sample data, and no WhatsApp messages are sent.</span>
      <span className="row">
        {userRole === 'OWNER' && <button className="btn small" disabled={busy} onClick={() => run(() => api('/demo/reset', { method: 'POST' }).then(() => window.location.reload()), 'Demo data reset')}>Reset demo</button>}
        {real && <button className="btn small primary" onClick={() => { selectWorkspace(real); window.location.assign('/today'); }}>Back to {real.name}</button>}
      </span>
    </div>
  );
}

export function Shell({ children, title, actions }) {
  const { user, workspaces, activeWorkspace, selectWorkspace } = useAuth();
  const unread = useUnreadCount();
  const loc = useLocation();
  const nav = useNavigate();
  const toast = useToast();

  useEffect(() => { document.body.classList.remove('legacy-ui'); }, []);
  useEffect(() => {
    const onMsg = (m) => {
      if (!loc.pathname.startsWith('/chats') && m && !m.fromMe) toast(`New WhatsApp message${m.contactName ? ` from ${m.contactName}` : ''}`);
    };
    socket.on('new_message', onMsg);
    return () => socket.off('new_message', onMsg);
  }, [loc.pathname, toast]);

  const switchWs = (id) => {
    const w = workspaces.find((x) => x.id === id);
    if (w) { selectWorkspace(w); nav('/today'); window.location.reload(); }
  };

  const side = [
    ['/today', 'Today', Sun],
    ['/leads', 'Leads', Users],
    ['/pipeline', 'Pipeline', KanbanSquare],
    ['/chats', 'Chats', MessageCircle],
    ['/tasks', 'Follow-ups', CheckSquare],
    ['/projects', 'Projects', Building2],
    ['/reports', 'Reports', BarChart3],
  ];
  const sideMore = [
    ['/import', 'Import leads', Upload],
    ['/team', 'Team', UserPlus],
    ['/integrations', 'Lead sources', Plug],
    ['/billing', 'Plan & billing', CreditCard],
    ['/settings', 'Settings', Settings],
    ['/wa', 'WhatsApp tools', Megaphone],
  ];

  return (
    <div className="crm">
      <aside className="crm-side" aria-label="Main">
        <div className="brand">{APP_NAME}</div>
        {workspaces.length > 1 && (
          <label className="ws-switch">
            <span className="sr-only" style={{ position: 'absolute', left: -9999 }}>Workspace</span>
            <select value={activeWorkspace?.id || ''} onChange={(e) => switchWs(e.target.value)}>
              {workspaces.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
            </select>
          </label>
        )}
        {side.map(([to, label, Icon]) => (
          <NavLink key={to} to={to}><Icon size={18} />{label}{to === '/chats' && unread > 0 && <span className="count">{unread}</span>}</NavLink>
        ))}
        <div className="group">Workspace</div>
        {sideMore.map(([to, label, Icon]) => <NavLink key={to} to={to}><Icon size={18} />{label}</NavLink>)}
        <div style={{ marginTop: 'auto', padding: '14px 10px 0', fontSize: 13, color: '#8E98B0' }}>{user?.name || user?.email}</div>
      </aside>

      <div className="crm-main">
        <DemoBanner />
        <header className="crm-top">
          <div className="ws">{title || activeWorkspace?.name || APP_NAME}</div>
          {actions}
        </header>
        <main id="main">{children}</main>
      </div>

      <nav className="crm-tabs" aria-label="Main">
        <NavLink to="/today"><Sun size={21} />Today</NavLink>
        <NavLink to="/leads"><Users size={21} />Leads</NavLink>
        <NavLink to="/chats"><MessageCircle size={21} />Chats{unread > 0 && <span className="badge-dot">{unread > 99 ? '99+' : unread}</span>}</NavLink>
        <NavLink to="/projects"><Building2 size={21} />Projects</NavLink>
        <NavLink to="/more"><Menu size={21} />More</NavLink>
      </nav>
    </div>
  );
}

export function More() {
  const { user, workspaces, activeWorkspace, selectWorkspace, logout } = useAuth();
  const links = [
    ['/pipeline', 'Pipeline board', KanbanSquare],
    ['/tasks', 'Follow-ups', CheckSquare],
    ['/reports', 'Reports', BarChart3],
    ['/import', 'Import leads', Upload],
    ['/team', 'Team', UserPlus],
    ['/integrations', 'Lead sources', Plug],
    ['/billing', 'Plan & billing', CreditCard],
    ['/settings', 'Settings', Settings],
    ['/wa', 'WhatsApp tools (templates, broadcasts)', Megaphone],
  ];
  return (
    <Shell title="More">
      <div className="crm-page narrow">
        <div className="list">
          {links.map(([to, label, Icon]) => (
            <Link key={to} to={to} className="list-row"><Icon size={20} /><span className="title grow">{label}</span><span className="muted">›</span></Link>
          ))}
        </div>
        {workspaces.length > 1 && (
          <div className="section">
            <h3>Switch workspace</h3>
            <div className="list">
              {workspaces.map((w) => (
                <button key={w.id} className="list-row" style={{ width: '100%', border: 0, background: 'transparent', textAlign: 'left', font: 'inherit', cursor: 'pointer' }}
                  onClick={() => { selectWorkspace(w); window.location.assign('/today'); }}>
                  <span className="title grow">{w.name}</span>{w.id === activeWorkspace?.id && <span className="pill soft">Current</span>}
                </button>
              ))}
            </div>
          </div>
        )}
        <div className="row between">
          <span className="muted small">Signed in as {user?.email}</span>
          <button className="btn small" onClick={() => logout().then(() => window.location.assign('/login'))}>Sign out</button>
        </div>
      </div>
    </Shell>
  );
}
