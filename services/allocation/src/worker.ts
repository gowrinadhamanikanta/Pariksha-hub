import type { ConsumeMessage } from 'amqplib';
import { Prisma, PrismaClient } from './generated';
import {
  allocate,
  reallocateAfterCancellation,
  type Assignment,
  type CandidateInput,
  type CentreInput,
  type ShiftInput,
} from '../../../packages/domain/src';
import {
  adminToken,
  bindEventQueue,
  consumeQueue,
  createApp,
  createRedis,
  createS3,
  ensureBucket,
  id,
  isUnique,
  listen,
  log,
  putObject,
  relayUntilClose,
  runWithBroker,
} from '../../../packages/shared/src';
import { renderAdmitCard } from './pdf';

const prisma = new PrismaClient();
const redis = createRedis();
const s3 = createS3();
const bootId = id();
let ready = false;
let paceMs = 0;
let crashOnNext = false;
const processed: string[] = [];
const app = createApp('allocation-worker', () => ready);
const publicWeb = process.env.PUBLIC_WEB_URL ?? 'http://localhost:8080';

app.get('/stats', (_req, res) => {
  res.json({ bootId, ready, paceMs, processed: processed.length, recent: processed.slice(-40) });
});

app.post('/admin/pace', (req, res) => {
  if (req.header('x-admin-token') !== adminToken()) {
    res.status(401).json({ error: 'unauthenticated' });
    return;
  }
  paceMs = Number(req.body?.ms ?? 0);
  res.json({ paceMs });
});

app.post('/admin/crash-next', (req, res) => {
  if (req.header('x-admin-token') !== adminToken()) {
    res.status(401).json({ error: 'unauthenticated' });
    return;
  }
  crashOnNext = true;
  res.json({ crashOnNext: true });
});

function messageId(message: ConsumeMessage, fallback: string): string {
  return message.properties.messageId ?? fallback;
}

async function remember(messageIdValue: string, write: (tx: Prisma.TransactionClient) => Promise<void>): Promise<'done' | 'duplicate'> {
  try {
    await prisma.$transaction(async (tx) => {
      await tx.inbox.create({ data: { id: messageIdValue } });
      await write(tx);
    });
    return 'done';
  } catch (error) {
    if (isUnique(error)) return 'duplicate';
    throw error;
  }
}

async function onEligible(payload: {
  applicationId: string;
  applicantId: string;
  examId: string;
  name: string;
  dob: string;
  phone: string;
  rollNumber: string;
  submittedAt: string;
  preferences: string[];
  needsGroundFloor: boolean;
  needsScribe: boolean;
  photoKey: string;
}, message: ConsumeMessage): Promise<void> {
  await remember(messageId(message, payload.applicationId), async (tx) => {
    await tx.projection.upsert({
      where: { applicationId: payload.applicationId },
      update: {
        photoKey: payload.photoKey,
        phone: payload.phone,
        name: payload.name,
      },
      create: {
        applicationId: payload.applicationId,
        examId: payload.examId,
        applicantId: payload.applicantId,
        name: payload.name,
        dob: payload.dob,
        phone: payload.phone,
        rollNumber: payload.rollNumber,
        submittedAt: new Date(payload.submittedAt),
        preferences: payload.preferences,
        needsGroundFloor: payload.needsGroundFloor,
        needsScribe: payload.needsScribe,
        photoKey: payload.photoKey,
      },
    });
  });
}

async function onPhoto(payload: { applicationId: string; photoKey: string }, message: ConsumeMessage): Promise<void> {
  const projection = await prisma.projection.findUnique({ where: { applicationId: payload.applicationId } });
  if (!projection) throw new Error('projection not ready for photo update');
  const result = await remember(messageId(message, `${payload.applicationId}:photo`), async (tx) => {
    await tx.projection.update({ where: { applicationId: payload.applicationId }, data: { photoKey: payload.photoKey } });
    const run = await tx.allocationRun.findFirst({ where: { examId: projection.examId, status: 'completed' }, orderBy: { createdAt: 'desc' } });
    if (!run) return;
    const seat = await tx.seat.findFirst({ where: { runId: run.id, applicationId: payload.applicationId } });
    if (!seat) return;
    const latest = await tx.admitCard.findFirst({ where: { applicationId: payload.applicationId }, orderBy: { version: 'desc' } });
    const version = (latest?.version ?? 0) + 1;
    await tx.outbox.create({
      data: {
        id: id(),
        kind: 'job',
        destination: 'admit.generate',
        traceId: String(message.properties.headers?.traceId ?? ''),
        priority: 10,
        payload: {
          jobId: `${payload.applicationId}:${run.id}:${version}`,
          applicationId: payload.applicationId,
          examId: projection.examId,
          runId: run.id,
          version,
        },
      },
    });
  });
  if (result === 'duplicate') return;
}

async function onRun(payload: { runId: string }): Promise<void> {
  const run = await prisma.allocationRun.findUnique({ where: { id: payload.runId } });
  if (!run) throw new Error(`missing run ${payload.runId}`);
  if (run.status === 'completed') return;
  const input = run.input as { candidates: CandidateInput[]; centres: CentreInput[]; shifts: ShiftInput[] };
  const outcome = allocate(input.candidates, input.centres, input.shifts);
  try {
    await prisma.$transaction(async (tx) => {
      const current = await tx.allocationRun.findUnique({ where: { id: run.id } });
      if (current?.status === 'completed') return;
      if (outcome.assignments.length > 0) {
        await tx.seat.createMany({
          data: outcome.assignments.map((assignment) => ({
            id: id(),
            runId: run.id,
            examId: run.examId,
            ...assignment,
          })),
        });
      }
      await tx.allocationRun.update({
        where: { id: run.id },
        data: { status: 'completed', result: outcome as unknown as Prisma.InputJsonValue },
      });
      await tx.outbox.create({
        data: {
          id: id(),
          kind: 'event',
          destination: 'allocation.completed',
          traceId: run.id,
          priority: 0,
          payload: { runId: run.id, examId: run.examId, seated: outcome.assignments.length, unallocated: outcome.unallocated.length },
        },
      });
    });
  } catch (error) {
    if (!isUnique(error)) throw error;
  }
}

async function onCancel(payload: { runId: string; centreId: string; examId: string }): Promise<void> {
  const run = await prisma.allocationRun.findUnique({ where: { id: payload.runId } });
  if (!run?.result) throw new Error('run not ready to cancel');
  const input = run.input as { candidates: CandidateInput[]; centres: CentreInput[]; shifts: ShiftInput[] };
  const previous = (run.result as { assignments: Assignment[] }).assignments;
  const inputHash = `${run.inputHash}:cancel:${payload.centreId}`;
  const existingCancel = await prisma.allocationRun.findFirst({ where: { inputHash } });
  if (existingCancel) return;
  const outcome = reallocateAfterCancellation({ ...input, previous, cancelledCentreId: payload.centreId });
  const nextId = id();
  await prisma.$transaction(async (tx) => {
    await tx.allocationRun.create({
      data: {
        id: nextId,
        examId: payload.examId,
        status: 'completed',
        inputHash,
        input: { ...input, centres: input.centres.filter((centre) => centre.id !== payload.centreId) } as unknown as Prisma.InputJsonValue,
        result: outcome as unknown as Prisma.InputJsonValue,
      },
    });
    if (outcome.assignments.length > 0) {
      await tx.seat.createMany({
        data: outcome.assignments.map((assignment) => ({ id: id(), runId: nextId, examId: payload.examId, ...assignment })),
      });
    }
    for (const applicationId of outcome.moved) {
      const latest = await tx.admitCard.findFirst({ where: { applicationId }, orderBy: { version: 'desc' } });
      const version = (latest?.version ?? 0) + 1;
      await tx.outbox.create({
        data: {
          id: id(),
          kind: 'job',
          destination: 'admit.generate',
          traceId: nextId,
          priority: 10,
          payload: { jobId: `${applicationId}:${nextId}:${version}`, applicationId, examId: payload.examId, runId: nextId, version },
        },
      });
    }
  });
}

async function writeQr(token: string, body: unknown): Promise<void> {
  await redis.set(`qr:${token}`, JSON.stringify(body));
}

async function onAdmit(payload: { jobId: string; applicationId: string; examId: string; runId: string; version: number }): Promise<void> {
  if (crashOnNext) {
    crashOnNext = false;
    log('error', 'admit worker exiting before ack', { jobId: payload.jobId });
    setTimeout(() => process.exit(1), 20);
    await new Promise(() => undefined);
  }
  const existing = await prisma.admitCard.findUnique({ where: { jobId: payload.jobId } });
  if (existing) {
    const siblings = await prisma.admitCard.findMany({ where: { applicationId: existing.applicationId } });
    for (const card of siblings) {
      await publishQr(card);
    }
    return;
  }
  const projection = await prisma.projection.findUnique({ where: { applicationId: payload.applicationId } });
  const seat = await prisma.seat.findFirst({ where: { runId: payload.runId, applicationId: payload.applicationId } });
  if (!projection || !seat) throw new Error(`admit inputs missing for ${payload.applicationId}`);
  const centre = await prisma.centre.findUnique({ where: { key: `${payload.examId}:${seat.centreId}` } });
  const shift = await prisma.shift.findUnique({ where: { key: `${payload.examId}:${seat.shiftId}` } });
  const qrToken = id().replace(/-/g, '');
  const verifyUrl = `${publicWeb}/qr/${qrToken}`;
  const pdf = await renderAdmitCard({
    name: projection.name,
    rollNumber: projection.rollNumber,
    examId: payload.examId,
    centreName: centre?.name ?? seat.centreId,
    shiftCode: shift?.code ?? seat.shiftId,
    seatNo: seat.seatNo,
    photoKey: projection.photoKey,
    verifyUrl,
  });
  const objectKey = `admit/${payload.examId}/${payload.applicationId}/v${payload.version}.pdf`;
  await putObject(s3, objectKey, pdf, 'application/pdf');
  if (paceMs > 0) await new Promise((resolve) => setTimeout(resolve, paceMs));
  const previous = await prisma.admitCard.findMany({ where: { applicationId: payload.applicationId, status: 'current' } });
  const card = await prisma.$transaction(async (tx) => {
    await tx.admitCard.updateMany({ where: { applicationId: payload.applicationId, status: 'current' }, data: { status: 'invalid' } });
    return tx.admitCard.create({
      data: {
        id: id(),
        jobId: payload.jobId,
        applicationId: payload.applicationId,
        examId: payload.examId,
        version: payload.version,
        status: 'current',
        objectKey,
        qrToken,
        centreId: seat.centreId,
        shiftId: seat.shiftId,
        seatNo: seat.seatNo,
        rollNumber: projection.rollNumber,
        candidateName: projection.name,
      },
    });
  });
  for (const old of previous) {
    await publishQr({ ...old, status: 'invalid' });
    await prisma.outbox.create({
      data: {
        id: id(),
        kind: 'event',
        destination: 'admit_card.invalidated',
        traceId: payload.jobId,
        priority: 0,
        payload: { applicationId: old.applicationId, qrToken: old.qrToken, version: old.version },
      },
    });
  }
  await publishQr(card);
  await prisma.outbox.create({
    data: {
      id: id(),
      kind: 'event',
      destination: 'admit_card.issued',
      traceId: payload.jobId,
      priority: 0,
      payload: {
        applicationId: card.applicationId,
        applicantId: projection.applicantId,
        phone: projection.phone,
        examId: card.examId,
        version: card.version,
        qrToken: card.qrToken,
        rollNumber: card.rollNumber,
      },
    },
  });
  processed.push(payload.jobId);
}

type QrCard = {
  qrToken: string;
  rollNumber: string;
  examId: string;
  centreId: string;
  shiftId: string;
  seatNo: number;
  candidateName: string;
  status: string;
};

function qrBody(card: QrCard & { centreName?: string; shiftCode?: string }, valid: boolean) {
  return {
    valid,
    status: valid ? 'current' : 'invalid',
    candidateName: card.candidateName,
    rollNumber: card.rollNumber,
    examId: card.examId,
    centre: card.centreName || card.centreId,
    shift: card.shiftCode || card.shiftId,
    seatNo: valid ? card.seatNo : undefined,
  };
}

async function publishQr(card: QrCard): Promise<void> {
  const valid = card.status === 'current';
  const centre = await prisma.centre.findUnique({ where: { key: `${card.examId}:${card.centreId}` } });
  const shift = await prisma.shift.findUnique({ where: { key: `${card.examId}:${card.shiftId}` } });
  await writeQr(card.qrToken, qrBody({ ...card, centreName: centre?.name, shiftCode: shift?.code }, valid));
}

async function refreshQrSnapshots(): Promise<void> {
  const cards = await prisma.admitCard.findMany();
  for (const card of cards) await publishQr(card);
}

void runWithBroker(process.env.RABBIT_URL ?? 'amqp://localhost', async (conn) => {
  ready = false;
  await ensureBucket(s3);
  await refreshQrSnapshots();
  await bindEventQueue(conn, 'allocation.events', ['application.eligible', 'applicant.photo_updated']);
  await consumeQueue(conn, 'allocation.events', async (payload, message) => {
    const body = payload as { examId?: string; applicationId: string; photoKey?: string };
    if (!body.examId && body.photoKey) await onPhoto({ applicationId: body.applicationId, photoKey: body.photoKey }, message);
    else await onEligible(body as Parameters<typeof onEligible>[0], message);
  });
  await consumeQueue(conn, 'allocation.run', async (payload) => {
    await onRun(payload as { runId: string });
  });
  await consumeQueue(conn, 'allocation.cancel', async (payload) => {
    await onCancel(payload as { runId: string; centreId: string; examId: string });
  }, true);
  await consumeQueue(conn, 'admit.generate', async (payload) => {
    await onAdmit(payload as { jobId: string; applicationId: string; examId: string; runId: string; version: number });
  }, true);
  ready = true;
  log('info', 'allocation worker consuming', { bootId });
  await relayUntilClose({
    conn,
    redis,
    service: 'allocation',
    bootId,
    prisma,
    queues: [
      { name: 'allocation.run' },
      { name: 'allocation.cancel', priority: true },
      { name: 'admit.generate', priority: true },
    ],
  });
  ready = false;
});

listen(app, Number(process.env.PORT ?? 4102), 'allocation-worker');
