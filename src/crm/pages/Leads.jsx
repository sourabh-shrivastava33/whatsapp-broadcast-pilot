import React, { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Plus, Search, Download, KanbanSquare } from 'lucide-react';
import { Shell } from '../Shell';
import { useApi, useLoad, useCan, useAction, Spinner, LoadError, Empty, StagePill, TempPill, phoneDisplay, budget, when, isOverdue, STAGES, STAGE_LABELS, SOURCE_LABELS, Sheet, Field } from '../lib';
import { PERMISSIONS as P } from '../../constants/permissions';
import config from '../../config';
import { useAuth } from '../../contexts/AuthContext';
import { QuickAddLead } from './QuickAddLead';

const QUICK = [
  ['all', 'All open', { open: 'true' }],
  ['due', 'Follow-up due', { followUp: 'due' }],
  ['uncontacted', 'Not contacted', { uncontacted: 'true' }],
  ['hot', 'Hot', { temperature: 'HOT', open: 'true' }],
  ['visit', 'Site visit', { stage: 'SITE_VISIT' }],
  ['nego', 'Negotiation', { stage: 'NEGOTIATION' }],
  ['booked', 'Booked', { stage: 'BOOKED' }],
  ['lost', 'Lost', { stage: 'LOST' }],
];
const FILTER_KEYS = ['q', 'stage', 'open', 'source', 'projectId', 'temperature', 'assignedTo', 'followUp', 'uncontacted', 'from', 'to'];

export default function Leads() {
  const api = useApi();
  const can = useCan();
  const { authFetch } = useAuth();
  const [params, setParams] = useSearchParams();
  const [q, setQ] = useState(params.get('q') || '');
  const [page, setPage] = useState(1);
  const [items, setItems] = useState([]);
  const [selected, setSelected] = useState(new Set());
  const [adding, setAdding] = useState(false);
  const [bulk, setBulk] = useState(null);
  const [run, busy] = useAction();

  const filters = Object.fromEntries(FILTER_KEYS.map((k) => [k, params.get(k)]).filter(([, v]) => v));
  if (!Object.keys(filters).length) filters.open = 'true';
  const qs = new URLSearchParams({ ...filters, page: String(page), limit: '50' }).toString();
  const { data, error, loading, reload } = useLoad(() => api(`/leads?${qs}`), [api, qs]);
  const projects = useLoad(() => api('/projects'), [api]);

  useEffect(() => {
    if (!data) return;
    setItems((prev) => (page === 1 ? data.items : [...prev, ...data.items]));
  }, [data, page]);
  useEffect(() => { setPage(1); setSelected(new Set()); }, [params]);
  useEffect(() => {
    const t = setTimeout(() => {
      const next = new URLSearchParams(params);
      if (q) next.set('q', q); else next.delete('q');
      if (next.toString() !== params.toString()) setParams(next, { replace: true });
    }, 300);
    return () => clearTimeout(t);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q]);

  const activeQuick = QUICK.find(([, , f]) => Object.entries(f).every(([k, v]) => params.get(k) === v) && FILTER_KEYS.filter((k) => k !== 'q' && params.get(k)).length === Object.keys(f).length)?.[0]
    || (!FILTER_KEYS.some((k) => k !== 'q' && params.get(k)) ? 'all' : null);
  const applyQuick = (f) => setParams(new URLSearchParams({ ...(q ? { q } : {}), ...f }));
  const setFilter = (k, v) => { const n = new URLSearchParams(params); if (v) n.set(k, v); else n.delete(k); setParams(n); };
  const toggle = (id) => setSelected((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });

  const exportCsv = () => run(async () => {
    const res = await authFetch(`${config.API_URL}/leads/export?${new URLSearchParams(filters)}`, { headers: { 'X-Requested-With': 'fetch' } });
    if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || 'Export failed');
    const blob = await res.blob();
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `leads-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  }, 'Export downloaded');

  return (
    <Shell title="Leads" actions={<>
      <Link className="icon-btn" to="/pipeline" aria-label="Pipeline board"><KanbanSquare size={20} /></Link>
      {can(P.LEADS_EXPORT) && <button className="icon-btn" onClick={exportCsv} disabled={busy} aria-label="Export CSV"><Download size={20} /></button>}
      <button className="btn small primary hide-mobile" onClick={() => setAdding(true)}><Plus size={16} />Add lead</button>
    </>}>
      <div className="crm-page">
        <div className="row">
          <div className="grow" style={{ position: 'relative' }}>
            <Search size={18} style={{ position: 'absolute', left: 12, top: 13, color: 'var(--ink-soft)' }} />
            <input type="search" placeholder="Search name, phone or email" value={q} onChange={(e) => setQ(e.target.value)} style={{ paddingLeft: 38 }} aria-label="Search leads" />
          </div>
        </div>
        <div className="chips" role="tablist" aria-label="Quick filters">
          {QUICK.map(([k, label, f]) => <button key={k} role="tab" aria-selected={activeQuick === k} className={`chip ${activeQuick === k ? 'on' : ''}`} onClick={() => applyQuick(f)}>{label}</button>)}
        </div>
        <div className="row wrap">
          <select style={{ width: 'auto' }} value={params.get('projectId') || ''} onChange={(e) => setFilter('projectId', e.target.value)} aria-label="Project">
            <option value="">All projects</option>
            {(projects.data || []).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            <option value="none">No project</option>
          </select>
          <select style={{ width: 'auto' }} value={params.get('source') || ''} onChange={(e) => setFilter('source', e.target.value)} aria-label="Source">
            <option value="">All sources</option>
            {Object.entries(SOURCE_LABELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
          {can(P.LEADS_VIEW_ALL) && (
            <select style={{ width: 'auto' }} value={params.get('assignedTo') || ''} onChange={(e) => setFilter('assignedTo', e.target.value)} aria-label="Assigned to">
              <option value="">Anyone</option><option value="me">Assigned to me</option><option value="unassigned">Unassigned</option>
            </select>
          )}
          {data && <span className="muted small">{data.total} lead{data.total === 1 ? '' : 's'}</span>}
        </div>

        {selected.size > 0 && (
          <div className="panel panel-pad row wrap" style={{ position: 'sticky', top: 60, zIndex: 5 }}>
            <strong>{selected.size} selected</strong>
            <button className="btn small" onClick={() => setBulk('stage')}>Change stage</button>
            {can(P.LEADS_ASSIGN) && <button className="btn small" onClick={() => setBulk('assign')}>Assign</button>}
            {can(P.LEADS_DELETE) && <button className="btn small danger" onClick={() => setBulk('delete')}>Delete</button>}
            <button className="btn small ghost" onClick={() => setSelected(new Set())}>Clear</button>
          </div>
        )}

        <LoadError error={error} onRetry={reload} />
        {loading && page === 1 && !items.length && <Spinner />}
        {!loading && data && !items.length && (
          <Empty title={params.toString() ? 'No leads match these filters' : 'No leads yet'}
            action={<div className="row wrap" style={{ justifyContent: 'center' }}><button className="btn primary" onClick={() => setAdding(true)}>Add a lead</button><Link className="btn" to="/import">Import from Excel or CSV</Link></div>}>
            {params.toString() ? 'Try another filter or clear the search.' : 'Add leads by hand, import a sheet, or connect WhatsApp and lead forms.'}
          </Empty>
        )}
        {items.length > 0 && (
          <div className="list">
            {items.map((l) => (
              <div key={l.id} className="list-row" style={{ paddingLeft: 8 }}>
                {can(P.LEADS_MANAGE) && <label style={{ padding: 6, display: 'flex' }}><input type="checkbox" checked={selected.has(l.id)} onChange={() => toggle(l.id)} aria-label={`Select ${l.name || l.phone}`} /></label>}
                <Link to={`/leads/${l.id}`} className="grow" style={{ textDecoration: 'none', minWidth: 0 }}>
                  <div className="row" style={{ gap: 6 }}>
                    <span className="title">{l.name || phoneDisplay(l.phone)}</span>
                    <TempPill t={l.temperature} />
                    {l.unreadCount > 0 && <span className="unread">{l.unreadCount}</span>}
                  </div>
                  <div className="sub">
                    {[l.project?.name, budget(l.budgetMin, l.budgetMax), l.assignedTo ? (l.assignedTo.name || l.assignedTo.email) : 'Unassigned'].filter(Boolean).join(' · ')}
                  </div>
                </Link>
                <div className="stack" style={{ alignItems: 'flex-end', gap: 4 }}>
                  <StagePill stage={l.leadStage} />
                  {l.nextFollowUpAt && <span className={`tiny ${isOverdue(l.nextFollowUpAt) ? 'strong' : 'muted'}`} style={isOverdue(l.nextFollowUpAt) ? { color: 'var(--marigold)' } : {}}>{when(l.nextFollowUpAt)}</span>}
                </div>
              </div>
            ))}
          </div>
        )}
        {data && items.length < data.total && (
          <button className="btn" disabled={loading} onClick={() => setPage((p) => p + 1)}>{loading ? 'Loading…' : 'Show more'}</button>
        )}
      </div>
      <button className="fab" onClick={() => setAdding(true)}><Plus size={20} />Add lead</button>
      {adding && <QuickAddLead onClose={() => setAdding(false)} onCreated={() => { setAdding(false); setPage(1); reload(); }} />}
      {bulk && <BulkSheet kind={bulk} ids={[...selected]} onClose={() => setBulk(null)} onDone={() => { setBulk(null); setSelected(new Set()); setPage(1); reload(); }} />}
    </Shell>
  );
}

function BulkSheet({ kind, ids, onClose, onDone }) {
  const api = useApi();
  const [run, busy] = useAction();
  const members = useLoad(() => (kind === 'assign' ? api('/members') : Promise.resolve([])), [api, kind]);
  const [stage, setStage] = useState('CONTACTED');
  const [lostReason, setLostReason] = useState('');
  const [assignee, setAssignee] = useState('');
  const meta = useLoad(() => api('/leads/meta'), [api]);

  const submit = (e) => {
    e.preventDefault();
    if (kind === 'stage') run(() => api('/leads/bulk', { method: 'POST', body: { ids, action: 'stage', stage, lostReason: stage === 'LOST' ? lostReason : undefined } }).then(onDone), 'Stage updated');
    if (kind === 'assign') run(() => api('/leads/assign', { method: 'POST', body: { ids, assignedToId: assignee || null } }).then(onDone), 'Leads assigned');
    if (kind === 'delete') run(() => api('/leads/bulk', { method: 'POST', body: { ids, action: 'delete' } }).then(onDone), 'Leads deleted');
  };
  return (
    <Sheet title={kind === 'stage' ? 'Change stage' : kind === 'assign' ? 'Assign leads' : 'Delete leads'} onClose={onClose}>
      <form className="form" onSubmit={submit}>
        {kind === 'stage' && (
          <>
            <Field label="New stage"><select value={stage} onChange={(e) => setStage(e.target.value)}>{STAGES.map((s) => <option key={s} value={s}>{STAGE_LABELS[s]}</option>)}</select></Field>
            {stage === 'LOST' && (
              <Field label="Why was it lost?"><select required value={lostReason} onChange={(e) => setLostReason(e.target.value)}><option value="">Choose a reason</option>{(meta.data?.lostReasons || []).map((r) => <option key={r}>{r}</option>)}</select></Field>
            )}
          </>
        )}
        {kind === 'assign' && (
          <Field label="Assign to"><select value={assignee} onChange={(e) => setAssignee(e.target.value)}><option value="">Nobody (unassigned)</option>{(members.data || []).filter((m) => m.role !== 'VIEWER').map((m) => <option key={m.userId} value={m.userId}>{m.user.name || m.user.email}</option>)}</select></Field>
        )}
        {kind === 'delete' && <div className="warn-note">This permanently deletes {ids.length} lead{ids.length === 1 ? '' : 's'} with their notes, tasks and chat history. This cannot be undone.</div>}
        <button className={`btn block ${kind === 'delete' ? 'danger' : 'primary'}`} disabled={busy}>{kind === 'delete' ? `Delete ${ids.length} leads` : `Apply to ${ids.length} leads`}</button>
      </form>
    </Sheet>
  );
}
