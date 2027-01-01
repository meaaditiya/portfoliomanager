import { useCallback, useEffect, useRef, useState } from 'react';

import '../ComponentsCSS/AdminBatchJobs.css';

const API_BASE = 'https://portfoliomanager-x896.onrender.com';

const STATUS_LABEL = {
  running: 'Running',
  success: 'Succeeded',
  failed: 'Failed',
  aborted: 'Aborted',
  skipped: 'Skipped'
};

const PRESETS = [
  { label: 'Every 10 minutes', cron: '*/10 * * * *' },
  { label: 'Every hour', cron: '0 * * * *' },
  { label: 'Daily at 02:00', cron: '0 2 * * *' },
  { label: 'Weekdays at 09:00', cron: '0 9 * * 1-5' },
  { label: 'Weekly on Monday', cron: '0 9 * * 1' },
  { label: 'Monthly on the 1st', cron: '30 3 1 * *' }
];

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const STRIP_SLOTS = 20;

const pad = (value) => String(value).padStart(2, '0');

const getToken = () => {
  try {
    return localStorage.getItem('token');
  } catch (error) {
    return null;
  }
};

const formatDuration = (ms) => {
  if (ms === null || ms === undefined) return '–';
  if (ms < 1000) return `${ms} ms`;
  const seconds = ms / 1000;
  if (seconds < 60) return `${seconds.toFixed(1)} s`;
  return `${Math.floor(seconds / 60)} min ${Math.round(seconds % 60)} s`;
};

const formatDateTime = (value) =>
  value
    ? new Date(value).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit' })
    : '–';

const formatRelative = (value) => {
  if (!value) return '';
  const diff = new Date(value).getTime() - Date.now();
  const minutes = Math.round(Math.abs(diff) / 60000);
  let text;
  if (minutes < 1) text = 'under a minute';
  else if (minutes < 60) text = `${minutes} min`;
  else if (minutes < 60 * 24) text = `${Math.round(minutes / 60)} h`;
  else text = `${Math.round(minutes / 1440)} d`;
  return diff >= 0 ? `in ${text}` : `${text} ago`;
};

const describeCron = (expression) => {
  const fields = String(expression || '').trim().split(/\s+/);
  if (fields.length !== 5) return expression;
  const [minute, hour, dayOfMonth, month, dayOfWeek] = fields;
  const numeric = (value) => /^\d+$/.test(value);
  const time = numeric(hour) && numeric(minute) ? `${pad(hour)}:${pad(minute)}` : null;

  if (/^\*\/\d+$/.test(minute) && hour === '*' && dayOfMonth === '*' && month === '*' && dayOfWeek === '*') {
    return `Every ${minute.slice(2)} minutes`;
  }
  if (numeric(minute) && hour === '*' && dayOfMonth === '*' && month === '*' && dayOfWeek === '*') {
    return Number(minute) === 0 ? 'Every hour' : `Every hour at :${pad(minute)}`;
  }
  if (numeric(minute) && /^\*\/\d+$/.test(hour) && dayOfMonth === '*' && month === '*' && dayOfWeek === '*') {
    return `Every ${hour.slice(2)} hours at :${pad(minute)}`;
  }
  if (time && dayOfMonth === '*' && month === '*' && dayOfWeek === '*') return `Daily at ${time}`;
  if (time && dayOfMonth === '*' && month === '*' && dayOfWeek === '1-5') return `Weekdays at ${time}`;
  if (time && dayOfMonth === '*' && month === '*' && numeric(dayOfWeek)) return `${WEEKDAYS[Number(dayOfWeek) % 7]}s at ${time}`;
  if (time && numeric(dayOfMonth) && month === '*' && dayOfWeek === '*') return `Monthly on day ${dayOfMonth} at ${time}`;
  return expression;
};

// Module-level, so its identity is stable across renders. The token is read
// from localStorage on every request, so a login or logout is picked up
// without remounting the component.
const api = async (path, options = {}) => {
  const headers = { 'Content-Type': 'application/json' };
  const token = getToken();
  if (token) headers.Authorization = `Bearer ${token}`;

  let response;
  try {
    response = await fetch(`${API_BASE}${path}`, {
      method: options.method || 'GET',
      headers,
      body: options.body ? JSON.stringify(options.body) : undefined
    });
  } catch (networkError) {
    throw new Error('Could not reach the server. Check your connection and try again.');
  }

  let data = null;
  try {
    data = await response.json();
  } catch (error) {
    data = null;
  }

  if (!response.ok) {
    const fallback = response.status === 401 || response.status === 403
      ? 'You are not signed in or not allowed to do this.'
      : `Request failed (${response.status})`;
    const failure = new Error((data && data.message) || fallback);
    failure.status = response.status;
    throw failure;
  }
  return data;
};

const usePolling = (callback, intervalMs, active = true) => {
  const saved = useRef(callback);
  useEffect(() => {
    saved.current = callback;
  });
  useEffect(() => {
    if (!active) return undefined;
    const id = setInterval(() => {
      if (document.visibilityState === 'visible') saved.current();
    }, intervalMs);
    return () => clearInterval(id);
  }, [intervalMs, active]);
};

const useEscape = (handler) => {
  const saved = useRef(handler);
  useEffect(() => {
    saved.current = handler;
  });
  useEffect(() => {
    const onKey = (event) => {
      if (event.key === 'Escape') saved.current();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);
};

function StatusBadge({ status }) {
  if (!status) return <span className="abj-badge abj-badge--none">Never run</span>;
  return <span className={`abj-badge abj-badge--${status}`}>{STATUS_LABEL[status] || status}</span>;
}

function RunStrip({ runs = [], onPick }) {
  const longest = Math.max(1, ...runs.map((run) => run.durationMs || 0));
  const empty = Math.max(0, STRIP_SLOTS - runs.length);

  return (
    <div className="abj-strip" role="list" aria-label="Most recent runs, oldest first">
      {Array.from({ length: empty }).map((_, index) => (
        <span key={`empty-${index}`} className="abj-tick abj-tick--empty" role="listitem" />
      ))}
      {runs.map((run) => {
        const runId = run.id || run._id;
        const share = run.status === 'running' ? 1 : (run.durationMs || 0) / longest;
        const height = 28 + Math.round(share * 72);
        return (
          <button
            key={runId}
            type="button"
            role="listitem"
            className={`abj-tick abj-tick--${run.status}`}
            style={{ height: `${height}%` }}
            title={`${STATUS_LABEL[run.status] || run.status} · ${formatDateTime(run.startedAt)} · ${formatDuration(run.durationMs)}`}
            aria-label={`${STATUS_LABEL[run.status] || run.status} run from ${formatDateTime(run.startedAt)}`}
            onClick={() => onPick(String(runId))}
          />
        );
      })}
    </div>
  );
}

function ConfirmDialog({ title, body, confirmLabel, danger, onConfirm, onCancel }) {
  const confirmRef = useRef(null);
  useEscape(onCancel);
  useEffect(() => {
    if (confirmRef.current) confirmRef.current.focus();
  }, []);

  return (
    <div className="abj-overlay abj-overlay--center" onMouseDown={onCancel}>
      <div className="abj-dialog" role="dialog" aria-modal="true" aria-labelledby="abj-confirm-title" onMouseDown={(event) => event.stopPropagation()}>
        <h3 id="abj-confirm-title" className="abj-dialog-title">{title}</h3>
        <p className="abj-dialog-text">{body}</p>
        <div className="abj-dialog-actions">
          <button type="button" className="abj-btn abj-btn--ghost" onClick={onCancel}>Cancel</button>
          <button type="button" ref={confirmRef} className={`abj-btn ${danger ? 'abj-btn--danger' : 'abj-btn--primary'}`} onClick={onConfirm}>
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}

function ScheduleDialog({ job, onSave, onReset, onCancel, saving }) {
  const [cron, setCron] = useState(job.cron);
  const [enabled, setEnabled] = useState(job.enabled);
  const fieldCount = cron.trim().split(/\s+/).filter(Boolean).length;
  const looksValid = fieldCount === 5;
  const inputRef = useRef(null);

  useEscape(onCancel);
  useEffect(() => {
    if (inputRef.current) inputRef.current.focus();
  }, []);

  return (
    <div className="abj-overlay abj-overlay--center" onMouseDown={onCancel}>
      <div className="abj-dialog abj-dialog--wide" role="dialog" aria-modal="true" aria-labelledby="abj-schedule-title" onMouseDown={(event) => event.stopPropagation()}>
        <h3 id="abj-schedule-title" className="abj-dialog-title">Schedule for {job.name}</h3>
        <p className="abj-dialog-text">Times follow the server clock. Changes apply immediately.</p>

        <div className="abj-presets">
          {PRESETS.map((preset) => (
            <button
              key={preset.cron}
              type="button"
              className={`abj-chip ${cron.trim() === preset.cron ? 'abj-chip--active' : ''}`}
              onClick={() => setCron(preset.cron)}
            >
              {preset.label}
            </button>
          ))}
        </div>

        <label className="abj-field">
          <span className="abj-field-label">Cron expression</span>
          <input
            ref={inputRef}
            className="abj-input"
            value={cron}
            onChange={(event) => setCron(event.target.value)}
            spellCheck="false"
            placeholder="minute hour day-of-month month day-of-week"
          />
          <span className={`abj-field-hint ${looksValid ? '' : 'abj-field-hint--error'}`}>
            {looksValid ? describeCron(cron.trim()) : 'Use five fields: minute, hour, day of month, month, day of week.'}
          </span>
        </label>

        <label className="abj-check">
          <input type="checkbox" checked={enabled} onChange={(event) => setEnabled(event.target.checked)} />
          <span>Run on this schedule</span>
        </label>

        <div className="abj-dialog-actions abj-dialog-actions--split">
          <button type="button" className="abj-btn abj-btn--ghost" onClick={onReset} disabled={saving}>
            Restore default ({describeCron(job.defaultCron)})
          </button>
          <div className="abj-dialog-actions">
            <button type="button" className="abj-btn abj-btn--ghost" onClick={onCancel}>Cancel</button>
            <button type="button" className="abj-btn abj-btn--primary" disabled={!looksValid || saving} onClick={() => onSave(cron.trim(), enabled)}>
              {saving ? 'Saving' : 'Save schedule'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

function RunDetail({ run }) {
  const logRef = useRef(null);

  useEffect(() => {
    if (run && run.status === 'running' && logRef.current) {
      logRef.current.scrollTop = logRef.current.scrollHeight;
    }
  }, [run]);

  if (!run) return <p className="abj-empty">Select a run to see what happened.</p>;

  return (
    <div className="abj-detail">
      <div className="abj-detail-head">
        <StatusBadge status={run.status} />
        <span className="abj-detail-when">{formatDateTime(run.startedAt)}</span>
      </div>

      <dl className="abj-facts">
        <div><dt>Started by</dt><dd>{run.trigger === 'manual' ? `Manually by ${run.triggeredBy}` : 'Schedule'}</dd></div>
        <div><dt>Duration</dt><dd>{run.status === 'running' ? 'In progress' : formatDuration(run.durationMs)}</dd></div>
        <div><dt>Processed</dt><dd>{run.processed}</dd></div>
        <div><dt>Succeeded</dt><dd>{run.succeeded}</dd></div>
        <div><dt>Failed</dt><dd>{run.failed}</dd></div>
        <div><dt>Ended</dt><dd>{formatDateTime(run.endedAt)}</dd></div>
      </dl>

      {run.abortRequested && run.status === 'running' && <p className="abj-note">Abort requested by {run.abortRequestedBy}. The job stops at its next safe point.</p>}
      {run.error && <p className="abj-error-block">{run.error}</p>}

      {run.result && (
        <details className="abj-result">
          <summary>Result</summary>
          <pre>{JSON.stringify(run.result, null, 2)}</pre>
        </details>
      )}

      <h4 className="abj-subhead">Log</h4>
      <ol className="abj-log" ref={logRef}>
        {(run.logs || []).length === 0 && <li className="abj-log-empty">No log lines yet.</li>}
        {(run.logs || []).map((line, index) => (
          <li key={index} className={`abj-log-line abj-log-line--${line.level}`}>
            <time>{new Date(line.at).toLocaleTimeString()}</time>
            <span>{line.message}</span>
          </li>
        ))}
      </ol>
    </div>
  );
}

function RunDrawer({ jobKey, jobName, initialRunId, canAct, onAbort, onClose }) {
  const [runs, setRuns] = useState([]);
  const [selectedId, setSelectedId] = useState(initialRunId || null);
  const [detail, setDetail] = useState(null);
  const [error, setError] = useState(null);
  const selectedRef = useRef(selectedId);

  useEscape(onClose);

  useEffect(() => {
    selectedRef.current = selectedId;
  }, [selectedId]);

  const loadRuns = useCallback(async () => {
    try {
      const data = await api(`/api/admin/job-runs?jobKey=${encodeURIComponent(jobKey)}&limit=25`);
      const list = data.runs || [];
      setRuns(list);
      setError(null);
      setSelectedId((current) => current || (list[0] ? String(list[0]._id) : null));
    } catch (failure) {
      setError(failure.message);
    }
  }, [jobKey]);

  const loadDetail = useCallback(async () => {
    const requested = selectedId;
    if (!requested) return;
    try {
      const data = await api(`/api/admin/job-runs/${requested}`);
      // Ignore responses that arrive after the user picked another run.
      if (selectedRef.current === requested) setDetail(data);
    } catch (failure) {
      setError(failure.message);
    }
  }, [selectedId]);

  useEffect(() => {
    loadRuns();
  }, [loadRuns]);

  useEffect(() => {
    setDetail(null);
    loadDetail();
  }, [loadDetail]);

  usePolling(loadRuns, 4000);
  usePolling(loadDetail, 1500, Boolean(detail && detail.status === 'running'));

  return (
    <div className="abj-overlay abj-overlay--right" onMouseDown={onClose}>
      <aside className="abj-drawer" role="dialog" aria-modal="true" aria-label={`Run logs for ${jobName}`} onMouseDown={(event) => event.stopPropagation()}>
        <header className="abj-drawer-head">
          <div>
            <h3 className="abj-drawer-title">{jobName}</h3>
            <p className="abj-drawer-sub">Run history and logs</p>
          </div>
          <div className="abj-drawer-tools">
            {canAct && detail && detail.status === 'running' && (
              <button type="button" className="abj-btn abj-btn--danger" onClick={() => onAbort(detail)}>Abort run</button>
            )}
            <button type="button" className="abj-btn abj-btn--ghost" onClick={onClose}>Close</button>
          </div>
        </header>

        {error && <p className="abj-error-block">{error}</p>}

        <div className="abj-drawer-body">
          <ul className="abj-runlist">
            {runs.length === 0 && <li className="abj-empty">No runs recorded yet.</li>}
            {runs.map((run) => {
              const id = String(run._id);
              return (
                <li key={id}>
                  <button type="button" className={`abj-runitem ${id === selectedId ? 'abj-runitem--active' : ''}`} onClick={() => setSelectedId(id)}>
                    <span className={`abj-dot abj-dot--${run.status}`} />
                    <span className="abj-runitem-main">
                      <span className="abj-runitem-time">{formatDateTime(run.startedAt)}</span>
                      <span className="abj-runitem-meta">{STATUS_LABEL[run.status] || run.status} · {run.status === 'running' ? 'in progress' : formatDuration(run.durationMs)}</span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
          <RunDetail run={detail} />
        </div>
      </aside>
    </div>
  );
}

function JobRow({ job, busy, canAct, onRun, onSchedule, onToggle, onLogs, onAbort, onPickRun }) {
  return (
    <li className={`abj-job ${job.enabled ? '' : 'abj-job--paused'}`}>
      <div className="abj-job-main">
        <div className="abj-job-title">
          <h3 className="abj-job-name">{job.name}</h3>
          {job.running && <span className="abj-badge abj-badge--running">Running</span>}
          {!job.enabled && <span className="abj-badge abj-badge--paused">Paused</span>}
        </div>
        <p className="abj-job-desc">{job.description}</p>
      </div>

      <div className="abj-job-schedule">
        <p className="abj-job-cadence">{describeCron(job.cron)}</p>
        <p className="abj-job-sub">
          {job.enabled && job.nextRunAt ? `Next ${formatRelative(job.nextRunAt)}` : 'Not scheduled'}
        </p>
        <p className="abj-job-cron">{job.cron}</p>
      </div>

      <div className="abj-job-history">
        <RunStrip runs={job.recent || []} onPick={(runId) => onPickRun(job, runId)} />
        <p className="abj-job-sub">
          {job.lastRunAt ? (
            <>
              <StatusBadge status={job.lastStatus} /> {formatRelative(job.lastRunAt)} · {formatDuration(job.lastDurationMs)}
            </>
          ) : (
            'No runs yet'
          )}
        </p>
      </div>

      <div className="abj-job-actions">
        {job.running ? (
          <button type="button" className="abj-btn abj-btn--danger" disabled={!canAct || busy} onClick={() => onAbort(job)}>Abort</button>
        ) : (
          <button type="button" className="abj-btn abj-btn--primary" disabled={!canAct || busy} onClick={() => onRun(job)}>Run now</button>
        )}
        <button type="button" className="abj-btn abj-btn--ghost" onClick={() => onLogs(job)}>Logs</button>
        <button type="button" className="abj-btn abj-btn--ghost" disabled={!canAct || busy} onClick={() => onSchedule(job)}>Schedule</button>
        <button type="button" className="abj-btn abj-btn--ghost" disabled={!canAct || busy} onClick={() => onToggle(job)}>
          {job.enabled ? 'Pause' : 'Resume'}
        </button>
      </div>
    </li>
  );
}

function HistoryTab({ jobs, onOpen }) {
  const [filters, setFilters] = useState({ jobKey: '', status: '' });
  const [page, setPage] = useState(1);
  const [data, setData] = useState({ runs: [], total: 0, pages: 1 });
  const [error, setError] = useState(null);

  const load = useCallback(async () => {
    const query = new URLSearchParams({ page: String(page), limit: '20' });
    if (filters.jobKey) query.set('jobKey', filters.jobKey);
    if (filters.status) query.set('status', filters.status);
    try {
      const result = await api(`/api/admin/job-runs?${query.toString()}`);
      setData({ runs: [], total: 0, pages: 1, ...result });
      setError(null);
    } catch (failure) {
      setError(failure.message);
    }
  }, [filters, page]);

  useEffect(() => {
    load();
  }, [load]);

  usePolling(load, 6000);

  const changeFilter = (name, value) => {
    setPage(1);
    setFilters((current) => ({ ...current, [name]: value }));
  };

  return (
    <section aria-label="Run history">
      <div className="abj-filters">
        <label className="abj-field abj-field--inline">
          <span className="abj-field-label">Job</span>
          <select className="abj-input" value={filters.jobKey} onChange={(event) => changeFilter('jobKey', event.target.value)}>
            <option value="">All jobs</option>
            {jobs.map((job) => <option key={job.key} value={job.key}>{job.name}</option>)}
          </select>
        </label>
        <label className="abj-field abj-field--inline">
          <span className="abj-field-label">Result</span>
          <select className="abj-input" value={filters.status} onChange={(event) => changeFilter('status', event.target.value)}>
            <option value="">Any result</option>
            {Object.keys(STATUS_LABEL).map((status) => <option key={status} value={status}>{STATUS_LABEL[status]}</option>)}
          </select>
        </label>
        <p className="abj-filters-count">{data.total} run{data.total === 1 ? '' : 's'}</p>
      </div>

      {error && <p className="abj-error-block">{error}</p>}

      <div className="abj-table-wrap">
        <table className="abj-table">
          <thead>
            <tr>
              <th>Job</th>
              <th>Result</th>
              <th>Started</th>
              <th>Duration</th>
              <th>Processed</th>
              <th>Started by</th>
            </tr>
          </thead>
          <tbody>
            {data.runs.length === 0 && (
              <tr><td colSpan="6" className="abj-empty">No runs match these filters.</td></tr>
            )}
            {data.runs.map((run) => (
              <tr key={run._id} className="abj-table-row" onClick={() => onOpen(run.jobKey, run.jobName || run.jobKey, String(run._id))}>
                <td>{run.jobName || run.jobKey}</td>
                <td><StatusBadge status={run.status} /></td>
                <td>{formatDateTime(run.startedAt)}</td>
                <td>{run.status === 'running' ? 'In progress' : formatDuration(run.durationMs)}</td>
                <td>{run.processed}{run.failed ? ` (${run.failed} failed)` : ''}</td>
                <td>{run.trigger === 'manual' ? run.triggeredBy : 'Schedule'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="abj-pager">
        <button type="button" className="abj-btn abj-btn--ghost" disabled={page <= 1} onClick={() => setPage((current) => current - 1)}>Previous</button>
        <span>Page {data.page || page} of {data.pages || 1}</span>
        <button type="button" className="abj-btn abj-btn--ghost" disabled={page >= (data.pages || 1)} onClick={() => setPage((current) => current + 1)}>Next</button>
      </div>
    </section>
  );
}

function OtpTab({ canAct, notify }) {
  const [state, setState] = useState({ items: [], config: null });
  const [error, setError] = useState(null);
  const [, setTick] = useState(0);

  const load = useCallback(async () => {
    try {
      const result = await api('/api/admin/otp-throttle');
      setState({ items: [], config: null, ...result });
      setError(null);
    } catch (failure) {
      setError(failure.message);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  usePolling(load, 8000);
  usePolling(() => setTick((value) => value + 1), 1000);

  const unlock = async (email) => {
    try {
      await api('/api/admin/otp-throttle/unlock', { method: 'POST', body: { email } });
      notify(`${email} can request codes again`, 'success');
      load();
    } catch (failure) {
      notify(failure.message, 'error');
    }
  };

  const { config } = state;
  const maxAttempts = config ? config.maxAttempts : 3;

  return (
    <section aria-label="OTP request limits">
      {config && (
        <p className="abj-rule">
          Each email may request {config.maxAttempts} codes. The next request after that is refused for {config.lockMinutes} minutes.
          Every {config.decayMinutes} idle minutes the counter drops by one.
        </p>
      )}
      {error && <p className="abj-error-block">{error}</p>}

      <div className="abj-table-wrap">
        <table className="abj-table">
          <thead>
            <tr>
              <th>Email</th>
              <th>Requests used</th>
              <th>State</th>
              <th>Last request</th>
              <th>Form</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {state.items.length === 0 && (
              <tr><td colSpan="6" className="abj-empty">No email has an active OTP counter right now.</td></tr>
            )}
            {state.items.map((item) => {
              const remaining = item.lockedUntil ? Math.max(0, Math.ceil((new Date(item.lockedUntil).getTime() - Date.now()) / 1000)) : 0;
              return (
                <tr key={item.email}>
                  <td>{item.email}</td>
                  <td>
                    <span className="abj-pips" aria-label={`${item.attemptCount} of ${maxAttempts}`}>
                      {Array.from({ length: maxAttempts }).map((_, index) => (
                        <span key={index} className={`abj-pip ${index < item.attemptCount ? 'abj-pip--used' : ''}`} />
                      ))}
                    </span>
                  </td>
                  <td>
                    {remaining > 0 ? (
                      <span className="abj-badge abj-badge--failed">Locked {Math.floor(remaining / 60)}:{pad(remaining % 60)}</span>
                    ) : (
                      <span className="abj-badge abj-badge--success">Open</span>
                    )}
                  </td>
                  <td>{formatRelative(item.lastAttemptAt)}</td>
                  <td>{(item.lastPurpose || '').replace('_verification', '').replace(/_/g, ' ')}</td>
                  <td className="abj-cell-action">
                    <button type="button" className="abj-btn abj-btn--ghost" disabled={!canAct} onClick={() => unlock(item.email)}>Reset</button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}

export default function AdminBatchJobs({ canManage = true }) {
  const [tab, setTab] = useState('jobs');
  const [jobs, setJobs] = useState([]);
  const [summary, setSummary] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [busyKey, setBusyKey] = useState(null);
  const [drawer, setDrawer] = useState(null);
  const [scheduleJob, setScheduleJob] = useState(null);
  const [confirm, setConfirm] = useState(null);
  const [toasts, setToasts] = useState([]);

  const notify = useCallback((message, tone = 'info') => {
    const id = `${Date.now()}-${Math.random()}`;
    setToasts((current) => [...current, { id, message, tone }]);
    setTimeout(() => setToasts((current) => current.filter((toast) => toast.id !== id)), 4500);
  }, []);

  const loadJobs = useCallback(async () => {
    try {
      const data = await api('/api/admin/jobs');
      setJobs(data.jobs || []);
      setSummary(data.summary || null);
      setError(null);
    } catch (failure) {
      setError(failure.message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadJobs();
  }, [loadJobs]);

  usePolling(loadJobs, 4000);

  const perform = async (job, work, successMessage) => {
    setBusyKey(job.key);
    try {
      await work();
      notify(successMessage, 'success');
      await loadJobs();
    } catch (failure) {
      notify(failure.message, 'error');
    } finally {
      setBusyKey(null);
    }
  };

  const runNow = (job) =>
    setConfirm({
      title: `Run ${job.name} now?`,
      body: 'It runs once, outside its normal schedule, and the schedule stays as it is.',
      confirmLabel: 'Run now',
      onConfirm: async () => {
        setConfirm(null);
        await perform(job, async () => {
          const result = await api(`/api/admin/jobs/${job.key}/run`, { method: 'POST' });
          setDrawer({ jobKey: job.key, jobName: job.name, runId: result && result.runId ? String(result.runId) : null });
        }, `${job.name} started`);
      }
    });

  const abortRun = ({ runId, name }) => {
    if (!runId) {
      notify('No running run found to abort', 'error');
      return;
    }
    setConfirm({
      title: `Abort ${name}?`,
      body: 'The job stops at its next safe point. Work already done is kept.',
      confirmLabel: 'Abort run',
      danger: true,
      onConfirm: async () => {
        setConfirm(null);
        try {
          await api(`/api/admin/job-runs/${runId}/abort`, { method: 'POST' });
          notify('Abort requested', 'success');
          loadJobs();
        } catch (failure) {
          notify(failure.message, 'error');
        }
      }
    });
  };

  const toggle = (job) =>
    perform(
      job,
      () => api(`/api/admin/jobs/${job.key}/${job.enabled ? 'pause' : 'resume'}`, { method: 'POST' }),
      job.enabled ? `${job.name} paused` : `${job.name} resumed`
    );

  const saveSchedule = async (cron, enabled) => {
    const job = scheduleJob;
    setBusyKey(job.key);
    try {
      await api(`/api/admin/jobs/${job.key}/schedule`, { method: 'PUT', body: { cron, enabled } });
      notify('Schedule saved', 'success');
      setScheduleJob(null);
      await loadJobs();
    } catch (failure) {
      notify(failure.message, 'error');
    } finally {
      setBusyKey(null);
    }
  };

  const resetSchedule = async () => {
    const job = scheduleJob;
    setBusyKey(job.key);
    try {
      await api(`/api/admin/jobs/${job.key}/reset-schedule`, { method: 'POST' });
      notify('Default schedule restored', 'success');
      setScheduleJob(null);
      await loadJobs();
    } catch (failure) {
      notify(failure.message, 'error');
    } finally {
      setBusyKey(null);
    }
  };

  const openLogs = (job) => setDrawer({ jobKey: job.key, jobName: job.name, runId: null });
  const openRun = (job, runId) => setDrawer({ jobKey: job.key, jobName: job.name, runId });

  return (
    <div className="abj-root">
      <header className="abj-header">
        <div>
          <h2 className="abj-title">Batch jobs</h2>
          <p className="abj-lede">
            {summary
              ? `${summary.total} jobs, ${summary.enabled} on a schedule, ${summary.running} running now, ${summary.failedLast24h} failed in the last 24 hours.`
              : 'Loading job status.'}
          </p>
        </div>
        <button type="button" className="abj-btn abj-btn--ghost" onClick={loadJobs}>Refresh</button>
      </header>

      <nav className="abj-tabs" role="tablist" aria-label="Batch job sections">
        {[
          ['jobs', 'Jobs'],
          ['history', 'Run history'],
          ['otp', 'OTP limits']
        ].map(([id, label]) => (
          <button key={id} type="button" role="tab" aria-selected={tab === id} className={`abj-tab ${tab === id ? 'abj-tab--active' : ''}`} onClick={() => setTab(id)}>
            {label}
          </button>
        ))}
      </nav>

      {!canManage && <p className="abj-note">You can view jobs and logs. Running, scheduling and aborting need a super admin.</p>}
      {error && <p className="abj-error-block">{error}</p>}

      {tab === 'jobs' && (
        <section aria-label="Jobs">
          {loading && <p className="abj-empty">Loading jobs</p>}
          {!loading && jobs.length === 0 && !error && <p className="abj-empty">No jobs are registered. Check that the backend started the job scheduler.</p>}
          <ul className="abj-jobs">
            {jobs.map((job) => (
              <JobRow
                key={job.key}
                job={job}
                busy={busyKey === job.key}
                canAct={canManage}
                onRun={runNow}
                onSchedule={setScheduleJob}
                onToggle={toggle}
                onLogs={openLogs}
                onAbort={(target) => abortRun({ runId: target.runningRunId, name: target.name })}
                onPickRun={openRun}
              />
            ))}
          </ul>
        </section>
      )}

      {tab === 'history' && (
        <HistoryTab jobs={jobs} onOpen={(jobKey, jobName, runId) => setDrawer({ jobKey, jobName, runId })} />
      )}

      {tab === 'otp' && <OtpTab canAct={canManage} notify={notify} />}

      {drawer && (
        <RunDrawer
          key={`${drawer.jobKey}-${drawer.runId || 'latest'}`}
          jobKey={drawer.jobKey}
          jobName={drawer.jobName}
          initialRunId={drawer.runId}
          canAct={canManage}
          onAbort={(run) => abortRun({ runId: run._id, name: run.jobName || drawer.jobName })}
          onClose={() => setDrawer(null)}
        />
      )}

      {scheduleJob && (
        <ScheduleDialog
          job={scheduleJob}
          saving={busyKey === scheduleJob.key}
          onSave={saveSchedule}
          onReset={resetSchedule}
          onCancel={() => setScheduleJob(null)}
        />
      )}

      {confirm && <ConfirmDialog {...confirm} onCancel={() => setConfirm(null)} />}

      <div className="abj-toasts" role="status" aria-live="polite">
        {toasts.map((toast) => (
          <p key={toast.id} className={`abj-toast abj-toast--${toast.tone}`}>{toast.message}</p>
        ))}
      </div>
    </div>
  );
}