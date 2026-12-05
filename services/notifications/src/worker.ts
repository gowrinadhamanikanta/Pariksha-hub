import type { ConsumeMessage } from 'amqplib';
import { PrismaClient } from './generated';
import {
  adminToken,
  bindEventQueue,
  consumeQueue,
  createApp,
  id,
  isUnique,
  listen,
  log,
  runWithBroker,
  signBody,
} from '../../../packages/shared/src';

const prisma = new PrismaClient();
const bootId = id();
let ready = false;
const app = createApp('notifications-worker', () => ready);
const smsUrl = process.env.SMS_URL ?? 'http://localhost:4011';
const whatsappUrl = process.env.WHATSAPP_URL ?? 'http://localhost:4012';
const departmentUrl = process.env.DEPARTMENT_URL ?? 'http://localhost:4014';
const departmentSecret = process.env.DEPARTMENT_SECRET ?? 'demo-department';

async function deliveryStatus(dedupeKey: string, create: {
  candidateId: string; channel: string; template: string; entityId: string;
}, send: () => Promise<'sent' | 'dropped'>): Promise<'sent' | 'dropped'> {
  const existing = await prisma.delivery.findUnique({ where: { dedupeKey } });
  if (existing && (existing.status === 'sent' || existing.status === 'dropped')) {
    return existing.status as 'sent' | 'dropped';
  }
  if (!existing) {
    try {
      await prisma.delivery.create({
        data: { id: id(), dedupeKey, status: 'pending', detail: '', ...create },
      });
    } catch (error) {
      if (!isUnique(error)) throw error;
    }
  }
  const status = await send();
  await prisma.delivery.update({ where: { dedupeKey }, data: { status, detail: status } });
  return status;
}

async function postVendor(url: string, key: string, body: unknown): Promise<{ delivered?: boolean; accepted?: boolean }> {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'idempotency-key': key },
    body: JSON.stringify(body),
  });
  if (response.status === 429) throw new Error('vendor_backpressure');
  if (!response.ok) throw new Error(`vendor_${response.status}`);
  return response.json() as Promise<{ delivered?: boolean; accepted?: boolean }>;
}

async function notifyCandidate(input: {
  applicantId: string; phone: string; template: string; entityId: string; text: string;
}): Promise<void> {
  const smsKey = `${input.applicantId}:sms:${input.template}:${input.entityId}`;
  const sms = await deliveryStatus(smsKey, {
    candidateId: input.applicantId,
    channel: 'sms',
    template: input.template,
    entityId: input.entityId,
  }, async () => {
    const result = await postVendor(`${smsUrl}/messages`, smsKey, { to: input.phone, body: input.text });
    return result.delivered ? 'sent' : 'dropped';
  });
  if (sms === 'sent') return;
  const whatsappKey = `${input.applicantId}:whatsapp:${input.template}:${input.entityId}`;
  await deliveryStatus(whatsappKey, {
    candidateId: input.applicantId,
    channel: 'whatsapp',
    template: input.template,
    entityId: input.entityId,
  }, async () => {
    const result = await postVendor(`${whatsappUrl}/messages`, whatsappKey, { to: input.phone, body: input.text });
    return result.accepted ? 'sent' : 'dropped';
  });
}

async function notifyDepartment(payload: { examId: string; revision: number; reason: string; publishAt: string; count: number }, message: ConsumeMessage): Promise<void> {
  const entityId = `${payload.examId}:${payload.revision}`;
  const existing = await prisma.departmentNotice.findUnique({ where: { department_entityId: { department: 'board', entityId } } });
  if (existing?.status === 'delivered') return;
  const body = JSON.stringify({ ...payload, messageId: message.properties.messageId });
  const signature = signBody(departmentSecret, body);
  if (!existing) {
    await prisma.departmentNotice.create({
      data: { id: id(), department: 'board', entityId, body, signature, status: 'pending', attempts: 0 },
    });
  }
  const response = await fetch(`${departmentUrl}/hooks`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-pariksha-signature': `sha256=${signature}` },
    body,
  });
  if (!response.ok) {
    await prisma.departmentNotice.update({
      where: { department_entityId: { department: 'board', entityId } },
      data: { attempts: { increment: 1 }, status: 'pending' },
    });
    throw new Error(`department_${response.status}`);
  }
  await prisma.departmentNotice.update({
    where: { department_entityId: { department: 'board', entityId } },
    data: { status: 'delivered', attempts: { increment: 1 } },
  });
}

app.get('/stats', (_req, res) => {
  res.json({ bootId, ready });
});

app.get('/deliveries', (req, res) => {
  if (req.header('x-admin-token') !== adminToken()) {
    res.status(401).json({ error: 'unauthenticated' });
    return;
  }
  void prisma.delivery.findMany({ orderBy: { createdAt: 'desc' }, take: 100 }).then((deliveries) => {
    res.json({ deliveries });
  });
});

void runWithBroker(process.env.RABBIT_URL ?? 'amqp://localhost', async (conn) => {
  ready = false;
  await bindEventQueue(conn, 'notifications.events', ['admit_card.issued', 'result.published']);
  await consumeQueue(conn, 'notifications.events', async (payload, message) => {
    const body = payload as { examId?: string; revision?: number; reason?: string; publishAt?: string; count?: number; phone?: string; applicantId?: string; applicationId?: string; version?: number };
    const routing = message.fields.routingKey || (body.revision ? 'result.published' : 'admit_card.issued');
    if (routing === 'result.published') {
      await notifyDepartment(body as { examId: string; revision: number; reason: string; publishAt: string; count: number }, message);
      return;
    }
    if (!body.phone || !body.applicantId || !body.applicationId) return;
    await notifyCandidate({
      applicantId: body.applicantId,
      phone: body.phone,
      template: 'admit_card',
      entityId: `${body.applicationId}:${body.version ?? 1}`,
      text: `Your ParikshaHub admit card is ready. Roll ${body.applicationId}.`,
    });
  });
  ready = true;
  await new Promise<void>((resolve) => {
    conn.on('close', () => resolve());
  });
  ready = false;
});

listen(app, Number(process.env.PORT ?? 4104), 'notifications-worker');
