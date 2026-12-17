import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import Papa from 'papaparse';
import { Shell } from '../Shell';
import { useApi, useLoad, useAction, Field } from '../lib';

const SAMPLE = 'Name,Mobile,Email,Budget,Location,Property type,Notes\nRahul Sharma,9876543210,rahul@example.com,65L,Wakad,2BHK,Wants east facing\n';

/** CSV / Excel-exported-CSV import with a preview and a per-row report. */
export default function Import() {
  const api = useApi();
  const projects = useLoad(() => api('/projects'), [api]);
  const [file, setFile] = useState(null);
  const [rows, setRows] = useState([]);
  const [headers, setHeaders] = useState([]);
  const [parseErr, setParseErr] = useState(null);
  const [opts, setOpts] = useState({ onDuplicate: 'skip', projectId: '', consentAttested: false });
  const [report, setReport] = useState(null);
  const [run, busy] = useAction();

  const onFile = (f) => {
    setReport(null); setParseErr(null); setFile(f);
    if (!f) return;
    if (/\.xlsx?$/i.test(f.name)) { setParseErr('Excel files need to be saved as CSV first: in Excel choose File, Save As, CSV.'); return; }
    Papa.parse(f, {
      header: true, skipEmptyLines: true,
      complete: (r) => {
        if (!r.data.length) return setParseErr('The file has no rows.');
        if (r.data.length > 5000) return setParseErr('Import up to 5,000 rows at a time. Split the file and try again.');
        setRows(r.data); setHeaders(r.meta.fields || []);
      },
      error: () => setParseErr('Could not read this file. Make sure it is a CSV.'),
    });
  };
  const hasPhone = headers.some((h) => /phone|mobile|contact|whatsapp/i.test(h));
  const submit = () => run(async () => {
    const r = await api('/leads/import', { method: 'POST', body: { rows, onDuplicate: opts.onDuplicate, projectId: opts.projectId || null, consentAttested: opts.consentAttested } });
    setReport(r);
  });
  const sampleHref = `data:text/csv;charset=utf-8,${encodeURIComponent(SAMPLE)}`;

  return (
    <Shell title="Import leads">
      <div className="crm-page narrow">
        <h1>Import leads</h1>
        <p className="muted">Upload a CSV with at least a phone number column. Columns named Name, Mobile, Email, Budget, Location, Property type and Notes are recognised. <a href={sampleHref} download="sample-leads.csv">Download a sample file</a>.</p>
        <Field label="CSV file"><input type="file" accept=".csv,text/csv,.xlsx,.xls" onChange={(e) => onFile(e.target.files?.[0] || null)} /></Field>
        {parseErr && <div className="error-note">{parseErr}</div>}
        {rows.length > 0 && !report && (
          <section className="panel panel-pad stack">
            <h2>{rows.length} row{rows.length === 1 ? '' : 's'} in {file?.name}</h2>
            {!hasPhone && <div className="error-note">No phone column found. Rename the column with mobile numbers to "Mobile".</div>}
            <div className="table-scroll">
              <table className="table"><thead><tr>{headers.slice(0, 6).map((h) => <th key={h}>{h}</th>)}</tr></thead>
                <tbody>{rows.slice(0, 5).map((r, i) => <tr key={i}>{headers.slice(0, 6).map((h) => <td key={h}>{String(r[h] ?? '')}</td>)}</tr>)}</tbody></table>
            </div>
            <Field label="Tag all to a project (optional)">
              <select value={opts.projectId} onChange={(e) => setOpts((o) => ({ ...o, projectId: e.target.value }))}><option value="">No project</option>{(projects.data || []).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>
            </Field>
            <Field label="If a phone number already exists">
              <div className="seg"><button type="button" className={opts.onDuplicate === 'skip' ? 'on' : ''} onClick={() => setOpts((o) => ({ ...o, onDuplicate: 'skip' }))}>Skip it</button><button type="button" className={opts.onDuplicate === 'update' ? 'on' : ''} onClick={() => setOpts((o) => ({ ...o, onDuplicate: 'update' }))}>Fill in missing details</button></div>
            </Field>
            <label className="check"><input type="checkbox" checked={opts.consentAttested} onChange={(e) => setOpts((o) => ({ ...o, consentAttested: e.target.checked }))} /><span>These people agreed to receive WhatsApp messages from my business. Leave unticked if you are not sure; you can still call them.</span></label>
            <button className="btn primary" disabled={busy || !hasPhone} onClick={submit}>{busy ? 'Importing…' : `Import ${rows.length} leads`}</button>
          </section>
        )}
        {report && (
          <section className="panel panel-pad stack">
            <h2>Import finished</h2>
            <p>{report.created} added, {report.updated} updated, {report.skipped} skipped, {report.errors.length} with problems.</p>
            {report.errors.length > 0 && (
              <div className="table-scroll"><table className="table"><thead><tr><th>Row</th><th>Problem</th></tr></thead>
                <tbody>{report.errors.slice(0, 200).map((e, i) => <tr key={i}><td>{e.row}</td><td>{e.reason}</td></tr>)}</tbody></table></div>
            )}
            <div className="row"><Link className="btn primary" to="/leads">See leads</Link><button className="btn" onClick={() => { setRows([]); setReport(null); setFile(null); }}>Import another file</button></div>
          </section>
        )}
      </div>
    </Shell>
  );
}
