import { PrismaClient } from './generated';
import { createApp, listen, requireAdmin } from '../../../packages/shared/src';

const prisma = new PrismaClient();
const app = createApp('notifications-api');

app.get('/deliveries', requireAdmin, async (_req, res) => {
  const deliveries = await prisma.delivery.findMany({ orderBy: { createdAt: 'desc' }, take: 100 });
  res.json({ deliveries });
});

app.get('/department-notices', requireAdmin, async (_req, res) => {
  const notices = await prisma.departmentNotice.findMany({ orderBy: { createdAt: 'desc' }, take: 50 });
  res.json({ notices });
});

listen(app, Number(process.env.PORT ?? 4004), 'notifications-api');
