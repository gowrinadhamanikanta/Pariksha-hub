export {};

const payments = process.env.PAYMENTS_URL ?? 'http://localhost:4001';
const allocation = process.env.ALLOCATION_URL ?? 'http://localhost:4002';
const scoring = process.env.SCORING_URL ?? 'http://localhost:4003';
const targets = [
  payments,
  allocation,
  scoring,
  process.env.NOTIFICATIONS_URL ?? 'http://localhost:4004',
  process.env.READ_URL ?? 'http://localhost:4005',
  process.env.GATEWAY_URL ?? 'http://localhost:4010',
  process.env.ALLOCATION_WORKER_URL ?? 'http://localhost:4102',
  process.env.SCORING_WORKER_URL ?? 'http://localhost:4103',
];
const headers = { 'content-type': 'application/json', 'x-admin-token': process.env.ADMIN_TOKEN ?? 'demo-admin' };

async function waitHealthy(): Promise<void> {
  const started = Date.now();
  for (;;) {
    const checks = await Promise.all(targets.map(async (url) => {
      try {
        const response = await fetch(`${url}/health`);
        return response.ok;
      } catch {
        return false;
      }
    }));
    if (checks.every(Boolean)) return;
    if (Date.now() - started > 120_000) throw new Error(`services not healthy: ${targets.filter((_, index) => !checks[index]).join(', ')}`);
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
}

async function send(url: string, method: string, body?: unknown, extra: Record<string, string> = {}): Promise<any> {
  const response = await fetch(url, {
    method,
    headers: { ...headers, ...extra },
    body: body == null ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  const parsed = text ? JSON.parse(text) : {};
  if (!response.ok) throw new Error(`${method} ${url} -> ${response.status} ${text}`);
  return parsed;
}

async function main(): Promise<void> {
  await waitHealthy();
  const examId = 'demo';
  await send(`${allocation}/exams/${examId}/setup`, 'POST', {
    centres: [
      { id: 'c1', districtId: 'd1', name: 'Saptagiri Government College', seats: 40, groundFloorSeats: 10, scribeSlots: 4 },
      { id: 'c2', districtId: 'd2', name: 'River District High School', seats: 40, groundFloorSeats: 10, scribeSlots: 4 },
    ],
    shifts: [
      { id: 's1', code: 'Day 1 morning', startsAt: '2026-04-12T09:00:00.000Z' },
      { id: 's2', code: 'Day 1 afternoon', startsAt: '2026-04-12T14:00:00.000Z' },
    ],
  });
  const candidate = await send(`${payments}/dev/applicants`, 'POST', {
    examId,
    email: 'candidate@demo.local',
    password: 'demo123',
    name: 'Ananya Rao',
    dob: '1999-07-19',
    phone: '9000001111',
    disability: 'none',
    feeWaiver: true,
    preferences: ['d1', 'd2'],
    submittedAt: '2026-01-15T09:00:00.000Z',
  });
  if (candidate.duplicate) {
    console.log(JSON.stringify({
      examId,
      candidateApplicationId: candidate.applicationId,
      rollNumber: candidate.rollNumber,
      duplicate: true,
      logins: 'password demo123 for every @demo.local account',
    }));
    return;
  }
  const peer = await send(`${payments}/exams/${examId}/applications/bulk`, 'POST', {
    applicants: [{
      name: 'Karthik Menon',
      dob: '1997-02-02',
      phone: '9000002222',
      disability: 'ground_floor',
      feeWaiver: true,
      preferences: ['d1', 'd2'],
      submittedAt: '2026-01-15T09:05:00.000Z',
    }],
  });
  const login = await send(`${payments}/login`, 'POST', { email: 'admin@demo.local', password: 'demo123' }, { 'x-admin-token': '' });
  const auth = { authorization: `Bearer ${login.token}` };
  const peerView = await send(`${payments}/applications/${peer.applicationIds[0]}`, 'GET', undefined, auth);
  const questions = [1, 2, 3, 4, 5].map((no) => ({ no, correct: ['A'], dropped: false }));
  await send(`${scoring}/exams/${examId}/shifts/s1/keys`, 'POST', { questions, reason: 'Demo provisional key' });
  const deadline = () => Date.now() + 60_000;
  let projections = 0;
  let until = deadline();
  while (projections < 2 && Date.now() < until) {
    const body = await send(`${allocation}/exams/${examId}/projections/count`, 'GET');
    projections = body.count;
    if (projections < 2) await new Promise((resolve) => setTimeout(resolve, 300));
  }
  if (projections < 2) throw new Error('demo projections were not stored');
  const run = await send(`${allocation}/exams/${examId}/runs`, 'POST', {});
  let status = '';
  until = deadline();
  while (status !== 'completed' && Date.now() < until) {
    const body = await send(`${allocation}/runs/${run.runId}`, 'GET');
    status = body.run?.status;
    if (status !== 'completed') await new Promise((resolve) => setTimeout(resolve, 300));
  }
  if (status !== 'completed') throw new Error('demo allocation did not finish');
  await send(`${allocation}/exams/${examId}/admit-cards`, 'POST', {});
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  const { createHash } = await import('crypto');
  const checksum = createHash('sha256').update(Buffer.from(png, 'base64')).digest('hex');
  await send(`${scoring}/batches`, 'POST', { hubId: 'demo-hub', batchId: 'demo-batch', examId, total: 2 }, auth);
  const sheets = [
    { seq: 1, applicationId: candidate.applicationId, applicantId: candidate.applicantId, rollNumber: candidate.rollNumber, answers: ['A', 'A', 'A', 'B', 'A'] },
    { seq: 2, applicationId: peer.applicationIds[0], applicantId: '', rollNumber: peerView.application.rollNumber, answers: ['A', 'C', 'A', 'A', 'A'] },
  ];
  for (const sheet of sheets) {
    await send(`${scoring}/batches/demo-hub/demo-batch/sheets/${sheet.seq}`, 'PUT', {
      ...sheet,
      shiftId: 's1',
      dob: sheet.seq === 1 ? '1999-07-19' : '1997-02-02',
      imageBase64: png,
      checksum,
    }, auth);
  }
  until = deadline();
  let scored = 0;
  while (scored < 2 && Date.now() < until) {
    const summary = await send(`${scoring}/exams/${examId}/scoring-summary`, 'GET');
    scored = summary.sheets?.scored ?? 0;
    if (scored < 2) await new Promise((resolve) => setTimeout(resolve, 300));
  }
  if (scored < 2) throw new Error('demo sheets were not scored');
  await send(`${scoring}/exams/${examId}/normalise`, 'POST', { triggerKeyId: 'manual:demo' });
  until = deadline();
  let normVersion = 0;
  while (normVersion < 1 && Date.now() < until) {
    const summary = await send(`${scoring}/exams/${examId}/scoring-summary`, 'GET');
    normVersion = summary.normVersion ?? 0;
    if (normVersion < 1) await new Promise((resolve) => setTimeout(resolve, 300));
  }
  if (normVersion < 1) throw new Error('demo normalisation did not finish');
  await send(`${scoring}/exams/${examId}/publications`, 'POST', {
    publishAt: '2026-04-20T10:00:00.000Z',
    reason: 'Demo publication',
  });
  console.log(JSON.stringify({
    examId,
    candidateApplicationId: candidate.applicationId,
    rollNumber: candidate.rollNumber,
    logins: 'password demo123 for every @demo.local account',
  }));
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
