import React, { useMemo, useState } from 'react';
import { Link, Navigate } from 'react-router-dom';
import { useAuth } from '../../contexts/AuthContext';
import { Phone, MessageCircle, Plus } from 'lucide-react';
import { Shell } from '../Shell';
import { useApi, useLoad, Spinner, LoadError, StagePill, phoneDisplay, telHref, when, isOverdue, taskWhy } from '../lib';
import { QuickAddLead } from './QuickAddLead';
import { Assistant } from './Assistant';

const STEP_LABELS = {
  FIRST_PROJECT: ['Add your first project', '/projects?new=1'],
  FIRST_LEAD: ['Add or import your leads', '/import'],
  FIRST_WHATSAPP_CONNECTION: ['Connect your WhatsApp Business number', '/integrations'],
  FIRST_FOLLOW_UP_DONE: ['Complete your first follow-up', '/tasks'],
  FIRST_TEAM_INVITE: ['Invite a teammate (optional)', '/team'],
};

/** Build the ordered "who do I call next" queue from real tasks and uncontacted leads. */
function buildQueue(d) {
  const q = [];
  const seen = new Set();
  for (const t of [...d.overdue, ...d.dueToday]) {
    if (!t.contact || seen.has(t.contact.id)) continue;
    seen.add(t.contact.id);
    q.push({ lead: t.contact, why: taskWhy(t), due: t.dueAt, overdue: isOverdue(t.dueAt) });
  }
  for (const l of d.newLeads) {
    if (seen.has(l.id)) continue;
    seen.add(l.id);
    q.push({ lead: { ...l, leadStage: l.leadStage, project: l.project }, why: 'New enquiry, not contacted yet', due: l.createdAt, fresh: true });
  }
  return q;
}

export default function Today() {
  const api = useApi();
  const { data, error, loading, reload } = useLoad(() => api('/dashboard/today'), [api]);
  const [skip, setSkip] = useState(0);
  const [adding, setAdding] = useState(false);
  const queue = useMemo(() => (data ? buildQueue(data) : []), [data]);
  const current = queue[skip % Math.max(queue.length, 1)];
  const { activeWorkspace, userRole } = useAuth();
  const pendingSteps = activeWorkspace?.isDemo ? [] : data?.activation?.filter((a) => STEP_LABELS[a.event] && !a.completedAt) || [];

  const ob = activeWorkspace?.onboarding;
  if (userRole === 'OWNER' && !activeWorkspace?.isDemo && (!ob || (!ob.dismissed && !(ob.completedSteps || []).length))) return <Navigate to="/setup" replace />;

  return (
    <Shell actions={<button className="btn small primary hide-mobile" onClick={() => setAdding(true)}><Plus size={16} />Add lead</button>}>
      <div className="crm-page narrow">
        <div>
          <h1>{greeting()}</h1>
          <p className="muted">{new Date().toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long' })}</p>
        </div>
        <LoadError error={error} onRetry={reload} />
        {loading && !data && <Spinner />}
        {data && (
          <>
            <div className="tally">
              <Link to="/tasks?due=overdue" className={data.overdue.length ? 'alert' : ''}><span className="n">{data.overdue.length}</span><span className="l">Overdue</span></Link>
              <Link to="/tasks?due=today"><span className="n">{data.dueToday.length}</span><span className="l">Due today</span></Link>
              <Link to="/leads?uncontacted=true"><span className="n">{data.newLeadsTotal}</span><span className="l">Not yet contacted</span></Link>
              <Link to="/chats?filter=unread"><span className="n">{data.unreadTotal}</span><span className="l">Unread chats</span></Link>
            </div>

            {current ? (
              <section className="callcard" aria-label="Next person to contact">
                <div className="why">{queue.length > 1 ? `Next up, ${(skip % queue.length) + 1} of ${queue.length}` : 'Next up'} · {current.why}</div>
                <div>
                  <Link to={`/leads/${current.lead.id}`} style={{ color: '#fff', textDecoration: 'none' }}>
                    <div className="who">{current.lead.name || phoneDisplay(current.lead.phone)}</div>
                  </Link>
                  {current.lead.name && <div className="why">{phoneDisplay(current.lead.phone)}</div>}
                </div>
                <div className="meta">
                  <StagePill stage={current.lead.leadStage} />
                  {current.lead.project?.name && <span className="pill">{current.lead.project.name}</span>}
                  {current.overdue && <span className="pill due">Overdue since {when(current.due)}</span>}
                  {!current.overdue && !current.fresh && <span className="pill">Due {when(current.due)}</span>}
                  {current.fresh && <span className="pill">Came in {when(current.due)}</span>}
                </div>
                <div className="actions">
                  <a className="btn call" href={telHref(current.lead.phone)}><Phone size={19} />Call</a>
                  <Link className="btn wa" to={`/chats/${current.lead.id}`}><MessageCircle size={19} />WhatsApp</Link>
                </div>
                <div className="later">
                  <Link to={`/leads/${current.lead.id}?log=call`}>Log the call outcome</Link>
                  {queue.length > 1 && <button onClick={() => setSkip((s) => s + 1)}>Skip for now</button>}
                </div>
              </section>
            ) : (
              <section className="panel panel-pad stack">
                <h2>You are all caught up</h2>
                <p className="muted">No follow-ups are due and every new lead has been contacted. New enquiries from WhatsApp, forms and ads will appear here.</p>
              </section>
            )}

            {data.unread.length > 0 && (
              <section className="section">
                <div className="section-head"><h2>Waiting for your reply</h2><Link className="small" to="/chats?filter=unread">All chats</Link></div>
                <div className="list">
                  {data.unread.slice(0, 5).map((l) => (
                    <Link key={l.id} to={`/chats/${l.id}`} className="list-row">
                      <div className="grow"><div className="title">{l.name || phoneDisplay(l.phone)}</div><div className="sub">{when(l.lastMessageAt)}</div></div>
                      <span className="unread">{l.unreadCount}</span>
                    </Link>
                  ))}
                </div>
              </section>
            )}

            {(data.overdue.length + data.dueToday.length) > 0 && (
              <section className="section">
                <div className="section-head"><h2>Follow-ups</h2><Link className="small" to="/tasks">See all</Link></div>
                <div className="list">
                  {[...data.overdue, ...data.dueToday].slice(0, 8).map((t) => (
                    <Link key={t.id} to={t.contact ? `/leads/${t.contact.id}` : '/tasks'} className="list-row">
                      <div className="grow">
                        <div className="title">{t.contact?.name || phoneDisplay(t.contact?.phone) || t.title}</div>
                        <div className="sub">{taskWhy(t)}</div>
                      </div>
                      <span className={`pill ${isOverdue(t.dueAt) ? 'due' : 'soft'}`}>{when(t.dueAt)}</span>
                    </Link>
                  ))}
                </div>
              </section>
            )}

            {pendingSteps.length > 0 && (
              <section className="section">
                <div className="section-head"><h2>Finish setting up</h2><Link className="small" to="/setup">Setup guide</Link></div>
                <div className="steps">
                  {pendingSteps.slice(0, 3).map((s) => (
                    <Link key={s.event} to={STEP_LABELS[s.event][1]} className="step"><span className="tick" /><span className="title strong">{STEP_LABELS[s.event][0]}</span></Link>
                  ))}
                </div>
              </section>
            )}

            <Assistant />
          </>
        )}
      </div>
      <button className="fab" onClick={() => setAdding(true)}><Plus size={20} />Add lead</button>
      {adding && <QuickAddLead onClose={() => setAdding(false)} onCreated={() => { setAdding(false); reload(); }} />}
    </Shell>
  );
}

function greeting() {
  const h = new Date().getHours();
  return h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening';
}

