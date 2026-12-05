import cors from 'cors';
import express, { type NextFunction, type Request, type Response } from 'express';
import type Redis from 'ioredis';
import { verifyToken, type TokenPayload } from './auth';
import { setClock } from './clock';
import { id } from './ids';
import { log } from './log';

export type AppUser = TokenPayload;

declare module 'express-serve-static-core' {
  interface Request {
    traceId: string;
    user?: AppUser;
  }
}

export function jwtSecret(): string {
  return process.env.JWT_SECRET ?? 'demo-only-change-me';
}

export function adminToken(): string {
  return process.env.ADMIN_TOKEN ?? 'demo-admin';
}

export function createApp(service: string, ready: () => boolean = () => true): express.Express {
  const app = express();
  app.disable('x-powered-by');
  app.use(cors());
  app.use(express.json({ limit: '30mb' }));
  app.use((req, res, next) => {
    req.traceId = req.header('x-trace-id') || id();
    res.setHeader('x-trace-id', req.traceId);
    next();
  });
  app.get('/health', (_req, res) => {
    const ok = ready();
    res.status(ok ? 200 : 503).json({ ok, service });
  });
  for (const method of ['get', 'post', 'put', 'patch', 'delete'] as const) {
    const original = app[method].bind(app);
    app[method] = ((path: string, ...handlers: express.RequestHandler[]) => original(path, ...handlers.map(guard))) as typeof app.get;
  }
  return app;
}

function guard(handler: express.RequestHandler): express.RequestHandler {
  if (handler.length >= 4) return handler;
  return (req, res, next) => {
    Promise.resolve(handler(req, res, next)).catch(next);
  };
}

export function reportError(service: string, error: unknown, req: Request, res: Response): void {
  const message = error instanceof Error ? error.message : 'internal_error';
  log('error', message, { traceId: req.traceId, service });
  if (res.headersSent) return;
  res.status(500).json({ error: 'internal_error', traceId: req.traceId });
}

export function requireUser(roles?: string[]) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const header = req.header('authorization') ?? '';
    const token = header.startsWith('Bearer ') ? header.slice(7) : '';
    const user = token ? verifyToken(token, jwtSecret()) : null;
    if (!user) {
      res.status(401).json({ error: 'unauthenticated', traceId: req.traceId });
      return;
    }
    if (roles && !roles.includes(user.role)) {
      res.status(403).json({ error: 'forbidden', traceId: req.traceId });
      return;
    }
    req.user = user;
    next();
  };
}

export function requireAdmin(req: Request, res: Response, next: NextFunction): void {
  if (req.header('x-admin-token') && req.header('x-admin-token') === adminToken()) {
    next();
    return;
  }
  requireUser(['admin'])(req, res, next);
}

export function mountClock(app: express.Express, redis: Redis): void {
  app.post('/admin/clock', requireAdmin, async (req, res) => {
    const iso = req.body?.now ?? null;
    if (iso !== null && Number.isNaN(new Date(iso).getTime())) {
      res.status(400).json({ error: 'invalid_time', traceId: req.traceId });
      return;
    }
    const current = await setClock(redis, iso);
    res.json({ now: current.toISOString(), traceId: req.traceId });
  });
  app.get('/admin/clock', requireAdmin, async (_req, res) => {
    const { now } = await import('./clock');
    const current = await now(redis);
    res.json({ now: current.toISOString() });
  });
}

export function listen(app: express.Express, port: number, service: string): void {
  app.use((error: unknown, req: Request, res: Response, _next: NextFunction) => {
    reportError(service, error, req, res);
  });
  app.listen(port, () => {
    log('info', 'listening', { service, port });
  });
}

export async function sleep(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}
