import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { api, loadSession, saveSession, type Session } from './api';

const DISTRICTS = [
  { id: 'd1', label: 'Saptagiri' },
  { id: 'd2', label: 'River District' },
  { id: 'd3', label: 'Hill District' },
] as const;

const GENDERS = [
  { id: 'female', label: 'Female' },
  { id: 'male', label: 'Male' },
  { id: 'other', label: 'Other' },
] as const;

const CATEGORIES = [
  { id: 'general', label: 'General' },
  { id: 'obc', label: 'Other Backward Class' },
  { id: 'sc', label: 'Scheduled Caste' },
  { id: 'st', label: 'Scheduled Tribe' },
  { id: 'ews', label: 'Economically Weaker Section' },
] as const;

const ACCESS = [
  { id: 'none', label: 'No extra seating' },
  { id: 'ground_floor', label: 'Ground-floor seat' },
  { id: 'scribe', label: 'Scribe and a ground-floor seat' },
] as const;

type Draft = {
  name: string;
  dob: string;
  gender: string;
  phone: string;
  email: string;
  password: string;
  confirm: string;
  category: string;
  annualIncome: string;
  disability: string;
  first: string;
  second: string;
  third: string;
};

type Registration = {
  token: string;
  email: string;
  applicantId: string;
  applicationId: string;
  applicationNo: string;
  rollNumber: string;
  feeWaiver: boolean;
  amountPaise: number;
  waiverReasons: string[];
};

type PaymentDraft = {
  token?: string;
  email?: string;
  applicantId?: string | null;
  applicationId: string;
  applicationNo?: string;
};

const EMPTY: Draft = {
  name: '',
  dob: '',
  gender: '',
  phone: '',
  email: '',
  password: '',
  confirm: '',
  category: '',
  annualIncome: '',
  disability: 'none',
  first: 'd1',
  second: '',
  third: '',
};

function labelOf(options: readonly { id: string; label: string }[], id: string): string {
  return options.find((option) => option.id === id)?.label ?? id;
}

function rupees(paise: number): string {
  return `₹${(paise / 100).toLocaleString('en-IN')}`;
}

function requestStatus(err: unknown): number {
  return typeof err === 'object' && err && 'status' in err ? Number((err as { status: number }).status) : 0;
}

function registrationError(err: unknown): string {
  const status = requestStatus(err);
  if (status === 409) return 'An account already exists for this email.';
  if (status === 400) return 'Check the details and try again.';
  return err instanceof Error ? err.message : 'Registration failed';
}

function ageError(dob: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dob)) return 'Enter a date of birth.';
  const born = new Date(`${dob}T00:00:00`);
  if (Number.isNaN(born.getTime()) || born.getFullYear() < 1940) return 'Enter a valid date of birth.';
  const adult = new Date();
  adult.setFullYear(adult.getFullYear() - 18);
  if (born > adult) return 'A candidate must be at least 18 years old.';
  return '';
}

function stepError(step: number, draft: Draft): string {
  if (step === 1) {
    if (draft.name.trim().length < 2) return 'Enter the candidate’s full name.';
    const dob = ageError(draft.dob);
    if (dob) return dob;
    if (!GENDERS.some((option) => option.id === draft.gender)) return 'Choose a gender.';
    if (!/^[6-9]\d{9}$/.test(draft.phone)) return 'Enter a 10-digit mobile number.';
  }
  if (step === 2) {
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(draft.email.trim())) return 'Enter a valid email address.';
    if (draft.password.length < 6) return 'Password must be at least 6 characters.';
    if (draft.password !== draft.confirm) return 'Passwords do not match.';
  }
  if (step === 3) {
    if (!CATEGORIES.some((option) => option.id === draft.category)) return 'Choose a category.';
    if (!/^\d+$/.test(draft.annualIncome)) return 'Enter the annual family income in rupees.';
    if (!ACCESS.some((option) => option.id === draft.disability)) return 'Choose the seating need.';
    const preferences = [draft.first, draft.second, draft.third].filter(Boolean);
    if (preferences.length === 0) return 'Choose at least one district.';
    if (new Set(preferences).size !== preferences.length) return 'Choose each district only once.';
  }
  return '';
}

export function Register() {
  const navigate = useNavigate();
  const [step, setStep] = useState(1);
  const [draft, setDraft] = useState<Draft>(EMPTY);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<Registration | null>(null);

  function set<K extends keyof Draft>(key: K, value: Draft[K]) {
    setDraft((current) => ({ ...current, [key]: value }));
  }

  function next() {
    const problem = stepError(step, draft);
    setError(problem);
    if (!problem) setStep((current) => current + 1);
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    const problem = stepError(3, draft);
    setError(problem);
    if (problem) return;
    setBusy(true);
    try {
      const body = await api('payments', '/register', {
        method: 'POST',
        body: JSON.stringify({
          name: draft.name.trim(),
          dob: draft.dob,
          phone: draft.phone,
          email: draft.email.trim(),
          password: draft.password,
          gender: draft.gender,
          category: draft.category,
          annualIncome: Number(draft.annualIncome),
          disability: draft.disability,
          preferences: [draft.first, draft.second, draft.third].filter(Boolean),
        }),
      });
      setResult(body);
    } catch (err) {
      setError(registrationError(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Frame notice="Candidate registration · Combined Recruitment Examination">
      <div className="login-wrap register-wrap">
        <section className="panel notice-card">
          <p className="kicker">Fee rules</p>
          <h2>Who pays ₹0</h2>
          <p>Every other candidate pays ₹500 once. The board applies a waiver when any one of these is true:</p>
          <ul className="facts">
            <li>The candidate is a woman.</li>
            <li>The category is Scheduled Caste or Scheduled Tribe.</li>
            <li>The candidate needs a ground-floor seat or a scribe.</li>
            <li>Annual family income is ₹2,50,000 or less.</li>
          </ul>
        </section>
        <section className="panel desk-card">
          {result ? (
            <FeeDecision
              result={result}
              onPay={() => navigate('/pay', {
                state: {
                  token: result.token,
                  email: result.email,
                  applicantId: result.applicantId,
                  applicationId: result.applicationId,
                  applicationNo: result.applicationNo,
                } satisfies PaymentDraft,
              })}
              onLogin={() => navigate('/')}
            />
          ) : (
            <>
              <ol className="steps">
                {['Personal', 'Account', 'Examination', 'Review'].map((title, index) => (
                  <li key={title} className={step === index + 1 ? 'current' : step > index + 1 ? 'done' : ''}>{title}</li>
                ))}
              </ol>
              <form onSubmit={step === 4 ? submit : (event) => { event.preventDefault(); next(); }}>
                {step === 1 && (
                  <>
                    <p className="kicker">Step 1 of 4</p>
                    <h2>Personal details</h2>
                    <div className="form-grid">
                      <label className="span-2">Full name<input value={draft.name} autoComplete="name" onChange={(event) => set('name', event.target.value)} /></label>
                      <label>Date of birth<input type="date" value={draft.dob} onChange={(event) => set('dob', event.target.value)} /></label>
                      <label>Gender
                        <select value={draft.gender} onChange={(event) => set('gender', event.target.value)}>
                          <option value="">Choose</option>
                          {GENDERS.map((option) => <option key={option.id} value={option.id}>{option.label}</option>)}
                        </select>
                      </label>
                      <label className="span-2">Mobile number<input value={draft.phone} inputMode="numeric" autoComplete="tel" onChange={(event) => set('phone', event.target.value.replace(/\D/g, '').slice(0, 10))} /></label>
                    </div>
                  </>
                )}
                {step === 2 && (
                  <>
                    <p className="kicker">Step 2 of 4</p>
                    <h2>Sign-in account</h2>
                    <label>Email<input type="email" value={draft.email} autoComplete="username" onChange={(event) => set('email', event.target.value)} /></label>
                    <div className="form-grid">
                      <label>Password<input type="password" value={draft.password} autoComplete="new-password" onChange={(event) => set('password', event.target.value)} /></label>
                      <label>Confirm password<input type="password" value={draft.confirm} autoComplete="new-password" onChange={(event) => set('confirm', event.target.value)} /></label>
                    </div>
                  </>
                )}
                {step === 3 && (
                  <>
                    <p className="kicker">Step 3 of 4</p>
                    <h2>Examination details</h2>
                    <div className="form-grid">
                      <label>Category
                        <select value={draft.category} onChange={(event) => set('category', event.target.value)}>
                          <option value="">Choose</option>
                          {CATEGORIES.map((option) => <option key={option.id} value={option.id}>{option.label}</option>)}
                        </select>
                      </label>
                      <label>Annual family income (₹)<input value={draft.annualIncome} inputMode="numeric" onChange={(event) => set('annualIncome', event.target.value.replace(/\D/g, ''))} /></label>
                      <label className="span-2">Seating need
                        <select value={draft.disability} onChange={(event) => set('disability', event.target.value)}>
                          {ACCESS.map((option) => <option key={option.id} value={option.id}>{option.label}</option>)}
                        </select>
                      </label>
                      <label>First district
                        <select value={draft.first} onChange={(event) => set('first', event.target.value)}>
                          {DISTRICTS.map((option) => <option key={option.id} value={option.id}>{option.label}</option>)}
                        </select>
                      </label>
                      <label>Second district
                        <select value={draft.second} onChange={(event) => set('second', event.target.value)}>
                          <option value="">No further preference</option>
                          {DISTRICTS.map((option) => <option key={option.id} value={option.id}>{option.label}</option>)}
                        </select>
                      </label>
                      <label className="span-2">Third district
                        <select value={draft.third} onChange={(event) => set('third', event.target.value)}>
                          <option value="">No further preference</option>
                          {DISTRICTS.map((option) => <option key={option.id} value={option.id}>{option.label}</option>)}
                        </select>
                      </label>
                    </div>
                  </>
                )}
                {step === 4 && (
                  <>
                    <p className="kicker">Step 4 of 4</p>
                    <h2>Review and submit</h2>
                    <dl className="review">
                      <div><dt>Name</dt><dd>{draft.name.trim()}</dd></div>
                      <div><dt>Date of birth</dt><dd>{draft.dob}</dd></div>
                      <div><dt>Gender</dt><dd>{labelOf(GENDERS, draft.gender)}</dd></div>
                      <div><dt>Mobile</dt><dd>{draft.phone}</dd></div>
                      <div><dt>Email</dt><dd>{draft.email.trim()}</dd></div>
                      <div><dt>Category</dt><dd>{labelOf(CATEGORIES, draft.category)}</dd></div>
                      <div><dt>Family income</dt><dd>₹{Number(draft.annualIncome).toLocaleString('en-IN')}</dd></div>
                      <div><dt>Seating</dt><dd>{labelOf(ACCESS, draft.disability)}</dd></div>
                      <div><dt>Districts</dt><dd>{[draft.first, draft.second, draft.third].filter(Boolean).map((id) => labelOf(DISTRICTS, id)).join(', ')}</dd></div>
                    </dl>
                  </>
                )}
                {error && <p className="error" role="alert">{error}</p>}
                <div className="form-actions">
                  {step > 1 && <button type="button" className="ghost-dark" onClick={() => { setError(''); setStep((current) => current - 1); }}>Back</button>}
                  <button type="submit" disabled={busy}>{step === 4 ? 'Submit application' : 'Continue'}</button>
                  {step === 1 && <Link className="text" to="/">Already registered? Sign in</Link>}
                </div>
              </form>
            </>
          )}
        </section>
      </div>
    </Frame>
  );
}

function FeeDecision({ result, onPay, onLogin }: { result: Registration; onPay: () => void; onLogin: () => void }) {
  return (
    <>
      <p className="kicker">Application created</p>
      <h2>Application id {result.applicationNo}</h2>
      <p>Roll number {result.rollNumber}. Keep this application id for the examination.</p>
      <p className="kicker">Fee required</p>
      <p className={result.feeWaiver ? 'fee-amount waived' : 'fee-amount due'}>{rupees(result.amountPaise)}</p>
      {result.feeWaiver ? (
        <>
          <p>This application is under a fee waiver: {result.waiverReasons.join('; ')}.</p>
          <button type="button" onClick={onLogin}>Continue to sign in</button>
        </>
      ) : (
        <>
          <p>The examination fee is ₹500. Continue to the payment page.</p>
          <button type="button" onClick={onPay}>Pay ₹500</button>
        </>
      )}
    </>
  );
}

export function FeePayment({ onLogin }: { onLogin: (session: Session) => void }) {
  const navigate = useNavigate();
  const location = useLocation();
  const draft = (location.state ?? null) as PaymentDraft | null;
  const [applicationId, setApplicationId] = useState(draft?.applicationId ?? '');
  const [applicationNo, setApplicationNo] = useState(draft?.applicationNo ?? '');
  const [holder, setHolder] = useState('');
  const [card, setCard] = useState('');
  const [expiry, setExpiry] = useState('');
  const [cvv, setCvv] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (draft?.applicationId) return;
    const session = loadSession();
    if (!session) return;
    api('payments', '/me/applications').then((body) => {
      const application = body.applications?.[0];
      if (!application || application.payment?.status === 'captured' || application.payment?.status === 'waived') {
        navigate('/');
        return;
      }
      setApplicationId(application.id);
      setApplicationNo(application.applicationNo ?? '');
    }).catch((err) => setError(err instanceof Error ? err.message : 'The application could not be loaded.'));
  }, [draft?.applicationId, navigate]);

  async function pay(event: FormEvent) {
    event.preventDefault();
    setError('');
    const digits = card.replace(/\s/g, '');
    if (holder.trim().length < 2) {
      setError('Enter the name on the card.');
      return;
    }
    if (!/^\d{16}$/.test(digits)) {
      setError('Enter a 16-digit card number.');
      return;
    }
    if (!/^(0[1-9]|1[0-2])\/\d{2}$/.test(expiry)) {
      setError('Enter the expiry as MM/YY.');
      return;
    }
    if (!/^\d{3}$/.test(cvv)) {
      setError('Enter the 3-digit CVV.');
      return;
    }
    if (!applicationId) {
      setError('No application is waiting for payment.');
      return;
    }
    setBusy(true);
    try {
      await api('payments', `/applications/${applicationId}/pay/demo`, { method: 'POST', body: '{}' }, draft?.token);
      if (draft?.token && draft.email) {
        const session = { token: draft.token, role: 'candidate', email: draft.email, applicantId: draft.applicantId };
        saveSession(session);
        onLogin(session);
      }
      navigate('/');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Payment failed');
    } finally {
      setBusy(false);
    }
  }

  const signedOut = !draft?.token && !loadSession();

  return (
    <Frame notice="Examination fee · practice checkout · no bank is charged">
      <section className="panel qr-card">
        <p className="kicker">Payment</p>
        <h2>Pay the examination fee</h2>
        {applicationNo && <p><strong>Application id:</strong> {applicationNo}</p>}
        <p className="fee-amount due">₹500</p>
        <p className="muted">This is a practice checkout for the portal. Any 16-digit card number is accepted, and no bank is charged.</p>
        {signedOut && !applicationId ? (
          <p>Sign in, or <Link to="/register">register</Link>, before paying the fee.</p>
        ) : (
          <form onSubmit={pay}>
            <label>Name on card<input value={holder} autoComplete="cc-name" onChange={(event) => setHolder(event.target.value)} /></label>
            <label>Card number<input value={card} inputMode="numeric" autoComplete="cc-number" placeholder="4242424242424242" onChange={(event) => setCard(event.target.value.replace(/[^\d ]/g, '').slice(0, 19))} /></label>
            <div className="form-grid">
              <label>Expiry<input value={expiry} placeholder="MM/YY" autoComplete="cc-exp" onChange={(event) => {
                const digits = event.target.value.replace(/\D/g, '').slice(0, 4);
                setExpiry(digits.length > 2 ? `${digits.slice(0, 2)}/${digits.slice(2)}` : digits);
              }} /></label>
              <label>CVV<input value={cvv} inputMode="numeric" autoComplete="cc-csc" onChange={(event) => setCvv(event.target.value.replace(/\D/g, '').slice(0, 3))} /></label>
            </div>
            {error && <p className="error" role="alert">{error}</p>}
            <div className="form-actions">
              <button type="submit" disabled={busy || !applicationId}>Pay ₹500</button>
              <Link className="text" to="/">Back to the portal</Link>
            </div>
          </form>
        )}
      </section>
    </Frame>
  );
}

function Frame({ notice, children }: { notice: string; children: ReactNode }) {
  return (
    <div className="board">
      <div className="tricolor" aria-hidden="true"><span /><span /><span /></div>
      <header className="mast">
        <div className="brand">
          <Link to="/" className="brand">
            <Seal />
            <div>
              <p className="eyebrow">Government of Saptagiri</p>
              <h1>Saptagiri State Recruitment Board</h1>
              <p className="portal-name">ParikshaHub · Combined Recruitment Examination</p>
            </div>
          </Link>
        </div>
        <nav className="mast-nav">
          <Link to="/">Portal</Link>
          <Link to="/register">Register</Link>
          <Link to="/qr/demo">Verify admit card</Link>
        </nav>
      </header>
      <p className="ticker">{notice}</p>
      <main className="board-main">{children}</main>
      <footer className="board-foot">
        <p>Saptagiri State Recruitment Board. Admit cards and results on this portal are the only official copies.</p>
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
