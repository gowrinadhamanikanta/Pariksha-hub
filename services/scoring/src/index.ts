import { Prisma, PrismaClient } from './generated';
import {
  compareMerit,
  explainScoreChange,
  normaliseExam,
  quartersToRaw,
  reviseKey,
  type KeyChange,
  type QuestionKey,
  type ScoreDetail,
} from '../../../packages/domain/src';
import {
  createApp,
  createRedis,
  createS3,
  ensureBucket,
  id,
  isUnique,
  listen,
  mountClock,
  now,
  putObject,
  requireAdmin,
  requireUser,
  sha256,
} from '../../../packages/shared/src';

const prisma = new PrismaClient();
const redis = createRedis();
const s3 = createS3();
const app = createApp('scoring-api');

app.post('/exams/:examId/shifts/:shiftId/keys', requireAdmin, async (req, res) => {
  const questions = req.body?.questions as QuestionKey[] | undefined;
  if (!questions?.length) {
    res.status(400).json({ error: 'questions_required', traceId: req.traceId });
    return;
  }
  try {
    const key = await prisma.answerKey.create({
      data: {
        id: id(),
        examId: req.params.examId,
        shiftId: req.params.shiftId,
        version: 1,
        status: 'provisional',
        questions: questions as unknown as Prisma.InputJsonValue,
        reason: req.body?.reason ?? 'provisional key',
      },
    });
    res.status(201).json({ keyId: key.id, version: key.version, traceId: req.traceId });
  } catch (error) {
    if (!isUnique(error)) throw error;
    const existing = await prisma.answerKey.findFirst({
      where: { examId: req.params.examId, shiftId: req.params.shiftId, version: 1 },
    });
    res.status(200).json({ keyId: existing?.id, version: 1, duplicate: true, traceId: req.traceId });
  }
});

app.post('/shifts/:shiftId/keys/revise', requireAdmin, async (req, res) => {
  const examId = typeof req.body?.examId === 'string' ? req.body.examId : undefined;
  const changes = Array.isArray(req.body?.changes) ? req.body.changes as KeyChange[] : [];
  const summary = revisionSummary(changes);
  if (!summary) {
    res.status(400).json({
      error: 'invalid_changes',
      message: 'The answer key was not revised. Enter a question number and a revised answer.',
      traceId: req.traceId,
    });
    return;
  }
  const current = await prisma.answerKey.findFirst({
    where: { shiftId: req.params.shiftId, ...(examId ? { examId } : {}), status: { in: ['provisional', 'final'] } },
    orderBy: { version: 'desc' },
  });
  if (!current) {
    res.status(404).json({
      error: 'key_not_found',
      message: 'The answer key was not revised. No answer key exists for this shift.',
      traceId: req.traceId,
    });
    return;
  }
  let questions: QuestionKey[];
  try {
    questions = reviseKey(current.questions as QuestionKey[], changes);
  } catch (error) {
    const detail = error instanceof Error ? error.message : '';
    const unknown = detail.startsWith('unknown question ');
    res.status(400).json({
      error: unknown ? 'unknown_question' : 'revision_failed',
      message: unknown
        ? `The answer key was not revised. Question ${detail.slice('unknown question '.length)} is not on this key.`
        : 'The answer key was not revised.',
      traceId: req.traceId,
    });
    return;
  }
  const created = await prisma.$transaction(async (tx) => {
    await tx.answerKey.update({ where: { id: current.id }, data: { status: 'superseded' } });
    const next = await tx.answerKey.create({
      data: {
        id: id(),
        examId: current.examId,
        shiftId: current.shiftId,
        version: current.version + 1,
        status: 'final',
        questions: questions as unknown as Prisma.InputJsonValue,
        reason: req.body?.reason ?? 'revised key',
      },
    });
    await tx.outbox.create({
      data: {
        id: id(),
        kind: 'job',
        destination: 'scoring.rescore',
        traceId: req.traceId,
        priority: 0,
        payload: { shiftId: current.shiftId, keyId: next.id },
      },
    });
    await tx.outbox.create({
      data: {
        id: id(),
        kind: 'event',
        destination: 'key.revised',
        traceId: req.traceId,
        priority: 0,
        payload: { examId: current.examId, shiftId: current.shiftId, keyId: next.id, version: next.version, reason: next.reason },
      },
    });
    return next;
  });
  res.status(202).json({
    keyId: created.id,
    version: created.version,
    message: `Answer key revised. ${summary}`,
    traceId: req.traceId,
  });
});

function revisionSummary(changes: KeyChange[]): string | null {
  if (changes.length === 0) return null;
  const lines: string[] = [];
  for (const change of changes) {
    if (!change || !Number.isInteger(change.no) || change.no < 1) return null;
    if (change.drop) {
      lines.push(`Question ${change.no} was dropped.`);
      continue;
    }
    if (!Array.isArray(change.correct) || change.correct.length === 0) return null;
    if (change.correct.some((answer) => typeof answer !== 'string' || answer.trim() === '')) return null;
    lines.push(`Question ${change.no} is now ${change.correct.join(', ')}.`);
  }
  return lines.join(' ');
}

app.post('/batches', requireUser(['hub', 'admin']), async (req, res) => {
  const { hubId, batchId, examId, total } = req.body ?? {};
  if (!hubId || !batchId || !examId || !total) {
    res.status(400).json({ error: 'invalid_batch', traceId: req.traceId });
    return;
  }
  const existing = await prisma.batch.findUnique({ where: { hubId_batchId: { hubId, batchId } } });
  if (existing) {
    res.json({ id: existing.id, duplicate: true, received: existing.received, total: existing.total, traceId: req.traceId });
    return;
  }
  const batch = await prisma.batch.create({
    data: { id: id(), hubId, batchId, examId, total: Number(total), status: 'open' },
  });
  res.status(201).json({ id: batch.id, duplicate: false, traceId: req.traceId });
});

app.put('/batches/:hubId/:batchId/sheets/:seq', requireUser(['hub', 'admin']), async (req, res) => {
  const batch = await prisma.batch.findUnique({
    where: { hubId_batchId: { hubId: req.params.hubId, batchId: req.params.batchId } },
  });
  if (!batch) {
    res.status(404).json({ error: 'batch_not_found', traceId: req.traceId });
    return;
  }
  const seq = Number(req.params.seq);
  const image = Buffer.from(String(req.body?.imageBase64 ?? ''), 'base64');
  const actualChecksum = sha256(image);
  const declared = String(req.body?.checksum ?? '');
  await ensureBucket(s3);
  const imageKey = `sheets/${req.params.hubId}/${req.params.batchId}/${seq}.bin`;
  await putObject(s3, imageKey, image, 'application/octet-stream');
  const machineReadable = req.body?.machineReadable !== false;
  try {
    const sheet = await prisma.sheet.create({
      data: {
        id: id(),
        examId: batch.examId,
        applicationId: req.body.applicationId,
        applicantId: req.body.applicantId ?? '',
        shiftId: req.body.shiftId,
        hubId: req.params.hubId,
        batchId: req.params.batchId,
        seq,
        checksum: declared,
        imageKey,
        answers: (req.body.answers ?? []) as Prisma.InputJsonValue,
        dob: req.body.dob ?? '1990-01-01',
        rollNumber: req.body.rollNumber ?? '',
        status: machineReadable ? 'queued' : 'review',
      },
    });
    await prisma.batch.update({ where: { id: batch.id }, data: { received: { increment: 1 } } });
    if (!machineReadable) {
      await prisma.alert.create({
        data: {
          id: id(),
          type: 'needs_review',
          message: `Sheet ${sheet.id} needs a person to read it`,
          refId: sheet.id,
          traceId: req.traceId,
        },
      });
    } else {
      await prisma.outbox.create({
        data: {
          id: id(),
          kind: 'job',
          destination: 'scoring.score',
          traceId: req.traceId,
          priority: 0,
          payload: { sheetId: sheet.id, actualChecksum },
        },
      });
    }
    res.status(201).json({ sheetId: sheet.id, duplicate: false, status: sheet.status, traceId: req.traceId });
  } catch (error) {
    if (!isUnique(error)) throw error;
    const sheet = await prisma.sheet.findFirst({
      where: { hubId: req.params.hubId, batchId: req.params.batchId, seq },
    });
    res.json({ sheetId: sheet?.id, duplicate: true, status: sheet?.status, traceId: req.traceId });
  }
});

app.get('/batches/:hubId/:batchId', requireUser(['hub', 'admin']), async (req, res) => {
  const batch = await prisma.batch.findUnique({
    where: { hubId_batchId: { hubId: req.params.hubId, batchId: req.params.batchId } },
  });
  if (!batch) {
    res.status(404).json({ error: 'not_found', traceId: req.traceId });
    return;
  }
  const sheets = await prisma.sheet.findMany({
    where: { hubId: req.params.hubId, batchId: req.params.batchId },
    select: { seq: true, status: true, applicationId: true },
    orderBy: { seq: 'asc' },
  });
  res.json({ ...batch, sheets, traceId: req.traceId });
});

app.post('/exams/:examId/normalise', requireAdmin, async (req, res) => {
  const triggerKeyId = String(req.body?.triggerKeyId ?? `manual:${req.params.examId}`);
  await prisma.outbox.create({
    data: {
      id: id(),
      kind: 'job',
      destination: 'scoring.normalise',
      traceId: req.traceId,
      priority: 0,
      payload: { examId: req.params.examId, triggerKeyId },
    },
  });
  res.status(202).json({ triggerKeyId, traceId: req.traceId });
});

app.get('/exams/:examId/scoring-summary', requireAdmin, async (req, res) => {
  const sheets = await prisma.sheet.groupBy({ by: ['status'], where: { examId: req.params.examId }, _count: { _all: true } });
  const scores = await prisma.scoreRow.count({ where: { examId: req.params.examId } });
  const latest = await latestScoresForExam(req.params.examId);
  const applied = latest.length === 0 ? 0 : Math.min(...latest.map((score) => score.normVersion));
  res.json({
    sheets: Object.fromEntries(sheets.map((row) => [row.status, row._count?._all ?? 0])),
    scoreRows: scores,
    normVersion: applied,
    traceId: req.traceId,
  });
});

app.get('/applications/:applicationId/marks', requireUser(['candidate', 'admin', 'helpdesk']), async (req, res) => {
  const scores = await prisma.scoreRow.findMany({
    where: { applicationId: req.params.applicationId },
    orderBy: { keyVersion: 'asc' },
  });
  if (req.user?.role === 'candidate') {
    const sheet = await prisma.sheet.findFirst({ where: { applicationId: req.params.applicationId } });
    if (!sheet || sheet.applicantId !== req.user.applicantId) {
      res.status(403).json({ error: 'forbidden', traceId: req.traceId });
      return;
    }
  }
  const latest = scores.at(-1);
  const previous = scores.length > 1 ? scores.at(-2) : undefined;
  const changes = latest && previous
    ? explainScoreChange(previous.details as ScoreDetail[], latest.details as ScoreDetail[])
    : [];
  const currentScores = latest ? await latestScoresForExam(latest.examId) : [];
  const computed = normaliseExam(currentScores.map((score) => ({
    id: score.id,
    shiftId: score.shiftId,
    rawQuarters: score.rawQuarters,
  })));
  const current = latest && currentScores.find((score) => score.applicationId === req.params.applicationId);
  res.json({
    official: false,
    versions: current ? [{
      raw: quartersToRaw(current.rawQuarters),
      wrongCount: countWrong(current.details),
      normalisation: computed.byId[current.id] ?? quartersToRaw(current.rawQuarters),
      normalised: current.normalised,
      normVersion: current.normVersion,
    }] : [],
    changes,
    traceId: req.traceId,
  });
});

function countWrong(details: unknown): number {
  if (!Array.isArray(details)) return 0;
  return details.filter((detail) => {
    return Boolean(detail) && typeof detail === 'object' && (detail as ScoreDetail).outcome === 'wrong';
  }).length;
}

async function latestScoresForExam(examId: string) {
  const rows = await prisma.scoreRow.findMany({
    where: { examId },
    orderBy: [{ sheetId: 'asc' }, { keyVersion: 'desc' }],
  });
  const seen = new Set<string>();
  const latest = [];
  for (const row of rows) {
    if (seen.has(row.sheetId)) continue;
    seen.add(row.sheetId);
    latest.push(row);
  }
  return latest;
}

app.get('/alerts', requireUser(['reviewer', 'admin']), async (_req, res) => {
  const alerts = await prisma.alert.findMany({ orderBy: { createdAt: 'desc' }, take: 100 });
  res.json({ alerts });
});

app.get('/sheets', requireUser(['reviewer', 'admin']), async (req, res) => {
  const status = req.query.status?.toString();
  const sheets = await prisma.sheet.findMany({
    where: status ? { status } : { status: { in: ['review', 'corrupt'] } },
    orderBy: { createdAt: 'desc' },
    take: 200,
  });
  res.json({
    sheets: sheets.map((sheet) => ({
      id: sheet.id,
      status: sheet.status,
      examId: sheet.examId,
      shiftId: sheet.shiftId,
      hubId: sheet.hubId,
      batchId: sheet.batchId,
      seq: sheet.seq,
      rollNumber: sheet.rollNumber,
    })),
  });
});

app.post('/exams/:examId/publications', requireAdmin, async (req, res) => {
  const sheets = await prisma.sheet.findMany({ where: { examId: req.params.examId } });
  const waiting = sheets.filter((sheet) => sheet.status !== 'scored');
  if (sheets.length === 0 || waiting.length > 0) {
    res.status(409).json({
      error: 'not_ready',
      detail: 'Publication waits until every sheet is scored against the current key. Review and corrupt sheets block publication and nothing else.',
      waiting: waiting.length,
      traceId: req.traceId,
    });
    return;
  }
  const publishAt = new Date(req.body?.publishAt ?? (await now(redis)).toISOString());
  const reason = String(req.body?.reason ?? 'initial publication');
  const max = await prisma.publication.aggregate({ where: { examId: req.params.examId }, _max: { revision: true } });
  const revision = (max._max?.revision ?? 0) + 1;
  const scores = await prisma.scoreRow.findMany({ where: { examId: req.params.examId }, orderBy: [{ applicationId: 'asc' }, { keyVersion: 'desc' }] });
  const latest = new Map<string, (typeof scores)[number]>();
  for (const score of scores) {
    const held = latest.get(score.applicationId);
    if (!held || score.keyVersion > held.keyVersion) latest.set(score.applicationId, score);
  }
  const ranked = [...latest.values()].map((score) => ({
    applicationId: score.applicationId,
    normalised: score.normalised,
    wrongCount: score.wrongCount,
    dob: score.dob,
    raw: quartersToRaw(score.rawQuarters),
    rollNumber: '',
    normVersion: score.normVersion,
    keyVersion: score.keyVersion,
  })).sort(compareMerit);
  const sheetsByApp = new Map(sheets.map((sheet) => [sheet.applicationId, sheet]));
  await prisma.publication.create({
    data: { id: id(), examId: req.params.examId, revision, reason, publishAt },
  });
  await prisma.answerKey.updateMany({
    where: { examId: req.params.examId, status: 'provisional' },
    data: { status: 'final' },
  });
  for (let index = 0; index < ranked.length; index += 1) {
    const row = ranked[index];
    const sheet = sheetsByApp.get(row.applicationId);
    const snapshot = {
      applicationId: row.applicationId,
      examId: req.params.examId,
      rollNumber: sheet?.rollNumber ?? '',
      applicantId: sheet?.applicantId ?? '',
      dob: row.dob,
      rank: index + 1,
      normalised: row.normalised,
      raw: row.raw,
      wrongCount: row.wrongCount,
      keyVersion: row.keyVersion,
      normVersion: row.normVersion,
      revision,
      reason,
      publishAt: publishAt.toISOString(),
    };
    await redis.set(`result:${row.applicationId}`, JSON.stringify(snapshot));
    if (snapshot.rollNumber) await redis.set(`result-roll:${snapshot.rollNumber}`, row.applicationId);
    if (snapshot.applicantId) await redis.set(`result-applicant:${snapshot.applicantId}`, row.applicationId);
  }
  await prisma.outbox.create({
    data: {
      id: id(),
      kind: 'event',
      destination: 'result.published',
      traceId: req.traceId,
      priority: 0,
      payload: {
        examId: req.params.examId,
        revision,
        reason,
        publishAt: publishAt.toISOString(),
        count: ranked.length,
      },
    },
  });
  res.status(201).json({ revision, publishAt: publishAt.toISOString(), count: ranked.length, traceId: req.traceId });
});

app.get('/invariants', requireAdmin, async (_req, res) => {
  const violations: string[] = [];
  const grouped = await prisma.scoreRow.groupBy({
    by: ['sheetId', 'keyVersion'],
    _count: { _all: true },
  });
  for (const row of grouped) {
    if (row._count._all > 1) violations.push(`sheet ${row.sheetId} scored ${row._count._all} times for key ${row.keyVersion}`);
  }
  const scores = await prisma.scoreRow.findMany({ take: 5000 });
  for (const score of scores) {
    if (!score.keyId || score.normVersion < 0) violations.push(`score ${score.id} missing version`);
    const sheet = await prisma.sheet.findUnique({ where: { id: score.sheetId } });
    if (!sheet) violations.push(`score ${score.id} has no sheet`);
  }
  res.json({ ok: violations.length === 0, violations });
});

mountClock(app, redis);
listen(app, Number(process.env.PORT ?? 4003), 'scoring-api');
