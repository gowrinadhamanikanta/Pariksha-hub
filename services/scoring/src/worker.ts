import { Prisma, PrismaClient } from './generated';
import {
  isReadableImage,
  normaliseExam,
  scoreSheet,
  type QuestionKey,
} from '../../../packages/domain/src';
import {
  bindEventQueue,
  consumeQueue,
  createApp,
  createRedis,
  createS3,
  ensureBucket,
  getObject,
  id,
  isUnique,
  listen,
  log,
  relayUntilClose,
  runWithBroker,
  sha256,
} from '../../../packages/shared/src';

const prisma = new PrismaClient();
const redis = createRedis();
const s3 = createS3();
const bootId = id();
let ready = false;
const app = createApp('scoring-worker', () => ready);

type SheetRow = Awaited<ReturnType<typeof prisma.sheet.findUniqueOrThrow>>;
type KeyRow = Awaited<ReturnType<typeof prisma.answerKey.findUniqueOrThrow>>;

async function writeScore(sheet: SheetRow, key: KeyRow): Promise<void> {
  const existing = await prisma.scoreRow.findUnique({
    where: { sheetId_keyVersion: { sheetId: sheet.id, keyVersion: key.version } },
  });
  if (!existing) {
    const scored = scoreSheet(sheet.answers as (string | null)[], key.questions as QuestionKey[]);
    try {
      await prisma.scoreRow.create({
        data: {
          id: id(),
          sheetId: sheet.id,
          applicationId: sheet.applicationId,
          shiftId: sheet.shiftId,
          examId: sheet.examId,
          keyId: key.id,
          keyVersion: key.version,
          rawQuarters: scored.rawQuarters,
          wrongCount: scored.wrongCount,
          details: scored.details as unknown as Prisma.InputJsonValue,
          dob: sheet.dob,
        },
      });
    } catch (error) {
      if (!isUnique(error)) throw error;
    }
  }
  if (sheet.status === 'queued') {
    await prisma.sheet.update({ where: { id: sheet.id }, data: { status: 'scored' } });
  }
}

async function latestScores(examId: string) {
  const rows = await prisma.scoreRow.findMany({ where: { examId }, orderBy: [{ sheetId: 'asc' }, { keyVersion: 'desc' }] });
  const seen = new Set<string>();
  const latest = [];
  for (const row of rows) {
    if (seen.has(row.sheetId)) continue;
    seen.add(row.sheetId);
    latest.push(row);
  }
  return latest;
}

async function recompute(examId: string, triggerKeyId: string): Promise<void> {
  let norm = await prisma.normVersion.findUnique({ where: { triggerKeyId } });
  if (!norm) {
    const max = await prisma.normVersion.aggregate({ where: { examId }, _max: { version: true } });
    try {
      norm = await prisma.normVersion.create({
        data: {
          id: id(),
          examId,
          version: (max._max.version ?? 0) + 1,
          triggerKeyId,
          shiftStats: {},
          overallMean: '0.00000000',
          overallSd: '0.00000000',
        },
      });
    } catch (error) {
      if (!isUnique(error)) throw error;
      norm = await prisma.normVersion.findUnique({ where: { triggerKeyId } });
    }
  }
  if (!norm) throw new Error('norm version missing');
  const scores = await latestScores(examId);
  if (scores.length === 0) return;
  const computed = normaliseExam(scores.map((score) => ({
    id: score.id,
    shiftId: score.shiftId,
    rawQuarters: score.rawQuarters,
  })));
  await prisma.normVersion.update({
    where: { id: norm.id },
    data: {
      shiftStats: computed.shiftStats as unknown as Prisma.InputJsonValue,
      overallMean: computed.overallMean,
      overallSd: computed.overallSd,
    },
  });
  for (const score of scores) {
    await prisma.scoreRow.update({
      where: { id: score.id },
      data: { normalised: computed.byId[score.id], normVersion: norm.version },
    });
  }
  await redis.set(`norm:${examId}`, JSON.stringify({ version: norm.version, overallMean: computed.overallMean, overallSd: computed.overallSd }));
}

async function onScore(payload: { sheetId: string }): Promise<void> {
  const sheet = await prisma.sheet.findUnique({ where: { id: payload.sheetId } });
  if (!sheet) throw new Error(`missing sheet ${payload.sheetId}`);
  if (sheet.status === 'corrupt' || sheet.status === 'review') return;
  const bytes = await getObject(s3, sheet.imageKey);
  const actual = sha256(bytes);
  if (actual !== sheet.checksum || !isReadableImage(bytes)) {
    await prisma.sheet.update({ where: { id: sheet.id }, data: { status: 'corrupt' } });
    await prisma.alert.create({
      data: {
        id: id(),
        type: 'corrupt_sheet',
        message: `Sheet ${sheet.id} from ${sheet.hubId}/${sheet.batchId}#${sheet.seq} could not be read`,
        refId: sheet.id,
        traceId: sheet.id,
      },
    });
    return;
  }
  const key = await prisma.answerKey.findFirst({
    where: { examId: sheet.examId, shiftId: sheet.shiftId, status: { in: ['provisional', 'final'] } },
    orderBy: { version: 'desc' },
  });
  if (!key) throw new Error(`answer key not ready for ${sheet.shiftId}`);
  await writeScore(sheet, key);
}

async function onRescore(payload: { shiftId: string; keyId: string }): Promise<void> {
  const key = await prisma.answerKey.findUnique({ where: { id: payload.keyId } });
  if (!key) throw new Error('missing key');
  const sheets = await prisma.sheet.findMany({ where: { examId: key.examId, shiftId: payload.shiftId, status: { in: ['scored', 'queued'] } } });
  for (const sheet of sheets) await writeScore(sheet, key);
  await recompute(key.examId, key.id);
}

async function onNormalise(payload: { examId: string; triggerKeyId: string }): Promise<void> {
  await recompute(payload.examId, payload.triggerKeyId);
}

app.get('/stats', (_req, res) => {
  res.json({ bootId, ready });
});

void runWithBroker(process.env.RABBIT_URL ?? 'amqp://localhost', async (conn) => {
  ready = false;
  await ensureBucket(s3);
  await bindEventQueue(conn, 'scoring.events', ['key.revised']);
  await consumeQueue(conn, 'scoring.score', async (payload) => {
    await onScore(payload as { sheetId: string });
  });
  await consumeQueue(conn, 'scoring.rescore', async (payload) => {
    await onRescore(payload as { shiftId: string; keyId: string });
  });
  await consumeQueue(conn, 'scoring.normalise', async (payload) => {
    await onNormalise(payload as { examId: string; triggerKeyId: string });
  });
  ready = true;
  await relayUntilClose({
    conn,
    redis,
    service: 'scoring',
    bootId,
    prisma,
    queues: [
      { name: 'scoring.score' },
      { name: 'scoring.rescore' },
      { name: 'scoring.normalise' },
    ],
  });
  ready = false;
});

listen(app, Number(process.env.PORT ?? 4103), 'scoring-worker');
