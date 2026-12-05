import { createHash, randomUUID } from 'crypto';
import express from 'express';
import { signBody } from '../../packages/shared/src/auth';
import { log } from '../../packages/shared/src/log';
import { sleep } from '../../packages/shared/src/http';

const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

const paymentsUrl = process.env.PAYMENTS_URL ?? 'http://localhost:4001';
const scoringUrl = process.env.SCORING_URL ?? 'http://localhost:4003';
const gatewaySecret = process.env.GATEWAY_SECRET ?? 'demo-gateway';
const departmentSecret = process.env.DEPARTMENT_SECRET ?? 'demo-department';

function listen(port: number, name: string, app: express.Express): void {
  app.get('/health', (_req, res) => res.json({ ok: true, service: name }));
  app.listen(port, () => log('info', 'simulator listening', { service: name, port }));
}

const gateway = express();
gateway.use(express.json());
const charges = new Map<string, { chargeId: string; amountPaise: number; applicationId: string; status: string }>();
let gatewayFaults = { timeoutMs: 0, queryStatus: '' };

gateway.post('/admin/faults', (req, res) => {
  gatewayFaults = { ...gatewayFaults, ...req.body };
  res.json(gatewayFaults);
});
gateway.post('/charges', async (req, res) => {
  charges.set(req.body.chargeId, {
    chargeId: req.body.chargeId,
    amountPaise: req.body.amountPaise,
    applicationId: req.body.applicationId,
    status: 'success',
  });
  if (gatewayFaults.timeoutMs > 0) await sleep(gatewayFaults.timeoutMs);
  res.json({ chargeId: req.body.chargeId, status: 'accepted' });
});
gateway.get('/charges/:id', (req, res) => {
  const charge = charges.get(req.params.id);
  if (!charge) {
    res.status(404).json({ error: 'missing' });
    return;
  }
  res.json({ ...charge, status: gatewayFaults.queryStatus || charge.status });
});
gateway.post('/admin/callback', async (req, res) => {
  const eventId = req.body.eventId ?? randomUUID();
  const response = await fetch(`${paymentsUrl}/callbacks/gateway`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-gateway-secret': gatewaySecret },
    body: JSON.stringify({ eventId, chargeId: req.body.chargeId, status: req.body.status ?? 'success' }),
  });
  const body = await response.json().catch(() => ({}));
  res.status(response.status).json(body);
});
listen(Number(process.env.GATEWAY_PORT ?? 4010), 'payment-gateway', gateway);

const smsMessages: Array<{ id: string; to: string; body: string; delivered: boolean }> = [];
const smsSeen = new Map<string, boolean>();
let smsTokens = 100;
let smsWindow = Date.now();
let smsFaults = { dropRate: 0, perSecond: 100 };
const sms = express();
sms.use(express.json());
sms.post('/admin/faults', (req, res) => {
  smsFaults = { ...smsFaults, ...req.body };
  res.json(smsFaults);
});
sms.get('/messages', (_req, res) => res.json({ messages: smsMessages }));
sms.post('/messages', (req, res) => {
  const nowMs = Date.now();
  if (nowMs - smsWindow >= 1000) {
    smsWindow = nowMs;
    smsTokens = smsFaults.perSecond;
  }
  if (smsTokens <= 0) {
    res.status(429).json({ error: 'rate_limited' });
    return;
  }
  smsTokens -= 1;
  const key = req.header('idempotency-key') ?? req.body.id ?? randomUUID();
  if (smsSeen.has(key)) {
    res.json({ delivered: smsSeen.get(key), duplicate: true });
    return;
  }
  const delivered = Math.random() >= smsFaults.dropRate;
  smsSeen.set(key, delivered);
  smsMessages.push({ id: key, to: req.body.to, body: req.body.body, delivered });
  res.json({ delivered, duplicate: false });
});
listen(Number(process.env.SMS_PORT ?? 4011), 'sms-vendor', sms);

const whatsappMessages: Array<{ id: string; to: string; body: string; accepted: boolean; receiptAt: string | null }> = [];
const whatsappSeen = new Set<string>();
const whatsapp = express();
whatsapp.use(express.json());
whatsapp.get('/messages', (_req, res) => res.json({ messages: whatsappMessages }));
whatsapp.post('/admin/flush-receipts', (_req, res) => {
  const at = new Date().toISOString();
  for (const message of whatsappMessages) message.receiptAt ??= at;
  res.json({ flushed: whatsappMessages.length });
});
whatsapp.post('/messages', (req, res) => {
  const key = req.header('idempotency-key') ?? req.body.id ?? randomUUID();
  if (whatsappSeen.has(key)) {
    res.json({ accepted: true, duplicate: true });
    return;
  }
  whatsappSeen.add(key);
  whatsappMessages.push({ id: key, to: req.body.to, body: req.body.body, accepted: true, receiptAt: null });
  res.json({ accepted: true, duplicate: false });
});
listen(Number(process.env.WHATSAPP_PORT ?? 4012), 'whatsapp-vendor', whatsapp);

let hubToken = '';
async function scoringToken(): Promise<string> {
  if (hubToken) return hubToken;
  for (;;) {
    try {
      const response = await fetch(`${paymentsUrl}/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: 'hub@demo.local', password: 'demo123' }),
      });
      if (response.ok) {
        const body = await response.json() as { token: string };
        hubToken = body.token;
        return hubToken;
      }
    } catch (error) {
      log('error', 'hub login retry', { error: error instanceof Error ? error.message : String(error) });
    }
    await sleep(500);
  }
}

const hub = express();
hub.use(express.json({ limit: '20mb' }));
hub.post('/admin/upload', async (req, res) => {
  const sheets = (req.body.sheets ?? []) as Array<Record<string, unknown> & { seq: number }>;
  const stopAfter = req.body.stopAfter as number | undefined;
  const startAfter = Number(req.body.startAfter ?? 0);
  const token = await scoringToken();
  const headers = { 'content-type': 'application/json', authorization: `Bearer ${token}` };
  const opened = await fetch(`${scoringUrl}/batches`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      hubId: req.body.hubId,
      batchId: req.body.batchId,
      examId: req.body.examId,
      total: sheets.length,
    }),
  });
  if (!opened.ok) {
    res.status(502).json({ error: 'batch_open_failed', detail: await opened.text() });
    return;
  }
  let sent = 0;
  let duplicates = 0;
  const checksum = createHash('sha256').update(TINY_PNG).digest('hex');
  for (const sheet of sheets) {
    if (sheet.seq <= startAfter) continue;
    if (stopAfter != null && sent >= stopAfter) break;
    const response = await fetch(`${scoringUrl}/batches/${req.body.hubId}/${req.body.batchId}/sheets/${sheet.seq}`, {
      method: 'PUT',
      headers,
      body: JSON.stringify({
        ...sheet,
        imageBase64: TINY_PNG.toString('base64'),
        checksum,
      }),
    });
    const body = await response.json().catch(() => ({})) as { duplicate?: boolean };
    if (!response.ok) {
      res.status(502).json({ error: 'sheet_failed', seq: sheet.seq, detail: body });
      return;
    }
    sent += 1;
    if (body.duplicate) duplicates += 1;
  }
  res.json({ sent, duplicates, checksum });
});
listen(Number(process.env.HUB_PORT ?? 4013), 'scanning-hub', hub);

const department = express();
let departmentDown = false;
const received: unknown[] = [];
department.get('/health', (_req, res) => res.json({ ok: true, service: 'department' }));
department.post('/admin/faults', express.json(), (req, res) => {
  departmentDown = Boolean(req.body?.down);
  res.json({ down: departmentDown });
});
department.get('/received', (_req, res) => res.json({ received }));
department.post('/hooks', express.raw({ type: 'application/json' }), (req, res) => {
  if (departmentDown) {
    res.status(503).json({ error: 'down' });
    return;
  }
  const raw = Buffer.isBuffer(req.body) ? req.body.toString('utf8') : String(req.body ?? '');
  const expected = `sha256=${signBody(departmentSecret, raw)}`;
  if (req.header('x-pariksha-signature') !== expected) {
    res.status(401).json({ error: 'bad_signature' });
    return;
  }
  received.push(JSON.parse(raw));
  res.json({ ok: true });
});
listen(Number(process.env.DEPARTMENT_PORT ?? 4014), 'department-endpoint', department);
