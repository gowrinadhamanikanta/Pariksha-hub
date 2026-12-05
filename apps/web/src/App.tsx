import { useEffect, useState, type ReactNode } from 'react';
import { Link, Route, Routes, useNavigate, useParams } from 'react-router-dom';
import { api, loadSession, saveSession, type Session } from './api';

const DESKS = [
  { email: 'candidate@demo.local', role: 'candidate', title: 'Candidate', detail: 'Application, fee, admit card, and result' },
  { email: 'admin@demo.local', role: 'admin', title: 'Board secretariat', detail: 'Allocation, admit cards, and the answer key' },
  { email: 'helpdesk@demo.local', role: 'helpdesk', title: 'Helpdesk', detail: 'Look up one candidate’s card and marks' },
  { email: 'hub@demo.local', role: 'hub', title: 'Scanning hub', detail: 'Sheet upload and batch status' },
  { email: 'reviewer@demo.local', role: 'reviewer', title: 'Sheet review', detail: 'Unreadable and corrupt answer sheets' },
  { email: 'department@demo.local', role: 'department', title: 'Recruiting department', detail: 'Signed notices from the board' },
] as const;

const ROLE_TITLE: Record<string, string> = Object.fromEntries(DESKS.map((desk) => [desk.role, desk.title]));

export function App() {
  const [session, setSession] = useState<Session | null>(loadSession());
  function signOut() {
    saveSession(null);
    setSession(null);
  }
  return (
    <Routes>
      <Route path="/qr/:token" element={<QrPage />} />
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

function Login({ onLogin }: { onLogin: (session: Session) => void }) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  async function enter(email: string) {
    setError('');
    setBusy(email);
    try {
      const body = await api('payments', '/login', {
        method: 'POST',
        body: JSON.stringify({ email, password: 'demo123' }),
      });
      const session = { token: body.token, role: body.role, email: body.email, applicantId: body.applicantId };
      saveSession(session);
      onLogin(session);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Sign-in failed');
    } finally {
      setBusy('');
    }
  }
  return (
    <BoardFrame notice="Combined Recruitment Examination · fee ₹500, or a full waiver · results open at the announced minute for every candidate together">
      <div className="login-wrap">
        <section className="panel notice-card">
          <p className="kicker">Current examination</p>
          <h2>Combined Recruitment Examination</h2>
          <p>One application covers the post you choose. The board allocates a centre and shift, issues an admit card, scores the OMR sheet, and publishes the result on this portal.</p>
          <ul className="facts">
            <li>Fee ₹500, charged once, or waived when the application is marked eligible.</li>
            <li>Three district preferences. A ground-floor seat is held for candidates who need one.</li>
            <li>Admit card carries the centre, shift, and a QR code anyone can check.</li>
            <li>Marks follow the published answer key. A revision is explained, not edited in silence.</li>
          </ul>
        </section>
        <section className="panel desk-card">
          <p className="kicker">Registered desks</p>
          <h2>Sign in</h2>
          <p className="muted">Demo password for every account is demo123. Choose the desk you were issued.</p>
          <div className="accounts">
            {DESKS.map((desk) => (
              <button key={desk.email} className="desk" disabled={busy === desk.email} onClick={() => enter(desk.email)}>
                <span className="desk-title">{desk.title}</span>
                <span className="desk-detail">{desk.detail}</span>
              </button>
            ))}
          </div>
          {error && <p className="error" role="alert">{error}</p>}
        </section>
      </div>
    </BoardFrame>
  );
}

function Home({ session }: { session: Session }) {
  if (session.role === 'candidate') return <Candidate />;
  if (session.role === 'admin') return <Admin />;
  if (session.role === 'helpdesk') return <Helpdesk />;
  if (session.role === 'reviewer') return <Review />;
  if (session.role === 'department') return <Department />;
  return <Hub />;
}

function Candidate() {
  const [data, setData] = useState<any>(null);
  const [marks, setMarks] = useState<any>(null);
  const [result, setResult] = useState<any>(null);
  const [error, setError] = useState('');
  async function load() {
    const body = await api('payments', '/me/applications');
    setData(body);
    const application = body.applications?.[0];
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
          <p>Roll {application.rollNumber} · {application.status}</p>
          <p>Fee: {application.payment?.status ?? 'not started'}</p>
          {application.payment?.status === 'pending' || !application.payment ? (
            <button onClick={() => api('payments', `/applications/${application.id}/pay`, { method: 'POST', body: '{}' }).then(load)}>Pay exam fee</button>
          ) : null}
          <AdmitCard applicationId={application.id} />
        </div>
      )}
      <div className="panel">
        <h3>Why the marks look like this</h3>
        <MarksView marks={marks} />
      </div>
      <div className="panel">
        <h3>Published result</h3>
        <pre>{JSON.stringify(result, null, 2)}</pre>
      </div>
    </>
  );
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
  return (
    <p>
      Admit card: {card?.status ?? 'unknown'}
      {card?.status === 'ready' && <> · seat {card.card.seatNo} · <button onClick={download}>Download PDF</button></>}
    </p>
  );
}

function MarksView({ marks }: { marks: any }) {
  if (!marks?.versions) return <p className="muted">No scores yet.</p>;
  return (
    <>
      {marks.versions.map((version: any) => (
        <p key={version.keyVersion}>Key v{version.keyVersion}: raw {version.raw}, normalised {version.normalised} (norm v{version.normVersion})</p>
      ))}
      {(marks.changes ?? []).map((change: any) => <p key={change.no}>{change.text}</p>)}
    </>
  );
}

function Admin() {
  const [message, setMessage] = useState('');
  const [question, setQuestion] = useState('1');
  const [correct, setCorrect] = useState('B');
  async function run(label: string, action: () => Promise<unknown>) {
    setMessage(label);
    try {
      const body = await action();
      setMessage(`${label}: ${JSON.stringify(body)}`);
    } catch (err) {
      setMessage(err instanceof Error ? err.message : 'failed');
    }
  }
  return (
    <>
      <h2>Board secretariat</h2>
      <div className="grid">
        <div className="panel">
          <button onClick={() => run('allocation', () => api('allocation', '/exams/demo/runs', { method: 'POST', body: '{}' }))}>Run demo allocation</button>
        </div>
        <div className="panel">
          <button onClick={() => run('admit cards', () => api('allocation', '/exams/demo/admit-cards', { method: 'POST', body: '{}' }))}>Queue admit cards</button>
        </div>
        <div className="panel">
          <label>Question<input value={question} onChange={(event) => setQuestion(event.target.value)} /></label>
          <label>Revised answer<input value={correct} onChange={(event) => setCorrect(event.target.value)} /></label>
          <button onClick={() => run('revise', () => api('scoring', '/shifts/s1/keys/revise', {
            method: 'POST',
            body: JSON.stringify({ reason: 'Board revision', changes: [{ no: Number(question), correct: [correct] }] }),
          }))}>Revise demo key</button>
        </div>
      </div>
      {message && <pre>{message}</pre>}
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
      setCard(await api('allocation', `/applications/${applicationId}/admit-card`));
      setMarks(await api('scoring', `/applications/${applicationId}/marks`));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'lookup failed');
    }
  }
  return (
    <>
      <h2>Helpdesk desk</h2>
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
        <p className="muted">Enter the code printed on the card. A replaced or withdrawn card shows as invalid.</p>
        <label>QR token<input value={value} onChange={(event) => setValue(event.target.value)} /></label>
        <button onClick={() => check()}>Check card</button>
        {body?.error && <p className="error" role="alert">{body.error}</p>}
        {body && !body.error && (
          <div className={valid ? 'verdict valid' : 'verdict invalid'}>
            <p>{body.valid === false ? 'This card is not valid.' : 'Card on record.'}</p>
            <pre>{JSON.stringify(body, null, 2)}</pre>
          </div>
        )}
      </section>
    </BoardFrame>
  );
}
