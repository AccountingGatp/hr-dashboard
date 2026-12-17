import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';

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
const firstName = (n) => String(n || '').trim().split(/\s+/)[0];

/* ------------------------------------------------------------------ */
/* app                                                                 */
/* ------------------------------------------------------------------ */
export default function App() {
  const [status, setStatus] = useState(null);
  const [dash, setDash] = useState(null);
  const [employees, setEmployees] = useState([]);
  const [tab, setTab] = useState('day');
  const [viewDate, setViewDate] = useState('');
  const [toast, setToast] = useState(null);
  const [busy, setBusy] = useState('');
  const [confirm, setConfirm] = useState(null);
  const [highlight, setHighlight] = useState('');
  const [expired, setExpired] = useState(false);

  const say = useCallback((message, kind = 'good') => {
    setToast({ message, kind });
    window.clearTimeout(say._t);
    say._t = window.setTimeout(() => setToast(null), 5200);
  }, []);

  const loadAll = useCallback(async () => {
    try {
      const s = await api('/api/status');
      setStatus(s);
      if (s.db.connected && s.user) {
        const [d, e] = await Promise.all([api('/api/dashboard'), api('/api/employees')]);
        setDash(d);
        setViewDate(d.report ? d.report.reportDate : '');
        setEmployees(e.employees);
      }
    } catch (err) {
      setStatus((previous) => previous || { user: null, db: { connected: false } });
      say(err.message, 'bad');
    }
  }, [say]);

  // Load a different stored day into the report view.
  const loadDate = useCallback(
    async (date, goToTab) => {
      try {
        const d = await api(`/api/dashboard${date ? `?date=${date}` : ''}`);
        setDash(d);
        setViewDate(d.report ? d.report.reportDate : '');
        if (goToTab) setTab(goToTab);
      } catch (err) {
        say(err.message, 'bad');
      }
    },
    [say]
  );

  async function signOut() {
    setExpired(false);
    await api('/api/auth/logout', { method: 'POST' }).catch(() => {});
    setDash(null);
    setEmployees([]);
    setTab('day');
    loadAll();
  }

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  // Any 401 from any request drops straight back to the login screen.
  useEffect(() => {
    setSessionLostHandler(() => {
      setExpired(true);
      setStatus((prev) => (prev ? { ...prev, user: null } : prev));
      setDash(null);
      setEmployees([]);
    });
    return () => setSessionLostHandler(null);
  }, []);

  // Notices the 12 hours running out even while the screen sits idle.
  useEffect(() => {
    if (!status?.user) return undefined;
    const timer = window.setInterval(() => {
      api('/api/auth/me')
        .then((r) => {
          if (!r.user) {
            setExpired(true);
            setStatus((prev) => (prev ? { ...prev, user: null } : prev));
          }
        })
        .catch(() => {});
    }, 60000);
    return () => window.clearInterval(timer);
  }, [status?.user]);

  const refreshEmployees = useCallback(async () => {
    const [d, e] = await Promise.all([
      api(`/api/dashboard${viewDate ? `?date=${viewDate}` : ''}`),
      api('/api/employees'),
    ]);
    setDash(d);
    setEmployees(e.employees);
  }, [viewDate]);

  /* ---------------- upload ---------------- */
  async function handleUpload(file) {
    if (!file || busy) return;
    if (file.size > 4 * 1024 * 1024) { say('File exceeds 4 MiB. Split the Hubstaff export by date and try again.', 'bad'); return; }
    setBusy('upload');
    try {
      const form = new FormData();
      form.append('file', file);
      const data = await api('/api/upload', { method: 'POST', body: form });
      setDash(data);
      const e = await api('/api/employees');
      setEmployees(e.employees);
      setTab('day');
      setViewDate(data.report ? data.report.reportDate : '');
      const added = data.addedMembers || [];
      const dates = data.savedDates || [];
      const many = dates.length > 1;
      say(
        (many
          ? `Saved ${dates.length} days, ${fmtDate(dates[0])} to ${fmtDate(dates[dates.length - 1])}.`
          : `Saved ${data.rows.length} members for ${fmtDate(data.report?.reportDate)}.`) +
          (data.replacedDates?.length
            ? ` ${data.replacedDates.length} date${data.replacedDates.length > 1 ? 's were' : ' was'} already stored and got replaced.`
            : '') +
          (added.length ? ` ${added.length} new name${added.length > 1 ? 's' : ''} added to the team list — add their email.` : '')
      );
    } catch (err) {
      say(err.message, 'bad');
    } finally {
      setBusy('');
    }
  }

  /* ---------------- send ---------------- */
  /**
   * Open the confirm screen for one mail type. `kind` is 'activity' or
   * 'hours'; the two are always sent as separate batches. Passing `names`
   * limits it to specific people and allows a re-send.
   */
  async function openSendConfirm(kind, names) {
    setBusy(`preview-${kind}`);
    try {
      const q = new URLSearchParams();
      if (viewDate) q.set('date', viewDate);
      q.set('kind', kind);
      if (names) {
        q.set('names', names.join(','));
        q.set('resend', '1');
      }
      const { previews, cc } = await api(`/api/mail/preview?${q.toString()}`);
      if (!previews.length) {
        say(`No ${kind === 'activity' ? 'efficiency' : 'hours'} mails to send right now.`, 'bad');
        return;
      }
      setConfirm({ previews, cc, kind, names: names || null });
    } catch (err) {
      say(err.message, 'bad');
    } finally {
      setBusy('');
    }
  }

  async function doSend() {
    const { kind, names, previews } = confirm;
    if (busy) return;
    setBusy(`send-${kind}`);
    let sent = 0, failed = 0, skipped = 0, firstError = '';
    try {
      // Every request only sends a few of the exact people HR reviewed. This
      // keeps each Vercel invocation bounded and saves results as they arrive.
      for (let i = 0; i < previews.length; i += 4) {
        const chunk = previews.slice(i, i + 4);
        const result = await api('/api/mail/send', {
          method: 'POST',
          body: { kind, names: chunk.map((p) => p.name), resend: Boolean(names && chunk.length === 1 && chunk[0].sent),
            expectedSentAt: chunk.length === 1 ? chunk[0].sentAt : null, date: viewDate },
        });
        setDash(result.dashboard);
        sent += result.sent.length;
        failed += result.failed.length;
        skipped += chunk.length - result.sent.length - result.failed.length;
        firstError ||= result.failed[0]?.error || result.skipped?.[0]?.error || '';
      }
      setConfirm(null);
      const label = kind === 'activity' ? 'efficiency' : 'hours';
      say(`Sent ${sent} ${label} mail(s).${failed ? ` ${failed} failed.` : ''}${skipped ? ` ${skipped} skipped.` : ''}${firstError ? ' ' + firstError : ''}`, failed || skipped ? 'bad' : 'good');
    } catch (err) {
      setConfirm(null);
      await refreshEmployees().catch(() => {});
      say(`Sent ${sent} before the interruption. Refresh and review the remaining status before retrying. ${err.message}`, 'bad');
    } finally {
      setBusy('');
    }
  }

  /* ---------------- employees ---------------- */
  async function patchEmployee(id, patch) {
    await api(`/api/employees/${id}`, { method: 'PATCH', body: patch });
    await refreshEmployees();
  }

  const rows = dash?.rows || [];
  const flagged = useMemo(() => rows.filter((r) => r.flagged), [rows]);

  if (!status) {
    return (
      <div className="shell">
        <p className="eyebrow">Starting up</p>
        <h1 style={{ fontFamily: 'var(--display)' }}>Connecting…</h1>
      </div>
    );
  }

  if (!status.user) {
    return (
      <LoginScreen
        expired={expired}
        onSignedIn={async () => {
          setExpired(false);
          await loadAll();
        }}
      />
    );
  }

  return (
    <div className="shell">
      <header className="masthead">
        <div>
          <p className="eyebrow">Aetius · HR · Hubstaff</p>
          <h1>Daily efficiency review</h1>
        </div>
        <div className="status-stack">
          <span className="status-line">
            <i className={`dot ${status.db.connected ? 'on' : 'off'}`} />
            {status.db.connected ? 'Database connected' : 'Database not connected'}
          </span>
          <span className="status-line">
            <i className={`dot ${status.smtp.configured ? 'on' : 'off'}`} />
            {status.smtp.configured ? `Sending as ${status.mailFrom}` : 'Email not set up'}
          </span>
          <span className="status-line">
            Signed in as {status.user}
            <button className="linkish" onClick={signOut}>
              Sign out
            </button>
          </span>
        </div>
      </header>

      <SetupBanner status={status} onRetry={loadAll} />

      {status.db.connected && (
        <>
          <nav className="tabs" role="tablist">
            <button className="tab" role="tab" aria-selected={tab === 'day'} onClick={() => setTab('day')}>
              One day
              {flagged.length > 0 && <span className="count">{flagged.length} flagged</span>}
            </button>
            <button className="tab" role="tab" aria-selected={tab === 'history'} onClick={() => setTab('history')}>
              History
              {dash?.availableDates?.length > 0 && <span className="count">{dash.availableDates.length} days</span>}
            </button>
            <button className="tab" role="tab" aria-selected={tab === 'team'} onClick={() => setTab('team')}>
              Team list<span className="count">{employees.length}</span>
            </button>
            <button className="tab" role="tab" aria-selected={tab === 'rules'} onClick={() => setTab('rules')}>
              Rules &amp; email
            </button>
          </nav>

          {tab === 'day' && (
            <DayTab
              dash={dash}
              busy={busy}
              viewDate={viewDate}
              onPickDate={(d) => loadDate(d)}
              highlight={highlight}
              setHighlight={setHighlight}
              onUpload={handleUpload}
              onSendKind={(kind) => openSendConfirm(kind, null)}
              onSendOne={(name, kind) => openSendConfirm(kind, [name])}
              onEmailChange={patchEmployee}
              onToggleExclude={patchEmployee}
              onClear={async () => {
                if (!dash?.report) return;
                if (!window.confirm(`Delete the stored data for ${fmtDate(dash.report.reportDate)}? Hubstaff keeps the original.`)) return;
                const d = await api(`/api/report/${dash.report.reportDate}`, { method: 'DELETE' });
                setDash(d);
                setViewDate(d.report ? d.report.reportDate : '');
                say('That day was deleted.');
              }}
            />
          )}

          {tab === 'history' && (
            <HistoryTab
              say={say}
              members={employees}
              onOpenDay={(date) => loadDate(date, 'day')}
            />
          )}

          {tab === 'team' && (
            <TeamTab employees={employees} onRefresh={refreshEmployees} say={say} onPatch={patchEmployee} />
          )}

          {tab === 'rules' && <RulesTab dash={dash} status={status} say={say} onSaved={(d) => setDash(d)} />}
        </>
      )}

      {confirm && (
        <ConfirmSend
          confirm={confirm}
          busy={busy === 'send'}
          onClose={() => setConfirm(null)}
          onSend={doSend}
        />
      )}

      {toast && <div className={`toast ${toast.kind}`}>{toast.message}</div>}
    </div>
  );
}


/* ------------------------------------------------------------------ */
/* login                                                               */
/* ------------------------------------------------------------------ */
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

/* ------------------------------------------------------------------ */
/* history tab                                                         */
/* ------------------------------------------------------------------ */
function HistoryTab({ say, members, onOpenDay }) {
  const [history, setHistory] = useState(null);
  const [person, setPerson] = useState('');
  const [trend, setTrend] = useState(null);
  const [loadingTrend, setLoadingTrend] = useState(false);

  useEffect(() => {
    api('/api/history?limit=120')
      .then(setHistory)
      .catch((err) => say(err.message, 'bad'));
  }, [say]);

  useEffect(() => {
    if (!person) {
      setTrend(null);
      return;
    }
    setLoadingTrend(true);
    api(`/api/member/${encodeURIComponent(person)}/history`)
      .then(setTrend)
      .catch((err) => say(err.message, 'bad'))
      .finally(() => setLoadingTrend(false));
  }, [person, say]);

  if (!history) {
    return (
      <div className="card empty">
        <h3>Loading history…</h3>
      </div>
    );
  }

  const days = history.days;
  const th = history.thresholds;

  if (!days.length) {
    return (
      <div className="card empty">
        <h3>Nothing stored yet</h3>
        <p>Upload a Hubstaff report on the “One day” tab. Every day you upload is kept here.</p>
      </div>
    );
  }

  const oldest = days[days.length - 1].reportDate;
  const newest = days[0].reportDate;
  const totalFlagged = days.reduce((s, d) => s + d.flagged, 0);
  const totalEmails = days.reduce((s, d) => s + d.emailed, 0);
  const teamAvgActivity = round1(days.reduce((s, d) => s + d.avgActivity, 0) / days.length);

  return (
    <>
      <div className="tiles">
        <div className="tile">
          <div className="n">{days.length}</div>
          <div className="k">Days stored</div>
        </div>
        <div className="tile">
          <div className="n">{teamAvgActivity}%</div>
          <div className="k">Average activity</div>
        </div>
        <div className="tile flag">
          <div className="n">{totalFlagged}</div>
          <div className="k">Times below standard</div>
        </div>
        <div className="tile">
          <div className="n">{totalEmails}</div>
          <div className="k">Emails sent</div>
        </div>
      </div>

      <div className="card">
        <h2>Team average activity by day</h2>
        <p className="hint">
          {fmtDate(oldest)} to {fmtDate(newest)}. The dashed line is the {th.activityThreshold}% standard. People marked
          “never email” are left out of these averages.
        </p>
        <TrendChart
          points={[...days].reverse().map((d) => ({ label: d.reportDate, value: d.avgActivity, flagged: d.avgActivity < th.activityThreshold }))}
          threshold={th.activityThreshold}
          unit="%"
          onPick={onOpenDay}
        />
      </div>

      <div className="card">
        <h2>Every stored day</h2>
        <p className="hint">Click a date to open that day and send or re-send emails for it.</p>
        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                <th>Date</th>
                <th>Members</th>
                <th>Below standard</th>
                <th>Emails sent</th>
                <th>Avg activity</th>
                <th>Avg hours</th>
                <th>Total hours</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {days.map((d) => (
                <tr key={d.reportDate}>
                  <td data-label="Date" className="who">
                    {fmtDate(d.reportDate)}
                  </td>
                  <td data-label="Members" className="num">
                    {d.members}
                  </td>
                  <td data-label="Below standard" className={`num ${d.flagged ? 'low' : ''}`}>
                    {d.flagged}
                  </td>
                  <td data-label="Emails sent" className="num">
                    {d.emailed}
                  </td>
                  <td data-label="Avg activity" className={`num ${d.avgActivity < th.activityThreshold ? 'low' : ''}`}>
                    {d.avgActivity}%
                  </td>
                  <td data-label="Avg hours" className={`num ${d.avgHours < th.hoursThreshold ? 'low' : ''}`}>
                    {d.avgHours}
                  </td>
                  <td data-label="Total hours" className="num">
                    {d.totalHours}
                  </td>
                  <td data-label="">
                    <button className="btn ghost tiny" onClick={() => onOpenDay(d.reportDate)}>
                      Open
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <div className="card">
        <h2>One person over time</h2>
        <p className="hint">Pick a name to see their activity and hours across every stored day.</p>
        <select className="picker" value={person} onChange={(e) => setPerson(e.target.value)}>
          <option value="">Choose a member…</option>
          {members.map((m) => (
            <option key={m._id} value={m.name}>
              {m.name}
            </option>
          ))}
        </select>

        {loadingTrend && <p className="hint" style={{ marginTop: 16 }}>Loading…</p>}

        {trend && !loadingTrend && (
          trend.points.length ? (
            <>
              <div className="tiles" style={{ marginTop: 18 }}>
                <div className="tile">
                  <div className="n">{trend.totals.days}</div>
                  <div className="k">Days recorded</div>
                </div>
                <div className="tile">
                  <div className="n">{trend.totals.avgActivity}%</div>
                  <div className="k">Avg activity</div>
                </div>
                <div className="tile">
                  <div className="n">{trend.totals.avgHours}</div>
                  <div className="k">Avg hours</div>
                </div>
                <div className="tile flag">
                  <div className="n">{trend.totals.daysFlagged}</div>
                  <div className="k">Days below standard</div>
                </div>
                <div className="tile">
                  <div className="n">{trend.totals.emails}</div>
                  <div className="k">Emails received</div>
                </div>
              </div>

              <h3 className="mini-head">Activity</h3>
              <TrendChart
                points={trend.points.map((p) => ({ label: p.reportDate, value: p.activity, flagged: p.activity < trend.thresholds.activityThreshold }))}
                threshold={trend.thresholds.activityThreshold}
                unit="%"
                onPick={onOpenDay}
              />

              <h3 className="mini-head">Hours worked</h3>
              <TrendChart
                points={trend.points.map((p) => ({ label: p.reportDate, value: p.hours, flagged: p.hours < trend.thresholds.hoursThreshold, text: p.timeText }))}
                threshold={trend.thresholds.hoursThreshold}
                unit="h"
                onPick={onOpenDay}
              />
            </>
          ) : (
            <p className="hint" style={{ marginTop: 16 }}>
              No stored day includes {trend.name}. Either they had no time that day, or Hubstaff spells the name
              differently.
            </p>
          )
        )}
      </div>
    </>
  );
}

/**
 * Small line chart for a value over time. The y-axis is zoomed to the data
 * plus the threshold, with both ends labelled, because day-to-day movement in
 * a team average is only a point or two and would be invisible from zero.
 */
function TrendChart({ points, threshold, unit, onPick }) {
  if (!points.length) return null;

  const W = 720;
  const H = 168;
  const padL = 46;
  const padR = 14;
  const padT = 16;
  const padB = 28;

  const values = points.map((p) => p.value);
  const rawLo = Math.min(threshold, ...values);
  const rawHi = Math.max(threshold, ...values);
  const pad = Math.max((rawHi - rawLo) * 0.18, rawHi * 0.04, 0.6);
  const lo = Math.max(0, round2(rawLo - pad));
  const hi = round2(rawHi + pad);

  const x = (i) => (points.length === 1 ? (padL + W - padR) / 2 : padL + (i * (W - padL - padR)) / (points.length - 1));
  const y = (v) => padT + (1 - (v - lo) / (hi - lo || 1)) * (H - padT - padB);

  const line = points.map((p, i) => `${i === 0 ? 'M' : 'L'}${x(i).toFixed(1)},${y(p.value).toFixed(1)}`).join(' ');
  const area = `${line} L${x(points.length - 1).toFixed(1)},${(H - padB).toFixed(1)} L${x(0).toFixed(1)},${(H - padB).toFixed(1)} Z`;

  // Only a few x labels, otherwise they collide.
  const labelAt = new Set([0, Math.floor((points.length - 1) / 2), points.length - 1]);

  return (
    <div className="chart">
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Trend from ${points[0].label} to ${points[points.length - 1].label}`}>
        {/* y axis ends */}
        <text className="ax" x={padL - 8} y={y(hi) + 4} textAnchor="end">{fmtNum(hi)}{unit}</text>
        <text className="ax" x={padL - 8} y={y(lo) + 4} textAnchor="end">{fmtNum(lo)}{unit}</text>
        <line className="axis" x1={padL} y1={padT} x2={padL} y2={H - padB} />
        <line className="axis" x1={padL} y1={H - padB} x2={W - padR} y2={H - padB} />

        {/* the standard */}
        <line className="limit" x1={padL} y1={y(threshold)} x2={W - padR} y2={y(threshold)} />
        <text className="limit-label" x={padL + 6} y={y(threshold) - 6} textAnchor="start">
          {threshold}{unit} standard
        </text>

        <path className="area" d={area} />
        <path className="line" d={line} />

        {points.map((p, i) => (
          <g key={p.label}>
            <circle
              className={`dot ${p.flagged ? 'low' : ''}`}
              cx={x(i)}
              cy={y(p.value)}
              r={points.length > 40 ? 2.5 : 4}
              onClick={() => onPick && onPick(p.label)}
            >
              <title>{`${fmtDate(p.label)} — ${p.text || fmtNum(p.value) + unit}`}</title>
            </circle>
            {labelAt.has(i) && (
              <text className="ax" x={x(i)} y={H - 9} textAnchor={i === 0 ? 'start' : i === points.length - 1 ? 'end' : 'middle'}>
                {shortDate(p.label)}
              </text>
            )}
          </g>
        ))}
      </svg>
    </div>
  );
}

function shortDate(iso) {
  const d = new Date(`${iso}T00:00:00`);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short' });
}

function fmtNum(n) {
  return Math.round(n * 10) / 10;
}

function round2(n) {
  return Math.round(n * 100) / 100;
}

function round1(n) {
  return Math.round(n * 10) / 10;
}

/* ------------------------------------------------------------------ */
/* setup banner                                                        */
/* ------------------------------------------------------------------ */
function SetupBanner({ status, onRetry }) {
  if (status.ok) return null;
  return (
    <div className={`banner ${status.db.connected ? 'warn' : 'bad'}`}>
      <strong>Setup needed.</strong>{' '}
      {status.missingEnv.length > 0 && (
        <>
          These server environment variables are missing:{' '}
          {status.missingEnv.map((k) => (
            <code key={k} style={{ marginRight: 5 }}>
              {k}
            </code>
          ))}
          .{' '}
        </>
      )}
      {!status.db.connected && status.db.error && <>Database says: {status.db.error}. </>}
      Ask IT to update the Vercel environment settings and redeploy, then{' '}
      <button className="btn tiny ghost" onClick={onRetry} style={{ verticalAlign: 'baseline' }}>
        check again
      </button>
      .
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* day tab                                                             */
/* ------------------------------------------------------------------ */
function DayTab({ dash, busy, onUpload, onSendKind, onSendOne, onEmailChange, onToggleExclude, onClear, highlight, setHighlight, viewDate, onPickDate }) {
  const [over, setOver] = useState(false);
  const [onlyFlagged, setOnlyFlagged] = useState(true);
  const fileRef = useRef(null);

  const report = dash?.report;
  const rows = dash?.rows || [];
  const summary = dash?.summary || {};
  const th = dash?.thresholds || { activityThreshold: 40, hoursThreshold: 8.5 };

  const shown = rows.filter((r) => (onlyFlagged ? r.flagged : true));

  return (
    <>
      <div className="card">
        <span className="step-no">Step 1</span>
        <h2>Load yesterday’s Hubstaff file</h2>
        <p className="hint">
          In Hubstaff, open Reports → Time &amp; activities, pick yesterday, group by member, then export. Drop that file
          here. Each day is saved under its own date and kept in History; uploading the same date again replaces just
          that day while retaining reminder history. Maximum file size: 4 MiB.
        </p>
        <div
          className={`drop ${over ? 'over' : ''}`}
          onDragOver={(e) => {
            e.preventDefault();
            setOver(true);
          }}
          onDragLeave={() => setOver(false)}
          onDrop={(e) => {
            e.preventDefault();
            setOver(false);
            onUpload(e.dataTransfer.files?.[0]);
          }}
        >
          <button className="btn primary" onClick={() => fileRef.current?.click()} disabled={busy === 'upload'}>
            {busy === 'upload' ? (
              <>
                <span className="spinner" />
                Reading file…
              </>
            ) : (
              'Choose Hubstaff file'
            )}
          </button>
          <input
            ref={fileRef}
            type="file"
            accept=".csv,.xlsx,.xls"
            hidden
            onChange={(e) => {
              onUpload(e.target.files?.[0]);
              e.target.value = '';
            }}
          />
          <div className="file-name">
            {report ? `${report.sourceFile} · saved as ${fmtDate(report.reportDate)}` : 'or drag the .csv / .xlsx file onto this box'}
          </div>
        </div>

        {dash?.availableDates?.length > 1 && (
          <div className="date-switch">
            <label className="field" htmlFor="pick-date" style={{ marginBottom: 0 }}>
              Showing
            </label>
            <select
              id="pick-date"
              className="picker"
              value={viewDate || ''}
              onChange={(e) => onPickDate(e.target.value)}
            >
              {dash.availableDates.map((d) => (
                <option key={d} value={d}>
                  {fmtDate(d)}
                </option>
              ))}
            </select>
            <span className="hint" style={{ margin: 0 }}>
              {dash.availableDates.length} days stored
            </span>
          </div>
        )}
      </div>

      {!report ? (
        <div className="card empty">
          <h3>No report loaded yet</h3>
          <p>Once you load a file you’ll see who worked under {th.hoursThreshold} hours or below {th.activityThreshold}% activity.</p>
        </div>
      ) : (
        <>
          <div className="card">
            <span className="step-no">Step 2 · {fmtDate(report.reportDate)}</span>
            <h2>Activity for the day</h2>
            <p className="hint">
              Each bar is one person’s activity. The dashed line is the {th.activityThreshold}% standard — amber bars are
              below it or short on hours. Tap a bar to find that person in the list.
            </p>
            <DayStrip rows={rows} th={th} onPick={setHighlight} />
          </div>

          <div className="tiles">
            <div className="tile">
              <div className="n">{summary.members}</div>
              <div className="k">Members</div>
            </div>
            <div className="tile flag">
              <div className="n">{summary.flagged}</div>
              <div className="k">Below standard</div>
            </div>
            <div className="tile ok">
              <div className="n">{summary.sendable}</div>
              <div className="k">Ready to email</div>
            </div>
            <div className="tile">
              <div className="n">{summary.missingEmail}</div>
              <div className="k">Email missing</div>
            </div>
            <div className="tile">
              <div className="n">{summary.excluded}</div>
              <div className="k">No mail (skipped)</div>
            </div>
            <div className="tile">
              <div className="n">{summary.partlyExcluded ?? 0}</div>
              <div className="k">One mail only</div>
            </div>
            <div className="tile">
              <div className="n">{summary.alreadySent}</div>
              <div className="k">Already emailed</div>
            </div>
          </div>

          <div className="card">
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12, justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
              <div>
                <span className="step-no">Step 3</span>
                <h2 style={{ margin: 0 }}>Check the list</h2>
              </div>
              <div className="btn-row">
                <label className="switch">
                  <input type="checkbox" checked={onlyFlagged} onChange={(e) => setOnlyFlagged(e.target.checked)} />
                  Show only people below standard
                </label>
                <button className="btn ghost tiny" onClick={onClear}>
                  Delete this day
                </button>
              </div>
            </div>

            <div className="table-scroll">
              <table>
                <thead>
                  <tr>
                    <th>Member</th>
                    <th>Email address</th>
                    <th>Hours worked</th>
                    <th>Activity</th>
                    <th>Status</th>
                    <th>Skip efficiency mail</th>
                    <th>Skip hours mail</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {shown.map((r) => (
                    <Row
                      key={r.name}
                      r={r}
                      th={th}
                      highlighted={highlight === r.name}
                      onEmailChange={onEmailChange}
                      onToggleExclude={onToggleExclude}
                      onSendOne={onSendOne}
                    />
                  ))}
                  {!shown.length && (
                    <tr>
                      <td colSpan={8} style={{ textAlign: 'center', color: 'var(--slate)', padding: 26 }}>
                        Nobody is below standard for this day. Nothing to send.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>

          <div className="sendbar">
            <div className="note">
              {summary.activityPending + summary.hoursPending > 0 ? (
                <>
                  <strong>{summary.activityPending}</strong> efficiency ·{' '}
                  <strong>{summary.hoursPending}</strong> hours mail
                  {summary.activityPending + summary.hoursPending === 1 ? '' : 's'} ready. The two are sent
                  separately — you’ll see every message first.
                </>
              ) : summary.missingEmail > 0 ? (
                `${summary.missingEmail} flagged member${summary.missingEmail === 1 ? '' : 's'} still need an email address above.`
              ) : (
                'Nothing left to send for this day.'
              )}
            </div>
            <div className="btn-row">
              <button
                className="btn primary big"
                onClick={() => onSendKind('activity')}
                disabled={busy !== '' || summary.activityPending <= 0}
              >
                {busy === 'preview-activity' || busy === 'send-activity' ? (
                  <>
                    <span className="spinner" />
                    Working…
                  </>
                ) : (
                  `Send ${summary.activityPending} efficiency mail${summary.activityPending === 1 ? '' : 's'}`
                )}
              </button>
              <button
                className="btn primary big"
                onClick={() => onSendKind('hours')}
                disabled={busy !== '' || summary.hoursPending <= 0}
              >
                {busy === 'preview-hours' || busy === 'send-hours' ? (
                  <>
                    <span className="spinner" />
                    Working…
                  </>
                ) : (
                  `Send ${summary.hoursPending} hours mail${summary.hoursPending === 1 ? '' : 's'}`
                )}
              </button>
            </div>
          </div>
        </>
      )}
    </>
  );
}

/* signature element: one bar per member, threshold drawn across */
function DayStrip({ rows, th, onPick }) {
  const max = Math.max(60, ...rows.map((r) => r.activity));
  const linePct = (th.activityThreshold / max) * 100;
  return (
    <div className="strip-wrap">
      <div className="strip">
        <div className="track">
          <div className="strip-line" style={{ bottom: `${linePct}%` }}>
            <span>{th.activityThreshold}%</span>
          </div>
          {rows.map((r) => (
            <button
              key={r.name}
              className={`bar ${r.suppressed || r.exclude ? 'muted' : r.flagged ? 'low' : ''}`}
              style={{ height: `${Math.max((r.activity / max) * 100, 2)}%` }}
              title={`${r.name} — ${r.activity}% activity, ${r.timeText} hrs${
                r.suppressed || r.exclude ? ' (no email)' : ''
              }`}
              onClick={() => onPick(r.name)}
            >
              <span className="bar-label">{firstName(r.name).slice(0, 4)}</span>
            </button>
          ))}
        </div>
      </div>
      <div className="legend">
        <span>
          <i style={{ background: 'var(--ok)' }} />
          Meets standard
        </span>
        <span>
          <i style={{ background: 'var(--flag)' }} />
          Below {th.activityThreshold}% or under {th.hoursThreshold} hrs
        </span>
        <span>
          <i style={{ background: 'var(--mute)' }} />
          No email sent
        </span>
      </div>
    </div>
  );
}

function Row({ r, th, onEmailChange, onToggleExclude, onSendOne, highlighted }) {
  const [email, setEmail] = useState(r.email || '');
  const [saving, setSaving] = useState(false);
  useEffect(() => setEmail(r.email || ''), [r.email]);

  const hoursPct = Math.min((r.hours / 12) * 100, 100);
  const hoursTick = (th.hoursThreshold / 12) * 100;
  const actPct = Math.min(r.activity, 100);

  async function saveEmail() {
    if ((r.email || '') === email.trim() || !r.employeeId) return;
    setSaving(true);
    try {
      await onEmailChange(r.employeeId, { email: email.trim() });
    } finally {
      setSaving(false);
    }
  }

  return (
    <tr
      className={`${r.exclude ? 'excluded' : ''} ${r.flagged ? 'flagged' : ''}`}
      style={highlighted ? { outline: '2px solid var(--action)' } : undefined}
    >
      <td data-label="Member" className="who">
        {r.name}
      </td>
      <td data-label="Email">
        <input
          className={`mail-in ${r.missingEmail ? 'missing' : ''}`}
          type="email"
          placeholder="name@company.com"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          onBlur={saveEmail}
          onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
          disabled={saving || !r.employeeId}
        />
      </td>
      <td data-label="Hours">
        <div className={`num ${r.lowHours ? 'low' : ''}`}>{r.timeText}</div>
        <div className="gauge">
          <div className={`fill ${r.lowHours ? 'low' : ''}`} style={{ width: `${hoursPct}%` }} />
          <div className="tick" style={{ left: `${hoursTick}%` }} />
        </div>
      </td>
      <td data-label="Activity">
        <div className={`num ${r.lowActivity ? 'low' : ''}`}>{r.activity}%</div>
        <div className="gauge">
          <div className={`fill ${r.lowActivity ? 'low' : ''}`} style={{ width: `${actPct}%` }} />
          <div className="tick" style={{ left: `${th.activityThreshold}%` }} />
        </div>
      </td>
      <td data-label="Status">
        {r.lowHours && <span className="chip flag">Short hours</span>}
        {r.lowActivity && <span className="chip flag">Low activity</span>}
        {!r.flagged && <span className="chip ok">Meets standard</span>}
        {r.exclude && <span className="chip grey">Never emailed</span>}
        {!r.exclude && r.skippedActivity && <span className="chip grey">No efficiency mail</span>}
        {!r.exclude && r.skippedHours && <span className="chip grey">No hours mail</span>}
        {r.activityMailSent && <span className="chip sent">Efficiency mail sent {fmtWhen(r.activityMailSentAt)}</span>}
        {r.hoursMailSent && <span className="chip sent">Hours mail sent {fmtWhen(r.hoursMailSentAt)}</span>}
        {r.missingEmail && <span className="chip bad">Needs email</span>}
        {r.activityMailError && <span className="chip bad" title={r.activityMailError}>Efficiency: {r.activityMailError.slice(0, 40)}</span>}
        {r.hoursMailError && <span className="chip bad" title={r.hoursMailError}>Hours: {r.hoursMailError.slice(0, 40)}</span>}
      </td>
      <td data-label="Skip efficiency mail">
        <label className="switch">
          <input
            type="checkbox"
            checked={r.excludeActivity}
            disabled={!r.employeeId || r.exclude}
            title={r.exclude ? 'This person is never emailed at all.' : 'Never send the low-efficiency email'}
            onChange={(e) => onToggleExclude(r.employeeId, { excludeActivity: e.target.checked })}
          />
        </label>
      </td>
      <td data-label="Skip hours mail">
        <label className="switch">
          <input
            type="checkbox"
            checked={r.excludeHours}
            disabled={!r.employeeId || r.exclude}
            title={r.exclude ? 'This person is never emailed at all.' : 'Never send the short-hours email'}
            onChange={(e) => onToggleExclude(r.employeeId, { excludeHours: e.target.checked })}
          />
        </label>
      </td>
      <td data-label="">
        {r.sendableActivity && (
          <button
            className="btn ghost tiny"
            title="Send only the low-efficiency mail to this person"
            onClick={() => onSendOne(r.name, 'activity')}
          >
            {r.activityMailSent ? 'Resend eff.' : 'Send eff.'}
          </button>
        )}
        {r.sendableHours && (
          <button
            className="btn ghost tiny"
            title="Send only the short-hours mail to this person"
            onClick={() => onSendOne(r.name, 'hours')}
          >
            {r.hoursMailSent ? 'Resend hrs.' : 'Send hrs.'}
          </button>
        )}
      </td>
    </tr>
  );
}

/* ------------------------------------------------------------------ */
/* confirm modal                                                       */
/* ------------------------------------------------------------------ */
function ConfirmSend({ confirm, busy, onClose, onSend }) {
  return (
    <div className="veil" onClick={(e) => e.target === e.currentTarget && !busy && onClose()}>
      <div className="modal" role="dialog" aria-modal="true">
        <header>
          <h3>
            Send {confirm.previews.length} {confirm.kind === 'activity' ? 'efficiency' : 'hours'} mail
            {confirm.previews.length === 1 ? '' : 's'}
          </h3>
          <p style={{ margin: '6px 0 0', fontSize: 13, color: 'var(--slate)' }}>
            Review the reminder for each person{confirm.cc ? `, copied to ${confirm.cc}` : ''}. Only the{' '}
            {confirm.kind === 'activity' ? 'low-efficiency' : 'short-hours'} mail goes out now — the other one is
            sent separately from its own button.
          </p>
        </header>
        <div className="body">
          {confirm.previews.map((p) => (
            <div className="mailcard" key={p.email + p.name}>
              <div className="to">To: {p.email}</div>
              <div className="subj">{p.subject}</div>
              <pre>{p.text}</pre>
            </div>
          ))}
        </div>
        <footer>
          <button className="btn ghost" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button className="btn primary" onClick={onSend} disabled={busy}>
            {busy ? (
              <>
                <span className="spinner" />
                Sending…
              </>
            ) : (
              `Send now`
            )}
          </button>
        </footer>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* team tab                                                            */
/* ------------------------------------------------------------------ */
function TeamTab({ employees, onRefresh, say, onPatch }) {
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [adding, setAdding] = useState(false);
  const [q, setQ] = useState('');

  async function add() {
    if (!name.trim()) return say('Enter the member’s name exactly as it appears in Hubstaff.', 'bad');
    setAdding(true);
    try {
      await api('/api/employees', { method: 'POST', body: { name: name.trim(), email: email.trim() } });
      setName('');
      setEmail('');
      await onRefresh();
      say('Member added.');
    } catch (err) {
      say(err.message, 'bad');
    } finally {
      setAdding(false);
    }
  }

  async function remove(emp) {
    if (!window.confirm(`Remove ${emp.name} from the team list?`)) return;
    try {
      await api(`/api/employees/${emp._id}`, { method: 'DELETE' });
      await onRefresh();
      say(`${emp.name} removed.`);
    } catch (err) {
      say(err.message, 'bad');
    }
  }

  const list = employees.filter((e) => e.name.toLowerCase().includes(q.toLowerCase()));
  const missing = employees.filter((e) => !e.email && !e.exclude).length;
  const noEfficiency = employees.filter((e) => e.exclude || e.excludeActivity).length;
  const noHours = employees.filter((e) => e.exclude || e.excludeHours).length;

  return (
    <>
      <div className="card">
        <h2>Add a member</h2>
        <p className="hint">
          Write the name exactly as Hubstaff spells it — that’s how the daily file is matched to an email address.
        </p>
        <div className="grid2">
          <div>
            <label className="field" htmlFor="new-name">
              Name in Hubstaff
            </label>
            <input id="new-name" type="text" value={name} onChange={(e) => setName(e.target.value)} placeholder="Example Person" />
          </div>
          <div>
            <label className="field" htmlFor="new-email">
              Email address
            </label>
            <input id="new-email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="vibhuti@company.com" />
          </div>
        </div>
        <div className="btn-row" style={{ marginTop: 14 }}>
          <button className="btn primary" onClick={add} disabled={adding}>
            {adding ? 'Adding…' : 'Add member'}
          </button>
        </div>
      </div>

      <div className="card">
        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap', alignItems: 'center' }}>
          <div>
            <h2 style={{ margin: 0 }}>Team list</h2>
            <p className="hint" style={{ margin: '4px 0 0' }}>
              {employees.length} members{missing ? ` · ${missing} without an email address` : ' · all have emails'}
              {` · ${noEfficiency} skip the efficiency mail · ${noHours} skip the hours mail`}
            </p>
            <p className="hint" style={{ margin: '6px 0 0', maxWidth: 620 }}>
              The two middle switches are separate. Turning off the efficiency mail for someone still lets the
              short-hours mail reach them, and the other way round. <strong>Never email</strong> turns off both at
              once. Changes save as soon as you tick the box.
            </p>
          </div>
          <input type="text" placeholder="Search a name" value={q} onChange={(e) => setQ(e.target.value)} style={{ maxWidth: 220 }} />
        </div>

        <div className="table-scroll" style={{ marginTop: 14 }}>
          <table>
            <thead>
              <tr>
                <th>Name</th>
                <th>Email address</th>
                <th>No efficiency mail</th>
                <th>No hours mail</th>
                <th>Never email</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {list.map((emp) => (
                <TeamRow key={emp._id} emp={emp} onPatch={onPatch} onRemove={() => remove(emp)} />
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </>
  );
}

function TeamRow({ emp, onPatch, onRemove }) {
  const [email, setEmail] = useState(emp.email || '');
  const [name, setName] = useState(emp.name);
  useEffect(() => setEmail(emp.email || ''), [emp.email]);
  useEffect(() => setName(emp.name), [emp.name]);

  return (
    <tr className={emp.exclude ? 'excluded' : ''}>
      <td data-label="Name">
        <input
          type="text"
          value={name}
          onChange={(e) => setName(e.target.value)}
          onBlur={() => name.trim() && name !== emp.name && onPatch(emp._id, { name: name.trim() })}
        />
      </td>
      <td data-label="Email">
        <input
          className={`mail-in ${!emp.email && !emp.exclude ? 'missing' : ''}`}
          type="email"
          value={email}
          placeholder="name@company.com"
          onChange={(e) => setEmail(e.target.value)}
          onBlur={() => email.trim() !== (emp.email || '') && onPatch(emp._id, { email: email.trim() })}
          onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
        />
      </td>
      <td data-label="No efficiency mail">
        <label className="switch">
          <input
            type="checkbox"
            checked={Boolean(emp.excludeActivity)}
            disabled={emp.exclude}
            onChange={(e) => onPatch(emp._id, { excludeActivity: e.target.checked })}
          />
          {emp.exclude || emp.excludeActivity ? 'Never' : 'Sends'}
        </label>
      </td>
      <td data-label="No hours mail">
        <label className="switch">
          <input
            type="checkbox"
            checked={Boolean(emp.excludeHours)}
            disabled={emp.exclude}
            onChange={(e) => onPatch(emp._id, { excludeHours: e.target.checked })}
          />
          {emp.exclude || emp.excludeHours ? 'Never' : 'Sends'}
        </label>
      </td>
      <td data-label="Never email">
        <label className="switch">
          <input type="checkbox" checked={emp.exclude} onChange={(e) => onPatch(emp._id, { exclude: e.target.checked })} />
          {emp.exclude ? 'Skipped' : 'Included'}
        </label>
      </td>
      <td data-label="">
        <button className="btn danger tiny" onClick={onRemove}>
          Remove
        </button>
      </td>
    </tr>
  );
}

/* ------------------------------------------------------------------ */
/* rules tab                                                           */
/* ------------------------------------------------------------------ */
function RulesTab({ dash, status, say, onSaved }) {
  const th = dash?.thresholds || {};
  const [activity, setActivity] = useState(th.activityThreshold ?? 40);
  const [hours, setHours] = useState(th.hoursThreshold ?? 8.5);
  const [cc, setCc] = useState(th.ccEmails ?? '');
  const [testTo, setTestTo] = useState(status.mailFrom || '');
  const [check, setCheck] = useState(null);
  const [saving, setSaving] = useState(false);

  async function save() {
    setSaving(true);
    try {
      const d = await api('/api/settings', {
        method: 'PATCH',
        body: { activityThreshold: Number(activity), hoursThreshold: Number(hours), ccEmails: cc },
      });
      onSaved(d);
      say('Rules saved.');
    } catch (err) {
      say(err.message, 'bad');
    } finally {
      setSaving(false);
    }
  }

  async function runCheck() {
    setCheck('checking');
    try {
      const r = await api('/api/mail/check');
      setCheck(r.ok ? 'ok' : r.error);
    } catch (err) {
      setCheck(err.message);
    }
  }

  async function sendTest() {
    try {
      await api('/api/mail/test', { method: 'POST', body: { to: testTo } });
      say(`Test email sent to ${testTo}.`);
    } catch (err) {
      say(err.message, 'bad');
    }
  }

  return (
    <>
      <div className="card">
        <h2>When should someone get an email?</h2>
        <p className="hint">An email goes out if either rule is broken. Changing these updates the list straight away.</p>
        <div className="grid2">
          <div className="field-block">
            <label className="field" htmlFor="th-act">
              Minimum activity (%)
            </label>
            <input id="th-act" type="number" min="0" max="100" value={activity} onChange={(e) => setActivity(e.target.value)} />
          </div>
          <div className="field-block">
            <label className="field" htmlFor="th-hrs">
              Minimum hours per day
            </label>
            <input id="th-hrs" type="number" min="0" max="24" step="0.25" value={hours} onChange={(e) => setHours(e.target.value)} />
          </div>
          <div className="field-block">
            <label className="field" htmlFor="cc">
              Always copy these addresses (optional)
            </label>
            <input id="cc" type="text" value={cc} onChange={(e) => setCc(e.target.value)} placeholder="hr@company.com, manager@company.com" />
          </div>
        </div>
        <div className="btn-row">
          <button className="btn primary" onClick={save} disabled={saving}>
            {saving ? 'Saving…' : 'Save rules'}
          </button>
        </div>
      </div>

      <div className="card">
        <h2>Email account</h2>
        <p className="hint">
          Messages are sent from {status.mailFrom || 'the configured mail address'} through {status.smtp.host || 'your SMTP host'}.
        </p>
        <div className="btn-row" style={{ marginBottom: 14 }}>
          <button className="btn ghost" onClick={runCheck}>
            {check === 'checking' ? 'Checking…' : 'Check the connection'}
          </button>
          {check && check !== 'checking' && (
            <span className={`chip ${check === 'ok' ? 'ok' : 'bad'}`}>{check === 'ok' ? 'Connection works' : check}</span>
          )}
        </div>
        <div className="grid2">
          <div>
            <label className="field" htmlFor="test-to">
              Send a sample email to
            </label>
            <input id="test-to" type="email" value={testTo} onChange={(e) => setTestTo(e.target.value)} />
          </div>
          <div style={{ display: 'flex', alignItems: 'flex-end' }}>
            <button className="btn" onClick={sendTest}>
              Send sample
            </button>
          </div>
        </div>
      </div>

      <TemplateEditor say={say} thresholds={th} />
    </>
  );
}

/* ------------------------------------------------------------------ */
/* email template editor                                              */
/* ------------------------------------------------------------------ */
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
        Three versions are used, picked automatically from what the person missed. Edit the wording here — it is saved
        for everyone and used the next time you send.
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
        <div className="to">To: vibhuti@gatpsolutions.com</div>
        <div className="subj">{preview(subject)}</div>
        <pre>{preview(body)}</pre>
      </div>
    </div>
  );
}
