import React, { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { Phone, MessageCircle } from 'lucide-react';
import { APP_NAME, publicApi, inr, phoneDisplay, telHref, waHref, Field } from '../lib';
import { useAuth } from '../../contexts/AuthContext';
import config from '../../config';
import '../crm.css';
import './public.css';

function usePublic(path) {
  const [s, setS] = useState({ data: null, error: null, loading: true });
  useEffect(() => {
    let alive = true;
    publicApi(path).then((data) => alive && setS({ data, error: null, loading: false }), (error) => alive && setS({ data: null, error, loading: false }));
    return () => { alive = false; };
  }, [path]);
  return s;
}

function PublicNav() {
  const { user } = useAuth();
  return (
    <header className="pub-nav">
      <Link to="/" className="pub-brand">{APP_NAME}</Link>
      <nav className="row">
        <Link to="/pricing">Pricing</Link>
        {user ? <Link className="btn small primary" to="/today">Open app</Link> : <><Link to="/login">Sign in</Link><Link className="btn small primary" to="/register">Start free</Link></>}
      </nav>
    </header>
  );
}

export function Landing() {
  useEffect(() => { document.title = `${APP_NAME} · WhatsApp-first CRM for real estate brokers`; }, []);
  return (
    <div className="crm-public">
      <PublicNav />
      <main>
        <section className="pub-hero">
          <div className="pub-hero-copy">
            <h1>Call back every enquiry. Follow up every site visit.</h1>
            <p className="lead">A CRM for brokers and channel partners in India that works from your phone. Enquiries from WhatsApp, portals, ads and your project pages land in one list, and each morning it tells you who to call next.</p>
            <div className="row wrap">
              <Link className="btn primary" to="/register">Start free, no card needed</Link>
              <Link className="btn" to="/pricing">See pricing</Link>
            </div>
            <p className="small muted">Free for one user and up to 100 open leads. Paid plans start at ₹499 a month.</p>
          </div>
          <figure className="pub-phone" aria-label="Example of the Today screen with sample data">
            <div className="callcard">
              <div className="why">Next up, 1 of 6 · Site visit follow-up</div>
              <div className="who">Priya Nair</div>
              <div className="meta"><span className="pill">Site visit</span><span className="pill">Green Meadows</span><span className="pill due">Overdue since yesterday</span></div>
              <div className="actions"><span className="btn call"><Phone size={18} />Call</span><span className="btn wa"><MessageCircle size={18} />WhatsApp</span></div>
            </div>
            <figcaption className="tiny muted">Sample data</figcaption>
          </figure>
        </section>

        <section className="pub-section">
          <h2>What a working day looks like</h2>
          <ol className="pub-flow">
            <li><strong>A buyer messages your WhatsApp number</strong> or fills your project page. They become a lead with the project tagged, and repeat enquiries join the existing lead instead of making duplicates.</li>
            <li><strong>Today shows who to call next</strong>, with overdue follow-ups first. Tap Call, then log how it went in two taps and pick the next follow-up.</li>
            <li><strong>Reply on WhatsApp from the CRM</strong> using the official WhatsApp Business API. The 24-hour reply window and customer opt-outs are handled for you.</li>
            <li><strong>Move leads from site visit to booking</strong> on the pipeline. Owners see every salesperson's follow-ups; salespeople see only their own leads.</li>
          </ol>
        </section>

        <section className="pub-section pub-grid">
          <div><h3>Built for the phone</h3><p>Every screen works on a 360-pixel phone. Notes typed at the site are kept on the phone until they save.</p></div>
          <div><h3>Self-serve</h3><p>Sign up, add a project and import your Excel sheet in about ten minutes. No demo call, no five-seat minimum.</p></div>
          <div><h3>Official WhatsApp only</h3><p>Uses Meta's WhatsApp Cloud API. No WhatsApp Web hacks that get numbers banned.</p></div>
          <div><h3>Consent on record</h3><p>Opt-ins from forms and imports are stored with their source, and a STOP reply opts the customer out.</p></div>
          <div><h3>AI where it helps</h3><p>Optional chat summaries and next-step suggestions that explain why. The CRM works fully without AI.</p></div>
          <div><h3>Your data stays yours</h3><p>Export leads to CSV any time. Owners can delete the workspace and its data.</p></div>
        </section>

        <section className="pub-section pub-cta">
          <h2>Try it with sample data first</h2>
          <p>Every new account can open a labelled demo workspace with sample leads, chats and projects.</p>
          <Link className="btn primary" to="/register">Create your free account</Link>
        </section>
      </main>
      <footer className="pub-foot small muted">© {new Date().getFullYear()} {APP_NAME}. Prices exclude GST.</footer>
    </div>
  );
}

export function Pricing() {
  const { data, error } = usePublic('/plans');
  useEffect(() => { document.title = `Pricing · ${APP_NAME}`; }, []);
  return (
    <div className="crm-public">
      <PublicNav />
      <main className="pub-section">
        <h1>Simple monthly pricing</h1>
        <p className="lead">Start free. Upgrade when you need more leads or a team. No setup fee and no five-seat minimum.</p>
        {error && <div className="error-note">{error.message}</div>}
        <div className="pub-plans">
          {data?.plans.map((p) => (
            <div key={p.id} className="panel panel-pad stack">
              <h2>{p.name}</h2>
              <div className="pub-price">{p.priceInr === 0 ? 'Free' : <>{inr(p.priceInr)}<span className="small muted">{p.perSeat ? ' per user' : ''} / month</span></>}</div>
              <p className="small muted">{p.tagline}</p>
              <ul className="signal-list small">{p.features.map((f) => <li key={f}>{f}</li>)}</ul>
              <Link className={`btn ${p.id === 'free' ? '' : 'primary'}`} to="/register">{p.id === 'free' ? 'Start free' : `Start with ${p.name}`}</Link>
            </div>
          ))}
        </div>
        {data && (
          <div className="stack small muted" style={{ marginTop: 16 }}>
            <p>{data.gst}. {data.note}</p>
            {data.addOns.map((a) => <p key={a.id}>{a.name}: {a.note}.</p>)}
          </div>
        )}
      </main>
    </div>
  );
}

export function PublicProject() {
  const { slug } = useParams();
  const { data: p, error, loading } = usePublic(`/public/projects/${encodeURIComponent(slug)}`);
  useEffect(() => { if (p) document.title = `${p.name}${p.location ? `, ${p.location}` : ''}`; }, [p]);
  if (loading) return <div className="crm-public center"><div className="spinner" /></div>;
  if (error) return <div className="crm-public pub-section"><h1>Project not found</h1><p className="muted">This link may have been turned off by the broker.</p></div>;
  return (
    <div className="crm-public">
      <main className="pub-section narrow stack" style={{ gap: 18 }}>
        <div>
          <p className="small muted">Shared by {p.broker.name}</p>
          <h1>{p.name}</h1>
          <p className="lead">{[p.location, p.city && !(p.location || '').includes(p.city) ? p.city : null].filter(Boolean).join(', ')}{p.priceMin ? ` · from ${inr(p.priceMin)}` : ''}{p.priceMax ? ` to ${inr(p.priceMax)}` : ''}</p>
          {p.developerName && <p className="small muted">By {p.developerName}{p.reraId ? ` · RERA ${p.reraId}` : ''}</p>}
        </div>
        {p.images?.[0] && <img src={p.images[0]} alt={p.name} style={{ width: '100%', borderRadius: 12, objectFit: 'cover', maxHeight: 320 }} />}
        {p.broker.phone && (
          <div className="row wrap">
            <a className="btn primary" href={telHref(p.broker.phone)}><Phone size={17} />Call {phoneDisplay(p.broker.phone)}</a>
            <a className="btn wa" href={waHref(p.broker.phone, `Hi, I am interested in ${p.name}`)}><MessageCircle size={17} />WhatsApp</a>
          </div>
        )}
        {p.configurations.length > 0 && (
          <section className="panel">
            <div className="panel-head"><h2>Available now</h2></div>
            <div className="table-scroll"><table className="table pub-table"><tbody>
              {p.configurations.map((c) => (
                <tr key={c.label}><td className="strong">{c.label}</td><td>{c.minArea ? `${c.minArea}${c.maxArea && c.maxArea !== c.minArea ? `–${c.maxArea}` : ''} sq ft` : ''}</td><td>{c.minPrice ? `from ${inr(c.minPrice)}` : 'Price on request'}</td><td className="muted">{c.available} available</td></tr>
              ))}
            </tbody></table></div>
          </section>
        )}
        {p.description && <p style={{ whiteSpace: 'pre-wrap' }}>{p.description}</p>}
        {p.amenities.length > 0 && <p><strong>Amenities:</strong> {p.amenities.join(', ')}</p>}
        {p.brochureUrl && <a className="btn" href={p.brochureUrl} target="_blank" rel="noreferrer">Download brochure</a>}
        {p.formToken && <EnquiryForm token={p.formToken} />}
        <p className="tiny muted">Prices and availability are shared by the broker and may change. Confirm before booking.</p>
      </main>
    </div>
  );
}

export function PublicFormPage() {
  const { token } = useParams();
  const { data, error, loading } = usePublic(`/public/forms/${encodeURIComponent(token)}`);
  if (loading) return <div className="crm-public center"><div className="spinner" /></div>;
  if (error) return <div className="crm-public pub-section"><h1>Form not available</h1><p className="muted">This enquiry form is closed.</p></div>;
  return (
    <div className="crm-public">
      <main className="pub-section narrow stack">
        <p className="small muted">{data.business}</p>
        <h1>{data.project ? `Enquire about ${data.project.name}` : data.name}</h1>
        {data.project?.slug && <Link to={`/p/${data.project.slug}`}>See project details</Link>}
        <EnquiryForm token={token} consentText={data.consentText} />
      </main>
    </div>
  );
}

function EnquiryForm({ token, consentText }) {
  const [form, setForm] = useState(null);
  const [f, setF] = useState({ name: '', phone: '', email: '', budget: '', message: '', consent: false, website: '' });
  const [state, setState] = useState({ busy: false, error: null, done: null });
  useEffect(() => { if (!consentText) publicApi(`/public/forms/${encodeURIComponent(token)}`).then(setForm).catch(() => {}); }, [token, consentText]);
  const text = consentText || form?.consentText;
  const set = (k) => (e) => setF((x) => ({ ...x, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value }));
  const submit = async (e) => {
    e.preventDefault();
    setState({ busy: true, error: null, done: null });
    try { const r = await publicApi(`/public/forms/${encodeURIComponent(token)}`, { method: 'POST', body: { ...f, email: f.email || undefined, budget: f.budget || undefined, message: f.message || undefined } }); setState({ busy: false, error: null, done: r.message }); }
    catch (err) { setState({ busy: false, error: err.message, done: null }); }
  };
  if (state.done) return <div className="info-note">{state.done}</div>;
  return (
    <form className="panel panel-pad form" onSubmit={submit}>
      <h2>Get a call back</h2>
      <Field label="Your name"><input required value={f.name} onChange={set('name')} autoComplete="name" /></Field>
      <Field label="Mobile number"><input required type="tel" inputMode="tel" value={f.phone} onChange={set('phone')} autoComplete="tel" /></Field>
      <Field label="Email (optional)"><input type="email" value={f.email} onChange={set('email')} autoComplete="email" /></Field>
      <Field label="Budget (optional)"><input value={f.budget} onChange={set('budget')} placeholder="e.g. 75L" /></Field>
      <Field label="Anything else? (optional)"><textarea value={f.message} onChange={set('message')} /></Field>
      <input type="text" name="website" value={f.website} onChange={set('website')} tabIndex={-1} autoComplete="off" aria-hidden="true" style={{ position: 'absolute', left: -9999, height: 0, width: 0, opacity: 0 }} />
      {text && <label className="check"><input type="checkbox" required checked={f.consent} onChange={set('consent')} /><span className="small">{text}</span></label>}
      {state.error && <div className="error-note">{state.error}</div>}
      <button className="btn primary block" disabled={state.busy}>{state.busy ? 'Sending…' : 'Request a call back'}</button>
    </form>
  );
}

export function Join() {
  const { token } = useParams();
  const { user, authFetch, refreshWorkspaces } = useAuth();
  const nav = useNavigate();
  const { data, error, loading } = usePublic(`/invitations/${encodeURIComponent(token)}`);
  const [state, setState] = useState({ busy: false, error: null });
  const accept = async () => {
    setState({ busy: true, error: null });
    const res = await authFetch(`${config.API_URL}/invitations/${encodeURIComponent(token)}/accept`, { method: 'POST', headers: { 'X-Requested-With': 'fetch' } });
    const d = await res.json().catch(() => ({}));
    if (!res.ok) return setState({ busy: false, error: d.error || 'Could not accept the invitation' });
    await refreshWorkspaces(d.workspaceId);
    nav('/today');
  };
  if (loading) return <div className="crm-public center"><div className="spinner" /></div>;
  return (
    <div className="crm-public">
      <main className="pub-section narrow stack">
        {error ? <><h1>Invitation not valid</h1><p className="muted">{error.message}. Ask the person who invited you for a new link.</p></> : (
          <>
            <h1>Join {data.workspace}</h1>
            <p>You were invited as {data.role} using {data.email}.</p>
            {user ? (
              user.email.toLowerCase() === data.email.toLowerCase()
                ? <button className="btn primary" disabled={state.busy} onClick={accept}>Join {data.workspace}</button>
                : <div className="warn-note">You are signed in as {user.email}. Sign out and sign in or register with {data.email} to accept.</div>
            ) : (
              <div className="row wrap">
                <Link className="btn primary" to={`/register?email=${encodeURIComponent(data.email)}&next=${encodeURIComponent(`/join/${token}`)}`}>Create an account</Link>
                <Link className="btn" to={`/login?next=${encodeURIComponent(`/join/${token}`)}`}>I already have an account</Link>
              </div>
            )}
            {state.error && <div className="error-note">{state.error}</div>}
          </>
        )}
      </main>
    </div>
  );
}
