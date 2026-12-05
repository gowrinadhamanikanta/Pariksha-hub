import { useEffect, useState } from 'react';
import { Link, Route, Routes, useNavigate, useParams } from 'react-router-dom';
import { api, loadSession, saveSession, type Session } from './api';

const ACCOUNTS = [
  ['candidate@demo.local', 'candidate'],
  ['admin@demo.local', 'admin'],
  ['helpdesk@demo.local', 'helpdesk'],
  ['hub@demo.local', 'hub'],
  ['reviewer@demo.local', 'reviewer'],
  ['department@demo.local', 'department'],
] as const;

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
        <div className="app-shell">
          <aside className="nav">
            <h1>ParikshaHub</h1>
            <p>{session.role}</p>
            <Link to="/">Home</Link>
            <Link to="/qr/demo">Check a QR</Link>
            <button className="ghost" onClick={signOut}>Sign out</button>
          </aside>
          <main className="main">
            <Home session={session} />
          </main>
        </div>
      ) : <Login onLogin={setSession} />} />
    </Routes>
  );
}

function Login({ onLogin }: { onLogin: (session: Session) => void }) {
  const [error, setError] = useState('');
  async function enter(email: string) {
    setError('');
    try {
      const body = await api('payments', '/login', {
        method: 'POST',
        body: JSON.stringify({ email, password: 'demo123' }),
      });
      const session = { token: body.token, role: body.role, email: body.email, applicantId: body.applicantId };
      saveSession(session);
      onLogin(session);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'login failed');
    }
  }
  return (
    <div className="login-wrap panel">
      <h1>ParikshaHub</h1>
      <p className="muted">Saptagiri State Recruitment Board. Demo password for every account is demo123.</p>
      <div className="accounts">
        {ACCOUNTS.map(([email, role]) => (
          <button key={email} onClick={() => enter(email)}>{role}</button>
        ))}
      </div>
      {error && <p className="error">{error}</p>}
    </div>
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
      <h2>Your application</h2>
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
      <h2>Board controls</h2>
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
      <h2>Review queue</h2>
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
      <h2>Department notices</h2>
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
      setBody(response.ok && parsed ? parsed : { error: parsed?.error ?? `This card could not be checked (${response.status}).` });
      navigate(`/qr/${next}`);
    } catch (err) {
      setBody({ error: err instanceof Error ? err.message : 'This card could not be checked.' });
    }
  }
  useEffect(() => { if (token && token !== 'demo') void check(token); }, [token]);
  return (
    <div className="panel">
      <h2>Admit card check</h2>
      <p><Link to="/">Back</Link></p>
      <label>QR token<input value={value} onChange={(event) => setValue(event.target.value)} /></label>
      <button onClick={() => check()}>Check</button>
      {body && <pre>{JSON.stringify(body, null, 2)}</pre>}
    </div>
  );
}
