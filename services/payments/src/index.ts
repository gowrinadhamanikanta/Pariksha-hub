import { Prisma, PrismaClient } from './generated';
import {
  EXAM_FEE_PAISE,
  OBJECTION_FEE_PAISE,
  decidePayment,
  decideRefund,
  examFee,
  type GatewayView,
  type PaymentStatus,
} from '../../../packages/domain/src';
import {
  adminToken,
  createApp,
  createRedis,
  hashPassword,
  id,
  isUnique,
  jwtSecret,
  listen,
  log,
  mountClock,
  now,
  requireAdmin,
  requireUser,
  signToken,
  verifyPassword,
} from '../../../packages/shared/src';
import { z } from 'zod';

const prisma = new PrismaClient();
const redis = createRedis();
const app = createApp('payments-api');
const gatewayUrl = process.env.GATEWAY_URL ?? 'http://localhost:4010';
const gatewaySecret = process.env.GATEWAY_SECRET ?? 'demo-gateway';

const DEMO_USERS = [
  ['candidate@demo.local', 'candidate'],
  ['admin@demo.local', 'admin'],
  ['reviewer@demo.local', 'reviewer'],
  ['hub@demo.local', 'hub'],
  ['department@demo.local', 'department'],
  ['helpdesk@demo.local', 'helpdesk'],
] as const;

function accessNeeds(disability: string): { needsGroundFloor: boolean; needsScribe: boolean } {
  if (disability === 'scribe') return { needsGroundFloor: true, needsScribe: true };
  if (disability === 'ground_floor') return { needsGroundFloor: true, needsScribe: false };
  return { needsGroundFloor: false, needsScribe: false };
}

function eligibleData(input: {
  application: { id: string; examId: string; rollNumber: string; submittedAt: Date; preferences: Prisma.JsonValue };
  applicant: { id: string; name: string; dob: string; phone: string; photoKey: string; disability: string };
  traceId: string;
}) {
  const needs = accessNeeds(input.applicant.disability);
  return {
    id: id(),
    kind: 'event',
    destination: 'application.eligible',
    traceId: input.traceId,
    priority: 0,
    payload: {
      applicationId: input.application.id,
      applicantId: input.applicant.id,
      examId: input.application.examId,
      name: input.applicant.name,
      dob: input.applicant.dob,
      phone: input.applicant.phone,
      rollNumber: input.application.rollNumber,
      submittedAt: input.application.submittedAt.toISOString(),
      preferences: input.application.preferences,
      needsGroundFloor: needs.needsGroundFloor,
      needsScribe: needs.needsScribe,
      photoKey: input.applicant.photoKey,
    },
  };
}

async function settleExamFee(chargeId: string, signals: { callback?: GatewayView; query?: GatewayView }, traceId: string) {
  const payment = await prisma.payment.findUnique({ where: { gatewayChargeId: chargeId } });
  if (!payment) return { found: false as const };
  if (signals.callback) {
    await prisma.payment.update({ where: { id: payment.id }, data: { lastCallback: signals.callback } });
  }
  const current = await prisma.payment.findUniqueOrThrow({ where: { id: payment.id } });
  const decision = decidePayment({
    current: current.status as PaymentStatus,
    callback: (signals.callback ?? current.lastCallback) as GatewayView | null,
    query: signals.query,
  });
  if (decision.status === 'needs_review' && current.status !== 'needs_review') {
    await prisma.$transaction([
      prisma.payment.update({ where: { id: payment.id }, data: { status: 'needs_review' } }),
      prisma.outbox.create({
        data: {
          id: id(),
          kind: 'event',
          destination: 'payment.needs_review',
          traceId,
          priority: 0,
          payload: { applicationId: payment.applicationId, chargeId, reason: decision.reason },
        },
      }),
    ]);
    return { found: true as const, ...decision };
  }
  if (!decision.capture) return { found: true as const, ...decision };
  const capturedAt = await now(redis);
  try {
    const application = await prisma.application.findUniqueOrThrow({ where: { id: payment.applicationId } });
    const applicant = await prisma.applicant.findUniqueOrThrow({ where: { id: application.applicantId } });
    await prisma.$transaction([
      prisma.chargeLedger.create({
        data: { id: id(), applicationId: payment.applicationId, purpose: 'exam_fee', amountPaise: payment.amountPaise },
      }),
      prisma.payment.update({ where: { id: payment.id }, data: { status: 'captured', capturedAt } }),
      prisma.application.update({ where: { id: application.id }, data: { status: 'eligible' } }),
      prisma.outbox.create({ data: eligibleData({ application, applicant, traceId }) }),
    ]);
  } catch (error) {
    if (!isUnique(error)) throw error;
    return { found: true as const, status: 'captured' as const, capture: false, duplicate: true, reason: 'already_captured' };
  }
  return { found: true as const, ...decision };
}

async function settleObjection(chargeId: string, callback: GatewayView, traceId: string) {
  const objection = await prisma.objection.findUnique({ where: { gatewayChargeId: chargeId } });
  if (!objection) return { found: false as const };
  if (objection.status === 'paid' || objection.status === 'upheld' || objection.status === 'rejected') {
    return { found: true as const, duplicate: true, status: objection.status };
  }
  if (callback !== 'success') {
    await prisma.objection.update({ where: { id: objection.id }, data: { lastCallback: callback } });
    return { found: true as const, duplicate: false, status: objection.status };
  }
  try {
    await prisma.$transaction([
      prisma.chargeLedger.create({
        data: {
          id: id(),
          applicationId: objection.applicationId,
          purpose: `objection:${objection.id}`,
          amountPaise: objection.amountPaise,
        },
      }),
      prisma.objection.update({ where: { id: objection.id }, data: { status: 'paid', lastCallback: callback } }),
      prisma.outbox.create({
        data: {
          id: id(),
          kind: 'event',
          destination: 'objection.paid',
          traceId,
          priority: 0,
          payload: { objectionId: objection.id, applicationId: objection.applicationId, questionNo: objection.questionNo },
        },
      }),
    ]);
  } catch (error) {
    if (!isUnique(error)) throw error;
    return { found: true as const, duplicate: true, status: 'paid' };
  }
  return { found: true as const, duplicate: false, status: 'paid' };
}

app.post('/login', async (req, res) => {
  const parsed = z.object({ email: z.string().email(), password: z.string() }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'invalid_login', traceId: req.traceId });
    return;
  }
  const user = await prisma.user.findUnique({ where: { email: parsed.data.email.toLowerCase() } });
  if (!user || !verifyPassword(parsed.data.password, user.passwordHash)) {
    res.status(401).json({ error: 'invalid_login', traceId: req.traceId });
    return;
  }
  const token = signToken({
    sub: user.id,
    email: user.email,
    role: user.role,
    applicantId: user.applicantId ?? undefined,
  }, jwtSecret());
  res.json({ token, role: user.role, email: user.email, applicantId: user.applicantId, traceId: req.traceId });
});

app.post('/forgot-password', async (req, res) => {
  const parsed = z.object({
    email: z.string().email(),
    password: z.string().min(6),
  }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'invalid_login', traceId: req.traceId });
    return;
  }
  const email = parsed.data.email.toLowerCase();
  const user = await prisma.user.findUnique({ where: { email } });
  if (!user) {
    res.status(404).json({ error: 'unknown_user', traceId: req.traceId });
    return;
  }
  await prisma.user.update({
    where: { id: user.id },
    data: { passwordHash: hashPassword(parsed.data.password) },
  });
  res.json({ updated: true, traceId: req.traceId });
});

const DISTRICTS = ['d1', 'd2', 'd3'] as const;

function realDob(value: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
  if (year < 1940) return null;
  return date;
}

const registerSchema = z.object({
  name: z.string().trim().min(1).max(120),
  dob: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  phone: z.string().regex(/^[6-9]\d{9}$/),
  email: z.string().trim().email(),
  password: z.string().min(6).max(72),
  gender: z.enum(['female', 'male', 'other']),
  category: z.enum(['general', 'obc', 'sc', 'st', 'ews']),
  annualIncome: z.number().int().min(0).max(100_000_000),
  disability: z.enum(['none', 'ground_floor', 'scribe']),
  preferences: z.array(z.enum(DISTRICTS)).min(1).max(3),
}).superRefine((value, ctx) => {
  if (new Set(value.preferences).size !== value.preferences.length) {
    ctx.addIssue({ code: 'custom', path: ['preferences'], message: 'duplicate' });
  }
});

app.post('/register', async (req, res) => {
  const parsed = registerSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'invalid_registration', traceId: req.traceId });
    return;
  }
  const today = await now(redis);
  const dob = realDob(parsed.data.dob);
  const adult = new Date(today);
  adult.setUTCFullYear(adult.getUTCFullYear() - 18);
  if (!dob || dob.getTime() > adult.getTime()) {
    res.status(400).json({ error: 'invalid_registration', traceId: req.traceId });
    return;
  }
  const email = parsed.data.email.toLowerCase();
  const taken = await prisma.user.findUnique({ where: { email } });
  if (taken) {
    res.status(409).json({ error: 'email_taken', traceId: req.traceId });
    return;
  }
  const fee = examFee(parsed.data);
  const examId = 'demo';
  const applicantId = id();
  const applicationId = id();
  const userId = id();
  const passwordHash = hashPassword(parsed.data.password);
  const applicant = {
    id: applicantId,
    name: parsed.data.name.trim(),
    dob: parsed.data.dob,
    phone: parsed.data.phone,
    photoKey: `photos/${applicantId}.svg`,
    gender: parsed.data.gender,
    category: parsed.data.category,
    annualIncome: parsed.data.annualIncome,
    feeWaiver: fee.waived,
    disability: parsed.data.disability,
  };
  try {
    const saved = await prisma.$transaction(async (tx) => {
      const applicationNo = await nextApplicationNo(tx);
      const serial = (await tx.application.count({ where: { examId } })) + 1;
      const application = {
        id: applicationId,
        applicantId,
        examId,
        preferences: parsed.data.preferences,
        submittedAt: today,
        status: fee.waived ? 'eligible' : 'submitted',
        rollNumber: `R${String(serial).padStart(6, '0')}`,
        applicationNo,
      };
      await tx.applicant.create({ data: applicant });
      await tx.application.create({ data: application });
      if (fee.waived) {
        await tx.payment.create({
          data: { id: id(), applicationId, purpose: 'exam_fee', amountPaise: 0, status: 'waived' },
        });
        await tx.outbox.create({
          data: eligibleData({
            application: { ...application, preferences: parsed.data.preferences },
            applicant,
            traceId: req.traceId,
          }),
        });
      }
      await tx.user.create({
        data: {
          id: userId,
          email,
          role: 'candidate',
          applicantId,
          passwordHash,
        },
      });
      return { applicationNo, rollNumber: application.rollNumber };
    });
    const token = signToken({ sub: userId, email, role: 'candidate', applicantId }, jwtSecret());
    res.status(201).json({
      token,
      role: 'candidate',
      email,
      applicantId,
      applicationId,
      applicationNo: saved.applicationNo,
      rollNumber: saved.rollNumber,
      feeWaiver: fee.waived,
      amountPaise: fee.amountPaise,
      waiverReasons: fee.reasons,
      traceId: req.traceId,
    });
  } catch (error) {
    if (isUnique(error)) {
      res.status(409).json({ error: 'email_taken', traceId: req.traceId });
      return;
    }
    throw error;
  }
});

app.post('/admin/users', requireAdmin, async (req, res) => {
  const parsed = z.object({
    email: z.string().email(),
    password: z.string().min(6),
    role: z.string(),
    applicantId: z.string().nullable().optional(),
  }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'invalid_user', traceId: req.traceId });
    return;
  }
  const email = parsed.data.email.toLowerCase();
  const existing = await prisma.user.findUnique({ where: { email } });
  const passwordHash = hashPassword(parsed.data.password);
  const saved = existing
    ? await prisma.user.update({
      where: { email },
      data: { role: parsed.data.role, applicantId: parsed.data.applicantId ?? existing.applicantId, passwordHash },
    })
    : await prisma.user.create({
      data: { id: id(), email, role: parsed.data.role, passwordHash, applicantId: parsed.data.applicantId ?? null },
    });
  res.json({ id: saved.id, email: saved.email, role: saved.role, applicantId: saved.applicantId });
});

async function nextApplicationNo(tx: Prisma.TransactionClient): Promise<string> {
  const rows = await tx.$queryRaw<Array<{ n: bigint }>>`SELECT nextval('application_no_seq') AS n`;
  return `APP${String(rows[0].n).padStart(6, '0')}`;
}

async function findApplication(key: string) {
  const code = key.trim().toUpperCase();
  if (code.startsWith('APP')) return prisma.application.findUnique({ where: { applicationNo: code } });
  return prisma.application.findUnique({ where: { id: key } });
}

const applicantSchema = z.object({
  name: z.string().min(1),
  dob: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  phone: z.string().min(8),
  disability: z.enum(['none', 'ground_floor', 'scribe']).default('none'),
  feeWaiver: z.boolean().default(false),
  preferences: z.array(z.string()).min(1).max(3),
  submittedAt: z.string().datetime(),
});

app.post('/exams/:examId/applications/bulk', requireAdmin, async (req, res) => {
  const parsed = z.object({ applicants: z.array(applicantSchema).min(1).max(5000) }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'invalid_bulk', details: parsed.error.flatten(), traceId: req.traceId });
    return;
  }
  const created: string[] = [];
  const applicationNos: string[] = [];
  let serial = await prisma.application.count({ where: { examId: req.params.examId } });
  for (const row of parsed.data.applicants) {
    serial += 1;
    const applicantId = id();
    const applicationId = id();
    const submittedAt = new Date(row.submittedAt);
    const rollNumber = `R${String(serial).padStart(6, '0')}`;
    const applicant = {
      id: applicantId,
      name: row.name,
      dob: row.dob,
      phone: row.phone,
      photoKey: `photos/${applicantId}.svg`,
      feeWaiver: row.feeWaiver,
      disability: row.disability,
    };
    await prisma.$transaction(async (tx) => {
      const applicationNo = await nextApplicationNo(tx);
      const application = {
        id: applicationId,
        applicantId,
        examId: req.params.examId,
        preferences: row.preferences,
        submittedAt,
        status: row.feeWaiver ? 'eligible' : 'submitted',
        rollNumber,
        applicationNo,
      };
      await tx.applicant.create({ data: applicant });
      await tx.application.create({ data: application });
      if (row.feeWaiver) {
        await tx.payment.create({
          data: {
            id: id(),
            applicationId,
            purpose: 'exam_fee',
            amountPaise: 0,
            status: 'waived',
          },
        });
        await tx.outbox.create({
          data: eligibleData({
            application: { ...application, preferences: row.preferences },
            applicant,
            traceId: req.traceId,
          }),
        });
      }
      applicationNos.push(applicationNo);
    });
    created.push(applicationId);
  }
  res.status(201).json({ created: created.length, applicationIds: created, applicationNos, traceId: req.traceId });
});

app.post('/dev/applicants', requireAdmin, async (req, res) => {
  const parsed = applicantSchema.extend({
    examId: z.string(),
    email: z.string().email(),
    password: z.string().min(6),
  }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'invalid_applicant', traceId: req.traceId });
    return;
  }
  const existing = await prisma.applicant.findFirst({
    where: { phone: parsed.data.phone, name: parsed.data.name },
    orderBy: { createdAt: 'asc' },
  });
  if (existing) {
    const application = await prisma.application.findFirst({
      where: { applicantId: existing.id, examId: parsed.data.examId },
    });
    if (application) {
      await prisma.user.upsert({
        where: { email: parsed.data.email.toLowerCase() },
        update: { applicantId: existing.id, role: 'candidate' },
        create: {
          id: id(),
          email: parsed.data.email.toLowerCase(),
          role: 'candidate',
          applicantId: existing.id,
          passwordHash: hashPassword(parsed.data.password),
        },
      });
      res.status(200).json({
        applicantId: existing.id,
        applicationId: application.id,
        applicationNo: application.applicationNo,
        rollNumber: application.rollNumber,
        duplicate: true,
        traceId: req.traceId,
      });
      return;
    }
  }
  const applicantId = id();
  const applicationId = id();
  const serial = (await prisma.application.count({ where: { examId: parsed.data.examId } })) + 1;
  const applicant = {
    id: applicantId,
    name: parsed.data.name,
    dob: parsed.data.dob,
    phone: parsed.data.phone,
    photoKey: `photos/${applicantId}.svg`,
    feeWaiver: parsed.data.feeWaiver,
    disability: parsed.data.disability,
  };
  const saved = await prisma.$transaction(async (tx) => {
    const applicationNo = await nextApplicationNo(tx);
    const application = {
      id: applicationId,
      applicantId,
      examId: parsed.data.examId,
      preferences: parsed.data.preferences,
      submittedAt: new Date(parsed.data.submittedAt),
      status: parsed.data.feeWaiver ? 'eligible' : 'submitted',
      rollNumber: `R${String(serial).padStart(6, '0')}`,
      applicationNo,
    };
    await tx.applicant.create({ data: applicant });
    await tx.application.create({ data: application });
    if (parsed.data.feeWaiver) {
      await tx.payment.create({
        data: { id: id(), applicationId, purpose: 'exam_fee', amountPaise: 0, status: 'waived' },
      });
      await tx.outbox.create({
        data: eligibleData({ application: { ...application, preferences: parsed.data.preferences }, applicant, traceId: req.traceId }),
      });
    }
    await tx.user.upsert({
      where: { email: parsed.data.email.toLowerCase() },
      update: { applicantId, role: 'candidate' },
      create: {
        id: id(),
        email: parsed.data.email.toLowerCase(),
        role: 'candidate',
        applicantId,
        passwordHash: hashPassword(parsed.data.password),
      },
    });
    return { rollNumber: application.rollNumber, applicationNo };
  });
  res.status(201).json({ applicantId, applicationId, applicationNo: saved.applicationNo, rollNumber: saved.rollNumber, traceId: req.traceId });
});

app.get('/me/applications', requireUser(['candidate', 'admin', 'helpdesk']), async (req, res) => {
  const applicantId = req.user?.role === 'candidate' ? req.user.applicantId : req.query.applicantId?.toString();
  if (!applicantId) {
    res.status(400).json({ error: 'applicant_required', traceId: req.traceId });
    return;
  }
  const applications = await prisma.application.findMany({ where: { applicantId }, orderBy: { createdAt: 'desc' } });
  const payments = await prisma.payment.findMany({ where: { applicationId: { in: applications.map((row) => row.id) } } });
  res.json({
    applications: applications.map((row) => ({
      ...row,
      payment: payments.find((payment) => payment.applicationId === row.id) ?? null,
    })),
    traceId: req.traceId,
  });
});

app.get('/exams/:examId/applications', requireAdmin, async (req, res) => {
  const applications = await prisma.application.findMany({
    where: { examId: req.params.examId },
    orderBy: { applicationNo: 'asc' },
  });
  const applicants = await prisma.applicant.findMany({
    where: { id: { in: applications.map((row) => row.applicantId) } },
  });
  const names = new Map(applicants.map((row) => [row.id, row.name]));
  res.json({
    applications: applications.map((row) => ({
      applicationId: row.id,
      applicationNo: row.applicationNo,
      rollNumber: row.rollNumber,
      name: names.get(row.applicantId) ?? '',
      status: row.status,
    })),
    traceId: req.traceId,
  });
});

app.get('/applications/:id', requireUser(['candidate', 'admin', 'helpdesk']), async (req, res) => {
  const application = await findApplication(req.params.id);
  if (!application) {
    res.status(404).json({ error: 'not_found', traceId: req.traceId });
    return;
  }
  if (req.user?.role === 'candidate' && req.user.applicantId !== application.applicantId) {
    res.status(403).json({ error: 'forbidden', traceId: req.traceId });
    return;
  }
  const [applicant, payment, callbacks] = await Promise.all([
    prisma.applicant.findUnique({ where: { id: application.applicantId } }),
    prisma.payment.findUnique({ where: { applicationId: application.id } }),
    prisma.payment.findUnique({ where: { applicationId: application.id } }).then(async (row) => {
      if (!row?.gatewayChargeId) return [];
      return prisma.gatewayCallback.findMany({ where: { chargeId: row.gatewayChargeId }, orderBy: { receivedAt: 'asc' } });
    }),
  ]);
  const ledger = await prisma.chargeLedger.findMany({ where: { applicationId: application.id } });
  res.json({
    application,
    applicant: applicant && {
      id: applicant.id,
      name: applicant.name,
      dob: applicant.dob,
      phone: req.user?.role === 'candidate' || req.user?.applicantId === applicant.id ? applicant.phone : undefined,
      disability: applicant.disability,
      feeWaiver: applicant.feeWaiver,
      photoKey: applicant.photoKey,
    },
    payment,
    callbacks,
    ledgerCount: ledger.filter((row) => row.purpose === 'exam_fee').length,
    traceId: req.traceId,
  });
});

app.post('/applications/:id/pay', requireUser(['candidate', 'admin']), async (req, res) => {
  const application = await prisma.application.findUnique({ where: { id: req.params.id } });
  if (!application) {
    res.status(404).json({ error: 'not_found', traceId: req.traceId });
    return;
  }
  if (req.user?.role === 'candidate' && req.user.applicantId !== application.applicantId) {
    res.status(403).json({ error: 'forbidden', traceId: req.traceId });
    return;
  }
  const existing = await prisma.payment.findUnique({ where: { applicationId: application.id } });
  if (existing?.status === 'captured' || existing?.status === 'waived') {
    res.json({ status: existing.status, duplicate: true, traceId: req.traceId });
    return;
  }
  const chargeId = existing?.gatewayChargeId ?? id();
  const payment = existing ?? await prisma.payment.create({
    data: {
      id: id(),
      applicationId: application.id,
      purpose: 'exam_fee',
      amountPaise: EXAM_FEE_PAISE,
      status: 'pending',
      gatewayChargeId: chargeId,
    },
  });
  if (!existing?.gatewayChargeId) {
    await prisma.payment.update({ where: { id: payment.id }, data: { gatewayChargeId: chargeId, amountPaise: EXAM_FEE_PAISE, status: 'pending' } });
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 1000);
  try {
    const response = await fetch(`${gatewayUrl}/charges`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ chargeId, amountPaise: EXAM_FEE_PAISE, applicationId: application.id }),
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (!response.ok) {
      res.status(502).json({ error: 'gateway_rejected', status: 'pending', traceId: req.traceId });
      return;
    }
    res.status(202).json({ status: 'pending', chargeId, traceId: req.traceId });
  } catch {
    clearTimeout(timer);
    res.status(202).json({ status: 'pending', chargeId, timedOut: true, traceId: req.traceId });
  }
});

app.post('/applications/:id/pay/demo', requireUser(['candidate', 'admin']), async (req, res) => {
  const application = await findApplication(req.params.id);
  if (!application) {
    res.status(404).json({ error: 'not_found', traceId: req.traceId });
    return;
  }
  if (req.user?.role === 'candidate' && req.user.applicantId !== application.applicantId) {
    res.status(403).json({ error: 'forbidden', traceId: req.traceId });
    return;
  }
  const existing = await prisma.payment.findUnique({ where: { applicationId: application.id } });
  if (existing?.status === 'captured' || existing?.status === 'waived') {
    res.json({ status: existing.status, amountPaise: existing.amountPaise, duplicate: true, traceId: req.traceId });
    return;
  }
  const chargeId = existing?.gatewayChargeId ?? id();
  if (!existing) {
    await prisma.payment.create({
      data: {
        id: id(),
        applicationId: application.id,
        purpose: 'exam_fee',
        amountPaise: EXAM_FEE_PAISE,
        status: 'pending',
        gatewayChargeId: chargeId,
      },
    });
  } else if (!existing.gatewayChargeId) {
    await prisma.payment.update({
      where: { id: existing.id },
      data: { gatewayChargeId: chargeId, amountPaise: EXAM_FEE_PAISE, status: 'pending' },
    });
  }
  const settled = await settleExamFee(chargeId, { query: 'success' }, req.traceId);
  if (!settled.found) {
    res.status(404).json({ error: 'unknown_charge', traceId: req.traceId });
    return;
  }
  res.json({ status: settled.status, amountPaise: EXAM_FEE_PAISE, traceId: req.traceId });
});

app.post('/callbacks/gateway', async (req, res) => {
  if (req.header('x-gateway-secret') !== gatewaySecret) {
    res.status(401).json({ error: 'bad_gateway_secret', traceId: req.traceId });
    return;
  }
  const parsed = z.object({
    eventId: z.string(),
    chargeId: z.string(),
    status: z.enum(['success', 'failed', 'pending']),
  }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'invalid_callback', traceId: req.traceId });
    return;
  }
  const receivedAt = await now(redis);
  let replayed = false;
  try {
    await prisma.gatewayCallback.create({
      data: {
        id: id(),
        eventId: parsed.data.eventId,
        chargeId: parsed.data.chargeId,
        status: parsed.data.status,
        receivedAt,
      },
    });
  } catch (error) {
    if (!isUnique(error)) throw error;
    replayed = true;
  }
  const exam = await settleExamFee(parsed.data.chargeId, { callback: parsed.data.status }, req.traceId);
  if (exam.found) {
    res.json({ ...exam, replayed, traceId: req.traceId });
    return;
  }
  const objection = await settleObjection(parsed.data.chargeId, parsed.data.status, req.traceId);
  if (!objection.found) {
    res.status(404).json({ error: 'unknown_charge', traceId: req.traceId });
    return;
  }
  res.json({ ...objection, replayed, traceId: req.traceId });
});

app.post('/internal/settle', requireAdmin, async (req, res) => {
  const parsed = z.object({
    chargeId: z.string(),
    query: z.enum(['success', 'failed', 'pending', 'unknown']).optional(),
  }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'invalid_settle', traceId: req.traceId });
    return;
  }
  const result = await settleExamFee(parsed.data.chargeId, { query: parsed.data.query }, req.traceId);
  res.json({ ...result, traceId: req.traceId });
});

app.get('/internal/pending-payments', requireAdmin, async (_req, res) => {
  const pending = await prisma.payment.findMany({ where: { status: 'pending', gatewayChargeId: { not: null } } });
  res.json({ payments: pending.map((row) => ({ applicationId: row.applicationId, gatewayChargeId: row.gatewayChargeId, lastCallback: row.lastCallback })) });
});

app.post('/applications/:id/objections', requireUser(['candidate', 'admin']), async (req, res) => {
  const parsed = z.object({ shiftId: z.string(), questionNo: z.number().int().positive() }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'invalid_objection', traceId: req.traceId });
    return;
  }
  const application = await prisma.application.findUnique({ where: { id: req.params.id } });
  if (!application) {
    res.status(404).json({ error: 'not_found', traceId: req.traceId });
    return;
  }
  if (req.user?.role === 'candidate' && req.user.applicantId !== application.applicantId) {
    res.status(403).json({ error: 'forbidden', traceId: req.traceId });
    return;
  }
  try {
    const objection = await prisma.objection.create({
      data: {
        id: id(),
        applicationId: application.id,
        shiftId: parsed.data.shiftId,
        questionNo: parsed.data.questionNo,
        status: 'payment_pending',
        amountPaise: OBJECTION_FEE_PAISE,
      },
    });
    res.status(201).json({ objection, traceId: req.traceId });
  } catch (error) {
    if (!isUnique(error)) throw error;
    const objection = await prisma.objection.findUnique({
      where: {
        applicationId_shiftId_questionNo: {
          applicationId: application.id,
          shiftId: parsed.data.shiftId,
          questionNo: parsed.data.questionNo,
        },
      },
    });
    res.json({ objection, duplicate: true, traceId: req.traceId });
  }
});

app.post('/objections/:id/pay', requireUser(['candidate', 'admin']), async (req, res) => {
  const objection = await prisma.objection.findUnique({ where: { id: req.params.id } });
  if (!objection) {
    res.status(404).json({ error: 'not_found', traceId: req.traceId });
    return;
  }
  if (objection.status === 'paid' || objection.status === 'upheld') {
    res.json({ status: objection.status, duplicate: true, traceId: req.traceId });
    return;
  }
  const chargeId = objection.gatewayChargeId ?? id();
  await prisma.objection.update({ where: { id: objection.id }, data: { gatewayChargeId: chargeId } });
  await fetch(`${gatewayUrl}/charges`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ chargeId, amountPaise: objection.amountPaise, applicationId: objection.applicationId }),
  });
  res.status(202).json({ status: 'payment_pending', chargeId, traceId: req.traceId });
});

app.post('/objections/:id/decision', requireAdmin, async (req, res) => {
  const uphold = Boolean(req.body?.uphold);
  const objection = await prisma.objection.findUnique({ where: { id: req.params.id } });
  if (!objection) {
    res.status(404).json({ error: 'not_found', traceId: req.traceId });
    return;
  }
  const already = await prisma.refund.findUnique({ where: { objectionId: objection.id } });
  const decision = decideRefund({ paid: objection.status === 'paid' || objection.status === 'upheld', alreadyRefunded: Boolean(already) });
  if (!uphold) {
    if (objection.status === 'paid') {
      await prisma.objection.update({ where: { id: objection.id }, data: { status: 'rejected' } });
    }
    res.json({ status: 'rejected', refunded: false, traceId: req.traceId });
    return;
  }
  if (!decision.refund) {
    res.json({ status: objection.status, duplicate: decision.duplicate, refunded: false, reason: decision.reason, traceId: req.traceId });
    return;
  }
  try {
    await prisma.$transaction([
      prisma.refund.create({ data: { id: id(), objectionId: objection.id, amountPaise: objection.amountPaise } }),
      prisma.objection.update({ where: { id: objection.id }, data: { status: 'upheld' } }),
      prisma.outbox.create({
        data: {
          id: id(),
          kind: 'event',
          destination: 'objection.refunded',
          traceId: req.traceId,
          priority: 0,
          payload: { objectionId: objection.id, applicationId: objection.applicationId, amountPaise: objection.amountPaise },
        },
      }),
    ]);
  } catch (error) {
    if (!isUnique(error)) throw error;
    res.json({ status: 'upheld', duplicate: true, refunded: false, traceId: req.traceId });
    return;
  }
  res.json({ status: 'upheld', refunded: true, duplicate: false, traceId: req.traceId });
});

app.post('/applicants/:id/photo', requireUser(['candidate', 'admin']), async (req, res) => {
  const applicant = await prisma.applicant.findUnique({ where: { id: req.params.id } });
  if (!applicant) {
    res.status(404).json({ error: 'not_found', traceId: req.traceId });
    return;
  }
  if (req.user?.role === 'candidate' && req.user.applicantId !== applicant.id) {
    res.status(403).json({ error: 'forbidden', traceId: req.traceId });
    return;
  }
  const photoKey = `photos/${applicant.id}-${id()}.svg`;
  await prisma.applicant.update({ where: { id: applicant.id }, data: { photoKey } });
  const applications = await prisma.application.findMany({ where: { applicantId: applicant.id } });
  await prisma.outbox.createMany({
    data: applications.map((application) => ({
      id: id(),
      kind: 'event',
      destination: 'applicant.photo_updated',
      traceId: req.traceId,
      priority: 10,
      payload: { applicationId: application.id, applicantId: applicant.id, photoKey },
    })),
  });
  res.json({ photoKey, traceId: req.traceId });
});

app.get('/invariants', requireAdmin, async (_req, res) => {
  const violations: string[] = [];
  const ledgers = await prisma.chargeLedger.groupBy({ by: ['applicationId', 'purpose'], _count: { _all: true } });
  for (const row of ledgers) {
    if (row._count._all > 1) violations.push(`ledger ${row.applicationId} ${row.purpose} counted ${row._count._all}`);
  }
  const captured = await prisma.payment.findMany({ where: { status: 'captured', purpose: 'exam_fee' } });
  for (const payment of captured) {
    const ledger = await prisma.chargeLedger.findFirst({ where: { applicationId: payment.applicationId, purpose: 'exam_fee' } });
    if (!ledger) violations.push(`captured payment ${payment.applicationId} has no ledger row`);
  }
  const refunds = await prisma.refund.groupBy({ by: ['objectionId'], _count: { _all: true } });
  for (const row of refunds) {
    if (row._count._all > 1) violations.push(`objection ${row.objectionId} refunded ${row._count._all} times`);
  }
  const upheld = await prisma.objection.findMany({ where: { status: 'upheld' } });
  for (const objection of upheld) {
    const refund = await prisma.refund.findUnique({ where: { objectionId: objection.id } });
    if (!refund) violations.push(`upheld objection ${objection.id} has no refund`);
  }
  res.json({ ok: violations.length === 0, violations });
});

mountClock(app, redis);

async function ensureUsers(): Promise<void> {
  for (const [email, role] of DEMO_USERS) {
    const existing = await prisma.user.findUnique({ where: { email } });
    if (existing) continue;
    await prisma.user.create({
      data: { id: id(), email, role, passwordHash: hashPassword('demo123') },
    });
  }
}

ensureUsers()
  .then(() => {
    listen(app, Number(process.env.PORT ?? 4001), 'payments-api');
    log('info', 'demo users ready', { adminToken: adminToken() ? 'set' : 'missing' });
  })
  .catch((error) => {
    log('error', 'payments api failed to start', { error: error instanceof Error ? error.message : String(error) });
    process.exit(1);
  });
