import React, { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { ArrowLeft, Search, Send, StickyNote, FileText, Phone } from 'lucide-react';
import { Shell } from '../Shell';
import { socket } from '../../lib/socket';
import { useApi, useLoad, useAction, useCan, Spinner, LoadError, Empty, Sheet, Field, StagePill, phoneDisplay, telHref, when, initials } from '../lib';
import { PERMISSIONS as P } from '../../constants/permissions';

const FILTERS = [['', 'All'], ['unread', 'Unread'], ['mine', 'Mine'], ['unassigned', 'Unassigned']];

function ConversationList({ activeId }) {
  const api = useApi();
  const [params, setParams] = useSearchParams();
  const filter = params.get('filter') || '';
  const [q, setQ] = useState('');
  const [debounced, setDebounced] = useState('');
  useEffect(() => { const t = setTimeout(() => setDebounced(q), 300); return () => clearTimeout(t); }, [q]);
  const { data, error, loading, reload } = useLoad(() => api(`/inbox?limit=50${filter ? `&filter=${filter}` : ''}${debounced ? `&q=${encodeURIComponent(debounced)}` : ''}`), [api, filter, debounced]);
  useEffect(() => { socket.on('new_message', reload); return () => socket.off('new_message', reload); }, [reload]);

  return (
    <div className="stack" style={{ padding: 12, gap: 10 }}>
      <div style={{ position: 'relative' }}>
        <Search size={18} style={{ position: 'absolute', left: 12, top: 13, color: 'var(--ink-soft)' }} />
        <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search chats" style={{ paddingLeft: 38 }} aria-label="Search chats" />
      </div>
      <div className="chips">{FILTERS.map(([k, l]) => <button key={k} className={`chip ${filter === k ? 'on' : ''}`} onClick={() => setParams(k ? { filter: k } : {})}>{l}</button>)}</div>
      <LoadError error={error} onRetry={reload} />
      {loading && !data && <Spinner />}
      {data && !data.items.length && (
        <Empty title={filter || debounced ? 'No chats match' : 'No WhatsApp chats yet'} action={!filter && !debounced && <Link className="btn" to="/integrations">Connect WhatsApp</Link>}>
          {!filter && !debounced && 'When customers message your WhatsApp Business number, their chats appear here with the lead attached.'}
        </Empty>
      )}
      {data?.items.length > 0 && (
        <div className="list">
          {data.items.map((c) => (
            <Link key={c.id} to={`/chats/${c.id}`} className="list-row" aria-current={c.id === activeId ? 'page' : undefined} style={c.id === activeId ? { background: '#EEF0EA' } : undefined}>
              <span className="avatar">{initials(c.name, c.phone)}</span>
              <div className="grow">
                <div className="row between"><span className="title">{c.name || phoneDisplay(c.phone)}</span><span className="tiny muted">{when(c.lastMessageAt)}</span></div>
                <div className="row between">
                  <span className="sub">{c.lastMessage ? `${c.lastMessage.fromMe ? 'You: ' : ''}${c.lastMessage.body || `[${c.lastMessage.type}]`}` : ''}</span>
                  {c.unreadCount > 0 && <span className="unread">{c.unreadCount}</span>}
                </div>
              </div>
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}

export default function Chats() {
  const { id } = useParams();
  return (
    <Shell title="Chats">
      <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', maxWidth: 1200, margin: '0 auto', width: '100%' }} className="chat-grid">
        <style>{'@media (min-width: 900px) { .chat-grid { grid-template-columns: 360px minmax(0,1fr) !important; } .chat-grid > .chat-list { border-right: 1px solid var(--line); height: calc(100vh - 64px); overflow-y: auto; } }'}</style>
        <div className={`chat-list ${id ? 'hide-mobile' : ''}`}><ConversationList activeId={id} /></div>
        {id ? <Thread key={id} id={id} /> : <div className="hide-mobile center muted">Choose a chat</div>}
      </div>
    </Shell>
  );
}

function Thread({ id }) {
  const api = useApi();
  const can = useCan();
  const nav = useNavigate();
  const lead = useLoad(() => api(`/leads/${id}`), [api, id]);
  const { data, error, loading, reload } = useLoad(() => api(`/inbox/${id}`), [api, id]);
  const [text, setText] = useState('');
  const [mode, setMode] = useState('reply');
  const [picker, setPicker] = useState(false);
  const [run, busy] = useAction();
  const end = useRef(null);

  useEffect(() => {
    const on = (m) => { if (m?.contactId === id) reload(); };
    socket.on('new_message', on);
    socket.on('message_status', on);
    return () => { socket.off('new_message', on); socket.off('message_status', on); };
  }, [id, reload]);
  useEffect(() => { end.current?.scrollIntoView({ block: 'end' }); }, [data?.messages?.length]);

  const el = data?.eligibility;
  const canSend = can(P.INBOX_SEND);
  const send = (e) => {
    e.preventDefault();
    if (!text.trim()) return;
    if (mode === 'note') return run(() => api(`/inbox/${id}/notes`, { method: 'POST', body: { text } }).then(() => { setText(''); reload(); }), 'Note added');
    return run(async () => {
      try { await api(`/inbox/${id}/send`, { method: 'POST', body: { text } }); setText(''); }
      finally { reload(); }
    });
  };
  const retry = (mid) => run(async () => { try { await api(`/inbox/messages/${mid}/retry`, { method: 'POST' }); } finally { reload(); } }, 'Sent');

  let lastDay = '';
  return (
    <div className="chat-wrap">
      <div className="row" style={{ padding: '8px 10px', borderBottom: '1px solid var(--line)', background: 'var(--surface)' }}>
        <button className="icon-btn hide-desktop" onClick={() => nav('/chats')} aria-label="Back to chats"><ArrowLeft size={20} /></button>
        <Link to={`/leads/${id}`} className="grow" style={{ textDecoration: 'none', minWidth: 0 }}>
          <div className="strong" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{lead.data?.name || phoneDisplay(lead.data?.phone) || '…'}</div>
          <div className="tiny muted">{lead.data && <>{phoneDisplay(lead.data.phone)} · open lead</>}</div>
        </Link>
        {lead.data && <StagePill stage={lead.data.leadStage} />}
        {lead.data && <a className="icon-btn" href={telHref(lead.data.phone)} aria-label="Call"><Phone size={19} /></a>}
      </div>
      <div className="chat-msgs" aria-live="polite">
        <LoadError error={error} onRetry={reload} />
        {loading && !data && <Spinner />}
        {data?.messages.map((m) => {
          const day = new Date(m.timestamp).toDateString();
          const sep = day !== lastDay; lastDay = day;
          return (
            <React.Fragment key={m.id}>
              {sep && <span className="day-sep">{new Date(m.timestamp).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}</span>}
              <div className={`bubble ${m.isInternalNote ? 'note' : m.fromMe ? 'me' : ''} ${m.status === 'failed' ? 'failed' : ''}`}>
                {m.isInternalNote && <div className="tiny strong">Internal note (not sent)</div>}
                {m.type !== 'text' && m.type !== 'note' && m.type !== 'template' && <div className="tiny muted"><FileText size={12} /> {m.type}</div>}
                {m.body || (m.type !== 'text' ? '' : '')}
                <div className="meta">
                  {new Date(m.timestamp).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' })}
                  {m.fromMe && !m.isInternalNote && <> · {m.status === 'demo' ? 'demo, not sent' : m.status || 'sent'}</>}
                </div>
                {m.status === 'failed' && (
                  <div className="tiny" style={{ color: 'var(--danger)' }}>
                    Not delivered{m.error ? `: ${m.error}` : ''}. {m.type === 'text' && canSend && <button className="btn small" onClick={() => retry(m.id)} disabled={busy}>Retry</button>}
                  </div>
                )}
              </div>
            </React.Fragment>
          );
        })}
        <div ref={end} />
      </div>
      {canSend && (
        <form className="composer" onSubmit={send}>
          {el && !el.canSendText && mode === 'reply' && (
            <div className="warn-note small">
              {el.reason}{' '}
              {el.canSendTemplate && <button type="button" className="btn small" onClick={() => setPicker(true)}>Send a template</button>}
            </div>
          )}
          {el?.windowOpen && el.windowClosesAt && mode === 'reply' && <span className="tiny muted">You can reply freely until {when(el.windowClosesAt)}.</span>}
          <div className="row">
            <div className="seg">
              <button type="button" className={mode === 'reply' ? 'on' : ''} onClick={() => setMode('reply')}>Reply</button>
              <button type="button" className={mode === 'note' ? 'on' : ''} onClick={() => setMode('note')}><StickyNote size={14} /> Note</button>
            </div>
            {el?.canSendTemplate && mode === 'reply' && <button type="button" className="btn small ghost" onClick={() => setPicker(true)}>Templates</button>}
          </div>
          <div className="row" style={{ alignItems: 'flex-end' }}>
            <textarea className="grow" rows={1} value={text} onChange={(e) => setText(e.target.value)}
              placeholder={mode === 'note' ? 'Note for your team (customer will not see it)' : el?.canSendText ? 'Type a message' : 'Reply window closed'}
              disabled={mode === 'reply' && el && !el.canSendText} aria-label="Message" />
            <button className="btn primary" disabled={busy || !text.trim() || (mode === 'reply' && el && !el.canSendText)} aria-label="Send"><Send size={18} /></button>
          </div>
        </form>
      )}
      {picker && <TemplatePicker id={id} lead={lead.data} onClose={() => setPicker(false)} onSent={() => { setPicker(false); reload(); }} />}
    </div>
  );
}

function TemplatePicker({ id, lead, onClose, onSent }) {
  const api = useApi();
  const { data, error, loading } = useLoad(() => api(`/inbox/${id}/templates`), [api, id]);
  const [sel, setSel] = useState(null);
  const [vars, setVars] = useState([]);
  const [run, busy] = useAction();
  const count = sel ? (sel.body.match(/\{\{\d+\}\}/g) || []).length : 0;
  const preview = sel ? sel.body.replace(/\{\{(\d+)\}\}/g, (_, n) => vars[n - 1] || `{{${n}}}`) : '';
  const pick = (t) => { setSel(t); const n = (t.body.match(/\{\{\d+\}\}/g) || []).length; setVars(Array.from({ length: n }, (_, i) => (i === 0 && lead?.name ? lead.name.split(' ')[0] : ''))); };
  return (
    <Sheet title="Send an approved template" onClose={onClose}>
      {loading && <Spinner />}
      <LoadError error={error} />
      {data && !data.length && <p className="muted">No approved templates yet. Create one under WhatsApp tools and wait for Meta to approve it.</p>}
      {!sel && data?.map((t) => (
        <button key={t.id} className="panel panel-pad" style={{ textAlign: 'left', font: 'inherit', cursor: 'pointer' }} onClick={() => pick(t)}>
          <div className="strong">{t.name}</div><div className="small muted">{t.body.slice(0, 120)}</div>
        </button>
      ))}
      {sel && (
        <form className="form" onSubmit={(e) => { e.preventDefault(); run(async () => { try { await api(`/inbox/${id}/template`, { method: 'POST', body: { templateId: sel.id, variables: vars } }); onSent(); } catch (err) { onSent(); throw err; } }, 'Template sent'); }}>
          {vars.map((v, i) => <Field key={i} label={`Value for {{${i + 1}}}`}><input required value={v} onChange={(e) => setVars((x) => x.map((y, j) => (j === i ? e.target.value : y)))} /></Field>)}
          <div className="bubble me" style={{ maxWidth: '100%' }}>{preview}</div>
          <div className="row"><button type="button" className="btn" onClick={() => setSel(null)}>Back</button><button className="btn primary grow" disabled={busy || vars.length !== count}>Send</button></div>
        </form>
      )}
    </Sheet>
  );
}
