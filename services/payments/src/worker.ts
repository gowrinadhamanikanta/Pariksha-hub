import { PrismaClient } from './generated';
import {
  adminToken,
  createApp,
  createRedis,
  id,
  listen,
  log,
  relayUntilClose,
  runWithBroker,
} from '../../../packages/shared/src';

const prisma = new PrismaClient();
const redis = createRedis();
const bootId = id();
let ready = false;
let reconcileEnabled = true;
const app = createApp('payments-worker', () => ready);
const apiUrl = process.env.PAYMENTS_URL ?? 'http://localhost:4001';
const gatewayUrl = process.env.GATEWAY_URL ?? 'http://localhost:4010';

app.post('/admin/reconcile', (req, res) => {
  if (req.header('x-admin-token') !== adminToken()) {
    res.status(401).json({ error: 'unauthenticated' });
    return;
  }
  reconcileEnabled = req.body?.enabled !== false;
  res.json({ reconcileEnabled });
});

app.get('/stats', (_req, res) => {
  res.json({ bootId, reconcileEnabled, ready });
});

async function reconcile(): Promise<void> {
  if (!reconcileEnabled) return;
  const response = await fetch(`${apiUrl}/internal/pending-payments`, {
    headers: { 'x-admin-token': adminToken() },
  });
  if (!response.ok) return;
  const body = await response.json() as { payments: Array<{ gatewayChargeId: string }> };
  for (const payment of body.payments) {
    const query = await fetch(`${gatewayUrl}/charges/${payment.gatewayChargeId}`);
    if (!query.ok) continue;
    const charge = await query.json() as { status?: string };
    await fetch(`${apiUrl}/internal/settle`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-admin-token': adminToken() },
      body: JSON.stringify({ chargeId: payment.gatewayChargeId, query: charge.status ?? 'unknown' }),
    });
  }
}

setInterval(() => {
  void reconcile().catch((error) => log('error', 'reconcile failed', { error: error instanceof Error ? error.message : String(error) }));
}, 2000);

void runWithBroker(process.env.RABBIT_URL ?? 'amqp://localhost', async (conn) => {
  ready = false;
  ready = true;
  await relayUntilClose({ conn, redis, service: 'payments', bootId, prisma });
  ready = false;
});

listen(app, Number(process.env.PORT ?? 4101), 'payments-worker');
