import React, { useCallback, useEffect, useMemo, useRef, useState, useId } from 'react';
import { describeAudit } from '../../src/lib/auditDisplay';
import { dailyEmails, emailCounts, filterEmails } from '../../src/lib/emailView';

/* ------------------------------------------------------------------ */
/* tiny api helper                                                     */
/* ------------------------------------------------------------------ */
// Set by the app once, so any expired session anywhere sends us back to login.
let onSessionLost = null;
function setSessionLostHandler(fn) {
  onSessionLost = fn;
}

async function api(url, options = {}) {
  const res = await fetch(url, {
    headers: options.body instanceof FormData ? undefined : { 'Content-Type': 'application/json' },
    ...options,
    body: options.body instanceof FormData ? options.body : options.body ? JSON.stringify(options.body) : undefined,
  });
  let data = null;
  try {
    data = await res.json();
  } catch (_) {
    /* non-json response */
  }
  if (res.status === 401) {
    const err = new Error((data && data.error) || 'Please sign in again.');
    err.unauthorized = true;
    // Skip the login call itself — a wrong password is not an expired session.
    if (onSessionLost && !url.includes('/api/auth/login')) onSessionLost();
    throw err;
  }
  if (!res.ok) {
    const err = new Error((data && data.error) || (res.status === 413 ? 'File exceeds the 4 MiB upload limit. Split the report by date.' : `Request failed (${res.status})`));
    err.status = res.status;
    throw err;
  }
  return data;
}

const fmtDate = (iso) => {
  if (!iso) return '';
  const d = new Date(`${iso}T00:00:00`);
  return Number.isNaN(d.getTime())
    ? iso
    : d.toLocaleDateString('en-GB', { weekday: 'short', day: '2-digit', month: 'short', year: 'numeric' });
};
const fmtWhen = (v) => (v ? new Date(v).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' }) : '');
const fmtTrackerWhen = v => v ? new Date(v).toLocaleString('en-GB', {dateStyle:'medium',timeStyle:'short',timeZone:'Asia/Kolkata'})+' IST' : '';
const firstName = (n) => String(n || '').trim().split(/\s+/)[0];

function LoginScreen({ expired, onSignedIn }) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState('');
  const submitting = useRef(false);

  async function submit(event) {
    event.preventDefault();
    if (submitting.current || !username.trim() || !password) return;
    submitting.current = true;
    setBusy(true);
    setFeedback('');
    try {
      await api('/api/auth/login', { method: 'POST', body: { username, password } });
      await onSignedIn();
    } catch (err) {
      // Never display database details, environment variables or server errors on sign-in.
      if (err.unauthorized) {
        setFeedback('Incorrect username or password. Please try again.');
        setPassword('');
      } else if (err.status === 429) {
        setFeedback('Too many attempts. Please try again in a few minutes.');
      } else {
        setFeedback('Unable to sign in right now. Please try again shortly.');
      }
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  return (
    <main className="login-wrap">
      <div className="login-layout">
        <section className="login-brand" aria-labelledby="brand-title">
          <div className="login-brand-name"><span className="login-mark" aria-hidden="true">A</span><span>Aetius <span className="login-brand-divider">/</span> HR</span></div>
          <div className="login-brand-content">
            <h1 id="brand-title">Daily efficiency<br className="login-desktop-break" /> review</h1>
            <p>Review Hubstaff activity, working hours and employee follow-ups in one place.</p>
          </div>
        </section>

        <section className="login-card" aria-labelledby="login-title">
          <div className="login-heading">
            <h2 id="login-title">Welcome back</h2>
            <p>{expired ? 'Sign in again to continue.' : 'Sign in to your HR dashboard.'}</p>
          </div>
          <form className="login-form" onSubmit={submit}>
            <div className="login-field">
              <label htmlFor="u">Username</label>
              <div className="login-input-wrap">
                <input id="u" name="username" type="text" autoComplete="username" autoCapitalize="none" spellCheck={false} required
                  autoFocus placeholder="Enter username" value={username}
                  onChange={(e) => { setUsername(e.target.value); setFeedback(''); }} />
              </div>
            </div>
            <div className="login-field">
              <label htmlFor="p">Password</label>
              <div className="login-input-wrap">
                <input id="p" name="password" type={showPassword ? 'text' : 'password'} autoComplete="current-password"
                  required placeholder="Enter password" value={password}
                  onChange={(e) => { setPassword(e.target.value); setFeedback(''); }} />
                <button className="login-password-toggle" type="button" aria-label={showPassword ? 'Hide password' : 'Show password'} aria-pressed={showPassword}
                  onClick={() => setShowPassword((visible) => !visible)}>{showPassword ? 'Hide' : 'Show'}</button>
              </div>
            </div>
            <button className="login-submit" type="submit" disabled={busy}>
              {busy ? <><span className="spinner" aria-hidden="true" />Signing in…</> : 'Sign in'}
            </button>
            {feedback && <p className="login-feedback" role="alert">{feedback}</p>}
          </form>
        </section>
      </div>
    </main>
  );
}


const TEMPLATE_KINDS = [
  { kind: 'activity', label: 'Low efficiency', hint: 'Sent when activity is below the standard.' },
  { kind: 'hours', label: 'Short hours', hint: 'Sent when hours are below the standard.' },
];

function TemplateEditor({ say, thresholds }) {
  const [data, setData] = useState(null);
  const [kind, setKind] = useState('activity');
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');
  const [saving, setSaving] = useState(false);
  const bodyRef = useRef(null);

  useEffect(() => {
    api('/api/templates')
      .then(setData)
      .catch((err) => say(err.message, 'bad'));
  }, [say]);

  // Load the chosen template into the boxes.
  useEffect(() => {
    if (!data) return;
    setSubject(data.templates[kind]?.subject || '');
    setBody(data.templates[kind]?.body || '');
  }, [data, kind]);

  const current = data?.templates?.[kind];
  const dirty = Boolean(current) && (subject !== current.subject || body !== current.body);

  async function save() {
    setSaving(true);
    try {
      const res = await api('/api/templates', { method: 'PATCH', body: { kind, subject, body } });
      setData((prev) => ({ ...prev, templates: res.templates }));
      say('Template saved. The next email you send uses this wording.');
    } catch (err) {
      say(err.message, 'bad');
    } finally {
      setSaving(false);
    }
  }

  async function reset() {
    if (!window.confirm('Put this email back to the original wording?')) return;
    try {
      const res = await api('/api/templates/reset', { method: 'POST', body: { kind } });
      setData((prev) => ({ ...prev, templates: res.templates }));
      say('Back to the original wording.');
    } catch (err) {
      say(err.message, 'bad');
    }
  }

  // Drops a placeholder in at the cursor.
  function insert(token) {
    const el = bodyRef.current;
    if (!el) return;
    const at = el.selectionStart ?? body.length;
    const to = el.selectionEnd ?? at;
    const next = body.slice(0, at) + token + body.slice(to);
    setBody(next);
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(at + token.length, at + token.length);
    });
  }

  if (!data) {
    return (
      <div className="card">
        <h2>What the emails say</h2>
        <p className="hint">Loading…</p>
      </div>
    );
  }

  const sample = {
    name: 'Example Person',
    firstName: 'Example',
    activity: 34,
    time: '8:11:22',
    hours: 8.19,
    activityStandard: thresholds?.activityThreshold ?? 40,
    hoursStandard: thresholds?.hoursThreshold ?? 8.5,
    date: '11 Aug 2026',
  };
  const preview = (text) => String(text || '').replace(/\{(\w+)\}/g, (w, k) => (k in sample ? sample[k] : w));

  return (
    <div className="card">
      <h2>What the emails say</h2>
      <p className="hint">
        Two separate reminder templates are used. Edits apply to future email previews.
      </p>

      <div className="seg">
        {TEMPLATE_KINDS.map((t) => (
          <button key={t.kind} className="seg-btn" aria-pressed={kind === t.kind} onClick={() => setKind(t.kind)}>
            {t.label}
          </button>
        ))}
      </div>
      <p className="hint" style={{ marginTop: 10 }}>{TEMPLATE_KINDS.find((t) => t.kind === kind).hint}</p>

      <div className="field-block">
        <label className="field" htmlFor="tpl-subject">
          Subject line
        </label>
        <input id="tpl-subject" type="text" value={subject} onChange={(e) => setSubject(e.target.value)} />
      </div>

      <div className="field-block">
        <label className="field" htmlFor="tpl-body">
          Message
        </label>
        <div className="chips">
          <span className="chips-label">Click to insert:</span>
          {data.placeholders.map((p) => (
            <button key={p.token} className="chip-btn" title={`${p.label} — e.g. ${p.example}`} onClick={() => insert(p.token)}>
              {p.token}
            </button>
          ))}
        </div>
        <textarea id="tpl-body" ref={bodyRef} rows={14} value={body} onChange={(e) => setBody(e.target.value)} />
        <p className="hint" style={{ marginTop: 6 }}>
          Leave a blank line between paragraphs. Anything in curly brackets is replaced with that person’s real details.
        </p>
      </div>

      <div className="btn-row" style={{ marginBottom: 18 }}>
        <button className="btn primary" onClick={save} disabled={saving || !dirty}>
          {saving ? 'Saving…' : dirty ? 'Save this wording' : 'Saved'}
        </button>
        <button className="btn ghost" onClick={reset}>
          Back to original wording
        </button>
        {dirty && <span className="chip flag">Not saved yet</span>}
      </div>

      <h3 className="mini-head">Preview — how it reaches the person</h3>
      <div className="mailcard">
        <div className="to">To: employee@example.com</div>
        <div className="subj">{preview(subject)}</div>
        <pre>{preview(body)}</pre>
      </div>
    </div>
  );
}


const today=()=>new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kolkata',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
const shift=(date,n)=>{const d=new Date(date+'T00:00:00Z');d.setUTCDate(d.getUTCDate()+n);return d.toISOString().slice(0,10)};
const num=v=>v==null?'—':Number(v).toLocaleString('en-IN',{maximumFractionDigits:2});
const hrs=v=>v==null?'—':Math.floor(Math.round(v*60)/60)+':'+String(Math.round(v*60)%60).padStart(2,'0');
const qs=obj=>new URLSearchParams(Object.entries(obj).filter(([,v])=>v!==''&&v!=null)).toString();
const pages=[['dashboard','Dashboard','▦'],['import','Fetch Data','↓'],['employees','Employees','♟'],['calendar','Leave & holidays','▣'],['email','Email centre','✉'],['reports','Reports & history','▤'],['followups','Follow-ups','✓'],['settings','Settings','⚙'],['audit','Audit log','◷']];
const navGroups=[['Workspace',['dashboard','import','reports']],['People',['employees','calendar']],['Communications',['email','followups']],['Administration',['settings','audit']]];
const kindLabel=k=>k==='activity'?'Efficiency':'Short hours';
function Chip({value}){const color=['Active','Sent','Ready','Meets standard','Hours meet standard','Resolved','Response received','Finalized','Saved','Restored'].includes(value)?'ok':['Failed','Below standard','Inactive','Verification required','Absent'].includes(value)?'bad':['Missing data','Pending verification','Pending','Paused','Awaiting response','Review data','Refresh required','Missing email','Draft','Existing draft','Overdue','In Trash','Not saved'].includes(value)?'flag':'neutral';return <span className={'hr-chip '+color}>{value||'—'}</span>}
function Button({children,variant='secondary',...props}){return <button className={'hr-button '+variant} {...props}>{children}</button>}
function Field({label,children}){const id=useId();return <div className="hr-field"><label htmlFor={id}>{label}</label>{React.cloneElement(children,{id})}</div>}
function Check({checked,onChange,children,disabled}){return <label className="hr-check"><input type="checkbox" checked={!!checked} disabled={disabled} onChange={e=>onChange(e.target.checked)}/><span>{children}</span></label>}
function Panel({title,description,actions,children,className=''}){return <section className={'hr-panel '+className}>{(title||actions)&&<div className="hr-panel-heading"><div>{title&&<h2>{title}</h2>}{description&&<p>{description}</p>}</div><div className="hr-actions">{actions}</div></div>}{children}</section>}
function Empty({text='No matching records.'}){return <div className="hr-empty">{text}</div>}
function Table({headers,children,empty}){return <div className="hr-table-wrap"><table className="hr-table"><thead><tr>{headers.map((h,i)=><th key={i}>{h}</th>)}</tr></thead><tbody>{children}{empty&&<tr><td colSpan={headers.length}><Empty text={empty}/></td></tr>}</tbody></table></div>}
function Dialog({title,children,onClose,footer,busy=false}){const ref=useRef(null);useEffect(()=>{const old=document.activeElement;ref.current?.focus();const fn=e=>{if(e.key==='Escape'&&!busy)onClose();if(e.key==='Tab'){const els=[...ref.current.querySelectorAll('button:not(:disabled),input:not(:disabled),select:not(:disabled),textarea:not(:disabled),a[href]')].filter(x=>x.offsetParent!==null);if(els.length&&e.shiftKey&&(document.activeElement===els[0]||document.activeElement===ref.current)){e.preventDefault();els.at(-1).focus()}else if(els.length&&!e.shiftKey&&document.activeElement===els.at(-1)){e.preventDefault();els[0].focus()}}};document.addEventListener('keydown',fn);return()=>{document.removeEventListener('keydown',fn);old?.focus?.();};},[busy]);return <div className="hr-overlay"><section className="hr-dialog" ref={ref} tabIndex={-1} role="dialog" aria-modal="true" aria-label={title}><header><h2>{title}</h2><Button aria-label="Close dialog" disabled={busy} onClick={onClose}>×</Button></header><div className="hr-dialog-body">{children}</div>{footer&&<footer>{footer}</footer>}</section></div>}
function useTask(say){const [busy,setBusy]=useState(false),lock=useRef(false);const run=async(fn)=>{if(lock.current)return;lock.current=true;setBusy(true);try{return await fn();}catch(err){say(err.message,'bad');}finally{lock.current=false;setBusy(false)}};return [busy,run]}
function useRemote(url,say,refreshKey=0){const [response,setResponse]=useState(null),[revision,setRevision]=useState(0);const key=JSON.stringify([url,revision,refreshKey]);useEffect(()=>{let cancelled=false;api(url).then(data=>{if(!cancelled)setResponse({key,data})}).catch(e=>{if(!cancelled){say(e.message,'bad');setResponse({key,error:e.message})}});return()=>{cancelled=true}},[key]);const matched=response?.key===key;return {data:matched?response.data:null,loading:!matched,error:matched?response.error:null,reload:()=>setRevision(v=>v+1)}}
function rowStatus(r){return r.exception||(r.absent?'Absent':r.missing?'Missing data':r.refreshRequired?'Refresh required':r.dataIssues?.length?'Review data':r.flagged?'Below standard':r.activityUnavailable?'Hours meet standard':'Meets standard')}
function FilterBar({filters,onChange,employees,includeStatus=true}){
  const distinct=key=>[...new Set(employees.map(e=>e[key]).filter(Boolean))].sort();
  return <div className="hr-filters">
    <Field label="Search"><input value={filters.search||''} placeholder="Name or email" onChange={e=>onChange({...filters,search:e.target.value})}/></Field>
    {['department','manager','teamLead'].map((k,i)=><Field key={k} label={['Department','Manager','Team lead'][i]}><select value={filters[k]||''} onChange={e=>onChange({...filters,[k]:e.target.value})}><option value="">All</option>{distinct(k).map(v=><option key={v}>{v}</option>)}</select></Field>)}
    {includeStatus&&<Field label="Review status"><select value={filters.status||''} onChange={e=>onChange({...filters,status:e.target.value})}><option value="">All</option><option value="flagged">Below standard</option><option value="absent">Absent</option><option value="missing">Missing / invalid data</option><option value="exception">Exceptions</option><option value="pending">Pending emails</option><option value="sent">Emailed</option></select></Field>}
  </div>
}
function localFilter(rows,filters){
  const search=String(filters.search||'').trim().toLowerCase();
  return rows.filter(r=>(!search||[r.displayName,r.name,r.email,r.department,r.manager,r.teamLead].some(v=>String(v||'').toLowerCase().includes(search)))
    &&['department','manager','teamLead'].every(k=>!filters[k]||r[k]===filters[k]));
}
function DateControl({date,setDate,dates=[],shortcuts=false,disabled=false}){return <div className="hr-date-control">
  {shortcuts&&<div className="hr-day-shortcuts" role="group" aria-label="Quick report dates">{[['Today',today()],['Yesterday',shift(today(),-1)]].map(([label,d])=><Button key={label} variant={date===d?'primary':'secondary'} aria-pressed={date===d} disabled={disabled} onClick={()=>setDate(d)}>{label}</Button>)}</div>}
  <Button aria-label="Previous date" disabled={disabled} onClick={()=>setDate(shift(date,-1))}>‹</Button><input type="date" aria-label="Report date" value={date} max={today()} disabled={disabled} onChange={e=>e.target.value&&e.target.value<=today()&&setDate(e.target.value)}/><Button aria-label="Next date" disabled={disabled||date>=today()} onClick={()=>setDate(shift(date,1))}>›</Button>{dates.length>0&&<select aria-label="Saved report dates" disabled={disabled} value={dates.includes(date)?date:''} onChange={e=>e.target.value&&setDate(e.target.value)}><option value="">Saved dates</option>{dates.map(v=><option key={v} value={v}>{fmtDate(v)}</option>)}</select>}</div>}

export default function App(){
  const [status,setStatus]=useState(null),[expired,setExpired]=useState(false),[page,setPage]=useState('dashboard');
  const [date,setDate]=useState(''),[dash,setDash]=useState(null),[employees,setEmployees]=useState([]),[toast,setToast]=useState(null),[loading,setLoading]=useState(false),[refreshKey,setRefreshKey]=useState(0),[dashError,setDashError]=useState(null);
  const toastTimer=useRef(null),request=useRef(0),dateRef=useRef(date);
  dateRef.current=date;
  const say=useCallback((message,kind='good')=>{setToast({message,kind});clearTimeout(toastTimer.current);toastTimer.current=setTimeout(()=>setToast(null),6500)},[]);
  const initial=useCallback(async()=>{try{const s=await api('/api/status');setStatus(s);if(s.user){const [d,e]=await Promise.all([api('/api/dashboard?date='+today()),api('/api/employees')]);setDash(d);setDate(today());setEmployees(e.employees);}}catch(e){setStatus(old=>old||{user:null});say(e.message,'bad')}},[say]);
  useEffect(()=>{initial();setSessionLostHandler(()=>{setExpired(true);setStatus(s=>({...s,user:null}));setDash(null);setEmployees([]);});return()=>setSessionLostHandler(null)},[initial]);
  const refresh=useCallback(async(d=date)=>{if(!d||d!==dateRef.current)return;const seq=++request.current;setLoading(true);setDashError(null);try{const [data,roster]=await Promise.all([api('/api/dashboard?date='+d),api('/api/employees')]);if(seq===request.current&&dateRef.current===d){setDash(data);setEmployees(roster.employees);setRefreshKey(v=>v+1)}}catch(e){if(seq===request.current&&dateRef.current===d){setDashError({date:d,message:e.message});say(e.message,'bad')}}finally{if(seq===request.current)setLoading(false)}},[date,say]);
  useEffect(()=>{if(status?.user&&date)refresh(date)},[status?.user,date]);
  useEffect(()=>{if(!status?.user)return;const t=setInterval(()=>api('/api/auth/me').catch(()=>{}),60000);return()=>clearInterval(t)},[status?.user]);
  async function logout(){try{await api('/api/auth/logout',{method:'POST'})}finally{setStatus({user:null});setEmployees([]);setDash(null);setDate('');setPage('dashboard');setExpired(false)}}
  if(!status)return <main className="login-wrap"><div className="hr-loading">Connecting to Aetius HR…</div></main>;
  if(!status.user)return <LoginScreen expired={expired} onSignedIn={async()=>{setExpired(false);await initial()}}/>;
  const go=(p,d)=>{setPage(p);if(d)setDate(d)};
  const current=dash?.selectedDate===date?dash:null;
  const currentError=dashError?.date===date?dashError.message:null;
  const dateLoading=loading||(!current&&!currentError);
  return <div className="hr-app">
    <aside className="hr-sidebar"><div className="hr-brand"><span className="hr-logo">A</span><div>Aetius <strong>HR</strong><small>People & performance</small></div></div>
      <nav aria-label="HR navigation">{navGroups.map(([group,ids])=><div className="hr-nav-group" key={group}><span className="hr-nav-label">{group}</span>{ids.map(id=>{const [,label,icon]=pages.find(p=>p[0]===id);return <button key={id} aria-current={page===id?'page':undefined} className={page===id?'active':''} onClick={()=>go(id)}><span aria-hidden="true" className="hr-nav-icon">{icon}</span>{label}</button>})}</div>)}</nav>
      <div className="hr-sidebar-foot"><span className="hr-connection"><i className={status.db?.connected?'online':''}/>{status.db?.connected?'Database connected':'Connection unavailable'}</span><span className="hr-user">{status.user}</span><button onClick={logout}>Sign out ↗</button></div>
    </aside>
    <main className="hr-main"><header className="hr-topbar"><div><div className="hr-breadcrumb">Aetius HR / {pages.find(p=>p[0]===page)?.[1]}</div><h1>{pages.find(p=>p[0]===page)?.[1]}</h1></div><div className="hr-top-actions">{current?.thresholds?.emailsEnabled===false?<Chip value="Paused"/>:<span className="hr-manual"><i/>Manual email approval</span>}<Button onClick={()=>refresh()}>↻ Refresh view</Button></div></header>
      {(page==='dashboard'||page==='email')&&<div className="hr-datebar hr-datebar-surface"><div><div className="hr-field-label">Report date</div><DateControl date={date||today()} setDate={setDate} dates={dash?.availableDates||[]} shortcuts/></div><div className="hr-datebar-status">{dateLoading?<span className="hr-muted">Refreshing…</span>:currentError?<Chip value="Failed"/>:<Chip value={current?.report?(current.report.finalized?(current.report.trackerRefreshRequired?'Refresh required':'Saved'):'Existing draft'):current?.trashed?'In Trash':'No report'}/>}</div></div>}
      {page==='dashboard'&&<Dashboard dash={current} date={date} loading={loading} go={go}/>}
      {page==='import'&&<FetchData trackerConfigured={status.trackerConfigured} date={date||today()} onRosterChanged={()=>refresh()} say={say} onSaved={d=>{setDate(d);refresh(d)}} go={go}/>}
      {page==='employees'&&<Employees employees={employees} say={say} refresh={refresh}/>}
      {page==='calendar'&&<Calendar employees={employees} say={say} refresh={refresh}/>}
      {page==='email'&&<EmailCentre key={date} dash={current} date={date||today()} loading={dateLoading} error={currentError} say={say} refresh={refresh} go={go} smtpConfigured={status.smtp?.configured}/>}
      {page==='reports'&&<Reports employees={employees} say={say} go={go} refresh={refresh} date={date||today()} setDate={setDate} dates={dash?.availableDates||[]} trashed={current?.trashed} refreshKey={refreshKey}/>}
      {page==='followups'&&<Followups say={say} date={date||today()} refresh={refresh}/>}
      {page==='settings'&&<Settings status={status} say={say} refresh={refresh}/>}
      {page==='audit'&&<Audit say={say} employees={employees}/>}
    </main>
    {toast&&<div className={'hr-toast '+toast.kind} role="status"><span>{toast.message}</span><button onClick={()=>setToast(null)} aria-label="Dismiss">×</button></div>}
  </div>
}
function ReportActionDialog({report,restoring=false,onClose,onDone,say}){
  const [busy,run]=useTask(say);
  async function act(){
    await api('/api/report/'+report.reportDate+(restoring?'/restore':''),{method:restoring?'POST':'DELETE',body:restoring?{}:{expectedUpdatedAt:report.updatedAt}});
    onClose();await onDone();say(restoring?'HR report restored.':'HR report moved to Trash.');
  }
  return <Dialog title={restoring?'Restore HR report?':'Delete HR report?'} busy={busy} onClose={onClose} footer={<><Button disabled={busy} onClick={onClose}>Cancel</Button><Button variant={restoring?'primary':'danger'} disabled={busy} onClick={()=>run(act)}>{busy?'Working…':restoring?'Restore report':'Move to Trash'}</Button></>}>
    <div className="hr-delete-summary"><span>{restoring?'Restore date':'Report date'}</span><strong>{fmtDate(report.reportDate)}</strong><small>{report.source==='gatp_tracker'?'GATP Time Tracker':report.sourceFile||'Uploaded report'}</small></div>
    <p>{restoring?'The saved report will return to your active HR reports, including any recorded email history.':'This removes the saved report for this date from the HR dashboard, active reports and report totals. You can restore it from Trash or fetch a new tracker copy.'}</p>
    <div className="hr-safety-note">Only the HR database is affected. Employee time, screenshots and activity in GATP Time Tracker are not changed.</div>
  </Dialog>
}
function Dashboard({dash,date,loading,go}){
  const report=dash?.report,trashed=dash?.trashed;
  return <>
    <div className="hr-report-banner"><div><h2>{loading?'Refreshing report…':report?'HR data saved for '+fmtDate(date):trashed?'This report is in Trash':'No report for '+fmtDate(date)}</h2><p>{report?(report.source==='gatp_tracker'?'GATP Time Tracker · Fetched '+fmtTrackerWhen(report.trackerFetchedAt||report.uploadedAt):(report.sourceFile||'Uploaded report')+' · Saved '+fmtTrackerWhen(report.uploadedAt)):trashed?'Restore the HR copy in Manage Data or fetch a new report.':'Fetch tracker data for the selected work date.'}</p></div></div>
    {report?.trackerRefreshRequired&&<div className="hr-notice hr-compact-notice"><span><strong>Refresh required</strong> This report was fetched before the workday ended. Fetch and overwrite the HR copy to use the final recorded totals and enable eligible reminders.</span><Button variant="primary" onClick={()=>go('import',date)}>Fetch latest data</Button></div>}
    {report?.finalized===false&&<div className="hr-notice hr-compact-notice"><span><strong>Existing draft</strong> {report.source==='hubstaff_daily'?'Upload a completed Daily Report to replace this provisional report.':'Fetch and overwrite it, or mark it saved in Manage Data.'}</span><Button onClick={()=>go('reports',date)}>Manage reports</Button></div>}
    <div className="hr-home-grid">
      <Panel title="Fetch Data" description="Retrieve time tracker data for a date and add or overwrite the HR report."><Button variant="primary" onClick={()=>go('import',date)}>Open Fetch Data</Button></Panel>
      <Panel title="Reports & history" description="Review attendance, hours, activity and previously saved reports."><Button onClick={()=>go('reports',date)}>Open reports</Button></Panel>
      <Panel title="Email centre" description="Review eligible reminders, preview messages and approve sending."><Button onClick={()=>go('email',date)}>Review & send emails</Button></Panel>
      <Panel title="Employees" description="Manage the employee directory, working standards and email preferences."><Button onClick={()=>go('employees')}>Manage employees</Button></Panel>
    </div>
  </>
}
function FetchData({date,say,onSaved,onRosterChanged,go,trackerConfigured}){
  const [method,setMethod]=useState('tracker');
  return <>
    <div className="hr-fetch-tabs" role="group" aria-label="Data source"><button aria-pressed={method==='tracker'} className={method==='tracker'?'active':''} onClick={()=>setMethod('tracker')}><strong>GATP Time Tracker</strong><small>Fetch directly from the tracker</small></button><button aria-pressed={method==='file'} className={method==='file'?'active':''} onClick={()=>setMethod('file')}><strong>Upload a file</strong><small>Import existing CSV or Excel reports</small></button></div>
    {method==='tracker'?<TrackerImportPanel initialDate={date} configured={trackerConfigured} say={say} onSaved={onSaved} onRosterChanged={onRosterChanged} go={go}/>:<ImportReports say={say} onSaved={onSaved} go={go}/>}
  </>
}
function TrackerImportPanel({initialDate,say,onSaved,onRosterChanged,go,configured}){
  const [date,setDate]=useState(initialDate||today()),[preview,setPreview]=useState(null),[error,setError]=useState('');
  const [busy,run]=useTask(say);
  function choose(d){setDate(d);setPreview(null);setError('')}
  async function retrieve(){
    setPreview(null);setError('');
    try{setPreview(await api('/api/tracker/preview',{method:'POST',body:{date}}))}
    catch(e){setError(e.message);throw e}
  }
  async function addEmployee(candidate){const result=await api('/api/tracker/employee/add',{method:'POST',body:{token:preview.employeeReviewToken,trackerId:candidate.trackerId}});setPreview(result.preview);say(result.employee.name+' added to HR. Pending verification.');onRosterChanged?.()}
  async function save(){const r=await api('/api/tracker/commit',{method:'POST',body:{token:preview.token}});setPreview(null);onSaved(r.date);say(r.restoredFromTrash?'Fresh data added; the date is active again.':r.replaced?'HR data overwritten with latest tracker totals.':r.count+' employee records added to HR data.');go('reports',r.date)}
  const unmatched=preview?.unmatched||[],absent=preview?.absent||[],rows=preview?.rows||[];
  return <>
    <Panel title="Fetch daily tracker data" description="Choose a work date and retrieve the latest tracked hours and activity.">
      <div className="hr-fetch-controls"><div className="hr-day-group"><Field label="Work date (IST)"><input type="date" value={date} max={today()} disabled={busy} onChange={e=>choose(e.target.value)}/></Field><div className="hr-day-shortcuts"><Button disabled={busy} onClick={()=>choose(today())}>Today</Button><Button disabled={busy} onClick={()=>choose(shift(today(),-1))}>Yesterday</Button></div></div><Button variant="primary" disabled={busy||!date||!configured} onClick={()=>run(retrieve)}>{busy?'Working…':'Fetch data'}</Button></div>
      <div className="hr-safety-note">{configured?'Read-only connection. Fetching does not change Time Tracker, send emails or save a report until you confirm.':'The tracker connection is not configured. Contact IT.'}</div>
      {error&&<div className="hr-error-banner" role="alert">{error}</div>}
    </Panel>
    {preview&&<Panel title={'Preview · '+fmtDate(preview.date)} description={'Fetched '+fmtTrackerWhen(preview.fetchedAt)} actions={<Chip value="Not saved"/>}>
      {preview.date>=today()&&<div className="hr-notice hr-compact-notice"><span><strong>Workday still in progress</strong> You can save these totals now, but fetch and overwrite them after midnight IST before sending reminders.</span></div>}
      <div className="hr-metrics three hr-fetch-metrics">{[['Tracked employees',rows.filter(r=>!r.absent).length],['Not matched',unmatched.length],['Absent',absent.length]].map(([label,value])=><div className="hr-metric" key={label}><span>{label}</span><strong>{value}</strong></div>)}</div>
      {preview.replacing&&<div className="hr-notice hr-compact-notice"><span><strong>{preview.fromTrash?'Report in Trash':'Existing HR data'}</strong>{preview.fromTrash?'The date will return to active HR reports using the latest tracker totals.':'The latest totals will replace the earlier report, not append to it.'} Previous version and email history are retained.{preview.previousFetchedAt?' Last saved: '+fmtTrackerWhen(preview.previousFetchedAt)+'.':''}</span></div>}
      {unmatched.length>0&&<section className="hr-match-section hr-employee-match"><div className="hr-match-heading"><div><h3>Employees not matched to HR</h3><p>Add new tracker employees directly. Their name, company email and tracker ID will be saved in HR as pending verification. Existing employees with a conflicting identity must be reviewed first.</p></div>{unmatched.some(r=>!r.canAdd)&&<Button disabled={busy} onClick={()=>go('employees')}>Review employees</Button>}</div><Table headers={['Employee','Company email','Status','Action']}>{unmatched.map(r=><tr key={r.trackerId}><td><strong>{r.name}</strong></td><td>{r.email}</td><td><Chip value={r.canAdd?'New employee':'Review data'}/><small>{r.reason}</small></td><td>{r.canAdd?<Button variant="primary" disabled={busy||!preview.employeeReviewToken} onClick={()=>run(()=>addEmployee(r))}>+ Add employee</Button>:<Button disabled={busy} onClick={()=>go('employees')}>Review</Button>}</td></tr>)}</Table></section>}
      <Table headers={['Employee','Hours','Activity','Inactive time','Review']} empty={!rows.length?'No eligible HR employees or matched tracking records for this date.':null}>{rows.map(r=><tr key={r.employeeId}><td><strong>{r.name}</strong></td><td>{hrs(r.hours)}</td><td>{r.activity==null?'—':r.activity+'%'}</td><td>{hrs(r.inactiveSeconds/3600)}</td><td>{r.dataIssues?.length?<span className="hr-negative">{r.dataIssues.join('; ')}</span>:<Chip value={r.policy?.exception||(r.absent?'Absent':'Ready')}/>}</td></tr>)}</Table>
      {absent.length>0&&<div className="hr-safety-note">{absent.length} expected {absent.length===1?'employee':'employees'} had no tracked time as of this fetch. They are recorded as Absent and will not receive reminders. Fetch again to update attendance.</div>}
      <div className="hr-fetch-footer"><span className="hr-muted">Add the preview to HR reports. No emails are sent.</span><div className="hr-actions"><Button disabled={busy} onClick={()=>setPreview(null)}>Discard preview</Button><Button variant="primary" disabled={busy||!preview.token} onClick={()=>run(save)}>{busy?'Working…':preview.replacing?'Overwrite data':'Add data'}</Button></div></div>
    </Panel>}
  </>
}
function ImportReports({say,onSaved,go}){
  const [file,setFile]=useState(null),[reportDate,setReportDate]=useState(shift(today(),-1)),[dateOrder,setDateOrder]=useState('DMY'),[hourUnit,setHourUnit]=useState('hours'),[activityUnit,setActivityUnit]=useState('percent'),[finalized,setFinalized]=useState(true),[preview,setPreview]=useState(null),[results,setResults]=useState(null),[confirmed,setConfirmed]=useState(false),[idx,setIdx]=useState(0);
  const [busy,run]=useTask(say);
  const [sheet,setSheet]=useState(''),[sheets,setSheets]=useState([]);
  const [decisions,setDecisions]=useState([]),[reviewIndex,setReviewIndex]=useState(null);
  const readyToSave=!!preview&&preview.days.length>0&&decisions.length===preview.unknown.length&&decisions.every(d=>d==='add'||d==='skip');
  const addedCount=decisions.filter(d=>d==='add').length,skippedCount=decisions.filter(d=>d==='skip').length;
  function choose(action){
    const next=decisions.map((d,i)=>i===reviewIndex?action:d);
    setDecisions(next);setConfirmed(false);
    const following=reviewIndex+1<next.length?reviewIndex+1:next.findIndex(d=>!d);
    setReviewIndex(following<0?null:following);
  }
  function form(token){const f=new FormData();f.append('file',file);for(const [k,v] of Object.entries({reportDate,dateOrder,hourUnit,activityUnit,finalized:String(finalized),...(sheet?{sheet}:{}),...(token?{token,employeeDecisions:JSON.stringify(decisions)}:{})}))f.append(k,v);return f;}
  function reset(){setPreview(null);setConfirmed(false);setResults(null);setReviewIndex(null);setDecisions([])}
  const current=preview?.days[idx];
  return <>
    <Panel title="Import tracking report" description="CSV, XLS or XLSX · up to 4 MiB. Dates from the file take priority.">
      <div className="hr-upload"><div className="hr-upload-mark">⇧</div><h3>{file?file.name:'Choose your Hubstaff export'}</h3><p>Daily Report (date columns) or Time & activities, grouped by member or project.</p><input aria-label="Choose report file" type="file" accept=".csv,.xls,.xlsx" disabled={busy} onChange={e=>{setFile(e.target.files[0]||null);setSheet('');setSheets([]);reset()}}/></div>
      <div className="hr-fields four">
        <Field label="Date if file has no date column"><input type="date" value={reportDate} max={today()} disabled={busy} onChange={e=>{setReportDate(e.target.value);reset()}}/></Field>
        <Field label="Text date format"><select value={dateOrder} disabled={busy} onChange={e=>{setDateOrder(e.target.value);reset()}}><option value="DMY">DD/MM/YYYY</option><option value="MDY">MM/DD/YYYY</option></select></Field>
        <Field label="Unformatted time numbers"><select value={hourUnit} disabled={busy} onChange={e=>{setHourUnit(e.target.value);reset()}}><option value="hours">Decimal hours</option><option value="excel">Excel day fractions</option></select></Field>
        <Field label="Unformatted activity numbers"><select value={activityUnit} disabled={busy} onChange={e=>{setActivityUnit(e.target.value);reset()}}><option value="percent">0–100 percentage</option><option value="fraction">0–1 fractions</option></select></Field>
      </div>
      {sheets.length>1&&<Field label="Worksheet to import (one sheet at a time)"><select disabled={busy} value={sheet} onChange={e=>{setSheet(e.target.value);reset()}}><option value="">First matching sheet</option>{sheets.map(s=><option key={s}>{s}</option>)}</select></Field>}
      <div className="hr-actions"><Check checked={finalized} disabled={busy} onChange={v=>{setFinalized(v);reset()}}>Completed workday report</Check><Button variant="primary" disabled={!file||busy} onClick={()=>run(async()=>{if(file.size>4*1024*1024)throw Error('Split files over 4 MiB.');const p=await api('/api/upload/preview',{method:'POST',body:form()});setPreview(p);setSheets(p.sheets||[]);setIdx(0);setConfirmed(false);setResults(null);setDecisions(p.unknown.map(()=>null));setReviewIndex(p.unknown.length?0:null)})}>{busy?'Working…':'Validate & preview'}</Button></div>
    </Panel>
    {preview&&<Panel title="Review import" description={'Worksheet: '+preview.sheet+' · '+preview.days.length+' dates'}>
      <div className="hr-import-summary"><div><strong>{preview.days.reduce((n,d)=>n+d.incoming,0)}</strong><small>Incoming records</small></div><div><strong>{preview.unknown.length}</strong><small>New names to verify</small></div><div><strong>{preview.days.reduce((n,d)=>n+d.invalid,0)}</strong><small>Rows needing review</small></div><div><strong>{preview.days.reduce((n,d)=>n+d.retained.length,0)}</strong><small>Existing rows retained</small></div></div>
      {preview.format==='daily-matrix'&&<div className="hr-notice"><div><strong>Hubstaff Daily Report detected</strong> {preview.activityScope==='daily'?'This report contains one date, so its Activity column is imported as daily efficiency. Review both hours and efficiency before saving.':preview.activityScope==='period'?'Daily working hours are available. Activity is a period total, not a daily percentage. Efficiency reminders are unavailable for these rows; eligible short-hours reminders use daily hours only.':'This report has daily working hours but no daily activity percentage. Only hours can be reviewed.'}</div></div>}
      {!!preview.futureDates?.length&&<div className="hr-notice">Skipped future dates (empty or zero time): {preview.futureDates.map(fmtDate).join(', ')}</div>}
      {!!preview.blockedDates?.length&&<div className="hr-notice"><div><strong>Existing reports protected — not imported</strong>{preview.blockedDates.map(d=><p key={d.date}>{fmtDate(d.date)} — {d.reason}</p>)}</div></div>}
      {preview.days.some(d=>d.restoreFromTrash)&&<div className="hr-notice"><div><strong>Restore from Trash</strong><p>{preview.days.filter(d=>d.restoreFromTrash).map(d=>fmtDate(d.date)).join(', ')} will be restored using this file. Earlier report versions and email histories are protected. Archived rows not in the file will stay in history; if a previously emailed employee is omitted, that date cannot be replaced.</p></div></div>}
      {!preview.days.length&&<div className="hr-notice">No dates are available to save. Existing reports are unchanged.</div>}
      {!!preview.unknown.length&&<div className="hr-notice"><div><strong>{readyToSave?'New employee decisions reviewed':'New employees require your review'}</strong><span>{addedCount} to add · {skippedCount} not added · {preview.unknown.length-addedCount-skippedCount} remaining</span></div><Button disabled={busy||!!results} onClick={()=>{const i=decisions.findIndex(d=>!d);setReviewIndex(i<0?0:i)}}>{readyToSave?'Review choices':'Review new employees'}</Button></div>}
      {preview.days.length>0&&<Field label="Review date"><select value={idx} disabled={busy} onChange={e=>setIdx(+e.target.value)}>{preview.days.map((d,i)=><option key={d.date} value={i}>{fmtDate(d.date)} — {d.incoming} incoming, {d.existing} stored{d.restoreFromTrash?' · Restore from Trash':''}{d.finalized===false?' · Provisional':''}</option>)}</select></Field>}
      {current&&<>{current.finalized===false&&<p className="hr-notice">Provisional data — upload the completed workday report before sending reminders.</p>}{current.omittedFromReplacement?.length>0&&<p className="hr-notice">Archived rows not in this replacement: {current.omittedFromReplacement.join(', ')}. Their earlier version is retained in history.</p>}{current.retained.length>0&&<p className="hr-notice">Existing rows omitted in this file will be kept: {current.retained.join(', ')}</p>}{current.missing.length>0&&<p className="hr-notice">Missing expected employees: {current.missing.join(', ')}</p>}
      <Table headers={['Employee','Hours','Activity','Validation']}>{current.rows.map((r,i)=><tr key={i}><td>{r.name}</td><td>{hrs(r.hours)}</td><td>{r.activityUnavailable?'Not available':r.activity==null?'—':r.activity+'%'}</td><td>{r.dataIssues.length?<span className="hr-negative">{r.dataIssues.join('; ')}</span>:r.exception||(r.absent?'Absent':r.activityUnavailable?'Hours only':'Valid')}{r.exception==='Unmatched employee'&&(()=>{const i=preview.unknown.findIndex(n=>n.trim().replace(/\s+/g,' ').toLowerCase()===r.name.trim().replace(/\s+/g,' ').toLowerCase());return i>=0&&<small>{decisions[i]==='add'?'Add as pending verification':decisions[i]==='skip'?'Do not add to directory':'Decision required'}</small>})()}</td></tr>)}</Table></>}
      <div className="hr-actions hr-footer-actions"><Check checked={confirmed} disabled={busy||!!results||!readyToSave} onChange={setConfirmed}>{preview.days.some(d=>d.restoreFromTrash)?'I reviewed the dates and values. Restore archived reports from this file and retain their previous versions.':'I reviewed the dates, values and existing data. Save corrections without removing omitted records.'}</Check>
      <Button variant="primary" disabled={busy||!confirmed||!!results||!readyToSave} onClick={()=>run(async()=>{const r=await api('/api/upload',{method:'POST',body:form(preview.token)});setResults(r);if(r.savedDates.length)onSaved(r.savedDates.at(-1));say(r.savedDates.length+' dates saved; '+r.results.filter(x=>x.status==='not saved').length+' not saved.',r.results.some(x=>x.status==='not saved')?'bad':'good')})}>Confirm & save</Button></div>
    </Panel>}
    {preview&&reviewIndex!==null&&<Dialog title="Employee not found" onClose={()=>setReviewIndex(null)} footer={<div className="hr-new-employee-actions"><Button variant="primary" onClick={()=>choose('add')}>Add employee</Button><button type="button" className="hr-quiet-action" onClick={()=>choose('skip')}>Don’t add</button></div>}>
      <div className="hr-new-employee-heading"><span className="hr-new-employee-icon" aria-hidden="true">+</span><div><small>Employee {reviewIndex+1} of {preview.unknown.length}</small><h3>{preview.unknown[reviewIndex]}</h3></div></div>
      <p>This employee is present in your uploaded sheet but not in the HR application.</p>
      <div className="hr-employee-choice-note"><strong>Add employee</strong><p>Add to the directory when you save the report, pending HR verification. No reminders will be sent until verified and activated.</p><strong>Don’t add</strong><p>Keep their tracking row for review without creating an employee record or sending reminders.</p></div>
      {decisions[reviewIndex]&&<p className="hr-muted">Current choice: {decisions[reviewIndex]==='add'?'Add employee':'Don’t add'}</p>}
    </Dialog>}
    {results&&<Panel title="Import results" actions={<Button variant="primary" onClick={()=>go('dashboard')}>Open dashboard</Button>}>{(results.newMembers?.length>0||results.ignoredMembers?.length>0)&&<p className="hr-notice">{results.newMembers?.length||0} new employees added for verification · {results.ignoredMembers?.length||0} employees not added</p>}<Table headers={['Date','Result','Details']}>{results.results.map(r=><tr key={r.date}><td>{fmtDate(r.date)}</td><td><Chip value={r.status==='not saved'?'Failed':r.status==='restored'?'Restored':'Saved'}/></td><td>{r.error||r.status}</td></tr>)}</Table></Panel>}
  </>
}
const employeeFields=[['name','Full name'],['email','Email address'],['department','Department'],['manager','Manager'],['teamLead','Team leader'],['externalId','Tracking system ID'],['joiningDate','Joining date','date'],['leavingDate','Last/ending date (first non-working day)','date'],['pauseUntil','Pause reminders through','date']];
function EmployeeDialog({emp,onClose,onSave,busy}){
  const [draft,setDraft]=useState({...Object.fromEntries(employeeFields.map(([k])=>[k,emp?.[k]||''])),status:emp?.status||'active',activityThreshold:emp?.activityThreshold??'',hoursThreshold:emp?.hoursThreshold??'',note:emp?.note||'',exclude:!!emp?.exclude,excludeActivity:!!emp?.excludeActivity,excludeHours:!!emp?.excludeHours});
  const change=(k,v)=>setDraft(p=>({...p,[k]:v}));
  const submit=e=>{e.preventDefault();onSave({...draft,activityThreshold:draft.activityThreshold===''?null:Number(draft.activityThreshold),hoursThreshold:draft.hoursThreshold===''?null:Number(draft.hoursThreshold)})};
  return <Dialog title={emp?'Edit employee':'Add employee'} onClose={onClose} busy={busy} footer={<><Button onClick={onClose} disabled={busy}>Cancel</Button><Button type="submit" form="employee-form" variant="primary" disabled={busy}>{busy?'Saving…':'Save employee'}</Button></>}>
    <form id="employee-form" onSubmit={submit}><div className="hr-fields two">{employeeFields.map(([k,label,type])=><Field key={k} label={label}><input type={type||(k==='email'?'email':'text')} required={k==='name'} value={draft[k]} onChange={e=>change(k,e.target.value)} maxLength={250}/></Field>)}
    <Field label="Status"><select value={draft.status} onChange={e=>change('status',e.target.value)}><option value="active">Active</option><option value="inactive">Inactive</option><option value="pending">Pending verification</option></select></Field>
    <Field label="Minimum daily hours (blank = default)"><input type="number" min="0" max="24" step="0.01" value={draft.hoursThreshold} onChange={e=>change('hoursThreshold',e.target.value)}/></Field>
    <Field label="Minimum activity % (blank = default)"><input type="number" min="0" max="100" step="0.01" value={draft.activityThreshold} onChange={e=>change('activityThreshold',e.target.value)}/></Field>
    </div><div className="hr-divider"/><h3>Email preferences</h3><div className="hr-check-stack"><Check checked={!draft.exclude} onChange={v=>change('exclude',!v)}>Allow employee emails</Check><Check disabled={draft.exclude} checked={!draft.excludeActivity} onChange={v=>change('excludeActivity',!v)}>Efficiency reminders</Check><Check disabled={draft.exclude} checked={!draft.excludeHours} onChange={v=>change('excludeHours',!v)}>Short-hours reminders</Check></div>
    <Field label="Internal HR note"><textarea rows="3" maxLength={2000} value={draft.note} onChange={e=>change('note',e.target.value)}/></Field></form>
  </Dialog>
}
function Employees({employees,say,refresh}){
  const [filters,setFilters]=useState({}),[status,setStatus]=useState('active'),[selected,setSelected]=useState([]),[edit,setEdit]=useState(null),[bulk,setBulk]=useState(''),[busy,run]=useTask(say);
  const rows=localFilter(employees,filters).filter(e=>status==='all'||(e.status||'active')===status);
  const active=employees.filter(e=>(e.status||'active')==='active').length;
  const selectedIds=selected.filter(id=>employees.some(e=>e._id===id));
  const opts={active:{status:'active'},inactive:{status:'inactive'},pause:{exclude:true},enable:{exclude:false},activityOff:{excludeActivity:true},activityOn:{excludeActivity:false},hoursOff:{excludeHours:true},hoursOn:{excludeHours:false}};
  async function save(patch){await api(edit._id?'/api/employees/'+edit._id:'/api/employees',{method:edit._id?'PATCH':'POST',body:patch});setEdit(null);await refresh();say('Employee saved.')}
  return <>
    <div className="hr-metrics three">{[['Active',active,'active'],['Inactive',employees.filter(e=>e.status==='inactive').length,'inactive'],['Pending verification',employees.filter(e=>e.status==='pending').length,'pending']].map(([l,n,v])=><button className={'hr-metric '+(status===v?'selected':'')} key={v} onClick={()=>setStatus(v)}><span>{l}</span><strong>{n}</strong><small>View employees ↗</small></button>)}</div>
    <Panel title="Employee directory" description="Deactivate instead of deleting. Inactive and unverified employees cannot receive reminders." actions={<Button variant="primary" onClick={()=>setEdit({})}>+ Add employee</Button>}>
      <FilterBar filters={filters} onChange={setFilters} employees={employees} includeStatus={false}/>
      <div className="hr-actions hr-list-actions"><Field label="Status"><select value={status} onChange={e=>setStatus(e.target.value)}><option value="all">All statuses</option><option value="active">Active</option><option value="inactive">Inactive</option><option value="pending">Pending verification</option></select></Field><span>{selectedIds.length} selected</span><select aria-label="Bulk action" value={bulk} onChange={e=>setBulk(e.target.value)}><option value="">Bulk actions</option>{[['active','Activate'],['inactive','Deactivate'],['pause','Disable all mail'],['enable','Enable all mail'],['activityOff','Disable efficiency mail'],['activityOn','Enable efficiency mail'],['hoursOff','Disable hours mail'],['hoursOn','Enable hours mail']].map(([v,l])=><option value={v} key={v}>{l}</option>)}</select><Button disabled={!bulk||!selectedIds.length||busy} onClick={()=>{if(window.confirm('Apply this change to '+selectedIds.length+' employees?'))run(async()=>{await api('/api/employees/bulk',{method:'PATCH',body:{ids:selectedIds,patch:opts[bulk]}});setSelected([]);setBulk('');await refresh();say('Employees updated.')})}}>Apply</Button></div>
      <Table headers={[<input aria-label="Select all visible employees" type="checkbox" checked={rows.length>0&&rows.every(e=>selected.includes(e._id))} onChange={e=>setSelected(e.target.checked?[...new Set([...selected,...rows.map(r=>r._id)])]:selected.filter(id=>!rows.some(r=>r._id===id)))}/>,'Employee','Department / manager','Status','Hours / activity target','Mail preferences','Action']} empty={!rows.length?'No employees match your filters.':null}>
        {rows.map(e=><tr key={e._id}><td><input type="checkbox" aria-label={'Select '+e.name} checked={selected.includes(e._id)} onChange={v=>setSelected(v.target.checked?[...selected,e._id]:selected.filter(id=>id!==e._id))}/></td><td><strong>{e.name}</strong><small>{e.email||'Email not provided'}</small></td><td>{e.department||'—'}<small>{e.manager||'No manager'}{e.teamLead?' · TL: '+e.teamLead:''}</small></td><td><Chip value={e.status==='pending'?'Pending verification':e.status==='inactive'?'Inactive':'Active'}/></td><td>{e.hoursThreshold==null?'Default':hrs(e.hoursThreshold)} / {e.activityThreshold==null?'Default':e.activityThreshold+'%'}</td><td>{e.exclude?'All off':<><small>Efficiency: {e.excludeActivity?'Off':'On'}</small><small>Hours: {e.excludeHours?'Off':'On'}</small></>}{e.pauseUntil&&<small>Paused through {e.pauseUntil}</small>}</td><td><Button onClick={()=>setEdit(e)}>Edit</Button></td></tr>)}
      </Table>
    </Panel>
    {edit&&<EmployeeDialog emp={edit._id?edit:null} onClose={()=>setEdit(null)} busy={busy} onSave={patch=>run(()=>save(patch))}/>}
  </>
}
function Calendar({employees,say,refresh}){
  const {data:s,loading,reload}=useRemote('/api/settings',say);
  const [person,setPerson]=useState(''),[date,setDate]=useState(today()),[fraction,setFraction]=useState('1'),[note,setNote]=useState(''),[holiday,setHoliday]=useState(today()),[holidayNote,setHolidayNote]=useState(''),[busy,run]=useTask(say);
  const leaves=employees.flatMap(e=>(e.leaves||[]).map(l=>({...l,employee:e.name,id:e._id}))).sort((a,b)=>b.date.localeCompare(a.date));
  const update=async(message)=>{reload();await refresh();say(message)};
  return <>
    <Panel title="Working calendar" description="Set the days your company normally works. Holidays override regular working days.">
      {!s?<Empty text={loading?'Loading settings…':'Settings unavailable.'}/>:<><div className="hr-actions">{['Sun','Mon','Tue','Wed','Thu','Fri','Sat'].map((d,i)=><Check key={d} disabled={busy} checked={s.workdays.includes(i)} onChange={v=>run(async()=>{await api('/api/settings',{method:'PATCH',body:{workdays:v?[...s.workdays,i]:s.workdays.filter(x=>x!==i)}});await update('Working calendar updated.')})}>{d}</Check>)}</div><p className="hr-caption">All days are initially enabled to preserve existing behaviour. Configure your actual workweek here.</p></>}
    </Panel>
    <div className="hr-two">
      <Panel title="Record approved leave"><form onSubmit={e=>{e.preventDefault();run(async()=>{await api('/api/employees/'+person+'/leave',{method:'PUT',body:{date,fraction:Number(fraction),note}});setNote('');await update('Leave saved.')})}}><div className="hr-fields two"><Field label="Employee"><select required value={person} onChange={e=>setPerson(e.target.value)}><option value="">Choose employee</option>{employees.map(e=><option key={e._id} value={e._id}>{e.name}</option>)}</select></Field><Field label="Date"><input type="date" required value={date} onChange={e=>setDate(e.target.value)}/></Field><Field label="Leave duration"><select value={fraction} onChange={e=>setFraction(e.target.value)}><option value="1">Full day</option><option value="0.5">Half day</option></select></Field><Field label="Note"><input value={note} onChange={e=>setNote(e.target.value)} placeholder="Optional HR note"/></Field></div><Button variant="primary" type="submit" disabled={busy||!person}>Save leave</Button></form></Panel>
      <Panel title="Add company holiday"><form onSubmit={e=>{e.preventDefault();run(async()=>{await api('/api/holidays',{method:'PUT',body:{date:holiday,note:holidayNote}});setHolidayNote('');await update('Holiday saved.')})}}><div className="hr-fields"><Field label="Date"><input required type="date" value={holiday} onChange={e=>setHoliday(e.target.value)}/></Field><Field label="Holiday name"><input value={holidayNote} onChange={e=>setHolidayNote(e.target.value)} placeholder="Holiday / office closure"/></Field></div><Button type="submit" variant="primary" disabled={busy}>Save holiday</Button></form></Panel>
    </div>
    <Panel title="Employee leave"><Table headers={['Date','Employee','Duration','Note','Action']} empty={!leaves.length?'No leave entries.':null}>{leaves.map(l=><tr key={l.id+l.date}><td>{fmtDate(l.date)}</td><td>{l.employee}</td><td>{l.fraction===1?'Full day':'Half day'}</td><td>{l.note||'—'}</td><td><Button disabled={busy} onClick={()=>window.confirm('Remove this leave exception?')&&run(async()=>{await api('/api/employees/'+l.id+'/leave/'+l.date,{method:'DELETE'});await update('Leave removed.')})}>Remove</Button></td></tr>)}</Table></Panel>
    <Panel title="Company holidays"><Table headers={['Date','Holiday','Action']} empty={!s?.holidays?.length?'No holidays entered.':null}>{(s?.holidays||[]).slice().sort((a,b)=>a.date.localeCompare(b.date)).map(h=><tr key={h.date}><td>{fmtDate(h.date)}</td><td>{h.note||'Holiday'}</td><td><Button disabled={busy} onClick={()=>window.confirm('Remove this holiday?')&&run(async()=>{await api('/api/holidays/'+h.date,{method:'DELETE'});await update('Holiday removed.')})}>Remove</Button></td></tr>)}</Table></Panel>
  </>
}
function ReminderDialog({entry,onClose,onDone,say}){
  const [note,setNote]=useState(entry.note||''),[status,setStatus]=useState(entry.action==='verify'?'delivered':entry.status||'responded'),[busy,run]=useTask(say);
  return <Dialog title={entry.action==='verify'?'Verify delivery':entry.action==='skip'?'Skip reminder':entry.action==='unskip'?'Reopen reminder':'Record follow-up'} onClose={onClose} busy={busy}
    footer={<><Button disabled={busy} onClick={onClose}>Cancel</Button><Button variant="primary" disabled={busy||(!note.trim()&&status!=='awaiting')} onClick={()=>run(async()=>{await api('/api/hr/reminder',{method:'PATCH',body:{date:entry.date,name:entry.name,kind:entry.kind,action:entry.action,status,note}});await onDone();onClose();say('Reminder updated.')})}>Save</Button></>}>
    <p><strong>{entry.displayName||entry.name}</strong> · {kindLabel(entry.kind)} · {fmtDate(entry.date)}</p>
    {entry.action==='verify'&&<div className="hr-notice">Check the sender mailbox and SMTP logs before confirming delivery. This is not an automatic retry.</div>}
    {(entry.action==='verify'||entry.action==='followup')&&<Field label="Status"><select value={status} onChange={e=>setStatus(e.target.value)}>{(entry.action==='verify'?[['delivered','Confirmed delivered'],['not delivered','Confirmed not delivered']]:[['awaiting','Awaiting response'],['responded','Response received'],['resolved','Resolved']]).map(([v,l])=><option key={v} value={v}>{l}</option>)}</select></Field>}
    <Field label={entry.action==='followup'?'Employee explanation / HR note':'Reason or evidence'}><textarea rows="5" value={note} onChange={e=>setNote(e.target.value)} maxLength={5000}/></Field>
  </Dialog>
}
function EmailCentre({dash,date,loading,error,say,refresh,go,smtpConfigured}){
  const [kind,setKind]=useState('all'),[filter,setFilter]=useState('all'),[search,setSearch]=useState(''),[selected,setSelected]=useState([]),[preview,setPreview]=useState(null),[result,setResult]=useState(null),[progress,setProgress]=useState(null),[edit,setEdit]=useState(null),[log,setLog]=useState(null),[busy,run]=useTask(say);
  // The parent remounts this view on date changes, so no selection, preview,
  // delivery dialog or result can carry over to another work date.
  const entries=loading||error?[]:dailyEmails(dash,date);
  const scoped=entries.filter(e=>kind==='all'||e.kind===kind);
  const counts=emailCounts(scoped),visible=filterEmails(entries,{kind,filter,search});
  const reviewable=visible.filter(e=>e.canReview),chosen=scoped.filter(e=>e.canReview&&selected.includes(e.id));
  const ready=scoped.filter(e=>e.category==='ready'&&e.canReview);
  const absentCount=(dash?.rows||[]).filter(r=>r.absent).length;
  const report=dash?.report;
  const hoursOnly=(dash?.rows||[]).some(r=>r.activityUnavailable);
  const queueNotice=error?'Unable to load reminders for this date. Refresh to try again.':loading?'Loading reminder status for this date…':!report?(dash?.trashed?'This report is in Trash. Restore it in Manage Data to review its reminders.':'No saved HR report for this date. Fetch and add data first.'):!report.finalized?(report.source==='hubstaff_daily'?'Upload a completed Daily Report before sending reminders.':'This report is still a draft. Mark it saved or fetch and overwrite it.'):date>=today()?'Today’s workday is still in progress. Select a previous date to send reminders.':report.trackerRefreshRequired?'The saved report was fetched before the workday ended. Fetch the final tracker totals before sending reminders.':'Ready emails require review and manual approval. Sent reminders are never resent automatically.';
  const changeKind=k=>{setKind(k);setSelected([]);setFilter('all')};
  const changeFilter=f=>{setFilter(f);setSelected([])};
  async function review(k,names){const p=await api('/api/mail/preview',{method:'POST',body:{date,kind:k,names}});if(p.date!==date||p.kind!==k)throw Error('Report date or reminder type changed. Refresh and review again.');if(!p.previews.length){say('No eligible reminders. Refresh the report.','bad');await refresh();return}setPreview({...p,requested:names.length});setResult(null)}
  async function send(){let sent=[],failed=[],skipped=[];const list=preview.previews;setProgress({done:0,total:list.length});
    try{for(let i=0;i<list.length;i+=4){const r=await api('/api/mail/send',{method:'POST',body:{date:preview.date,kind:preview.kind,approvals:list.slice(i,i+4).map(p=>p.approval)}});sent.push(...r.sent);failed.push(...r.failed);skipped.push(...r.skipped);setProgress({done:Math.min(i+4,list.length),total:list.length})}}
    catch(err){skipped.push({error:'Batch interrupted: '+err.message+' Review current delivery status before retrying.'})}
    finally{setResult({sent,failed,skipped,date:preview.date,kind:preview.kind});setPreview(null);setSelected([]);setProgress(null);await refresh();say(sent.length+' sent · '+failed.length+' failed · '+skipped.length+' skipped',failed.length||skipped.length?'bad':'good')}
  }
  const categories=[['all','All reminders'],['ready','Ready'],['sent','Sent'],['held','Held / review'],['failed','Failed'],['skipped','Skipped'],['not-required','Not required']];
  const canSend=!loading&&!error&&!!report&&!busy;
  return <>
    <div className="hr-report-banner"><div><h2>{fmtDate(date)}</h2><p>{queueNotice}{!loading&&absentCount>0?' '+absentCount+' absent employees excluded.':''}</p></div><div className="hr-actions"><Button onClick={()=>go('reports',date)}>View daily report</Button><Button onClick={()=>go('import',date)}>Fetch latest</Button></div></div>
    {!loading&&dash?.thresholds?.emailsEnabled===false&&<div className="hr-notice"><strong>All employee reminders are paused.</strong><Button onClick={()=>go('settings')}>Email settings</Button></div>}
    {smtpConfigured===false&&<div className="hr-notice hr-compact-notice"><span>Email delivery is not configured. Set up SMTP before approving reminders.</span><Button onClick={()=>go('settings')}>Email settings</Button></div>}
    <Panel className="hr-email-overview" title="Reminders for this workday" description="Counts are individual emails, not employees. A person may have one efficiency and one short-hours reminder.">
      <div className="hr-segment" role="group" aria-label="Reminder type">{[['all','All types'],['activity','Efficiency'],['hours','Short hours']].map(([k,label])=><button disabled={busy} aria-pressed={kind===k} className={kind===k?'active':''} key={k} onClick={()=>changeKind(k)}>{label}</button>)}</div>
      <div className="hr-email-metrics" role="group" aria-label="Filter by reminder status">{categories.filter(([k])=>k!=='not-required').map(([k,label])=><button className={'hr-metric '+(filter===k?'selected ':'')+(k==='failed'?'bad':k==='held'?'flag':k==='ready'||k==='sent'?'ok':'')} key={k} aria-pressed={filter===k} disabled={busy} onClick={()=>changeFilter(k)}><span>{label}</span><strong>{loading||error||!dash?'—':counts[k]}</strong></button>)}</div>
    </Panel>
    {!loading&&hoursOnly&&kind!=='hours'&&<div className="hr-notice">Daily activity is not provided by this Hubstaff Daily Report. Efficiency reminders are held; short-hours reminders use the recorded hours.</div>}
    <Panel title="Email details" description={fmtDate(date)+' · '+visible.length+' matching reminders'} actions={kind==='all'?null:<><Button variant="primary" disabled={!chosen.length||!canSend} onClick={()=>run(()=>review(kind,chosen.map(e=>e.row.name)))}>Review selected ({chosen.length})</Button><Button disabled={!ready.length||!canSend} onClick={()=>run(()=>review(kind,ready.map(e=>e.row.name)))}>Review all ready ({ready.length})</Button></>}>
      {kind==='all'&&<p className="hr-caption">Review an individual email below, or choose Efficiency or Short hours to approve a batch.</p>}
      <div className="hr-filters"><Field label="Search employee"><input value={search} onChange={e=>{setSearch(e.target.value);setSelected([])}} placeholder="Name or email"/></Field><Field label="Email status"><select value={filter} onChange={e=>changeFilter(e.target.value)}>{categories.map(([v,l])=><option value={v} key={v}>{l}</option>)}</select></Field></div>
      <Table headers={[...(kind==='all'?[]:[<input type="checkbox" aria-label="Select all eligible visible reminders" disabled={busy} checked={reviewable.length>0&&reviewable.every(e=>selected.includes(e.id))} onChange={e=>setSelected(e.target.checked?reviewable.map(r=>r.id):[])}/>]),'Employee','Type','Email','Actual / expected','Status','Sent at','Actions']} empty={!visible.length?(error?'Unable to load this date. Refresh to try again.':loading||!dash?'Loading this date…':!report?'No saved report for this date.':'No reminders match this date and filter.'):null}>
      {visible.map(e=>{const r=e.row,k=e.kind,state=e.state,sentAt=r[k+'MailSentAt']||r.mailSentAt;return <tr key={e.id}>
        {kind!=='all'&&<td><input type="checkbox" checked={selected.includes(e.id)&&e.canReview} disabled={!e.canReview||busy} aria-label={'Select '+r.displayName+' '+kindLabel(k)} onChange={ev=>setSelected(ev.target.checked?[...selected,e.id]:selected.filter(n=>n!==e.id))}/></td>}
        <td><strong>{r.displayName}</strong><small>{r.department||''}</small></td><td>{kindLabel(k)}</td><td>{r.email||'—'}</td>
        <td>{k==='activity'?(r.activityUnavailable?'Not available':r.activity==null?'—':num(r.activity)+'%')+' / '+r.activityThreshold+'%':hrs(r.hours)+' / '+hrs(r.hoursThreshold)}</td>
        <td><Chip value={state}/>{e.reason&&<small>{e.reason}</small>}{!e.reason&&e.category==='held'&&r.hold&&<small>{r.hold}</small>}{r.dataIssues?.length>0&&<small>{r.dataIssues.join('; ')}</small>}{r[k+'MailError']&&<small>{r[k+'MailError']}</small>}</td><td>{state==='Sent'?(sentAt?fmtTrackerWhen(sentAt):'Time unavailable'):'—'}</td>
        <td><div className="hr-actions compact">{e.canReview&&<Button disabled={!canSend} onClick={()=>run(()=>review(k,[r.name]))}>{state==='Failed'?'Review retry':'Review'}</Button>}
        {state==='Verification required'?<Button disabled={busy} onClick={()=>setEdit({...r,kind:k,date,action:'verify'})}>Verify</Button>:state==='Sent'?<Button disabled={busy} onClick={()=>setEdit({...r,kind:k,date,action:'followup',status:r.followups?.[k]?.status,note:r.followups?.[k]?.note})}>Follow-up</Button>:state==='Skipped'?<Button disabled={busy} onClick={()=>setEdit({...r,kind:k,date,action:'unskip'})}>Reopen</Button>:['Refresh required','Review data'].includes(state)&&report?.source==='gatp_tracker'?<Button disabled={busy} onClick={()=>go('import',date)}>Fetch latest</Button>:!r.missing&&!r.absent&&['Ready','Failed','Paused','Missing email'].includes(state)?<Button disabled={busy} onClick={()=>setEdit({...r,kind:k,date,action:'skip'})}>Skip</Button>:null}
        {(r[k+'MailSent']||r.mailEvents?.some(ev=>ev.kind===k))&&<Button onClick={()=>setLog({...r,kind:k,date})}>History</Button>}</div></td>
      </tr>})}
      </Table>
    </Panel>
    {preview&&<Dialog title={'Review '+preview.previews.length+' '+kindLabel(preview.kind).toLowerCase()+(preview.previews.length===1?' reminder':' reminders')} onClose={()=>setPreview(null)} busy={busy} footer={<><Button disabled={busy} onClick={()=>setPreview(null)}>Cancel</Button><Button disabled={busy||smtpConfigured===false} variant="primary" onClick={()=>run(send)}>{progress?'Sending '+progress.done+' / '+progress.total:'Approve & send '+preview.previews.length}</Button></>}>
      <p><strong>Work date: {fmtDate(preview.date)}</strong>{preview.cc?' · CC: '+preview.cc:''}</p>{preview.requested!==preview.previews.length&&<div className="hr-notice">Some requested recipients are no longer eligible and were excluded.</div>}
      {preview.previews.map(p=><div className="hr-mail-preview" key={p.name}><small>To: {p.email}</small><strong>{p.subject}</strong><pre>{p.text}</pre></div>)}
    </Dialog>}
    {result&&<Panel title="Delivery results" description={fmtDate(result.date)+' · '+kindLabel(result.kind)}><div className="hr-actions"><Chip value="Sent"/> {result.sent.length}<Chip value="Failed"/> {result.failed.length}<Chip value="Skipped"/> {result.skipped.length}</div><Table headers={['Employee','Outcome','Details']}>{['sent','failed','skipped'].flatMap(k=>result[k].map((r,i)=><tr key={k+i}><td>{r.name||'—'}</td><td>{k}</td><td>{r.error||r.email}</td></tr>))}</Table></Panel>}
    {edit&&<ReminderDialog entry={edit} onClose={()=>setEdit(null)} onDone={refresh} say={say}/>}
    {log&&<Dialog title={'Delivery history · '+log.displayName+' · '+fmtDate(log.date)} onClose={()=>setLog(null)}>{(log.mailEvents||[]).filter(e=>e.kind===log.kind).length?(log.mailEvents||[]).filter(e=>e.kind===log.kind).map((e,i)=><div className="hr-mail-preview" key={e.id||i}><strong>{e.status} · {fmtWhen(e.at)}</strong><small>{e.to||'—'} {e.cc?' · CC: '+e.cc:''} · {e.actor}</small><strong>{e.subject}</strong><pre>{e.text||e.note||e.error||''}</pre>{e.messageId&&<small>Message ID: {e.messageId}</small>}{e.rejected?.length>0&&<small>Rejected by SMTP: {e.rejected.join(', ')}</small>}</div>):<p>Legacy sent record: {fmtWhen(log[log.kind+'MailSentAt']||log.mailSentAt)||'Timestamp unavailable'}. Original message content was not stored.</p>}</Dialog>}
  </>
}
function RangeControls({from,to,setFrom,setTo}){const select=(type)=>{const end=today();setTo(end);setFrom(type==='daily'?end:type==='weekly'?shift(end,-6):type==='monthly'?end.slice(0,7)+'-01':shift(end,-29))};return <div className="hr-range"><div className="hr-segment">{[['daily','Today'],['weekly','7 days'],['monthly','This month'],['custom','30 days']].map(([k,l])=><button key={k} onClick={()=>select(k)}>{l}</button>)}</div><Field label="From"><input type="date" value={from} onChange={e=>e.target.value&&setFrom(e.target.value)}/></Field><Field label="To"><input type="date" value={to} onChange={e=>e.target.value&&setTo(e.target.value)}/></Field></div>}
function download(url){const a=document.createElement('a');a.href=url;a.download='';document.body.append(a);a.click();a.remove()}
function Reports({employees,say,go,refresh,date,setDate,dates,trashed,refreshKey}){
  const [view,setView]=useState('daily');
  function openDay(d){setDate(d);setView('daily')}
  return <>
    <div className="hr-report-tabs" role="group" aria-label="Reports view">{[['daily','Daily report'],['range','Date range'],['manage','Manage Data']].map(([v,label])=><Button key={v} aria-pressed={view===v} variant={view===v?'primary':'secondary'} onClick={()=>setView(v)}>{label}</Button>)}</div>
    {view==='daily'?<DailyReport {...{employees,say,go,date,setDate,dates,trashed,refreshKey}} onManage={()=>setView('manage')}/>:<RangeReports key={view} {...{employees,say,go,refresh,date,refreshKey}} onDaily={openDay} managing={view==='manage'}/>}
  </>
}
function DailyReport({employees,say,go,date,setDate,dates,trashed,refreshKey,onManage}){
  const [filters,setFilters]=useState({}),[sort,setSort]=useState('name');
  const query=qs({from:date,to:date,...filters});
  const {data,loading,error}=useRemote('/api/hr/range?'+query+'&detailDate='+encodeURIComponent(date),say,refreshKey);
  const report=data?.days?.find(d=>d.reportDate===date);
  const summary=report?.summary;
  const rows=(report?.rows||[]).slice().sort((a,b)=>sort==='hours'?(a.hours??Infinity)-(b.hours??Infinity)||a.displayName.localeCompare(b.displayName):sort==='activity'?(a.activity??Infinity)-(b.activity??Infinity)||a.displayName.localeCompare(b.displayName):a.displayName.localeCompare(b.displayName));
  const filtered=Object.values(filters).some(Boolean);
  const metrics=summary?[
    ['Reported employees',summary.members],['Absent',summary.absent],['Missing / review',summary.missingData],['Below standard',summary.flagged],
    ['Recorded hours',rows.some(r=>Number.isFinite(r.hours))?hrs(rows.reduce((n,r)=>n+(Number.isFinite(r.hours)?r.hours:0),0)):'—'],['Average hours',hrs(summary.avgHours)],['Average efficiency',summary.avgActivity==null?'—':num(summary.avgActivity)+'%'],['Reminders sent',summary.activitySent+summary.hoursSent]
  ]:[];
  return <>
    <Panel className="hr-day-panel" title="Select a workday" actions={<><Button onClick={()=>go('email',date)}>Email centre</Button><Button variant="primary" disabled={!report||loading} onClick={()=>download('/api/hr/export?'+query)}>↓ Export this day</Button></>}>
      <DateControl date={date} setDate={setDate} dates={dates} shortcuts/>
      <div className="hr-day-filters"><FilterBar filters={filters} onChange={setFilters} employees={employees}/><div className="hr-table-tools"><span>{filtered?'Totals reflect the selected filters.':'Hours and targets shown as hours:minutes.'}</span><div className="hr-actions">{filtered&&<Button onClick={()=>setFilters({})}>Clear filters</Button>}<Field label="Sort by"><select value={sort} onChange={e=>setSort(e.target.value)}><option value="name">Employee name</option><option value="hours">Lowest hours</option><option value="activity">Lowest efficiency</option></select></Field></div></div></div>
    </Panel>
    {loading?<Panel title={fmtDate(date)}><Empty text="Loading this day’s report…"/></Panel>:error?<Panel title={fmtDate(date)}><Empty text="Unable to load this report. Refresh to try again."/></Panel>:!report?<Panel title={fmtDate(date)} actions={<Button variant="primary" onClick={()=>trashed?onManage():go('import',date)}>{trashed?'Manage Data':'Fetch or upload data'}</Button>}><Empty text={trashed?'This report is in Trash. Restore it or re-import the date.':'No saved HR report for this date.'}/></Panel>:<>
      <div className="hr-report-banner"><div><h2>{fmtDate(date)}</h2><p>{report.source==='gatp_tracker'?'GATP Time Tracker':report.sourceFile||'Uploaded report'} · {report.trackerFetchedAt?'Fetched '+fmtTrackerWhen(report.trackerFetchedAt):'Saved '+fmtTrackerWhen(report.uploadedAt)}</p></div><div className="hr-actions"><Chip value={!report.finalized?'Existing draft':report.trackerRefreshRequired?'Refresh required':'Saved'}/>{report.source==='gatp_tracker'&&<Button onClick={()=>go('import',date)}>Fetch latest</Button>}</div></div>
      {(!report.finalized||report.trackerRefreshRequired)&&<div className="hr-notice hr-compact-notice">{report.trackerRefreshRequired?'This report was fetched before the workday ended. Fetch the final tracker totals before sending reminders.':'Provisional workday report. Update with completed data before sending reminders.'}</div>}
      {rows.some(r=>r.activityUnavailable)&&<div className="hr-notice">Daily efficiency is not provided in this Hubstaff export. Hours are available; efficiency is shown as unavailable, not zero.</div>}
      <div className="hr-metrics hr-daily-metrics">{metrics.map(([label,value])=><div className="hr-metric" key={label}><span>{label}</span><strong>{value}</strong></div>)}</div><p className="hr-caption">Recorded hours include all displayed measured time. Averages exclude absent, excepted and flagged-for-review records.</p>
      <Panel title="Employee details" description={fmtDate(date)+' · '+rows.length+' employee records'+(filtered?' · filtered results':'')} actions={<Button onClick={()=>go('email',date)}>Review emails for this date</Button>}>
        <Table headers={['Employee','Department','Worked hours','Expected hours','Efficiency','Expected efficiency','Status','Efficiency email','Hours email']} empty={!rows.length?'No employees match these filters.':null}>
          {rows.map((r,i)=><tr key={r.employeeId||r.name||i}><td><strong>{r.displayName}</strong>{r.manager&&<small>Manager: {r.manager}</small>}{r.teamLead&&<small>TL: {r.teamLead}</small>}</td><td>{r.department||'—'}</td><td className={r.lowHours?'hr-negative':''}><strong>{hrs(r.hours)}</strong></td><td>{hrs(r.hoursThreshold)}</td><td className={r.lowActivity?'hr-negative':''}><strong>{r.activityUnavailable?'Not available':r.activity==null?'—':num(r.activity)+'%'}</strong></td><td>{num(r.activityThreshold)}%</td><td><Chip value={rowStatus(r)}/>{r.dataIssues?.length>0&&<small>{r.dataIssues.join('; ')}</small>}</td><td><Chip value={r.activityState}/></td><td><Chip value={r.hoursState}/>{r.hold&&<small>{r.hold}</small>}</td></tr>)}
        </Table>
      </Panel>
    </>}
  </>
}
function RangeReports({employees,say,go,refresh,date,onDaily,managing,refreshKey}){
  const [from,setFrom]=useState(shift(date||today(),-29)),[to,setTo]=useState(date||today()),[filters,setFilters]=useState({}),[archived,setArchived]=useState(false),[revisions,setRevisions]=useState(null),[action,setAction]=useState(null),[busy,run]=useTask(say);
  const trash=managing&&archived;
  const query=qs({from,to,...(managing?{}:filters),archived:trash?'only':''});
  const {data,loading,error,reload}=useRemote('/api/hr/range?'+query,say,refreshKey);
  const days=loading?[]:(data?.days||[]).filter(d=>trash?!!d.archivedAt:!d.archivedAt);
  const totals=days.reduce((a,d)=>({hours:a.hours+d.summary.totalHours,records:a.records+d.summary.members,absent:a.absent+(d.summary.absent||0),flags:a.flags+d.summary.flagged,sent:a.sent+d.summary.activitySent+d.summary.hoursSent}),{hours:0,records:0,absent:0,flags:0,sent:0});
  return <>
    {managing&&<div className="hr-segment hr-manage-tabs" role="group" aria-label="Data location"><button className={!trash?'active':''} aria-pressed={!trash} onClick={()=>setArchived(false)}>Active data</button><button className={trash?'active':''} aria-pressed={trash} onClick={()=>setArchived(true)}>Trash</button></div>}
    <Panel title={managing?'Select dates to manage':'Reporting period'} actions={!managing&&<Button variant="primary" onClick={()=>download('/api/hr/export?'+query)} disabled={loading||from>to}>↓ Export Excel</Button>}>
      <RangeControls from={from} to={to} setFrom={setFrom} setTo={setTo}/>
      {!managing&&<FilterBar filters={filters} onChange={setFilters} employees={employees}/>}
      {managing&&<div className="hr-safety-note">{trash?'Restore a deleted HR report or fetch fresh data for the date. Reports in Trash do not count toward active totals.':'Manage the saved HR report for each date. Deleting a report moves the entire date to Trash.'} Time Tracker data is unchanged.</div>}
    </Panel>
    {error&&<div className="hr-error-banner">Unable to load the selected period. Check the dates or refresh the view.</div>}
    {!managing&&!error&&<><div className="hr-metrics hr-report-metrics">{[['Report dates',days.length],['Total worked hours',num(totals.hours)],['Absent employee-days',totals.absent],['Employee-day flags',totals.flags],['Reminders sent',totals.sent]].map(([l,n])=><div className="hr-metric" key={l}><span>{l}</span><strong>{n}</strong></div>)}</div>
    <Panel title="Activity & hours trend" description="Averages exclude absent employees and records needing review.">
      {days.length?<div className="hr-trend">{days.slice(0,31).reverse().map(d=><button key={d.reportDate} onClick={()=>onDaily(d.reportDate)} title={fmtDate(d.reportDate)+' · '+num(d.summary.avgActivity)+'% activity · '+hrs(d.summary.avgHours)+' hours'}><div className="hr-trend-column"><i style={{height:(d.summary.avgActivity??0)+'%'}}/><b style={{height:Math.min(100,(d.summary.avgHours??0)/12*100)+'%'}}/></div><span>{d.reportDate.slice(5)}</span></button>)}</div>:<Empty text="No trend data in this range."/>}<div className="hr-legend"><span><i/>Activity %</span><span><i/>Hours (scale 0–12)</span></div>
    </Panel></>}
    {!managing?<Panel title="Saved reports" description={loading?'Loading reports…':'Review saved work dates and employee-level data.'}>
      <Table headers={['Work date','Reported','Absent','Below standard','Avg hours','Avg activity','Reminders sent','Status','Actions']} empty={!days.length?(loading?'Loading…':'No reports in this date range.'):null}>
      {days.map(d=><React.Fragment key={d.reportDate}><tr><td><strong>{fmtDate(d.reportDate)}</strong><small>{d.sourceFile}</small>{d.trackerFetchedAt&&<small>Fetched {fmtTrackerWhen(d.trackerFetchedAt)}</small>}</td><td>{d.summary.members}</td><td>{d.summary.absent||0}</td><td>{d.summary.flagged}</td><td>{hrs(d.summary.avgHours)}</td><td>{d.summary.avgActivity==null?'—':num(d.summary.avgActivity)+'%'}</td><td>{d.summary.activitySent+d.summary.hoursSent}</td><td><Chip value={!d.finalized?'Existing draft':d.trackerRefreshRequired?'Refresh required':d.summary.missingData?'Review data':'Saved'}/></td><td><div className="hr-actions compact">{d.source==='gatp_tracker'&&<Button variant={d.trackerRefreshRequired||d.summary.missingData?'primary':'secondary'} onClick={()=>go('import',d.reportDate)}>Fetch latest</Button>}<Button onClick={()=>go('email',d.reportDate)}>Emails</Button><Button variant="primary" onClick={()=>onDaily(d.reportDate)}>View day</Button></div></td></tr>

      </React.Fragment>)}</Table>
    </Panel>:<Panel title={trash?'Trash':'Active HR data'} description={loading?'Loading data…':trash?'Recover deleted HR reports.':'Delete, restore or review versions of saved daily reports.'}>
      <Table headers={['Work date','Source','Employees','Status','Actions']} empty={!days.length?(loading?'Loading…':trash?'No deleted reports in this date range.':'No saved data in this date range.'):null}>
      {days.map(d=><tr key={d.reportDate}><td><strong>{fmtDate(d.reportDate)}</strong><small>{trash?'Deleted '+fmtTrackerWhen(d.archivedAt):'Saved '+fmtTrackerWhen(d.uploadedAt)}</small></td><td>{d.sourceFile}</td><td>{d.summary.members+(d.summary.absent||0)}</td><td><Chip value={trash?'In Trash':d.finalized?'Saved':'Existing draft'}/></td><td><div className="hr-actions compact"><Button disabled={busy} onClick={()=>run(async()=>setRevisions({date:d.reportDate,...await api('/api/hr/revisions/'+d.reportDate)}))}>Versions</Button><Button variant={trash?'secondary':'danger-quiet'} disabled={busy||loading} onClick={()=>setAction({report:d,restoring:trash})}>{trash?'Restore':'Delete'}</Button>{!trash&&!d.finalized&&d.source==='hubstaff_daily'&&<Button onClick={()=>go('import',d.reportDate)}>Upload completed report</Button>}{!trash&&!d.finalized&&d.source!=='hubstaff_daily'&&<Button disabled={busy||loading} onClick={()=>run(async()=>{await api('/api/report/'+d.reportDate+'/finalize',{method:'PATCH',body:{finalized:true}});reload();await refresh();say('Existing report marked saved.')})}>Mark saved</Button>}</div></td></tr>)}</Table>
    </Panel>}
    {action&&<ReportActionDialog {...action} say={say} onClose={()=>setAction(null)} onDone={async()=>{reload();await refresh()}}/>}
    {revisions&&<Dialog title={'Previous versions · '+fmtDate(revisions.date)} onClose={()=>setRevisions(null)}><Table headers={['Saved at','Actor','Source','Export']} empty={!revisions.revisions.length?'No previous versions stored for this date.':null}>{revisions.revisions.map(r=><tr key={r._id}><td>{fmtWhen(r.at)}</td><td>{r.actor}</td><td>{r.report?.sourceFile}</td><td><Button onClick={()=>download('/api/hr/revisions/'+revisions.date+'/'+r._id+'/export')}>Excel</Button></td></tr>)}</Table></Dialog>}
  </>
}
function Followups({say,date,refresh}){
  const [from,setFrom]=useState(shift(date,-29)),[to,setTo]=useState(date),[filter,setFilter]=useState('awaiting'),[search,setSearch]=useState(''),[edit,setEdit]=useState(null),[page,setPage]=useState(1);
  useEffect(()=>setPage(1),[from,to,filter,search]);
  const {data,loading,reload}=useRemote('/api/hr/followups?'+qs({from,to,status:filter,search,page}),say);
  const rows=data?.rows||[],summary=data?.summary||{};
  return <><div className="hr-metrics four">{[['Awaiting response','awaiting'],['Overdue (24h)','overdue'],['Response received','responded'],['Resolved','resolved']].map(([l,k])=><button className="hr-metric" key={k} onClick={()=>setFilter(k)}><span>{l}</span><strong>{summary[k]||0}</strong></button>)}</div>
    <Panel title="Employee follow-ups" description="Record replies manually after HR receives them. No inbox connection or automatic disciplinary action.">
      <RangeControls from={from} to={to} setFrom={setFrom} setTo={setTo}/>
      <div className="hr-filters"><Field label="Employee"><input value={search} onChange={e=>setSearch(e.target.value)}/></Field><Field label="Status"><select value={filter} onChange={e=>setFilter(e.target.value)}>{[['all','All'],['awaiting','Awaiting response'],['overdue','Overdue'],['responded','Response received'],['resolved','Resolved']].map(([k,l])=><option value={k} key={k}>{l}</option>)}</select></Field></div>
      <Table headers={['Employee','Work date','Type','Sent at','Status','Latest note','Action']} empty={!rows.length?(loading?'Loading…':'No matching follow-ups.'):null}>{rows.map(r=><tr key={r.date+r.name+r.kind}><td>{r.displayName}</td><td>{fmtDate(r.date)}</td><td>{kindLabel(r.kind)}</td><td>{fmtWhen(r.sentAt)||'Unknown'}</td><td><Chip value={r.overdue?'Overdue':r.status==='awaiting'?'Awaiting response':r.status==='responded'?'Response received':'Resolved'}/></td><td>{r.note||'—'}</td><td><Button onClick={()=>setEdit({...r,action:'followup'})}>Update</Button></td></tr>)}</Table>
      <div className="hr-actions hr-footer-actions"><span>{data?.total||0} matching reminders</span><Button disabled={page<=1||loading} onClick={()=>setPage(v=>v-1)}>Previous</Button><span>Page {page}</span><Button disabled={loading||page*(data?.size||100)>=(data?.total||0)} onClick={()=>setPage(v=>v+1)}>Next</Button></div>
    </Panel>{edit&&<ReminderDialog entry={edit} say={say} onClose={()=>setEdit(null)} onDone={async()=>{reload();await refresh()}}/>}</>
}
function Settings({status,say,refresh}){
  const {data,loading,reload}=useRemote('/api/settings',say);
  const [draft,setDraft]=useState(null),[testTo,setTestTo]=useState(status.mailFrom||''),[testKind,setTestKind]=useState('activity'),[check,setCheck]=useState(''),[busy,run]=useTask(say);
  useEffect(()=>{if(data)setDraft({...data})},[data]);
  if(!draft)return <Panel title="Settings"><Empty text={loading?'Loading…':'Settings unavailable.'}/></Panel>;
  const change=(k,v)=>setDraft(p=>({...p,[k]:v}));
  return <>
    <Panel title="Email policy" description="The master switch blocks employee reminders server-side. Individual preferences and leave exceptions still apply.">
      <div className="hr-setting-row"><div><strong>Employee reminders</strong><small>Manual approval only; automatic sending is disabled.</small></div><Check checked={draft.emailsEnabled} onChange={v=>change('emailsEnabled',v)}>{draft.emailsEnabled?'Enabled':'Paused'}</Check></div>
      <div className="hr-setting-row"><div><strong>Efficiency emails</strong><small>Allow reminders for below-standard activity.</small></div><Check checked={draft.activityEmailsEnabled} disabled={!draft.emailsEnabled} onChange={v=>change('activityEmailsEnabled',v)}/></div>
      <div className="hr-setting-row"><div><strong>Short-hours emails</strong><small>Allow reminders for below-standard working hours.</small></div><Check checked={draft.hoursEmailsEnabled} disabled={!draft.emailsEnabled} onChange={v=>change('hoursEmailsEnabled',v)}/></div>
      <form onSubmit={e=>{e.preventDefault();run(async()=>{await api('/api/settings',{method:'PATCH',body:{emailsEnabled:draft.emailsEnabled,activityEmailsEnabled:draft.activityEmailsEnabled,hoursEmailsEnabled:draft.hoursEmailsEnabled,activityThreshold:Number(draft.activityThreshold),hoursThreshold:Number(draft.hoursThreshold),ccEmails:draft.ccEmails}});reload();await refresh();say('Settings saved.')})}}>
        <div className="hr-fields three"><Field label="Default activity %"><input required type="number" min="0" max="100" step="0.01" value={draft.activityThreshold} onChange={e=>change('activityThreshold',e.target.value)}/></Field><Field label="Default working hours (decimal)"><input required type="number" min="0" max="24" step="0.01" value={draft.hoursThreshold} onChange={e=>change('hoursThreshold',e.target.value)}/></Field><Field label="CC email addresses"><input value={draft.ccEmails} onChange={e=>change('ccEmails',e.target.value)} placeholder="hr@example.com"/></Field></div><p className="hr-caption">Existing saved report thresholds remain stable for new-version imports. Legacy records have no historical rule snapshot and display current rules. Timezone: {draft.timezone}.</p><Button variant="primary" type="submit" disabled={busy}>Save settings</Button>
      </form>
    </Panel>
    <Panel title="Email connection" description={status.smtp?.configured?'Configured sender: '+status.mailFrom:'SMTP is not configured in Vercel.'}>
      <div className="hr-actions"><Button disabled={busy} onClick={()=>run(async()=>{setCheck('Checking…');const r=await api('/api/mail/check');setCheck(r.ok?'Connection verified':'Connection failed — review SMTP settings.')})}>Check connection</Button>{check&&<span>{check}</span>}</div>
      <form onSubmit={e=>{e.preventDefault();if(window.confirm('Send one sample email to '+testTo+'?'))run(async()=>{await api('/api/mail/test',{method:'POST',body:{to:testTo,kind:testKind}});say('Test email sent.')})}}><div className="hr-fields three"><Field label="Test recipient"><input type="email" required value={testTo} onChange={e=>setTestTo(e.target.value)}/></Field><Field label="Template"><select value={testKind} onChange={e=>setTestKind(e.target.value)}><option value="activity">Efficiency</option><option value="hours">Short hours</option></select></Field><div className="hr-align-end"><Button type="submit" disabled={busy}>Send test email</Button></div></div></form>
    </Panel>
    <TemplateEditor say={say} thresholds={draft}/>
    <Panel title="Tracking integration" description="Current source: manual Hubstaff CSV or Excel import. The processing layer supports normalized daily records and tracking-system IDs. Live API integration is not enabled until your replacement tracker is ready."/>
  </>
}
function Audit({say,employees}){
  const {data,loading,reload}=useRemote('/api/hr/audit',say);const [search,setSearch]=useState(''),[selected,setSelected]=useState(null);
  const byId=useMemo(()=>new Map(employees.map(e=>[String(e._id),e.name])),[employees]);
  const records=(data?.events||[]).map(e=>({...e,display:describeAudit(e,byId)})).filter(e=>!search||[e.actor,e.action,e.display.actionLabel,e.display.subject,e.display.summary,...e.display.people].join(' ').toLowerCase().includes(search.toLowerCase()));
  const names=(list,empty)=>list?.length?<ul className="hr-audit-people">{list.map((name,i)=><li key={i}>{name}</li>)}</ul>:<p className="hr-muted">{empty}</p>;
  return <Panel title="Recent audit activity" description="Latest 200 administrative changes. Delivery attempts are stored separately with each reminder." actions={<Button onClick={reload}>Refresh</Button>} className="hr-audit-panel">
    <Field label="Search audit log"><input value={search} onChange={e=>setSearch(e.target.value)} placeholder="Employee, actor, action or subject"/></Field>
    <Table headers={['Time','Actor','Action','Subject','Details']} empty={!records.length?(loading?'Loading…':'No matching audit entries.'):null}>{records.map(r=><tr key={r._id}><td className="hr-audit-time">{fmtWhen(r.at)}</td><td>{r.actor}</td><td><strong>{r.display.actionLabel}</strong></td><td><strong>{r.display.subject}</strong>{r.display.summary&&<small className="hr-audit-summary">{r.display.summary}</small>}{r.action==='employee.bulk'&&r.display.people.length>0&&<small className="hr-audit-preview">{r.display.people.slice(0,3).join(', ')}{r.display.people.length>3?' +'+(r.display.people.length-3)+' more':''}</small>}</td><td><Button onClick={()=>setSelected(r)}>View</Button></td></tr>)}</Table>
    {selected&&<Dialog title="Audit details" onClose={()=>setSelected(null)} footer={<Button onClick={()=>setSelected(null)}>Close</Button>}>
      <div className="hr-audit-detail-header"><h3>{selected.display.actionLabel}</h3><strong>{selected.display.subject}</strong><p>{fmtWhen(selected.at)} · {selected.actor}</p>{selected.display.summary&&<div className="hr-notice">{selected.display.summary}</div>}</div>
      {selected.action==='employee.bulk'&&<><h3>Selected employees</h3>{names(selected.display.people,'No employee names available.')}{selected.display.unresolved>0&&<p className="hr-muted">{selected.display.unresolved} historical employee record(s) could not be resolved.</p>}</>}
      {selected.action==='employee.import'&&<><h3>Added for verification</h3>{names(selected.details?.added,'None')}<h3>Not added</h3>{names(selected.details?.ignored,'None')}</>}
      {selected.display.changes.length>0&&<><h3>Changes</h3><dl className="hr-audit-changes">{selected.display.changes.map((c,i)=><div key={i}><dt>{c.label}</dt><dd>{c.before!==undefined&&<><span className="hr-muted">{c.before}</span> → </>}{c.value}</dd></div>)}</dl></>}
      <details className="hr-audit-technical"><summary>Technical record</summary><pre className="hr-audit-data">{JSON.stringify({action:selected.action,subject:selected.subject,details:selected.details||{}},null,2)}</pre></details>
    </Dialog>}
  </Panel>
}
