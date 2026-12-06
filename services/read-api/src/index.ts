import {
  createApp,
  createRedis,
  listen,
  mountClock,
  now,
  requireAdmin,
  requireUser,
} from '../../../packages/shared/src';

const redis = createRedis();
const app = createApp('read-api');

type ResultRow = {
  applicationId: string;
  examId: string;
  rollNumber: string;
  applicantId: string;
  dob: string;
  rank: number;
  normalised: string;
  raw: string;
  wrongCount: number;
  keyVersion: number;
  normVersion: number;
  revision: number;
  reason: string;
  publishAt: string;
};

function visible(row: ResultRow) {
  return {
    rollNumber: row.rollNumber,
    examId: row.examId,
    rank: row.rank,
    normalised: row.normalised,
    raw: row.raw,
    wrongCount: row.wrongCount,
    keyVersion: row.keyVersion,
    normVersion: row.normVersion,
    revision: row.revision,
    reason: row.reason,
    publishAt: row.publishAt,
  };
}

app.get('/results/:applicationId', requireAdmin, async (req, res) => {
  const raw = await redis.get(`result:${req.params.applicationId}`);
  if (!raw) {
    res.status(404).json({ error: 'not_published', traceId: req.traceId });
    return;
  }
  const row = JSON.parse(raw) as ResultRow;
  if (new Date(row.publishAt) > await now(redis)) {
    res.status(403).json({ error: 'not_yet', publishAt: row.publishAt, traceId: req.traceId });
    return;
  }
  res.json({ ...visible(row), traceId: req.traceId });
});

app.post('/results/lookup', async (req, res) => {
  const rollNumber = String(req.body?.rollNumber ?? '');
  const dob = String(req.body?.dob ?? '');
  const applicationId = await redis.get(`result-roll:${rollNumber}`);
  if (!applicationId) {
    res.status(404).json({ error: 'not_found', traceId: req.traceId });
    return;
  }
  const raw = await redis.get(`result:${applicationId}`);
  if (!raw) {
    res.status(404).json({ error: 'not_found', traceId: req.traceId });
    return;
  }
  const row = JSON.parse(raw) as ResultRow;
  if (row.dob !== dob) {
    res.status(404).json({ error: 'not_found', traceId: req.traceId });
    return;
  }
  if (new Date(row.publishAt) > await now(redis)) {
    res.status(403).json({ error: 'not_yet', publishAt: row.publishAt, traceId: req.traceId });
    return;
  }
  res.json({ ...visible(row), traceId: req.traceId });
});

app.get('/qr/:token', async (req, res) => {
  const raw = await redis.get(`qr:${req.params.token}`);
  if (!raw) {
    res.status(404).json({ valid: false, status: 'unknown' });
    return;
  }
  const body = JSON.parse(raw) as {
    valid: boolean;
    status: string;
    candidateName?: string;
    rollNumber: string;
    examId: string;
    centre?: string;
    shift?: string;
    centreId?: string;
    shiftId?: string;
    seatNo?: number;
  };
  res.json({
    valid: body.valid,
    status: body.status,
    candidateName: body.candidateName,
    rollNumber: body.rollNumber,
    examId: body.examId,
    centre: body.centre ?? body.centreId,
    shift: body.shift ?? body.shiftId,
    seatNo: body.valid ? body.seatNo : undefined,
  });
});

app.get('/me/result', requireUser(['candidate']), async (req, res) => {
  const index = await redis.get(`result-applicant:${req.user?.applicantId}`);
  if (!index) {
    res.status(404).json({ error: 'not_published', traceId: req.traceId });
    return;
  }
  const raw = await redis.get(`result:${index}`);
  if (!raw) {
    res.status(404).json({ error: 'not_published', traceId: req.traceId });
    return;
  }
  const row = JSON.parse(raw) as ResultRow;
  if (new Date(row.publishAt) > await now(redis)) {
    res.status(403).json({ error: 'not_yet', publishAt: row.publishAt, traceId: req.traceId });
    return;
  }
  res.json({ ...visible(row), traceId: req.traceId });
});

app.get('/admin/sample', requireAdmin, async (_req, res) => {
  const keys = await redis.keys('result:*');
  const clock = await now(redis);
  let applicationId: string | null = null;
  for (const key of keys) {
    if (!key.startsWith('result:')) continue;
    const raw = await redis.get(key);
    if (!raw) continue;
    const row = JSON.parse(raw) as { publishAt?: string };
    if (row.publishAt && new Date(row.publishAt) > clock) continue;
    applicationId = key.slice('result:'.length);
    break;
  }
  res.json({ applicationId });
});

mountClock(app, redis);
listen(app, Number(process.env.PORT ?? 4005), 'read-api');
