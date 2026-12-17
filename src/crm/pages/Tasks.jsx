import React, { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Shell } from '../Shell';
import { useApi, useLoad, useCan, Spinner, LoadError, Empty, phoneDisplay, when, isOverdue, taskWhy } from '../lib';
import { PERMISSIONS as P } from '../../constants/permissions';
import { CompleteTaskSheet } from './LeadDetail';

const TABS = [['overdue', 'Overdue'], ['today', 'Today'], ['upcoming', 'Upcoming'], ['done', 'Done']];

export default function Tasks() {
  const api = useApi();
  const can = useCan();
  const [params, setParams] = useSearchParams();
  const tab = params.get('due') || 'today';
  const mine = params.get('mine') === '1';
  const qs = tab === 'done' ? 'status=DONE' : `due=${tab}`;
  const { data, error, loading, reload } = useLoad(() => api(`/tasks?${qs}${mine ? '&assignedTo=me' : ''}&limit=100`), [api, qs, mine]);
  const [completing, setCompleting] = useState(null);
  const set = (k, v) => { const n = new URLSearchParams(params); if (v) n.set(k, v); else n.delete(k); setParams(n); };

  return (
    <Shell title="Follow-ups">
      <div className="crm-page narrow">
        <div className="chips">{TABS.map(([k, l]) => <button key={k} className={`chip ${tab === k ? 'on' : ''}`} onClick={() => set('due', k)}>{l}</button>)}</div>
        {can(P.LEADS_VIEW_ALL) && <label className="check"><input type="checkbox" checked={mine} onChange={(e) => set('mine', e.target.checked ? '1' : '')} />Only mine</label>}
        <LoadError error={error} onRetry={reload} />
        {loading && !data && <Spinner />}
        {data && !data.items.length && <Empty title={tab === 'overdue' ? 'Nothing overdue' : tab === 'today' ? 'Nothing due today' : 'No follow-ups here'}>Follow-ups you schedule from a lead show up here.</Empty>}
        {data?.items.length > 0 && (
          <div className="list">
            {data.items.map((t) => (
              <div key={t.id} className="list-row">
                <Link to={t.contact ? `/leads/${t.contact.id}` : '#'} className="grow" style={{ textDecoration: 'none', minWidth: 0 }}>
                  <div className="title">{t.contact ? (t.contact.name || phoneDisplay(t.contact.phone)) : t.title}</div>
                  <div className="sub">{taskWhy(t)}{t.assignedTo ? ` · ${t.assignedTo.name || t.assignedTo.email}` : ''}</div>
                </Link>
                <span className={`pill ${t.status === 'OPEN' && isOverdue(t.dueAt) ? 'due' : 'soft'}`}>{when(t.status === 'DONE' ? t.completedAt : t.dueAt)}</span>
                {t.status === 'OPEN' && <button className="btn small" onClick={() => setCompleting(t)}>Done</button>}
              </div>
            ))}
          </div>
        )}
      </div>
      {completing && <CompleteTaskSheet task={completing} onClose={() => setCompleting(null)} onDone={() => { setCompleting(null); reload(); }} />}
    </Shell>
  );
}
