import React, { useEffect, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { Phone, MessageCircle, StickyNote, CalendarPlus, ArrowLeft, Pencil, Sparkles } from 'lucide-react';
import { Shell } from '../Shell';
import {
  useApi, useLoad, useAction, useCan, Spinner, LoadError, StagePill, TempPill, Sheet, Field,
  phoneDisplay, telHref, budget, when, ago, isOverdue, parseInr, inr, presetDate, toLocalInput,
  STAGES, STAGE_LABELS, SOURCE_LABELS, TASK_LABELS, taskWhy,
} from '../lib';
import { PERMISSIONS as P } from '../../constants/permissions';

const CALL_OUTCOMES = [['CONNECTED', 'Spoke to them'], ['NO_ANSWER', 'No answer'], ['BUSY', 'Busy'], ['CALLBACK_REQUESTED', 'Asked to call back'], ['WRONG_NUMBER', 'Wrong number']];
const ACT_LABEL = { CALL: 'Call', NOTE: 'Note', STAGE_CHANGE: 'Stage changed', CREATED: 'Lead created', CONSENT: 'Consent', AI_SUMMARY: 'AI summary', TASK_DONE: 'Follow-up done', SITE_VISIT: 'Site visit', SYSTEM: 'Update', ASSIGNED: 'Assigned', WA_OUT: 'WhatsApp sent', WA_IN: 'WhatsApp received' };

export default function LeadDetail() {
  const { id } = useParams();
  const api = useApi();
  const can = useCan();
  const nav = useNavigate();
  const [params, setParams] = useSearchParams();
  const { data: lead, error, loading, reload } = useLoad(() => api(`/leads/${id}`), [api, id]);
  const [sheet, setSheet] = useState(params.get('log') === 'call' ? 'call' : null);
  const [stageTarget, setStageTarget] = useState(null);
  const [run, busy] = useAction();
  const canEdit = can(P.LEADS_MANAGE);

  useEffect(() => { if (params.get('log')) { const n = new URLSearchParams(params); n.delete('log'); setParams(n, { replace: true }); } }, [params, setParams]);

  const changeStage = (stage, lostReason) => run(async () => {
    await api(`/leads/${id}/stage`, { method: 'POST', body: { stage, lostReason } });
    setStageTarget(null);
    reload();
  }, `Moved to ${STAGE_LABELS[stage]}`);

  const done = () => { setSheet(null); reload(); };

  if (loading && !lead) return <Shell title="Lead"><Spinner /></Shell>;
  if (error && !lead) return <Shell title="Lead"><div className="crm-page narrow"><LoadError error={error} onRetry={reload} /><Link to="/leads">Back to leads</Link></div></Shell>;

  const stageIdx = STAGES.indexOf(lead.leadStage);
  const sig = lead.signals;
  return (
    <Shell title={lead.name || phoneDisplay(lead.phone)} actions={<button className="icon-btn" onClick={() => nav(-1)} aria-label="Back"><ArrowLeft size={20} /></button>}>
      <div className="crm-page narrow">
        <section className="lead-head">
          <div className="row between wrap">
            <div>
              <h1>{lead.name || 'Unnamed lead'}</h1>
              <a href={telHref(lead.phone)} className="muted" style={{ textDecoration: 'none' }}>{phoneDisplay(lead.phone)}</a>
            </div>
            <div className="row"><TempPill t={lead.temperature} /><StagePill stage={lead.leadStage} /></div>
          </div>
          {lead.optInStatus === 'opted_out' && <div className="warn-note">This customer opted out of WhatsApp messages. Do not message them on WhatsApp.</div>}
          {lead.needsHuman && <div className="warn-note">The customer asked to talk to a person.</div>}
          <div className="quick-actions">
            <a className="btn" href={telHref(lead.phone)} onClick={() => canEdit && setTimeout(() => setSheet('call'), 600)}><Phone size={20} />Call</a>
            <Link className="btn" to={`/chats/${lead.id}`} style={{ color: 'var(--wa)' }}><MessageCircle size={20} />WhatsApp</Link>
            {canEdit && <button className="btn" onClick={() => setSheet('note')}><StickyNote size={20} />Note</button>}
            {canEdit && <button className="btn" onClick={() => setSheet('task')}><CalendarPlus size={20} />Follow-up</button>}
          </div>
        </section>

        <section className="section" aria-label="Stage">
          <div className="stage-track">
            {STAGES.map((s, i) => (
              <button key={s} disabled={!canEdit || busy || s === lead.leadStage}
                className={`${i < stageIdx && lead.leadStage !== 'LOST' ? 'past' : ''} ${s === lead.leadStage ? 'current' : ''} ${s === 'LOST' && lead.leadStage === 'LOST' ? 'lost' : ''}`}
                onClick={() => (s === 'LOST' ? setStageTarget('LOST') : changeStage(s))}
                aria-current={s === lead.leadStage ? 'step' : undefined}>{STAGE_LABELS[s]}</button>
            ))}
          </div>
          {lead.leadStage === 'LOST' && lead.lostReason && <p className="small muted">Lost: {lead.lostReason}</p>}
        </section>

        {lead.tasks.length > 0 && (
          <section className="section">
            <h2>Planned follow-ups</h2>
            <div className="list">
              {lead.tasks.map((t) => <TaskRow key={t.id} task={t} onDone={reload} canEdit={canEdit} />)}
            </div>
          </section>
        )}

        {sig && (sig.suggestions?.length > 0 || sig.reasons?.length > 0) && (
          <section className="panel panel-pad stack">
            <div className="row between"><h2>What to do next</h2><span className="pill soft">Engagement: {sig.engagement === 'HIGH' ? 'High' : sig.engagement === 'MEDIUM' ? 'Medium' : 'Low'}</span></div>
            {sig.suggestions?.length > 0 && (
              <ul className="signal-list">
                {sig.suggestions.map((s, i) => <li key={i}><strong>{s.action}.</strong> <span className="muted">{s.reason}</span></li>)}
              </ul>
            )}
            {sig.reasons?.length > 0 && <p className="small muted">Based on: {sig.reasons.join('; ')}.</p>}
          </section>
        )}

        <AiSummary lead={lead} onDone={reload} />

        <section className="panel">
          <div className="panel-head"><h2>Details</h2>{canEdit && <button className="btn small" onClick={() => setSheet('edit')}><Pencil size={15} />Edit</button>}</div>
          <dl className="facts panel-pad">
            <div><dt>Budget</dt><dd>{budget(lead.budgetMin, lead.budgetMax) || '—'}</dd></div>
            <div><dt>Project</dt><dd>{lead.project ? <Link to={`/projects/${lead.project.id}`}>{lead.project.name}</Link> : '—'}</dd></div>
            <div><dt>Location</dt><dd>{lead.preferredLocation || '—'}</dd></div>
            <div><dt>Property type</dt><dd>{lead.propertyType ? lead.propertyType.charAt(0) + lead.propertyType.slice(1).toLowerCase() : '—'}</dd></div>
            <div><dt>Source</dt><dd>{SOURCE_LABELS[lead.source] || lead.source || '—'}{lead.sourceDetail ? ` (${lead.sourceDetail})` : ''}</dd></div>
            <div><dt>Assigned to</dt><dd>{lead.assignedTo ? lead.assignedTo.name || lead.assignedTo.email : 'Unassigned'}</dd></div>
            <div><dt>Email</dt><dd>{lead.email || '—'}</dd></div>
            <div><dt>WhatsApp consent</dt><dd>{lead.optInStatus === 'opted_in' ? 'Opted in' : lead.optInStatus === 'opted_out' ? 'Opted out' : 'Not recorded'}</dd></div>
            <div><dt>Last contacted</dt><dd>{lead.lastContactedAt ? ago(lead.lastContactedAt) : 'Never'}</dd></div>
            <div><dt>Added</dt><dd>{when(lead.createdAt)}</dd></div>
          </dl>
          {canEdit && (
            <div className="panel-pad row wrap" style={{ paddingTop: 0 }}>
              <button className="btn small" onClick={() => setSheet('consent')}>Update consent</button>
              {lead.unit && <span className="pill soft">Unit {lead.unit.label}</span>}
            </div>
          )}
        </section>

        <section className="section">
          <h2>History</h2>
          <div className="panel panel-pad timeline">
            {lead.activities.length === 0 && <p className="muted">Nothing yet.</p>}
            {lead.activities.map((a) => (
              <div key={a.id} className={`tl-item ${a.type}`}>
                <span className="dot" />
                <div>
                  <div className="small"><strong>{ACT_LABEL[a.type] || a.type}</strong> <span className="muted">· {a.actorName} · {when(a.createdAt)}</span></div>
                  {a.type === 'CALL' && a.metadata?.outcome && <div className="small">{CALL_OUTCOMES.find(([k]) => k === a.metadata.outcome)?.[1]}</div>}
                  {a.type === 'STAGE_CHANGE' && a.metadata?.to && <div className="small">{STAGE_LABELS[a.metadata.from] || '—'} to {STAGE_LABELS[a.metadata.to]}{a.metadata.lostReason ? ` (${a.metadata.lostReason})` : ''}</div>}
                  {a.body && <div className="body small">{a.body}</div>}
                </div>
              </div>
            ))}
          </div>
        </section>

        {can(P.LEADS_DELETE) && <DeleteLead id={lead.id} />}
      </div>

      {sheet === 'call' && <CallSheet lead={lead} onClose={() => setSheet(null)} onDone={done} />}
      {sheet === 'note' && <NoteSheet lead={lead} onClose={() => setSheet(null)} onDone={done} />}
      {sheet === 'task' && <TaskSheet lead={lead} onClose={() => setSheet(null)} onDone={done} />}
      {sheet === 'edit' && <EditSheet lead={lead} onClose={() => setSheet(null)} onDone={done} />}
      {sheet === 'consent' && <ConsentSheet lead={lead} onClose={() => setSheet(null)} onDone={done} />}
      {stageTarget === 'LOST' && <LostSheet onClose={() => setStageTarget(null)} onSubmit={(r) => changeStage('LOST', r)} busy={busy} />}
    </Shell>
  );
}

function TaskRow({ task, onDone, canEdit }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="list-row">
      <div className="grow">
        <div className="title">{taskWhy(task)}</div>
        <div className="sub">{task.notes || ''}</div>
      </div>
      <span className={`pill ${isOverdue(task.dueAt) ? 'due' : 'soft'}`}>{when(task.dueAt)}</span>
      {canEdit && <button className="btn small" onClick={() => setOpen(true)}>Done</button>}
      {open && <CompleteTaskSheet task={task} onClose={() => setOpen(false)} onDone={() => { setOpen(false); onDone(); }} />}
    </div>
  );
}

export function CompleteTaskSheet({ task, onClose, onDone }) {
  const api = useApi();
  const [run, busy] = useAction();
  const [outcome, setOutcome] = useState('');
  const [visit, setVisit] = useState('VISITED');
  const [next, setNext] = useState('3days');
  const [nextType, setNextType] = useState('FOLLOW_UP');
  const submit = (e) => {
    e.preventDefault();
    run(() => api(`/tasks/${task.id}/complete`, {
      method: 'POST',
      body: {
        outcome: outcome || undefined,
        visitOutcome: task.type === 'SITE_VISIT' ? visit : undefined,
        nextFollowUpAt: next === 'none' ? undefined : presetDate(next).toISOString(),
        nextType: next === 'none' ? undefined : nextType,
      },
    }).then(onDone), 'Follow-up completed');
  };
  return (
    <Sheet title="Mark as done" onClose={onClose}>
      <form className="form" onSubmit={submit}>
        {task.type === 'SITE_VISIT' && (
          <Field label="Did the visit happen?">
            <div className="seg">{[['VISITED', 'Visited'], ['NO_SHOW', 'No show'], ['RESCHEDULED', 'Rescheduled']].map(([k, l]) => <button type="button" key={k} className={visit === k ? 'on' : ''} onClick={() => setVisit(k)}>{l}</button>)}</div>
          </Field>
        )}
        <Field label="What happened?"><textarea value={outcome} onChange={(e) => setOutcome(e.target.value)} placeholder="Liked the 3BHK, wants a better price" /></Field>
        <Field label="Next follow-up">
          <div className="chips">{[['tomorrow', 'Tomorrow'], ['3days', 'In 3 days'], ['week', 'Next week'], ['none', 'None']].map(([k, l]) => <button type="button" key={k} className={`chip ${next === k ? 'on' : ''}`} onClick={() => setNext(k)}>{l}</button>)}</div>
        </Field>
        {next !== 'none' && (
          <Field label="Next step"><select value={nextType} onChange={(e) => setNextType(e.target.value)}>{Object.entries(TASK_LABELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field>
        )}
        <button className="btn primary block" disabled={busy}>Save</button>
      </form>
    </Sheet>
  );
}

function CallSheet({ lead, onClose, onDone }) {
  const api = useApi();
  const [run, busy] = useAction();
  const [outcome, setOutcome] = useState('CONNECTED');
  const [notes, setNotes] = useState('');
  const [next, setNext] = useState(lead.tasks.length ? 'none' : 'tomorrow');
  const submit = (e) => {
    e.preventDefault();
    run(async () => {
      await api(`/leads/${lead.id}/calls`, { method: 'POST', body: { outcome, notes: notes || undefined } });
      if (next !== 'none') {
        await api('/tasks', { method: 'POST', body: { contactId: lead.id, type: outcome === 'CALLBACK_REQUESTED' ? 'CALL' : 'FOLLOW_UP', dueAt: presetDate(next).toISOString() } });
      }
      onDone();
    }, 'Call logged');
  };
  return (
    <Sheet title="How did the call go?" onClose={onClose}>
      <form className="form" onSubmit={submit}>
        <div className="chips" style={{ flexWrap: 'wrap' }}>
          {CALL_OUTCOMES.map(([k, l]) => <button type="button" key={k} className={`chip ${outcome === k ? 'on' : ''}`} onClick={() => setOutcome(k)}>{l}</button>)}
        </div>
        <Field label="Notes"><textarea value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Budget, preferences, what they asked" /></Field>
        <Field label="Follow up">
          <div className="chips">{[['later', 'In 3 hours'], ['tomorrow', 'Tomorrow'], ['3days', 'In 3 days'], ['week', 'Next week'], ['none', 'No reminder']].map(([k, l]) => <button type="button" key={k} className={`chip ${next === k ? 'on' : ''}`} onClick={() => setNext(k)}>{l}</button>)}</div>
        </Field>
        {lead.leadStage === 'NEW' && outcome === 'CONNECTED' && <p className="small muted">The lead moves to Contacted.</p>}
        <button className="btn primary block" disabled={busy}>Save call</button>
      </form>
    </Sheet>
  );
}

function NoteSheet({ lead, onClose, onDone }) {
  const api = useApi();
  const [run, busy] = useAction();
  const [body, setBody] = useState('');
  const KEY = `draft-note:${lead.id}`;
  useEffect(() => { const d = localStorage.getItem(KEY); if (d) setBody(d); }, [KEY]);
  useEffect(() => { if (body) localStorage.setItem(KEY, body); }, [KEY, body]);
  const submit = (e) => {
    e.preventDefault();
    run(() => api(`/leads/${lead.id}/notes`, { method: 'POST', body: { body } }).then(() => { localStorage.removeItem(KEY); onDone(); }), 'Note saved');
  };
  return (
    <Sheet title="Add a note" onClose={onClose}>
      <form className="form" onSubmit={submit}>
        <textarea required autoFocus value={body} onChange={(e) => setBody(e.target.value)} rows={6} placeholder="Site visit notes, requirements, family decision makers…" />
        <p className="tiny muted">Your draft is kept on this phone until it is saved, so a weak signal at the site does not lose it.</p>
        <button className="btn primary block" disabled={busy || !body.trim()}>Save note</button>
      </form>
    </Sheet>
  );
}

function TaskSheet({ lead, onClose, onDone }) {
  const api = useApi();
  const [run, busy] = useAction();
  const [type, setType] = useState('FOLLOW_UP');
  const [dueAt, setDueAt] = useState(toLocalInput(presetDate('tomorrow')));
  const [title, setTitle] = useState('');
  const submit = (e) => {
    e.preventDefault();
    run(() => api('/tasks', { method: 'POST', body: { contactId: lead.id, type, title: title || undefined, dueAt: new Date(dueAt).toISOString() } }).then(onDone), 'Follow-up scheduled');
  };
  return (
    <Sheet title="Schedule a follow-up" onClose={onClose}>
      <form className="form" onSubmit={submit}>
        <Field label="Type"><div className="chips" style={{ flexWrap: 'wrap' }}>{['FOLLOW_UP', 'CALL', 'SITE_VISIT', 'MEETING'].map((k) => <button type="button" key={k} className={`chip ${type === k ? 'on' : ''}`} onClick={() => setType(k)}>{TASK_LABELS[k]}</button>)}</div></Field>
        <Field label="When">
          <div className="chips">{[['later', 'In 3 hours'], ['tomorrow', 'Tomorrow'], ['3days', 'In 3 days'], ['week', 'Next week']].map(([k, l]) => <button type="button" key={k} className="chip" onClick={() => setDueAt(toLocalInput(presetDate(k)))}>{l}</button>)}</div>
          <input type="datetime-local" required value={dueAt} onChange={(e) => setDueAt(e.target.value)} />
        </Field>
        <Field label="Details (optional)"><input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Show 2BHK sample flat" /></Field>
        <button className="btn primary block" disabled={busy}>Schedule</button>
      </form>
    </Sheet>
  );
}

function EditSheet({ lead, onClose, onDone }) {
  const api = useApi();
  const can = useCan();
  const [run, busy] = useAction();
  const projects = useLoad(() => api('/projects'), [api]);
  const members = useLoad(() => (can(P.LEADS_ASSIGN) ? api('/members') : Promise.resolve(null)), [api]);
  const [f, setF] = useState({
    name: lead.name || '', phone: lead.phone, email: lead.email || '',
    budgetMin: lead.budgetMin ? inr(lead.budgetMin).replace('₹', '') : '', budgetMax: lead.budgetMax ? inr(lead.budgetMax).replace('₹', '') : '',
    preferredLocation: lead.preferredLocation || '', propertyType: lead.propertyType || '', projectId: lead.projectId || '',
    temperature: lead.temperature || '', assignedToId: lead.assignedToId || '',
  });
  const [err, setErr] = useState(null);
  const set = (k) => (e) => setF((x) => ({ ...x, [k]: e.target.value }));
  const submit = (e) => {
    e.preventDefault();
    const bMin = parseInr(f.budgetMin); const bMax = parseInr(f.budgetMax);
    if (Number.isNaN(bMin) || Number.isNaN(bMax)) return setErr('Budget should look like 45L, 1.2Cr or 4500000.');
    const body = {
      name: f.name, phone: f.phone, email: f.email, budgetMin: bMin, budgetMax: bMax,
      preferredLocation: f.preferredLocation, propertyType: f.propertyType || undefined,
      projectId: f.projectId || null, temperature: f.temperature || null,
    };
    if (members.data) body.assignedToId = f.assignedToId || null;
    run(() => api(`/leads/${lead.id}`, { method: 'PATCH', body }).then(onDone), 'Lead updated');
  };
  return (
    <Sheet title="Edit lead" onClose={onClose}>
      <form className="form" onSubmit={submit}>
        <Field label="Name"><input value={f.name} onChange={set('name')} /></Field>
        <div className="grid-2">
          <Field label="Phone"><input type="tel" required value={f.phone} onChange={set('phone')} /></Field>
          <Field label="Email"><input type="email" value={f.email} onChange={set('email')} /></Field>
          <Field label="Budget from"><input value={f.budgetMin} onChange={set('budgetMin')} placeholder="40L" /></Field>
          <Field label="Budget up to"><input value={f.budgetMax} onChange={set('budgetMax')} placeholder="55L" /></Field>
          <Field label="Preferred location"><input value={f.preferredLocation} onChange={set('preferredLocation')} /></Field>
          <Field label="Property type"><select value={f.propertyType} onChange={set('propertyType')}><option value="">Not known</option>{['APARTMENT', 'VILLA', 'PLOT', 'COMMERCIAL', 'OTHER'].map((t) => <option key={t} value={t}>{t.charAt(0) + t.slice(1).toLowerCase()}</option>)}</select></Field>
          <Field label="Project"><select value={f.projectId} onChange={set('projectId')}><option value="">None</option>{(projects.data || []).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></Field>
          <Field label="Interest"><select value={f.temperature} onChange={set('temperature')}><option value="">Not set</option><option value="HOT">Hot</option><option value="WARM">Warm</option><option value="COLD">Cold</option></select></Field>
        </div>
        {members.data && (
          <Field label="Assigned to"><select value={f.assignedToId} onChange={set('assignedToId')}><option value="">Unassigned</option>{members.data.filter((m) => m.role !== 'VIEWER').map((m) => <option key={m.userId} value={m.userId}>{m.user.name || m.user.email}</option>)}</select></Field>
        )}
        {err && <div className="error-note">{err}</div>}
        <button className="btn primary block" disabled={busy}>Save changes</button>
      </form>
    </Sheet>
  );
}

function ConsentSheet({ lead, onClose, onDone }) {
  const api = useApi();
  const [run, busy] = useAction();
  const [action, setAction] = useState(lead.optInStatus === 'opted_in' ? 'OPT_OUT' : 'OPT_IN');
  const [note, setNote] = useState('');
  const submit = (e) => {
    e.preventDefault();
    run(() => api(`/leads/${lead.id}/consent`, { method: 'POST', body: { channel: 'WHATSAPP', action, note: note || undefined, purpose: 'Property updates' } }).then(onDone), 'Consent recorded');
  };
  return (
    <Sheet title="WhatsApp consent" onClose={onClose}>
      <form className="form" onSubmit={submit}>
        <div className="seg"><button type="button" className={action === 'OPT_IN' ? 'on' : ''} onClick={() => setAction('OPT_IN')}>Agreed to messages</button><button type="button" className={action === 'OPT_OUT' ? 'on' : ''} onClick={() => setAction('OPT_OUT')}>Does not want messages</button></div>
        <Field label="How did they tell you?" hint="Kept as a record with your name and the time."><input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Agreed on call on 17 Dec" /></Field>
        {lead.consent?.length > 0 && (
          <div className="small muted">{lead.consent.slice(0, 3).map((c) => <div key={c.id}>{c.action === 'OPT_IN' ? 'Opted in' : 'Opted out'} via {c.source.toLowerCase().replace(/_/g, ' ')}, {when(c.createdAt)}</div>)}</div>
        )}
        <button className="btn primary block" disabled={busy}>Save</button>
      </form>
    </Sheet>
  );
}

function LostSheet({ onClose, onSubmit, busy }) {
  const api = useApi();
  const meta = useLoad(() => api('/leads/meta'), [api]);
  const [reason, setReason] = useState('');
  const [other, setOther] = useState('');
  return (
    <Sheet title="Why was this lead lost?" onClose={onClose}>
      <form className="form" onSubmit={(e) => { e.preventDefault(); onSubmit(reason === 'Other' && other ? `Other: ${other}` : reason); }}>
        <div className="chips" style={{ flexWrap: 'wrap' }}>
          {(meta.data?.lostReasons || []).map((r) => <button type="button" key={r} className={`chip ${reason === r ? 'on' : ''}`} onClick={() => setReason(r)}>{r}</button>)}
        </div>
        {reason === 'Other' && <input value={other} onChange={(e) => setOther(e.target.value)} placeholder="Reason" />}
        <p className="small muted">Open follow-ups for this lead are cancelled.</p>
        <button className="btn primary block" disabled={busy || !reason}>Mark as lost</button>
      </form>
    </Sheet>
  );
}

function AiSummary({ lead, onDone }) {
  const api = useApi();
  const status = useLoad(() => api('/ai/status').catch(() => null), [api]);
  const [state, setState] = useState({ busy: false, error: null, data: null });
  const last = lead.activities.find((a) => a.type === 'AI_SUMMARY');
  const summary = state.data?.summary || last?.metadata?.summary;
  if (!status.data?.configured || !status.data?.enabled) return null;
  if (lead.messageCount < 2 && !summary) return null;
  const go = async () => {
    setState({ busy: true, error: null, data: null });
    try { const d = await api(`/ai/leads/${lead.id}/summary`, { method: 'POST' }); setState({ busy: false, error: null, data: d }); onDone(); }
    catch (e) { setState({ busy: false, error: e.message, data: null }); }
  };
  return (
    <section className="panel panel-pad stack">
      <div className="row between"><h2>Conversation summary</h2><button className="btn small" onClick={go} disabled={state.busy}><Sparkles size={15} />{state.busy ? 'Summarising…' : summary ? 'Refresh' : 'Summarise chat'}</button></div>
      {state.error && <div className="error-note">{state.error}</div>}
      {summary && (
        <div className="stack small">
          {summary.requirements && <p><strong>Looking for:</strong> {summary.requirements}</p>}
          {summary.budget && <p><strong>Budget:</strong> {summary.budget}</p>}
          {summary.questions?.length > 0 && <p><strong>Asked:</strong> {summary.questions.join('; ')}</p>}
          {summary.objections?.length > 0 && <p><strong>Concerns:</strong> {summary.objections.join('; ')}</p>}
          {summary.commitments?.length > 0 && <p><strong>Promised:</strong> {summary.commitments.join('; ')}</p>}
          {summary.suggestedNextStep && <p><strong>Suggested next step:</strong> {summary.suggestedNextStep}</p>}
          <p className="tiny muted">Written by AI from the WhatsApp chat. Check it before acting; it does not change the lead.</p>
        </div>
      )}
    </section>
  );
}

function DeleteLead({ id }) {
  const api = useApi();
  const nav = useNavigate();
  const [confirm, setConfirm] = useState(false);
  const [run, busy] = useAction();
  return (
    <div>
      {!confirm ? <button className="btn small danger" onClick={() => setConfirm(true)}>Delete lead</button> : (
        <div className="warn-note stack">
          <span>Delete this lead with its notes, follow-ups and chat history? This cannot be undone.</span>
          <div className="row"><button className="btn small danger" disabled={busy} onClick={() => run(() => api(`/leads/${id}`, { method: 'DELETE' }).then(() => nav('/leads')), 'Lead deleted')}>Delete permanently</button><button className="btn small" onClick={() => setConfirm(false)}>Keep</button></div>
        </div>
      )}
    </div>
  );
}
