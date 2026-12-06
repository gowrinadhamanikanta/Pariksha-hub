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

export async function api(service: string, path: string, options: RequestInit = {}, token?: string): Promise<any> {
  const session = loadSession();
  const headers = new Headers(options.headers);
  if (options.body && !headers.has('content-type')) headers.set('content-type', 'application/json');
  const bearer = token ?? session?.token;
  if (bearer) headers.set('authorization', `Bearer ${bearer}`);
  const response = await fetch(`/api/${service}${path}`, { ...options, headers });
  const text = await response.text();
  let body: any = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = null;
  }
  if (!response.ok) {
    const offline = response.status === 502 || response.status === 503
      ? 'Board services are not running. Start the platform with docker compose, then sign in again.'
      : response.statusText || 'Request failed';
    const error = new Error(typeof body?.error === 'string' ? body.error : offline) as Error & { status: number; body: unknown };
    error.status = response.status;
    error.body = body;
    throw error;
  }
  return body;
}
