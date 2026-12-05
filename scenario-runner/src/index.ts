export {};

const payments = process.env.PAYMENTS_URL ?? 'http://localhost:4001';
const paymentsWorker = process.env.PAYMENTS_WORKER_URL ?? 'http://localhost:4101';
const allocation = process.env.ALLOCATION_URL ?? 'http://localhost:4002';
const allocationWorker = process.env.ALLOCATION_WORKER_URL ?? 'http://localhost:4102';
const scoring = process.env.SCORING_URL ?? 'http://localhost:4003';
const readApi = process.env.READ_URL ?? 'http://localhost:4005';
const gateway = process.env.GATEWAY_URL ?? 'http://localhost:4010';
const hub = process.env.HUB_URL ?? 'http://localhost:4013';
const adminToken = process.env.ADMIN_TOKEN ?? 'demo-admin';

const adminHeaders = { 'content-type': 'application/json', 'x-admin-token': adminToken };

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

async function sleep(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

async function request(url: string, options: RequestInit = {}): Promise<{ status: number; body: any }> {
  const response = await fetch(url, options);
  const text = await response.text();
  const body = text ? JSON.parse(text) : {};
  return { status: response.status, body };
}

async function post(url: string, body: unknown, headers: Record<string, string> = adminHeaders): Promise<any> {
  const result = await request(url, { method: 'POST', headers, body: JSON.stringify(body) });
  if (result.status >= 300) throw new Error(`POST ${url} -> ${result.status} ${JSON.stringify(result.body)}`);
  return result.body;
}

async function put(url: string, body: unknown, headers = adminHeaders): Promise<any> {
  const result = await request(url, { method: 'PUT', headers, body: JSON.stringify(body) });
  if (result.status >= 300) throw new Error(`PUT ${url} -> ${result.status} ${JSON.stringify(result.body)}`);
  return result.body;
}

async function get(url: string, headers: Record<string, string> = adminHeaders): Promise<any> {
  const result = await request(url, { headers });
  if (result.status >= 300) throw new Error(`GET ${url} -> ${result.status} ${JSON.stringify(result.body)}`);
  return result.body;
}

async function waitFor(label: string, read: () => Promise<any>, ready: (body: any) => boolean, timeoutMs = 45_000): Promise<any> {
  const started = Date.now();
  let last: unknown = null;
  while (Date.now() - started < timeoutMs) {
    try {
      const body = await read();
      last = body;
      if (ready(body)) return body;
    } catch (error) {
      last = error instanceof Error ? error.message : String(error);
    }
    await sleep(250);
  }
  throw new Error(`timed out waiting for ${label}: ${JSON.stringify(last)}`);
}

async function login(email: string): Promise<string> {
  const body = await post(`${payments}/login`, { email, password: 'demo123' }, { 'content-type': 'application/json' });
  return body.token as string;
}

function bearer(token: string): Record<string, string> {
  return { 'content-type': 'application/json', authorization: `Bearer ${token}` };
}

function iso(index: number): string {
  return new Date(Date.UTC(2026, 1, 1, 0, 0, index)).toISOString();
}

async function resetFaults(): Promise<void> {
  await post(`${payments}/admin/clock`, { now: null });
  await post(`${gateway}/admin/faults`, { timeoutMs: 0, queryStatus: '' });
  await post(`${paymentsWorker}/admin/reconcile`, { enabled: true });
}

async function checkInvariants(): Promise<void> {
  for (const [name, url] of [
    ['payments', `${payments}/invariants`],
    ['allocation', `${allocation}/invariants`],
    ['scoring', `${scoring}/invariants`],
  ] as const) {
    const body = await get(url);
    assert(body.ok, `${name} invariants failed: ${JSON.stringify(body.violations)}`);
  }
}

async function scenario1(): Promise<void> {
  await resetFaults();
  await post(`${paymentsWorker}/admin/reconcile`, { enabled: false });
  await post(`${gateway}/admin/faults`, { timeoutMs: 5000, queryStatus: '' });
  const token = await login('admin@demo.local');
  const auth = bearer(token);
  const examId = `s1-${Date.now()}`;
  const created = await post(`${payments}/exams/${examId}/applications/bulk`, {
    applicants: [{
      name: 'Late Callback Candidate',
      dob: '1998-04-02',
      phone: '9000000001',
      disability: 'none',
      feeWaiver: false,
      preferences: ['d1'],
      submittedAt: iso(1),
    }],
  });
  const applicationId = created.applicationIds[0] as string;
  const pay = await post(`${payments}/applications/${applicationId}/pay`, {}, auth);
  assert(pay.timedOut === true, `payment did not time out: ${JSON.stringify(pay)}`);
  assert(pay.chargeId, 'missing charge id');
  const before = await get(`${payments}/applications/${applicationId}`, auth);
  assert(before.payment.status === 'pending', 'payment should stay pending after a timeout');
  assert(before.ledgerCount === 0, 'a timed out payment must not create a charge');
  const first = await post(`${gateway}/admin/callback`, { chargeId: pay.chargeId, eventId: `${pay.chargeId}-a`, status: 'success' });
  assert(first.capture === true, `first callback should capture: ${JSON.stringify(first)}`);
  const later = new Date(Date.now() + 60 * 60 * 1000).toISOString();
  await post(`${payments}/admin/clock`, { now: later });
  const second = await post(`${gateway}/admin/callback`, { chargeId: pay.chargeId, eventId: `${pay.chargeId}-b`, status: 'success' });
  assert(second.duplicate === true, `late callback should be a duplicate: ${JSON.stringify(second)}`);
  const after = await get(`${payments}/applications/${applicationId}`, auth);
  assert(after.payment.status === 'captured', 'payment should be captured once');
  assert(after.ledgerCount === 1, `ledger count ${after.ledgerCount}`);
  assert(after.callbacks.length === 2, 'both callbacks should be recorded');
  const times = after.callbacks.map((row: { receivedAt: string }) => new Date(row.receivedAt).getTime()).sort();
  assert(times[1] - times[0] >= 59 * 60 * 1000, 'one callback should be an hour later');
  await post(`${paymentsWorker}/admin/reconcile`, { enabled: true });
  await post(`${payments}/internal/settle`, { chargeId: pay.chargeId, query: 'success' });
  const settled = await get(`${payments}/applications/${applicationId}`, auth);
  assert(settled.ledgerCount === 1, 'reconciliation must not charge again');
  await resetFaults();
  await checkInvariants();
}

async function scenario2(): Promise<void> {
  await resetFaults();
  const examId = `s2-${Date.now()}`;
  const districts = ['d1', 'd2', 'd3'];
  await post(`${allocation}/exams/${examId}/setup`, {
    centres: districts.flatMap((districtId, districtIndex) => [1, 2].map((n) => ({
      id: `c${districtIndex + 1}${n}`,
      districtId,
      name: `Centre ${districtId}-${n}`,
      seats: 80,
      groundFloorSeats: 20,
      scribeSlots: 10,
    }))),
    shifts: [
      { id: 's1', code: 'Day 1 morning', startsAt: '2026-04-12T09:00:00.000Z' },
      { id: 's2', code: 'Day 1 afternoon', startsAt: '2026-04-12T14:00:00.000Z' },
      { id: 's3', code: 'Day 2 morning', startsAt: '2026-04-13T09:00:00.000Z' },
    ],
  });
  const count = 150;
  const applicants = Array.from({ length: count }, (_, index) => ({
    name: `Applicant ${index + 1}`,
    dob: `199${index % 10}-0${(index % 8) + 1}-15`,
    phone: `90000${String(index).padStart(5, '0')}`,
    disability: index % 17 === 0 ? 'scribe' : index % 6 === 0 ? 'ground_floor' : 'none',
    feeWaiver: true,
    preferences: [districts[index % 3], districts[(index + 1) % 3], districts[(index + 2) % 3]],
    submittedAt: iso(index + 1),
  }));
  await post(`${payments}/exams/${examId}/applications/bulk`, { applicants });
  await waitFor('projections', () => get(`${allocation}/exams/${examId}/projections/count`), (body) => body.count === count, 90_000);
  const started = await post(`${allocation}/exams/${examId}/runs`, {});
  const finished = await waitFor('allocation run', () => get(`${allocation}/runs/${started.runId}`), (body) => body.run?.status === 'completed');
  assert(finished.seats.length === count, `seated ${finished.seats.length} of ${count}`);
  const rerun = await post(`${allocation}/runs/${started.runId}/rerun`, {});
  assert(rerun.identical === true, 'rerun was not identical');
  assert(rerun.unallocated.length === 0, `unallocated ${rerun.unallocated.join(',')}`);
  assert(rerun.violations.length === 0, `violations ${rerun.violations.join(',')}`);
  const ground = finished.seats.filter((seat: { groundFloor: boolean }) => seat.groundFloor).length;
  assert(ground > 0, 'expected some ground-floor seats');
  await checkInvariants();
}

async function scenario4(): Promise<void> {
  await resetFaults();
  const examId = `s4-${Date.now()}`;
  const count = 12;
  await post(`${allocation}/exams/${examId}/setup`, {
    centres: [{ id: 'c1', districtId: 'd1', name: 'Hall 1', seats: 40, groundFloorSeats: 8, scribeSlots: 4 }],
    shifts: [{ id: 's1', code: 'Morning', startsAt: '2026-04-12T09:00:00.000Z' }],
  });
  await post(`${payments}/exams/${examId}/applications/bulk`, {
    applicants: Array.from({ length: count }, (_, index) => ({
      name: `Card ${index + 1}`,
      dob: '1995-06-01',
      phone: `9111100${String(index).padStart(3, '0')}`,
      disability: 'none',
      feeWaiver: true,
      preferences: ['d1'],
      submittedAt: iso(index + 1),
    })),
  });
  await waitFor('s4 projections', () => get(`${allocation}/exams/${examId}/projections/count`), (body) => body.count === count);
  const started = await post(`${allocation}/exams/${examId}/runs`, {});
  await waitFor('s4 run', () => get(`${allocation}/runs/${started.runId}`), (body) => body.run?.status === 'completed');
  await post(`${allocationWorker}/admin/pace`, { ms: 300 });
  await post(`${allocation}/exams/${examId}/admit-cards`, {});
  const midway = await waitFor('admit progress', async () => (await request(`${allocationWorker}/stats`)).body, (body) => body.processed >= 4, 30_000);
  await post(`${allocationWorker}/admin/crash-next`, {});
  await waitFor('worker restart', async () => (await request(`${allocationWorker}/stats`)).body, (body) => body.bootId && body.bootId !== midway.bootId, 40_000);
  await post(`${allocationWorker}/admin/pace`, { ms: 0 });
  const summary = await waitFor('admit cards', () => get(`${allocation}/exams/${examId}/admit-cards/summary`), (body) => body.current === count && body.duplicateCurrent === 0, 40_000);
  assert(summary.total === count, `expected ${count} cards, found ${summary.total}`);
  await checkInvariants();
}

async function scenario7(): Promise<void> {
  await resetFaults();
  const token = await login('admin@demo.local');
  const auth = bearer(token);
  const examId = `s7-${Date.now()}`;
  const questions = Array.from({ length: 8 }, (_, index) => ({ no: index + 1, correct: ['A'], dropped: false }));
  await post(`${scoring}/exams/${examId}/shifts/s1/keys`, { questions, reason: 'provisional' });
  const sheets = Array.from({ length: 8 }, (_, index) => ({
    seq: index + 1,
    applicationId: `${examId}-app-${index + 1}`,
    applicantId: `${examId}-person-${index + 1}`,
    shiftId: 's1',
    dob: '1994-01-01',
    rollNumber: `S7${index + 1}`,
    answers: questions.map((_, question) => (question === 5 && index % 2 === 0 ? 'B' : 'A')),
  }));
  const batchId = `${examId}-batch`;
  const first = await post(`${hub}/admin/upload`, { examId, hubId: 'hub-a', batchId, sheets, stopAfter: 3 });
  assert(first.sent === 3, `first slice sent ${first.sent}`);
  const partial = await get(`${scoring}/batches/hub-a/${batchId}`, auth);
  assert(partial.sheets.length === 3, 'resume point should keep the first three sheets');
  const rest = await post(`${hub}/admin/upload`, { examId, hubId: 'hub-a', batchId, sheets, startAfter: 3 });
  assert(rest.sent === 5 && rest.duplicates === 0, `resume sent ${rest.sent} duplicates ${rest.duplicates}`);
  const resumed = await get(`${scoring}/batches/hub-a/${batchId}`, auth);
  assert(resumed.sheets.length === 8, 'resumed batch should contain every sheet once');
  const again = await post(`${hub}/admin/upload`, { examId, hubId: 'hub-b', batchId, sheets });
  assert(again.sent === 8 && again.duplicates === 8, `second hub should be all duplicates, got ${JSON.stringify(again)}`);
  const summary = await waitFor('scores', () => get(`${scoring}/exams/${examId}/scoring-summary`), (body) => (body.sheets?.scored ?? 0) === 8);
  assert(summary.scoreRows === 8, `scored twice or lost sheets: ${summary.scoreRows}`);
  await checkInvariants();
}

async function scenario10(): Promise<void> {
  await resetFaults();
  const token = await login('admin@demo.local');
  const auth = bearer(token);
  const examId = `s10-${Date.now()}`;
  const questions = Array.from({ length: 20 }, (_, index) => ({ no: index + 1, correct: ['A'], dropped: false }));
  await post(`${scoring}/exams/${examId}/shifts/s1/keys`, { questions });
  await post(`${scoring}/exams/${examId}/shifts/s2/keys`, { questions });
  const makeSheets = (shiftId: string) => [0, 1, 2, 3].map((index) => ({
    seq: index + 1,
    applicationId: `${examId}-${shiftId}-${index}`,
    applicantId: `${examId}-person-${shiftId}-${index}`,
    shiftId,
    dob: `1992-0${index + 1}-10`,
    rollNumber: `${shiftId}${index}`,
    answers: questions.map((_, question) => (question === 10 + index ? 'C' : 'A')),
  }));
  await post(`${hub}/admin/upload`, { examId, hubId: 'hub-1', batchId: `${examId}-s1`, sheets: makeSheets('s1') });
  await post(`${hub}/admin/upload`, { examId, hubId: 'hub-1', batchId: `${examId}-s2`, sheets: makeSheets('s2') });
  await waitFor('initial scores', () => get(`${scoring}/exams/${examId}/scoring-summary`), (body) => (body.sheets?.scored ?? 0) === 8);
  await post(`${scoring}/exams/${examId}/normalise`, { triggerKeyId: `manual:${examId}` });
  await waitFor('norm v1', () => get(`${scoring}/exams/${examId}/scoring-summary`), (body) => body.normVersion >= 1);
  const before = await get(`${scoring}/applications/${examId}-s1-0/marks`, auth);
  assert(before.versions.length === 1, 'provisional score missing');
  await post(`${scoring}/shifts/s1/keys/revise`, {
    examId,
    reason: 'Revised after objections',
    changes: [
      { no: 1, correct: ['B'] },
      { no: 2, correct: ['B'] },
      { no: 3, correct: ['B'] },
      { no: 4, drop: true },
    ],
  });
  await waitFor('rescore', () => get(`${scoring}/exams/${examId}/scoring-summary`), (body) => body.scoreRows >= 12 && body.normVersion >= 2);
  const after = await get(`${scoring}/applications/${examId}-s1-0/marks`, auth);
  const changed = new Set((after.changes ?? []).map((change: { no: number }) => change.no));
  for (const no of [1, 2, 3, 4]) assert(changed.has(no), `question ${no} missing from explanation ${JSON.stringify(after.changes)}`);
  assert(String(after.changes.find((change: { no: number }) => change.no === 4).text).includes('dropped'), 'dropped question not explained');
  assert(after.versions.at(-1).normVersion >= 2, 'normalisation was not recomputed');
  assert(after.versions.at(-1).normalised !== before.versions[0].normalised || after.versions.at(-1).raw !== before.versions[0].raw, 'marks did not change');
  const publishAt = new Date(Date.now() + 60 * 60 * 1000).toISOString();
  await post(`${scoring}/exams/${examId}/publications`, { publishAt, reason: 'Result publication' });
  const hidden = await request(`${readApi}/results/${examId}-s1-0`, { headers: adminHeaders });
  const hiddenPeer = await request(`${readApi}/results/${examId}-s2-0`, { headers: adminHeaders });
  assert(hidden.status === 403 && hiddenPeer.status === 403, 'results were visible before the announced minute');
  await post(`${readApi}/admin/clock`, { now: new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString() });
  const shown = await get(`${readApi}/results/${examId}-s1-0`);
  const shownPeer = await get(`${readApi}/results/${examId}-s2-0`);
  assert(shown.revision === shownPeer.revision, 'candidates did not see the same publication');
  assert(shown.normalised && shownPeer.normalised, 'published marks missing');
  await post(`${payments}/admin/clock`, { now: null });
  await checkInvariants();
}

const scenarios: Record<string, () => Promise<void>> = {
  '1': scenario1,
  '2': scenario2,
  '4': scenario4,
  '7': scenario7,
  '10': scenario10,
};

async function main(): Promise<void> {
  const selected = process.argv[2] && process.argv[2] !== 'all' ? [process.argv[2]] : ['1', '2', '4', '7', '10'];
  for (const name of selected) {
    const scenario = scenarios[name];
    if (!scenario) throw new Error(`unknown scenario ${name}`);
    const started = Date.now();
    console.log(`scenario ${name} starting`);
    await scenario();
    console.log(`scenario ${name} passed in ${Date.now() - started}ms`);
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.stack : error);
  process.exit(1);
});
