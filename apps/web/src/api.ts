export type Session = {
  token: string;
  role: string;
  email: string;
  applicantId?: string | null;
};

export function loadSession(): Session | null {
  const raw = localStorage.getItem('pariksha-session');
  return raw ? JSON.parse(raw) as Session : null;
}

export function saveSession(session: Session | null): void {
  if (!session) localStorage.removeItem('pariksha-session');
  else localStorage.setItem('pariksha-session', JSON.stringify(session));
}

export async function api(service: string, path: string, options: RequestInit = {}): Promise<any> {
  const session = loadSession();
  const headers = new Headers(options.headers);
  if (options.body && !headers.has('content-type')) headers.set('content-type', 'application/json');
  if (session?.token) headers.set('authorization', `Bearer ${session.token}`);
  const response = await fetch(`/api/${service}${path}`, { ...options, headers });
  const text = await response.text();
  const body = text ? JSON.parse(text) : null;
  if (!response.ok) {
    const error = new Error(body?.error || response.statusText) as Error & { status: number; body: unknown };
    error.status = response.status;
    error.body = body;
    throw error;
  }
  return body;
}
