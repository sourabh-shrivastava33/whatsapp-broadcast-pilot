import React, { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { List } from 'lucide-react';
import { Shell } from '../Shell';
import { useApi, useLoad, useAction, useCan, Spinner, LoadError, TempPill, Sheet, phoneDisplay, budget, when, isOverdue, STAGES, STAGE_LABELS } from '../lib';
import { PERMISSIONS as P } from '../../constants/permissions';

/** Kanban on desktop (drag and drop), one stage at a time on phones. */
export default function Pipeline() {
  const api = useApi();
  const can = useCan();
  const nav = useNavigate();
  const [projectId, setProjectId] = useState('');
  const projects = useLoad(() => api('/projects'), [api]);
  const { data, error, loading, reload, setData } = useLoad(() => api(`/leads/pipeline?per=100${projectId ? `&projectId=${projectId}` : ''}`), [api, projectId]);
  const [mobileStage, setMobileStage] = useState('NEW');
  const [dragId, setDragId] = useState(null);
  const [over, setOver] = useState(null);
  const [lostFor, setLostFor] = useState(null);
  const [run] = useAction();
  const canMove = can(P.LEADS_MANAGE);

  const move = (id, from, to, lostReason) => run(async () => {
    // Optimistic move; reload on failure so the board never shows a stage the server rejected.
    setData((d) => {
      const lead = d.columns.find((c) => c.stage === from)?.items.find((l) => l.id === id);
      if (!lead) return d;
      return { columns: d.columns.map((c) => c.stage === from ? { ...c, total: c.total - 1, items: c.items.filter((l) => l.id !== id) }
        : c.stage === to ? { ...c, total: c.total + 1, items: [{ ...lead, leadStage: to }, ...c.items] } : c) };
    });
    try { await api(`/leads/${id}/stage`, { method: 'POST', body: { stage: to, lostReason } }); }
    catch (e) { reload(); throw e; }
  }, `Moved to ${STAGE_LABELS[to]}`);

  const onDrop = (to) => {
    setOver(null);
    if (!dragId) return;
    const from = data.columns.find((c) => c.items.some((l) => l.id === dragId))?.stage;
    setDragId(null);
    if (!from || from === to) return;
    if (to === 'LOST') setLostFor({ id: dragId, from });
    else move(dragId, from, to);
  };

  const col = (stage) => data?.columns.find((c) => c.stage === stage);
  return (
    <Shell title="Pipeline" actions={<Link className="icon-btn" to="/leads" aria-label="List view"><List size={20} /></Link>}>
      <div className="crm-page" style={{ maxWidth: 'none' }}>
        <div className="row wrap">
          <select style={{ width: 'auto' }} value={projectId} onChange={(e) => setProjectId(e.target.value)} aria-label="Project">
            <option value="">All projects</option>
            {(projects.data || []).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
          <span className="muted small hide-mobile">Drag a card to change its stage.</span>
        </div>
        <LoadError error={error} onRetry={reload} />
        {loading && !data && <Spinner />}
        {data && (
          <>
            <div className="hide-desktop stack">
              <div className="chips">
                {STAGES.map((s) => <button key={s} className={`chip ${mobileStage === s ? 'on' : ''}`} onClick={() => setMobileStage(s)}>{STAGE_LABELS[s]} {col(s)?.total ?? 0}</button>)}
              </div>
              <div className="list">
                {col(mobileStage)?.items.length === 0 && <p className="muted panel-pad">No leads in this stage.</p>}
                {col(mobileStage)?.items.map((l) => (
                  <Link key={l.id} to={`/leads/${l.id}`} className="list-row">
                    <div className="grow"><div className="title">{l.name || phoneDisplay(l.phone)}</div><div className="sub">{[l.project?.name, budget(l.budgetMin, l.budgetMax)].filter(Boolean).join(' · ')}</div></div>
                    {l.nextFollowUpAt && <span className={`pill ${isOverdue(l.nextFollowUpAt) ? 'due' : 'soft'}`}>{when(l.nextFollowUpAt)}</span>}
                  </Link>
                ))}
              </div>
            </div>
            <div className="board hide-mobile">
              {data.columns.map((c) => (
                <div key={c.stage} className={`board-col ${over === c.stage ? 'over' : ''}`}
                  onDragOver={(e) => { if (canMove) { e.preventDefault(); setOver(c.stage); } }}
                  onDragLeave={() => setOver(null)} onDrop={() => onDrop(c.stage)}>
                  <div className="board-col-head"><span>{STAGE_LABELS[c.stage]}</span><span className="muted">{c.total}</span></div>
                  {c.items.map((l) => (
                    <div key={l.id} className={`board-card ${dragId === l.id ? 'dragging' : ''}`} draggable={canMove}
                      onDragStart={() => setDragId(l.id)} onDragEnd={() => setDragId(null)}
                      onClick={() => nav(`/leads/${l.id}`)} role="link" tabIndex={0} onKeyDown={(e) => e.key === 'Enter' && nav(`/leads/${l.id}`)}>
                      <div className="row between"><strong>{l.name || phoneDisplay(l.phone)}</strong><TempPill t={l.temperature} /></div>
                      <span className="small muted">{[l.project?.name, budget(l.budgetMin, l.budgetMax)].filter(Boolean).join(' · ') || phoneDisplay(l.phone)}</span>
                      <span className="tiny muted">{l.assignedTo ? (l.assignedTo.name || l.assignedTo.email) : 'Unassigned'}{l.nextFollowUpAt ? ` · next ${when(l.nextFollowUpAt)}` : ''}</span>
                    </div>
                  ))}
                  {c.total > c.items.length && <Link className="small" to={`/leads?stage=${c.stage}`}>See all {c.total}</Link>}
                </div>
              ))}
            </div>
          </>
        )}
      </div>
      {lostFor && <LostReasonSheet onClose={() => setLostFor(null)} onSubmit={(r) => { move(lostFor.id, lostFor.from, 'LOST', r); setLostFor(null); }} />}
    </Shell>
  );
}

function LostReasonSheet({ onClose, onSubmit }) {
  const api = useApi();
  const meta = useLoad(() => api('/leads/meta'), [api]);
  const [reason, setReason] = useState('');
  return (
    <Sheet title="Why was this lead lost?" onClose={onClose}>
      <div className="chips" style={{ flexWrap: 'wrap' }}>
        {(meta.data?.lostReasons || []).map((r) => <button key={r} className={`chip ${reason === r ? 'on' : ''}`} onClick={() => setReason(r)}>{r}</button>)}
      </div>
      <button className="btn primary block" disabled={!reason} onClick={() => onSubmit(reason)}>Mark as lost</button>
    </Sheet>
  );
}
