import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { Link, Route, Routes, useNavigate, useParams } from 'react-router-dom';
import { api, loadSession, saveSession, type Session } from './api';
import { FeePayment, Register } from './register';

const DESKS = [
  { email: 'candidate@demo.local', role: 'candidate', title: 'Candidate', detail: 'Application, fee, admit card, and result' },
  { email: 'admin@demo.local', role: 'admin', title: 'Board secretariat', detail: 'Allocation, admit cards, and the answer key' },
  { email: 'helpdesk@demo.local', role: 'helpdesk', title: 'Helpdesk', detail: 'Look up one candidate’s card and marks' },
  { email: 'hub@demo.local', role: 'hub', title: 'Scanning hub', detail: 'Sheet upload and batch status' },
  { email: 'reviewer@demo.local', role: 'reviewer', title: 'Sheet review', detail: 'Unreadable and corrupt answer sheets' },
  { email: 'department@demo.local', role: 'department', title: 'Recruiting department', detail: 'Signed notices from the board' },
] as const;

const ROLE_TITLE: Record<string, string> = Object.fromEntries(DESKS.map((desk) => [desk.role, desk.title]));

const FIELD_LABELS: Record<string, string> = {
  candidateName: 'Candidate',
  centre: 'Centre',
  shift: 'Shift',
  rollNumber: 'Roll number',
  examId: 'Exam',
  rank: 'Rank',
  normalised: 'Marks',
  marks: 'Marks',
  normalisation: 'Normalisation',
  raw: 'Raw marks',
  wrongCount: 'Wrong answers',
  before: 'Before',
  after: 'After',
  text: 'Explanation',
  keyVersion: 'Answer key',
  normVersion: 'Normalisation',
  revision: 'Revision',
  reason: 'Reason',
  publishAt: 'Publishes at',
  valid: 'Validity',
  status: 'Status',
  centreId: 'Centre',
  shiftId: 'Shift',
  seatNo: 'Seat',
  error: 'Error',
  runId: 'Run',
  candidates: 'Candidates',
  queued: 'Queued',
  traceId: 'Trace',
  keyId: 'Key',
  version: 'Version',
  duplicate: 'Duplicate',
  applicationId: 'Application',
  count: 'Count',
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasVisibleFields(data: unknown, omit: string[]): boolean {
  if (!isRecord(data)) return false;
  return Object.keys(data).some((key) => !omit.includes(key));
}

function fieldLabel(key: string): string {
  if (FIELD_LABELS[key]) return FIELD_LABELS[key];
  const spaced = key.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ');
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

function formatScalar(key: string, value: unknown): { text: string; tone?: 'good' | 'bad' } {
  if (value == null || value === '') return { text: '—' };
  if (typeof value === 'boolean') {
    if (key === 'valid') return { text: value ? 'Valid' : 'Not valid', tone: value ? 'good' : 'bad' };
    return { text: value ? 'Yes' : 'No' };
  }
  if (typeof value === 'number') return { text: String(value) };
  const text = String(value);
  if (/^\d{4}-\d{2}-\d{2}T/.test(text)) {
    const date = new Date(text);
    if (!Number.isNaN(date.getTime())) {
      return { text: date.toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' }) };
    }
  }
  return { text };
}

function FieldCards({ data, omit = [] }: { data: unknown; omit?: string[] }) {
  if (Array.isArray(data)) {
    if (data.length === 0) return <p className="muted">None</p>;
    if (data.every((item) => !isRecord(item) && !Array.isArray(item))) {
      return <p className="kv-value">{data.map((item) => formatScalar('', item).text).join(', ')}</p>;
    }
    return (
      <div className="kv-stack">
        {data.map((item, index) => (
          <div key={index} className="kv-group">
            <FieldCards data={item} omit={omit} />
          </div>
        ))}
      </div>
    );
  }
  if (!isRecord(data)) {
    return <p className="kv-value">{formatScalar('', data).text}</p>;
  }
  const entries = Object.entries(data).filter(([key]) => !omit.includes(key));
  if (entries.length === 0) return <p className="muted">Nothing recorded.</p>;
  return (
    <div className="kv-grid">
      {entries.map(([key, value]) => {
        const nested = isRecord(value) || Array.isArray(value);
        const shown = nested ? null : formatScalar(key, value);
        return (
          <article key={key} className={nested ? 'kv-card wide' : 'kv-card'}>
            <p className="kicker">{fieldLabel(key)}</p>
            {nested
              ? <FieldCards data={value} omit={omit} />
              : <p className={shown?.tone ? `kv-value ${shown.tone}` : 'kv-value'}>{shown?.text}</p>}
          </article>
        );
      })}
    </div>
  );
}

export function App() {
  const [session, setSession] = useState<Session | null>(loadSession());
  function signOut() {
    saveSession(null);
    setSession(null);
  }
  return (
    <Routes>
      <Route path="/qr/:token" element={<QrPage />} />
      <Route path="/forgot-password" element={<ForgotPassword />} />
      <Route path="/register" element={<Register />} />
      <Route path="/pay" element={<FeePayment onLogin={setSession} />} />
      <Route path="*" element={session ? (
        <BoardFrame
          notice={`${ROLE_TITLE[session.role] ?? session.role} desk · ${session.email}`}
          actions={<button className="ghost" onClick={signOut}>Sign out</button>}
        >
          <Home session={session} />
        </BoardFrame>
      ) : <Login onLogin={setSession} />} />
    </Routes>
  );
}

function BoardFrame({ notice, actions, children }: { notice: string; actions?: ReactNode; children: ReactNode }) {
  return (
    <div className="board">
      <div className="tricolor" aria-hidden="true"><span /><span /><span /></div>
      <header className="mast">
        <div className="brand">
          <Seal />
          <div>
            <p className="eyebrow">Government of Saptagiri</p>
            <h1>Saptagiri State Recruitment Board</h1>
            <p className="portal-name">ParikshaHub · Combined Recruitment Examination</p>
          </div>
        </div>
        <nav className="mast-nav">
          <Link to="/">Portal</Link>
          <Link to="/qr/demo">Verify admit card</Link>
          {actions}
        </nav>
      </header>
      <p className="ticker">{notice}</p>
      <main className="board-main">{children}</main>
      <footer className="board-foot">
        <p>Saptagiri State Recruitment Board. Admit cards and results on this portal are the only official copies.</p>
        <p>A QR check confirms that one card. It is not a list of candidates.</p>
      </footer>
    </div>
  );
}

function Seal() {
  return (
    <svg className="seal" viewBox="0 0 72 72" aria-hidden="true">
      <circle cx="36" cy="36" r="34" fill="#0c2340" stroke="#c4a35a" strokeWidth="3" />
      <circle cx="36" cy="36" r="27" fill="none" stroke="#c4a35a" strokeWidth="1" />
      <path d="M36 16v8M28 40h16M24 46h24" stroke="#f4efe4" strokeWidth="1.6" />
      <path d="M22 34c4-8 10-12 14-12s10 4 14 12" fill="none" stroke="#f4efe4" strokeWidth="1.6" />
      <text x="36" y="60" textAnchor="middle" fill="#c4a35a" fontSize="8" fontFamily="Georgia, serif">SSRB</text>
    </svg>
  );
}

function failedSignIn(err: unknown): string {
  const status = typeof err === 'object' && err && 'status' in err ? Number((err as { status: number }).status) : 0;
  if (status === 400 || status === 401 || status === 404) return 'Wrong username or password';
  return err instanceof Error ? err.message : 'Sign-in failed';
}

function ExamIntro() {
  return (
    <section className="panel notice-card">
      <p className="kicker">Current examination</p>
      <h2>Combined Recruitment Examination</h2>
      <p>One application covers the post you choose. The board allocates a centre and shift, issues an admit card, scores the OMR sheet, and publishes the result on this portal.</p>
      <ul className="facts">
        <li>Fee ₹500, or ₹0 for a woman candidate, a Scheduled Caste or Scheduled Tribe candidate, a person with disability, or a family income at or below ₹2,50,000.</li>
        <li>Three district preferences. A ground-floor seat is held for candidates who need one.</li>
        <li>Admit card carries the centre, shift, and a QR code anyone can check.</li>
        <li>Marks follow the published answer key. A revision is explained, not edited in silence.</li>
      </ul>
    </section>
  );
}

function Login({ onLogin }: { onLogin: (session: Session) => void }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function signIn(event: FormEvent) {
    event.preventDefault();
    setError('');
    setBusy(true);
    try {
      const body = await api('payments', '/login', {
        method: 'POST',
        body: JSON.stringify({ email, password }),
      });
      const session = { token: body.token, role: body.role, email: body.email, applicantId: body.applicantId };
      saveSession(session);
      onLogin(session);
    } catch (err) {
      setError(failedSignIn(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <BoardFrame notice="Combined Recruitment Examination · fee ₹500, or a full waiver · results open at the announced minute for every candidate together">
      <div className="login-wrap">
        <ExamIntro />
        <section className="panel desk-card">
          <p className="kicker">Registered desks</p>
          <h2>Sign in</h2>
          <p className="muted">Use the email issued for your desk.</p>
          <form onSubmit={signIn}>
            <label>Username<input value={email} autoComplete="username" onChange={(event) => setEmail(event.target.value)} /></label>
            <label>Password<input type="password" value={password} autoComplete="current-password" onChange={(event) => setPassword(event.target.value)} /></label>
            <div className="form-actions">
              <button type="submit" disabled={busy}>Sign in</button>
              <a className="text" href="/forgot-password" target="_blank" rel="noreferrer">Forgot password</a>
              <Link className="text" to="/register">Register</Link>
            </div>
          </form>
          {error && <p className="error" role="alert">{error}</p>}
        </section>
      </div>
    </BoardFrame>
  );
}

function ForgotPassword() {
  const [email, setEmail] = useState('');
  const [nextPassword, setNextPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);

  async function resetPassword(event: FormEvent) {
    event.preventDefault();
    setError('');
    setNotice('');
    if (nextPassword.length < 6) {
      setError('Password must be at least 6 characters');
      return;
    }
    if (nextPassword !== confirmPassword) {
      setError('Passwords do not match');
      return;
    }
    setBusy(true);
    try {
      await api('payments', '/forgot-password', {
        method: 'POST',
        body: JSON.stringify({ email, password: nextPassword }),
      });
      setNextPassword('');
      setConfirmPassword('');
      setNotice('Password updated. Sign in with the new password.');
    } catch (err) {
      setError(failedSignIn(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <BoardFrame notice="Combined Recruitment Examination · fee ₹500, or a full waiver · results open at the announced minute for every candidate together">
      <div className="login-wrap">
        <ExamIntro />
        <section className="panel desk-card">
          <p className="kicker">Registered desks</p>
          <h2>Forgot password</h2>
          <p className="muted">Use the email issued for your desk. Choose a new password of at least 6 characters.</p>
          <form onSubmit={resetPassword}>
            <label>Username<input value={email} autoComplete="username" onChange={(event) => setEmail(event.target.value)} /></label>
            <label>New password<input type="password" value={nextPassword} autoComplete="new-password" onChange={(event) => setNextPassword(event.target.value)} /></label>
            <label>Confirm password<input type="password" value={confirmPassword} autoComplete="new-password" onChange={(event) => setConfirmPassword(event.target.value)} /></label>
            <div className="form-actions">
              <button type="submit" disabled={busy}>Update password</button>
            </div>
          </form>
          {notice && <p className="notice" role="status">{notice}</p>}
          {error && <p className="error" role="alert">{error}</p>}
        </section>
      </div>
    </BoardFrame>
  );
}

function Home({ session }: { session: Session }) {
  if (session.role === 'candidate') return <Candidate session={session} />;
  if (session.role === 'admin') return <Admin />;
  if (session.role === 'helpdesk') return <Helpdesk />;
  if (session.role === 'reviewer') return <Review />;
  if (session.role === 'department') return <Department />;
  return <Hub />;
}

function Candidate({ session }: { session: Session }) {
  const navigate = useNavigate();
  const [data, setData] = useState<any>(null);
  const [marks, setMarks] = useState<any>(null);
  const [result, setResult] = useState<any>(null);
  const [error, setError] = useState('');
  async function load() {
    const body = await api('payments', '/me/applications');
    const mine = (body.applications ?? []).filter((row: { applicantId?: string }) => !session.applicantId || row.applicantId === session.applicantId);
    setData({ ...body, applications: mine });
    const application = mine[0];
    if (!application) return;
    try { setMarks(await api('scoring', `/applications/${application.id}/marks`)); } catch { setMarks(null); }
    try { setResult(await api('read', '/me/result')); } catch (err) { setResult(err instanceof Error ? { error: err.message } : null); }
  }
  useEffect(() => { load().catch((err) => setError(err.message)); }, []);
  const application = data?.applications?.[0];
  return (
    <>
      <h2>Candidate desk</h2>
      {error && <p className="error">{error}</p>}
      {application && (
        <div className="panel">
          <div className="detail-head">
            <h3>Candidate details</h3>
            <p className={application.payment?.status === 'waived' || application.payment?.status === 'captured' ? 'status-good' : 'status-bad'}>
              {application.payment?.status === 'waived' ? 'ELIGIBLE' : application.payment?.status === 'captured' ? 'PAID' : 'PENDING'}
            </p>
          </div>
          <p><strong>Application id:</strong> <strong>{application.applicationNo}</strong></p>
          <p><strong>Roll no:</strong> <strong>{application.rollNumber}</strong></p>
          <p><strong>Fee:</strong> {feeLabel(application.payment?.status)}</p>
          {application.payment?.status === 'captured' && <p className="notice" role="status">Fee payment successful. ₹500 has been received for this application.</p>}
          {application.payment?.status === 'waived' && <p className="notice" role="status">No fee is required. This application is under a fee waiver.</p>}
          {application.payment?.status === 'pending' || !application.payment ? (
            <button onClick={() => navigate('/pay', { state: { applicationId: application.id, applicationNo: application.applicationNo } })}>Pay exam fee</button>
          ) : null}
          <AdmitCard applicationId={application.id} />
        </div>
      )}
      <div className="panel">
        <h3>Marks</h3>
        <MarksView marks={marks} />
      </div>
      <div className="panel">
        <h3>Published result</h3>
        {result?.error ? <p className="error">{String(result.error)}</p> : result ? <FieldCards data={result} omit={['raw', 'traceId', 'keyVersion', 'normVersion']} /> : <p className="muted">No published result yet.</p>}
      </div>
    </>
  );
}

function feeLabel(status: string | undefined): string {
  if (status === 'waived') return 'Waived · ₹0';
  if (status === 'captured') return 'Paid · ₹500';
  if (status === 'pending') return 'Pending · ₹500';
  return 'Not started · ₹500';
}

function AdmitCard({ applicationId }: { applicationId: string }) {
  const [card, setCard] = useState<any>(null);
  useEffect(() => {
    api('allocation', `/applications/${applicationId}/admit-card`).then(setCard).catch(() => setCard(null));
  }, [applicationId]);
  async function download() {
    const session = loadSession();
    const response = await fetch(`/api/allocation/applications/${applicationId}/admit-card/file`, {
      headers: { authorization: `Bearer ${session?.token}` },
    });
    const blob = await response.blob();
    const url = URL.createObjectURL(blob);
    window.open(url, '_blank');
  }
  const ready = card?.status === 'ready';
  return (
    <>
      <div className="admit-line">
        <p>
          <strong>Admit card:</strong> {ready ? 'Ready' : 'Not issued yet'}
          {ready && <> · Seat {card.card.seatNo}</>}
        </p>
        {ready && <button onClick={download}>Download PDF</button>}
      </div>
      {!ready && <p className="muted">You can download the admit card after the board generates it.</p>}
    </>
  );
}

function MarksView({ marks }: { marks: any }) {
  const current = marks?.versions?.[0];
  if (!current) return <p className="muted">No scores yet.</p>;
  return (
    <div className="kv-stack">
      <FieldCards data={{
        marks: current.raw,
        wrongCount: current.wrongCount,
        normalisation: current.normalisation,
      }} />
      {(marks.changes ?? []).map((change: any) => (
        <section key={change.no} className="mark-block">
          <p className="kicker">Question {change.no}</p>
          <FieldCards data={{ before: change.before, after: change.after, text: change.text }} />
        </section>
      ))}
    </div>
  );
}

function responseMessage(body: unknown): string | undefined {
  return isRecord(body) && typeof body.message === 'string' ? body.message : undefined;
}

function failureMessage(err: unknown): string {
  if (isRecord(err) && isRecord(err.body) && typeof err.body.message === 'string') return err.body.message;
  return err instanceof Error ? err.message : 'The answer key was not revised.';
}

const CANDIDATE_PAGE_SIZE = 10;

function Admin() {
  const [candidates, setCandidates] = useState<Array<{ applicationNo: string; rollNumber: string; name: string; status: string }>>([]);
  const [page, setPage] = useState(1);
  const [result, setResult] = useState<{ label: string; body?: unknown; message?: string; error?: string } | null>(null);
  const [pending, setPending] = useState(false);
  const [question, setQuestion] = useState('1');
  const [correct, setCorrect] = useState('B');
  const pageCount = Math.max(1, Math.ceil(candidates.length / CANDIDATE_PAGE_SIZE));
  const currentPage = Math.min(page, pageCount);
  const start = (currentPage - 1) * CANDIDATE_PAGE_SIZE;
  const rows = candidates.slice(start, start + CANDIDATE_PAGE_SIZE);
  async function run(label: string, action: () => Promise<unknown>, asMessage = false) {
    setPending(true);
    setResult({ label });
    try {
      const body = await action();
      setResult({
        label,
        body,
        message: asMessage ? (responseMessage(body) ?? 'Answer key revised.') : undefined,
      });
    } catch (err) {
      setResult({ label, error: asMessage ? failureMessage(err) : (err instanceof Error ? err.message : 'failed') });
    } finally {
      setPending(false);
    }
  }
  useEffect(() => {
    api('payments', '/exams/demo/applications')
      .then((body) => setCandidates(body.applications ?? []))
      .catch(() => setCandidates([]));
  }, []);
  return (
    <>
      <h2>Board secretariat</h2>
      <div className="panel">
        <h3>Application ids</h3>
        {candidates.length === 0 && <p className="muted">No candidates for the demo examination yet.</p>}
        {candidates.length > 0 && (
          <table className="sheet">
            <thead>
              <tr><th>Application id</th><th>Candidate</th><th>Roll no</th><th>Status</th></tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.applicationNo}>
                  <td>{row.applicationNo}</td>
                  <td>{row.name}</td>
                  <td>{row.rollNumber}</td>
                  <td>{row.status}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {candidates.length > 0 && (
          <div className="pager">
            <button type="button" disabled={currentPage <= 1} onClick={() => setPage(currentPage - 1)}>Previous</button>
            <p className="muted">Showing {start + 1}–{start + rows.length} of {candidates.length}</p>
            <button type="button" disabled={currentPage >= pageCount} onClick={() => setPage(currentPage + 1)}>Next</button>
          </div>
        )}
      </div>
      <div className="grid">
        <div className="panel">
          <button onClick={() => run('Allocation', () => api('allocation', '/exams/demo/runs', { method: 'POST', body: '{}' }))}>Run demo allocation</button>
        </div>
        <div className="panel">
          <button onClick={() => run('Admit cards', () => api('allocation', '/exams/demo/admit-cards', { method: 'POST', body: '{}' }))}>Queue admit cards</button>
        </div>
        <div className="panel">
          <label>Question<input value={question} onChange={(event) => setQuestion(event.target.value)} /></label>
          <label>Revised answer<input value={correct} onChange={(event) => setCorrect(event.target.value)} /></label>
          <button onClick={() => run('Key revision', () => api('scoring', '/shifts/s1/keys/revise', {
            method: 'POST',
            body: JSON.stringify({ reason: 'Board revision', changes: [{ no: Number(question), correct: [correct.trim()] }] }),
          }), true)}>Revise demo key</button>
        </div>
      </div>
      {result && (
        <section className="panel">
          <h3>{result.label}</h3>
          {pending && <p className="muted">Working…</p>}
          {!pending && result.error && <p className="error" role="status">{result.error}</p>}
          {!pending && !result.error && result.message && <p className="notice" role="status">{result.message}</p>}
          {!pending && !result.error && !result.message && hasVisibleFields(result.body, ['traceId', 'runId', 'run', 'keyId', 'version', 'keyVersion']) && (
            <FieldCards data={result.body} omit={['traceId', 'runId', 'run', 'keyId', 'version', 'keyVersion']} />
          )}
        </section>
      )}
    </>
  );
}

function Helpdesk() {
  const [applicationId, setApplicationId] = useState('');
  const [card, setCard] = useState<any>(null);
  const [marks, setMarks] = useState<any>(null);
  const [error, setError] = useState('');
  async function lookup() {
    setError('');
    try {
      const found = await api('payments', `/applications/${applicationId.trim()}`);
      const id = found.application?.id as string;
      setCard(await api('allocation', `/applications/${id}/admit-card`));
      setMarks(await api('scoring', `/applications/${id}/marks`));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'lookup failed');
    }
  }
  return (
    <>
      <h2>Helpdesk</h2>
      <div className="panel">
        <label>Application id<input value={applicationId} onChange={(event) => setApplicationId(event.target.value)} /></label>
        <button onClick={lookup}>Look up</button>
        {error && <p className="error">{error}</p>}
        <p>Admit card: {card?.status ?? '—'}</p>
        <MarksView marks={marks} />
      </div>
    </>
  );
}

function Review() {
  const [alerts, setAlerts] = useState<any[]>([]);
  const [sheets, setSheets] = useState<any[]>([]);
  useEffect(() => {
    api('scoring', '/alerts').then((body) => setAlerts(body.alerts ?? [])).catch(() => setAlerts([]));
    api('scoring', '/sheets').then((body) => setSheets(body.sheets ?? [])).catch(() => setSheets([]));
  }, []);
  return (
    <>
      <h2>Sheet review</h2>
      <div className="panel">
        <h3>Alerts</h3>
        {alerts.length === 0 && <p className="muted">No corrupt or unreadable sheets.</p>}
        {alerts.map((alert) => <p key={alert.id}>{alert.message}</p>)}
      </div>
      <div className="panel">
        {sheets.map((sheet) => <p key={sheet.id}>{sheet.status} · {sheet.rollNumber || sheet.id}</p>)}
      </div>
    </>
  );
}

function Department() {
  const [notices, setNotices] = useState<any[]>([]);
  useEffect(() => {
    api('notifications', '/department-notices').then((body) => setNotices(body.notices ?? [])).catch(() => setNotices([]));
  }, []);
  return (
    <>
      <h2>Department desk</h2>
      <div className="panel">
        {notices.length === 0 && <p className="muted">No signed notices yet. They are sent when a result is published.</p>}
        {notices.map((notice) => <p key={notice.id}>{notice.status} · {notice.entityId}</p>)}
      </div>
    </>
  );
}

function Hub() {
  return (
    <>
      <h2>Scanning hub</h2>
      <p className="lede">This desk watches sheet intake. Uploads themselves run from the scanning simulator.</p>
      <div className="panel">
        <p>Hubs upload answer sheets through the scanning simulator. A broken upload resumes from the last accepted sheet, and a repeated batch does not score the sheet again.</p>
        <p className="muted">Run scenario 7 from the scenario runner to see a hub stop halfway, resume, and a second hub send the same batch.</p>
      </div>
    </>
  );
}

function QrPage() {
  const { token = '' } = useParams();
  const navigate = useNavigate();
  const [value, setValue] = useState(token === 'demo' ? '' : token);
  const [body, setBody] = useState<any>(null);
  async function check(next = value) {
    if (!next) return;
    try {
      const response = await fetch(`/api/read/qr/${next}`);
      const text = await response.text();
      let parsed: any = null;
      try { parsed = text ? JSON.parse(text) : null; } catch { parsed = null; }
      const offline = response.status >= 500
        ? 'Board services are not running. Start the platform with docker compose, then check the card again.'
        : `This card could not be checked (${response.status}).`;
      setBody(response.ok && parsed ? parsed : { error: typeof parsed?.error === 'string' ? parsed.error : offline });
      navigate(`/qr/${next}`);
    } catch (err) {
      setBody({ error: err instanceof Error ? err.message : 'This card could not be checked.' });
    }
  }
  useEffect(() => { if (token && token !== 'demo') void check(token); }, [token]);
  const valid = body && !body.error && body.valid !== false;
  return (
    <BoardFrame notice="Public admit-card check. The code proves this card only.">
      <section className="panel qr-card">
        <p className="kicker">Public verification</p>
        <h2>Check an admit card</h2>
        <p className="muted">Scan the code on the admit card, or paste it here. A valid card shows that candidate’s name, roll number, centre, shift, and seat. A replaced card shows as invalid.</p>
        <label>QR token<input value={value} onChange={(event) => setValue(event.target.value)} /></label>
        <button onClick={() => check()}>Check card</button>
        {body?.error && <p className="error" role="alert">{body.error}</p>}
        {body && !body.error && (
          <div className={valid ? 'verdict valid' : 'verdict invalid'}>
            <p>{body.valid === false ? 'This card is not valid.' : 'This admit card is valid.'}</p>
            <FieldCards data={body} />
          </div>
        )}
      </section>
    </BoardFrame>
  );
}
