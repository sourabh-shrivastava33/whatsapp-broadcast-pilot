import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import { useApi, useLoad, phoneDisplay } from '../lib';

/** Answers fixed questions from CRM data. Every answer comes from a database query, not a language model. */
export function Assistant() {
  const api = useApi();
  const intents = useLoad(() => api('/ai/assistant/intents'), [api]);
  const [answer, setAnswer] = useState(null);
  const [busy, setBusy] = useState(null);

  const ask = async (id) => {
    setBusy(id);
    try { setAnswer(await api('/ai/assistant', { method: 'POST', body: { intent: id } })); }
    catch (e) { setAnswer({ text: e.message }); }
    finally { setBusy(null); }
  };

  if (!intents.data?.length) return null;
  return (
    <section className="section">
      <h2>Quick answers</h2>
      <div className="chips">
        {intents.data.map((i) => <button key={i.id} className="chip" disabled={busy === i.id} onClick={() => ask(i.id)}>{i.label}</button>)}
      </div>
      {answer && (
        <div className="panel panel-pad stack">
          <p>{answer.text}</p>
          {answer.leads?.length > 0 && (
            <div className="list">
              {answer.leads.slice(0, 8).map((l) => (
                <Link key={l.id} className="list-row" to={`/leads/${l.id}`}><span className="title grow">{l.name || phoneDisplay(l.phone) || 'Lead'}</span><span className="muted">›</span></Link>
              ))}
            </div>
          )}
          {answer.link && <Link className="small" to={answer.link}>Open the full list</Link>}
          {answer.source === 'database' && <p className="tiny muted">Counted from your CRM records just now.</p>}
        </div>
      )}
    </section>
  );
}
