import React, { useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { Plus, Share2, Copy, ArrowLeft } from 'lucide-react';
import { Shell } from '../Shell';
import { useApi, useLoad, useAction, useCan, useToast, Spinner, LoadError, Empty, Sheet, Field, inr, parseInr, waHref, STAGES, STAGE_LABELS } from '../lib';
import { PERMISSIONS as P } from '../../constants/permissions';

const publicUrl = (path) => `${window.location.origin}${path}`;

export default function Projects() {
  const api = useApi();
  const can = useCan();
  const nav = useNavigate();
  const [params, setParams] = useSearchParams();
  const { data, error, loading, reload } = useLoad(() => api('/projects'), [api]);
  const adding = params.get('new') === '1';
  return (
    <Shell title="Projects" actions={can(P.PROJECTS_MANAGE) && <button className="btn small primary" onClick={() => setParams({ new: '1' })}><Plus size={16} />New project</button>}>
      <div className="crm-page narrow">
        <LoadError error={error} onRetry={reload} />
        {loading && !data && <Spinner />}
        {data && !data.length && (
          <Empty title="No projects yet" action={can(P.PROJECTS_MANAGE) && <button className="btn primary" onClick={() => setParams({ new: '1' })}>Add your first project</button>}>
            Add the projects you sell. Each one gets a shareable page and an enquiry form, and leads can be tagged to it.
          </Empty>
        )}
        {data?.length > 0 && (
          <div className="list">
            {data.map((p) => (
              <Link key={p.id} to={`/projects/${p.id}`} className="list-row">
                <div className="grow">
                  <div className="title">{p.name}</div>
                  <div className="sub">{[p.location || p.city, p.priceMin || p.priceMax ? `${inr(p.priceMin)}${p.priceMax ? ` – ${inr(p.priceMax)}` : ''}` : null].filter(Boolean).join(' · ')}</div>
                </div>
                <div className="stack" style={{ alignItems: 'flex-end', gap: 2 }}>
                  <span className="small strong">{p.leadCount} lead{p.leadCount === 1 ? '' : 's'}</span>
                  <span className="tiny muted">{p._count.units ? `${p.availableUnits} of ${p._count.units} units available` : 'No units added'}</span>
                </div>
              </Link>
            ))}
          </div>
        )}
      </div>
      {adding && <ProjectSheet onClose={() => setParams({})} onSaved={(p) => { setParams({}); nav(`/projects/${p.id}`); }} />}
    </Shell>
  );
}

function ProjectSheet({ project, onClose, onSaved }) {
  const api = useApi();
  const [run, busy] = useAction();
  const [f, setF] = useState({
    name: project?.name || '', location: project?.location || '', city: project?.city || '', developerName: project?.developerName || '',
    priceMin: project?.priceMin ? inr(project.priceMin).replace('₹', '') : '', priceMax: project?.priceMax ? inr(project.priceMax).replace('₹', '') : '',
    reraId: project?.reraId || '', brochureUrl: project?.brochureUrl || '', description: project?.description || '', amenities: (project?.amenities || []).join(', '),
    isPublic: project?.isPublic ?? true,
  });
  const [err, setErr] = useState(null);
  const set = (k) => (e) => setF((x) => ({ ...x, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value }));
  const submit = (e) => {
    e.preventDefault();
    const priceMin = parseInr(f.priceMin); const priceMax = parseInr(f.priceMax);
    if (Number.isNaN(priceMin) || Number.isNaN(priceMax)) return setErr('Prices should look like 45L, 1.2Cr or 4500000.');
    if (f.brochureUrl && !/^https:\/\//.test(f.brochureUrl)) return setErr('The brochure link must start with https://');
    const body = {
      name: f.name, location: f.location || null, city: f.city || null, developerName: f.developerName || null, priceMin, priceMax,
      reraId: f.reraId || null, brochureUrl: f.brochureUrl || '', description: f.description || null,
      amenities: f.amenities.split(',').map((a) => a.trim()).filter(Boolean), isPublic: f.isPublic,
    };
    run(() => api(project ? `/projects/${project.id}` : '/projects', { method: project ? 'PATCH' : 'POST', body }).then(onSaved), project ? 'Project updated' : 'Project added');
  };
  return (
    <Sheet title={project ? 'Edit project' : 'New project'} onClose={onClose}>
      <form className="form" onSubmit={submit}>
        <Field label="Project name"><input required value={f.name} onChange={set('name')} placeholder="Green Meadows Phase 2" autoFocus /></Field>
        <div className="grid-2">
          <Field label="Locality"><input value={f.location} onChange={set('location')} placeholder="Wakad" /></Field>
          <Field label="City"><input value={f.city} onChange={set('city')} placeholder="Pune" /></Field>
          <Field label="Price from"><input value={f.priceMin} onChange={set('priceMin')} placeholder="65L" /></Field>
          <Field label="Price up to"><input value={f.priceMax} onChange={set('priceMax')} placeholder="1.1Cr" /></Field>
          <Field label="Developer"><input value={f.developerName} onChange={set('developerName')} /></Field>
          <Field label="RERA number"><input value={f.reraId} onChange={set('reraId')} /></Field>
        </div>
        <Field label="Brochure link" hint="A public https link to the PDF (Google Drive, Dropbox or your website)."><input type="url" value={f.brochureUrl} onChange={set('brochureUrl')} placeholder="https://" /></Field>
        <Field label="Amenities" hint="Separate with commas"><input value={f.amenities} onChange={set('amenities')} placeholder="Clubhouse, Pool, Gym" /></Field>
        <Field label="Description"><textarea value={f.description} onChange={set('description')} /></Field>
        <label className="check"><input type="checkbox" checked={f.isPublic} onChange={set('isPublic')} /><span>Allow a public share page for this project</span></label>
        {err && <div className="error-note">{err}</div>}
        <button className="btn primary block" disabled={busy}>{project ? 'Save changes' : 'Add project'}</button>
      </form>
    </Sheet>
  );
}

export function ProjectDetail() {
  const { id } = useParams();
  const api = useApi();
  const can = useCan();
  const toast = useToast();
  const nav = useNavigate();
  const { data: p, error, loading, reload } = useLoad(() => api(`/projects/${id}`), [api, id]);
  const [sheet, setSheet] = useState(null);
  const [run, busy] = useAction();
  const manage = can(P.PROJECTS_MANAGE);

  if (loading && !p) return <Shell title="Project"><Spinner /></Shell>;
  if (!p) return <Shell title="Project"><div className="crm-page narrow"><LoadError error={error} onRetry={reload} /></div></Shell>;

  const pageUrl = p.isPublic ? publicUrl(`/p/${p.slug}`) : null;
  const form = p.leadForms.find((f) => f.isActive);
  const shareText = `${p.name}${p.location ? `, ${p.location}` : ''}${p.priceMin ? ` · from ${inr(p.priceMin)}` : ''}\n${pageUrl || ''}`;
  const copy = (t) => navigator.clipboard?.writeText(t).then(() => toast('Link copied'), () => toast('Could not copy. Select and copy the link by hand.', 'error'));
  const counts = { AVAILABLE: 0, HOLD: 0, BOOKED: 0, SOLD: 0 };
  p.units.forEach((u) => { counts[u.status] += 1; });

  return (
    <Shell title={p.name} actions={<button className="icon-btn" onClick={() => nav('/projects')} aria-label="Back"><ArrowLeft size={20} /></button>}>
      <div className="crm-page narrow">
        <div className="row between wrap">
          <div><h1>{p.name}</h1><p className="muted">{[p.location, p.city !== p.location && !(p.location || '').includes(p.city) ? p.city : null].filter(Boolean).join(', ')}{p.priceMin ? ` · ${inr(p.priceMin)}${p.priceMax ? ` – ${inr(p.priceMax)}` : ''}` : ''}</p></div>
          {manage && <button className="btn small" onClick={() => setSheet('edit')}>Edit</button>}
        </div>

        <section className="panel panel-pad stack">
          <h2>Share with customers</h2>
          {pageUrl ? (
            <>
              <div className="code-box">{pageUrl}</div>
              <div className="row wrap">
                <a className="btn wa" href={waHref('', shareText)} target="_blank" rel="noreferrer"><Share2 size={17} />Share on WhatsApp</a>
                <button className="btn" onClick={() => copy(pageUrl)}><Copy size={17} />Copy link</button>
                <a className="btn ghost" href={pageUrl} target="_blank" rel="noreferrer">Open page</a>
              </div>
              <p className="small muted">The page shows the project, available configurations and an enquiry form. Enquiries arrive as leads tagged to this project.</p>
            </>
          ) : <p className="muted">The public page is turned off for this project. Edit the project to turn it on.</p>}
          {p.brochureUrl && <p className="small">Brochure: <a href={p.brochureUrl} target="_blank" rel="noreferrer">open</a></p>}
          {form && <p className="small">Enquiry form link: <button className="btn small ghost" onClick={() => copy(publicUrl(`/f/${form.token}`))}>Copy form link</button> <span className="muted">{form.submissions} submission{form.submissions === 1 ? '' : 's'}</span></p>}
          {!form && can(P.INTEGRATIONS_MANAGE) && <button className="btn small" disabled={busy} onClick={() => run(() => api('/forms', { method: 'POST', body: { name: `${p.name} enquiry`, projectId: p.id } }).then(reload), 'Enquiry form created')}>Create an enquiry form</button>}
        </section>

        <section className="section">
          <div className="section-head"><h2>Leads by stage</h2><Link className="small" to={`/leads?projectId=${p.id}`}>Open leads</Link></div>
          <div className="chips">
            {STAGES.map((s) => <Link key={s} className="chip" to={`/leads?projectId=${p.id}&stage=${s}`}>{STAGE_LABELS[s]} {p.leadsByStage[s] || 0}</Link>)}
          </div>
        </section>

        <section className="section">
          <div className="section-head"><h2>Units</h2>{manage && <button className="btn small" onClick={() => setSheet('units')}><Plus size={15} />Add units</button>}</div>
          {p.units.length > 0 && <p className="small muted">{counts.AVAILABLE} available · {counts.HOLD} on hold · {counts.BOOKED} booked · {counts.SOLD} sold</p>}
          {!p.units.length ? <p className="muted">No units yet. Add them to track what is available and share accurate configurations.</p> : (
            <div className="panel table-scroll">
              <table className="table">
                <thead><tr><th>Unit</th><th>Type</th><th>Area</th><th>Price</th><th>Status</th></tr></thead>
                <tbody>
                  {p.units.map((u) => (
                    <tr key={u.id}>
                      <td className="strong">{u.label}</td>
                      <td>{u.bhk ? `${u.bhk} BHK` : u.type.toLowerCase()}</td>
                      <td>{u.areaSqft ? `${u.areaSqft} sq ft` : '—'}</td>
                      <td>{inr(u.price) || '—'}</td>
                      <td>{manage ? (
                        <select value={u.status} style={{ minHeight: 34, padding: '4px 8px', width: 'auto' }} aria-label={`Status of ${u.label}`}
                          onChange={(e) => run(() => api(`/projects/${p.id}/units/${u.id}`, { method: 'PATCH', body: { status: e.target.value } }).then(reload), 'Unit updated')}>
                          {['AVAILABLE', 'HOLD', 'BOOKED', 'SOLD'].map((s) => <option key={s} value={s}>{s.charAt(0) + s.slice(1).toLowerCase()}</option>)}
                        </select>
                      ) : u.status.toLowerCase()}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        {manage && (
          <button className="btn small" disabled={busy} onClick={() => run(() => api(`/projects/${p.id}`, { method: 'PATCH', body: { status: p.status === 'ACTIVE' ? 'ARCHIVED' : 'ACTIVE' } }).then(() => nav('/projects')), p.status === 'ACTIVE' ? 'Project archived' : 'Project restored')}>
            {p.status === 'ACTIVE' ? 'Archive project' : 'Restore project'}
          </button>
        )}
      </div>
      {sheet === 'edit' && <ProjectSheet project={p} onClose={() => setSheet(null)} onSaved={() => { setSheet(null); reload(); }} />}
      {sheet === 'units' && <UnitsSheet projectId={p.id} onClose={() => setSheet(null)} onSaved={() => { setSheet(null); reload(); }} />}
    </Shell>
  );
}

function UnitsSheet({ projectId, onClose, onSaved }) {
  const api = useApi();
  const [run, busy] = useAction();
  const [f, setF] = useState({ labels: '', bhk: '2', areaSqft: '', price: '', type: 'APARTMENT' });
  const [err, setErr] = useState(null);
  const set = (k) => (e) => setF((x) => ({ ...x, [k]: e.target.value }));
  const submit = (e) => {
    e.preventDefault();
    const labels = f.labels.split(/[,\n]/).map((s) => s.trim()).filter(Boolean);
    const price = parseInr(f.price);
    if (!labels.length) return setErr('Enter at least one unit number.');
    if (Number.isNaN(price)) return setErr('Price should look like 65L or 1.2Cr.');
    const body = labels.map((label) => ({ label, type: f.type, bhk: f.bhk ? Number(f.bhk) : null, areaSqft: f.areaSqft ? Number(f.areaSqft) : null, price }));
    run(() => api(`/projects/${projectId}/units`, { method: 'POST', body }).then(onSaved), `${labels.length} unit${labels.length === 1 ? '' : 's'} added`);
  };
  return (
    <Sheet title="Add units" onClose={onClose}>
      <form className="form" onSubmit={submit}>
        <Field label="Unit numbers" hint="Separate with commas, e.g. A-101, A-102, A-103"><textarea value={f.labels} onChange={set('labels')} rows={3} required /></Field>
        <div className="grid-2">
          <Field label="Type"><select value={f.type} onChange={set('type')}>{['APARTMENT', 'VILLA', 'PLOT', 'COMMERCIAL'].map((t) => <option key={t} value={t}>{t.charAt(0) + t.slice(1).toLowerCase()}</option>)}</select></Field>
          <Field label="BHK"><input inputMode="numeric" value={f.bhk} onChange={set('bhk')} /></Field>
          <Field label="Area (sq ft)"><input inputMode="numeric" value={f.areaSqft} onChange={set('areaSqft')} /></Field>
          <Field label="Price"><input value={f.price} onChange={set('price')} placeholder="72L" /></Field>
        </div>
        {err && <div className="error-note">{err}</div>}
        <button className="btn primary block" disabled={busy}>Add units</button>
      </form>
    </Sheet>
  );
}
