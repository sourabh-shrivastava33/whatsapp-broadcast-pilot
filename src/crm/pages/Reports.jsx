import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import { Shell } from '../Shell';
import { useApi, useLoad, Spinner, LoadError, STAGE_LABELS, SOURCE_LABELS } from '../lib';
import { Assistant } from './Assistant';

const RANGES = [['7', 'Last 7 days'], ['30', 'Last 30 days'], ['90', 'Last 90 days']];
const toQs = (filter) => new URLSearchParams(Object.fromEntries(Object.entries(filter || {}).filter(([, v]) => v != null))).toString();

/** Every number links to the lead list it was counted from. */
export default function Reports() {
  const api = useApi();
  const [days, setDays] = useState('30');
  const from = new Date(Date.now() - (Number(days) - 1) * 86400000).toISOString().slice(0, 10);
  const { data, error, loading, reload } = useLoad(() => api(`/dashboard?from=${from}`), [api, from]);
  const m = data?.metrics;
  const max = (arr) => Math.max(1, ...arr.map((x) => x.count));
  const Kpi = ({ k, label }) => {
    const metric = m[k];
    const inner = <><span className="n">{metric.value}</span><span className="l">{label}</span></>;
    return metric.filter ? <Link className="kpi" to={`/leads?${toQs(metric.filter)}`}>{inner}</Link> : <div className="kpi">{inner}</div>;
  };
  return (
    <Shell title="Reports">
      <div className="crm-page">
        <div className="row between wrap">
          <div className="chips">{RANGES.map(([k, l]) => <button key={k} className={`chip ${days === k ? 'on' : ''}`} onClick={() => setDays(k)}>{l}</button>)}</div>
          {data && <span className="small muted">{data.scope === 'mine' ? 'Showing your leads' : 'Showing the whole workspace'}</span>}
        </div>
        <LoadError error={error} onRetry={reload} />
        {loading && !data && <Spinner />}
        {data && (
          <>
            <h2>Right now</h2>
            <div className="kpis">
              <Kpi k="newToday" label="New leads today" />
              <Kpi k="activeLeads" label="Open leads" />
              <Kpi k="followUpDue" label="Follow-ups due" />
              <Kpi k="unassigned" label="Unassigned open leads" />
            </div>
            <h2>In this period</h2>
            <div className="kpis">
              <Kpi k="newInRange" label="New leads" />
              <Kpi k="contactedInRange" label="Leads contacted" />
              <Kpi k="bookedInRange" label="Moved to Booked" />
              <Kpi k="lostInRange" label="Moved to Lost" />
            </div>
            <div className="grid-2">
              <section className="panel panel-pad stack">
                <h2>Pipeline</h2>
                {data.pipeline.map((r) => (
                  <Link key={r.stage} to={`/leads?${toQs(r.filter)}`} className="stack" style={{ gap: 4, textDecoration: 'none' }}>
                    <div className="row between small"><span>{STAGE_LABELS[r.stage]}</span><strong>{r.count}</strong></div>
                    <div className="bar"><i style={{ width: `${(r.count / max(data.pipeline)) * 100}%` }} /></div>
                  </Link>
                ))}
              </section>
              <section className="panel panel-pad stack">
                <h2>Where leads came from</h2>
                {!data.sources.length && <p className="muted small">No new leads in this period.</p>}
                {data.sources.map((r) => (
                  <Link key={r.source} to={`/leads?${toQs(r.filter)}`} className="stack" style={{ gap: 4, textDecoration: 'none' }}>
                    <div className="row between small"><span>{SOURCE_LABELS[r.source] || r.source}</span><strong>{r.count}</strong></div>
                    <div className="bar"><i style={{ width: `${(r.count / max(data.sources)) * 100}%` }} /></div>
                  </Link>
                ))}
              </section>
              <section className="panel panel-pad stack">
                <h2>Enquiries by project</h2>
                {!data.projects.length && <p className="muted small">No new leads in this period.</p>}
                {data.projects.map((r) => (
                  <Link key={r.projectId || 'none'} to={`/leads?${toQs(r.filter)}`} className="row between small" style={{ textDecoration: 'none' }}><span>{r.name}</span><strong>{r.count}</strong></Link>
                ))}
              </section>
            </div>
            {data.salespeople && (
              <section className="panel">
                <div className="panel-head"><h2>Team activity</h2></div>
                <div className="table-scroll">
                  <table className="table">
                    <thead><tr><th>Person</th><th>Open leads</th><th>Calls</th><th>Notes</th><th>Stage moves</th><th>Follow-ups done</th><th>Overdue</th></tr></thead>
                    <tbody>{data.salespeople.map((s) => (
                      <tr key={s.userId}><td className="strong">{s.name}</td><td><Link to={`/leads?assignedTo=${s.userId}&open=true`}>{s.openLeads}</Link></td><td>{s.calls}</td><td>{s.notes}</td><td>{s.stageChanges}</td><td>{s.followUpsDone}</td><td style={s.overdueTasks ? { color: 'var(--marigold)', fontWeight: 700 } : undefined}>{s.overdueTasks}</td></tr>
                    ))}</tbody>
                  </table>
                </div>
              </section>
            )}
            <Assistant />
          </>
        )}
      </div>
    </Shell>
  );
}
