import { Prisma, PrismaClient } from './generated';
import {
  allocate,
  allocationViolations,
  type Assignment,
  type CandidateInput,
  type CentreInput,
  type ShiftInput,
} from '../../../packages/domain/src';
import {
  canonicalHash,
  createApp,
  createRedis,
  createS3,
  getObject,
  id,
  listen,
  mountClock,
  requireAdmin,
  requireUser,
} from '../../../packages/shared/src';

const prisma = new PrismaClient();
const redis = createRedis();
const s3 = createS3();
const app = createApp('allocation-api');

app.post('/exams/:examId/setup', requireAdmin, async (req, res) => {
  const centres = (req.body?.centres ?? []) as Array<{
    id: string; districtId: string; name: string; seats: number; groundFloorSeats: number; scribeSlots: number;
  }>;
  const shifts = (req.body?.shifts ?? []) as Array<{ id: string; code: string; startsAt: string }>;
  if (centres.length === 0 || shifts.length === 0) {
    res.status(400).json({ error: 'centres_and_shifts_required', traceId: req.traceId });
    return;
  }
  for (const centre of centres) {
    const data = {
      districtId: centre.districtId,
      name: centre.name,
      seats: centre.seats,
      groundFloorSeats: centre.groundFloorSeats,
      scribeSlots: centre.scribeSlots,
    };
    await prisma.centre.upsert({
      where: { examId_centreId: { examId: req.params.examId, centreId: centre.id } },
      update: data,
      create: {
        key: `${req.params.examId}:${centre.id}`,
        examId: req.params.examId,
        centreId: centre.id,
        ...data,
      },
    });
  }
  for (const shift of shifts) {
    await prisma.shift.upsert({
      where: { examId_shiftId: { examId: req.params.examId, shiftId: shift.id } },
      update: { code: shift.code, startsAt: shift.startsAt },
      create: { key: `${req.params.examId}:${shift.id}`, examId: req.params.examId, shiftId: shift.id, code: shift.code, startsAt: shift.startsAt },
    });
  }
  res.status(201).json({ centres: centres.length, shifts: shifts.length, traceId: req.traceId });
});

app.get('/exams/:examId/projections/count', requireAdmin, async (req, res) => {
  const count = await prisma.projection.count({ where: { examId: req.params.examId } });
  res.json({ count });
});

app.post('/exams/:examId/runs', requireAdmin, async (req, res) => {
  const projections = await prisma.projection.findMany({ where: { examId: req.params.examId } });
  const centres = await prisma.centre.findMany({ where: { examId: req.params.examId } });
  const shifts = await prisma.shift.findMany({ where: { examId: req.params.examId } });
  if (projections.length === 0 || centres.length === 0 || shifts.length === 0) {
    res.status(400).json({ error: 'missing_inputs', traceId: req.traceId });
    return;
  }
  const input = snapshot(projections, centres, shifts);
  const runId = id();
  await prisma.$transaction([
    prisma.allocationRun.create({
      data: {
        id: runId,
        examId: req.params.examId,
        status: 'queued',
        inputHash: canonicalHash(input),
        input: input as unknown as Prisma.InputJsonValue,
      },
    }),
    prisma.outbox.create({
      data: {
        id: id(),
        kind: 'job',
        destination: 'allocation.run',
        traceId: req.traceId,
        priority: 0,
        payload: { runId },
      },
    }),
  ]);
  res.status(202).json({ runId, candidates: projections.length, traceId: req.traceId });
});

app.get('/runs/:id', requireAdmin, async (req, res) => {
  const run = await prisma.allocationRun.findUnique({ where: { id: req.params.id } });
  if (!run) {
    res.status(404).json({ error: 'not_found', traceId: req.traceId });
    return;
  }
  const seats = await prisma.seat.findMany({ where: { runId: run.id }, orderBy: { applicationId: 'asc' } });
  res.json({ run: publicRun(run), seats, traceId: req.traceId });
});

app.post('/runs/:id/rerun', requireAdmin, async (req, res) => {
  const run = await prisma.allocationRun.findUnique({ where: { id: req.params.id } });
  if (!run || !run.result) {
    res.status(409).json({ error: 'run_not_complete', traceId: req.traceId });
    return;
  }
  const input = run.input as { candidates: CandidateInput[]; centres: CentreInput[]; shifts: ShiftInput[] };
  const again = allocate(input.candidates, input.centres, input.shifts);
  const stored = (run.result as { assignments: Assignment[] }).assignments;
  const identical = canonicalAssignments(stored) === canonicalAssignments(again.assignments);
  res.json({
    identical,
    unallocated: again.unallocated,
    violations: allocationViolations({ ...input, assignments: again.assignments, requireComplete: true }),
    traceId: req.traceId,
  });
});

app.post('/exams/:examId/centres/:centreId/cancel', requireAdmin, async (req, res) => {
  const run = await prisma.allocationRun.findFirst({
    where: { examId: req.params.examId, status: 'completed' },
    orderBy: { createdAt: 'desc' },
  });
  if (!run) {
    res.status(409).json({ error: 'no_completed_run', traceId: req.traceId });
    return;
  }
  await prisma.outbox.create({
    data: {
      id: id(),
      kind: 'job',
      destination: 'allocation.cancel',
      traceId: req.traceId,
      priority: 5,
      payload: { runId: run.id, centreId: req.params.centreId, examId: req.params.examId },
    },
  });
  res.status(202).json({ queued: true, runId: run.id, traceId: req.traceId });
});

app.post('/exams/:examId/admit-cards', requireAdmin, async (req, res) => {
  const run = await prisma.allocationRun.findFirst({
    where: { examId: req.params.examId, status: 'completed' },
    orderBy: { createdAt: 'desc' },
  });
  if (!run) {
    res.status(409).json({ error: 'no_completed_run', traceId: req.traceId });
    return;
  }
  const seats = await prisma.seat.findMany({ where: { runId: run.id } });
  await prisma.outbox.createMany({
    data: seats.map((seat) => ({
      id: id(),
      kind: 'job',
      destination: 'admit.generate',
      traceId: req.traceId,
      priority: 1,
      payload: {
        jobId: `${seat.applicationId}:${run.id}:1`,
        applicationId: seat.applicationId,
        examId: seat.examId,
        runId: run.id,
        version: 1,
      },
    })),
  });
  res.status(202).json({ queued: seats.length, traceId: req.traceId });
});

app.get('/exams/:examId/admit-cards/summary', requireAdmin, async (req, res) => {
  const cards = await prisma.admitCard.findMany({ where: { examId: req.params.examId } });
  const current = cards.filter((card) => card.status === 'current');
  const duplicateCurrent = current.length - new Set(current.map((card) => card.applicationId)).size;
  res.json({
    total: cards.length,
    current: current.length,
    invalid: cards.filter((card) => card.status === 'invalid').length,
    duplicateCurrent,
  });
});

app.get('/applications/:applicationId/admit-card', requireUser(['candidate', 'admin', 'helpdesk']), async (req, res) => {
  const card = await prisma.admitCard.findFirst({
    where: { applicationId: req.params.applicationId, status: 'current' },
    orderBy: { version: 'desc' },
  });
  if (req.user?.role === 'candidate') {
    const projection = await prisma.projection.findUnique({ where: { applicationId: req.params.applicationId } });
    if (!projection || projection.applicantId !== req.user.applicantId) {
      res.status(403).json({ error: 'forbidden', traceId: req.traceId });
      return;
    }
  }
  res.json({
    status: card ? 'ready' : 'pending',
    card: card && {
      version: card.version,
      centreId: card.centreId,
      shiftId: card.shiftId,
      seatNo: card.seatNo,
      rollNumber: card.rollNumber,
      qrToken: card.qrToken,
    },
    traceId: req.traceId,
  });
});

app.get('/applications/:applicationId/admit-card/file', requireUser(['candidate', 'admin', 'helpdesk']), async (req, res) => {
  if (req.user?.role === 'candidate') {
    const projection = await prisma.projection.findUnique({ where: { applicationId: req.params.applicationId } });
    if (!projection || projection.applicantId !== req.user.applicantId) {
      res.status(403).json({ error: 'forbidden', traceId: req.traceId });
      return;
    }
  }
  const card = await prisma.admitCard.findFirst({
    where: { applicationId: req.params.applicationId, status: 'current' },
    orderBy: { version: 'desc' },
  });
  if (!card) {
    res.status(404).json({ error: 'not_ready', traceId: req.traceId });
    return;
  }
  const bytes = await getObject(s3, card.objectKey);
  res.setHeader('content-type', 'application/pdf');
  res.send(bytes);
});

app.get('/public/qr/:token', async (req, res) => {
  const card = await prisma.admitCard.findUnique({ where: { qrToken: req.params.token } });
  if (!card) {
    res.status(404).json({ valid: false, status: 'unknown' });
    return;
  }
  const centre = await prisma.centre.findUnique({ where: { key: `${card.examId}:${card.centreId}` } });
  const shift = await prisma.shift.findUnique({ where: { key: `${card.examId}:${card.shiftId}` } });
  res.json({
    valid: card.status === 'current',
    status: card.status,
    candidateName: card.candidateName,
    rollNumber: card.rollNumber,
    examId: card.examId,
    centre: centre?.name ?? card.centreId,
    shift: shift?.code ?? card.shiftId,
    seatNo: card.status === 'current' ? card.seatNo : undefined,
  });
});

app.get('/invariants', requireAdmin, async (_req, res) => {
  const violations: string[] = [];
  const runs = await prisma.allocationRun.findMany({ where: { status: 'completed' } });
  for (const run of runs) {
    const input = run.input as { candidates: CandidateInput[]; centres: CentreInput[]; shifts: ShiftInput[] };
    const seats = await prisma.seat.findMany({ where: { runId: run.id } });
    const assignments: Assignment[] = seats.map((seat) => ({
      applicationId: seat.applicationId,
      centreId: seat.centreId,
      shiftId: seat.shiftId,
      seatNo: seat.seatNo,
      groundFloor: seat.groundFloor,
      scribe: seat.scribe,
    }));
    violations.push(...allocationViolations({ ...input, assignments, requireComplete: true }).map((item) => `${run.id}: ${item}`));
    const again = allocate(input.candidates, input.centres, input.shifts);
    const stored = (run.result as { assignments: Assignment[] }).assignments;
    if (canonicalAssignments(again.assignments) !== canonicalAssignments(stored)) {
      violations.push(`${run.id}: stored result does not match a fresh allocation`);
    }
  }
  res.json({ ok: violations.length === 0, violations });
});

mountClock(app, redis);
listen(app, Number(process.env.PORT ?? 4002), 'allocation-api');

function snapshot(
  projections: Array<{
    applicationId: string; submittedAt: Date; preferences: Prisma.JsonValue; needsGroundFloor: boolean; needsScribe: boolean;
  }>,
  centres: Array<{ centreId: string; districtId: string; seats: number; groundFloorSeats: number; scribeSlots: number }>,
  shifts: Array<{ shiftId: string; startsAt: string }>,
) {
  const candidates: CandidateInput[] = projections.map((row) => ({
    applicationId: row.applicationId,
    submittedAt: row.submittedAt.toISOString(),
    preferences: row.preferences as string[],
    needsGroundFloor: row.needsGroundFloor,
    needsScribe: row.needsScribe,
  })).sort((a, b) => a.submittedAt.localeCompare(b.submittedAt) || a.applicationId.localeCompare(b.applicationId));
  const centreInputs: CentreInput[] = centres.map((centre) => ({
    id: centre.centreId,
    districtId: centre.districtId,
    seats: centre.seats,
    groundFloorSeats: centre.groundFloorSeats,
    scribeSlots: centre.scribeSlots,
  })).sort((a, b) => a.id.localeCompare(b.id));
  const shiftInputs: ShiftInput[] = shifts.map((shift) => ({ id: shift.shiftId, startsAt: shift.startsAt }))
    .sort((a, b) => a.startsAt.localeCompare(b.startsAt) || a.id.localeCompare(b.id));
  return { candidates, centres: centreInputs, shifts: shiftInputs };
}

function canonicalAssignments(rows: Assignment[]): string {
  return JSON.stringify([...rows]
    .sort((a, b) => a.applicationId.localeCompare(b.applicationId))
    .map((row) => [row.applicationId, row.centreId, row.shiftId, row.seatNo, row.groundFloor, row.scribe]));
}

function publicRun(run: { id: string; examId: string; status: string; inputHash: string; result: Prisma.JsonValue; createdAt: Date }) {
  const result = run.result as { unallocated?: string[] } | null;
  return {
    id: run.id,
    examId: run.examId,
    status: run.status,
    inputHash: run.inputHash,
    unallocated: result?.unallocated ?? [],
    createdAt: run.createdAt,
  };
}
