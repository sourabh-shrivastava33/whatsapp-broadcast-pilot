import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import { Sheet, Field, useApi, useLoad, parseInr, SOURCE_LABELS, presetDate, useToast } from '../lib';

const QUICK_SOURCES = ['MANUAL', 'WALK_IN', 'REFERRAL', 'WHATSAPP', 'PORTAL_EMAIL', 'OTHER'];

/** Add a lead in a few taps: name, phone, project, budget, next follow-up. */
export function QuickAddLead({ onClose, onCreated }) {
  const api = useApi();
  const toast = useToast();
  const projects = useLoad(() => api('/projects'), [api]);
  const [f, setF] = useState({ name: '', phone: '', projectId: '', budget: '', source: 'MANUAL', followUp: 'tomorrow', notes: '', consent: false });
  const [err, setErr] = useState(null);
  const [dup, setDup] = useState(null);
  const [busy, setBusy] = useState(false);
  const set = (k) => (e) => setF((x) => ({ ...x, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value }));

  const submit = async (e) => {
    e.preventDefault();
    setErr(null); setDup(null);
    const b = parseInr(f.budget);
    if (Number.isNaN(b)) return setErr('Budget should look like 45L, 1.2Cr or 4500000.');
    setBusy(true);
    try {
      const lead = await api('/leads', {
        method: 'POST',
        body: {
          name: f.name || undefined, phone: f.phone, source: f.source,
          projectId: f.projectId || null, budgetMax: b ?? undefined, notes: f.notes || undefined,
          nextFollowUpAt: f.followUp === 'none' ? undefined : presetDate(f.followUp).toISOString(),
          consent: f.consent ? { action: 'OPT_IN', source: 'MANUAL', purpose: 'Property updates on WhatsApp' } : undefined,
        },
      });
      toast('Lead added');
      onCreated?.(lead);
    } catch (e2) {
      if (e2.status === 409 && e2.details?.existingLeadId) setDup(e2.details.existingLeadId);
      else setErr(e2.message);
    } finally { setBusy(false); }
  };

  return (
    <Sheet title="Add a lead" onClose={onClose}>
      <form className="form" onSubmit={submit}>
        <Field label="Phone number"><input type="tel" inputMode="tel" autoComplete="off" required value={f.phone} onChange={set('phone')} placeholder="98765 43210" autoFocus /></Field>
        <Field label="Name"><input value={f.name} onChange={set('name')} placeholder="Customer name" /></Field>
        <div className="grid-2">
          <Field label="Project">
            <select value={f.projectId} onChange={set('projectId')}>
              <option value="">Not decided</option>
              {(projects.data || []).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </Field>
          <Field label="Budget" hint="e.g. 45L or 1.2Cr"><input inputMode="decimal" value={f.budget} onChange={set('budget')} /></Field>
        </div>
        <Field label="Where did this lead come from?">
          <select value={f.source} onChange={set('source')}>{QUICK_SOURCES.map((s) => <option key={s} value={s}>{SOURCE_LABELS[s]}</option>)}</select>
        </Field>
        <Field label="Follow up">
          <div className="chips" role="radiogroup">
            {[['later', 'In 3 hours'], ['tomorrow', 'Tomorrow'], ['3days', 'In 3 days'], ['week', 'Next week'], ['none', 'No reminder']].map(([k, l]) => (
              <button type="button" key={k} role="radio" aria-checked={f.followUp === k} className={`chip ${f.followUp === k ? 'on' : ''}`} onClick={() => setF((x) => ({ ...x, followUp: k }))}>{l}</button>
            ))}
          </div>
        </Field>
        <Field label="Note"><textarea value={f.notes} onChange={set('notes')} placeholder="2BHK, wants to visit on Sunday" /></Field>
        <label className="check"><input type="checkbox" checked={f.consent} onChange={set('consent')} /><span>The customer agreed to receive property updates on WhatsApp</span></label>
        {err && <div className="error-note">{err}</div>}
        {dup && <div className="warn-note">This phone number is already in your leads. <Link to={`/leads/${dup}`} onClick={onClose}>Open the existing lead</Link></div>}
        <button className="btn primary block" disabled={busy}>{busy ? 'Adding…' : 'Add lead'}</button>
      </form>
    </Sheet>
  );
}

