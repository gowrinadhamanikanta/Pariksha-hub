import type { ConfirmChannel } from 'amqplib';
import type Redis from 'ioredis';
import { assertWorkQueue, eventChannel, publishOutbox, type BrokerConnection } from './amqp';
import { sleep } from './http';
import { log } from './log';

type OutboxRow = {
  id: string;
  kind: string;
  destination: string;
  payload: unknown;
  traceId: string;
  priority: number;
};

type OutboxDelegate = {
  findMany(args: unknown): Promise<OutboxRow[]>;
  update(args: unknown): Promise<unknown>;
};

export async function relayUntilClose(input: {
  conn: BrokerConnection;
  redis: Redis;
  service: string;
  bootId: string;
  prisma: { outbox: OutboxDelegate };
  queues?: { name: string; priority?: boolean }[];
}): Promise<void> {
  const channel: ConfirmChannel = await eventChannel(input.conn);
  for (const queue of input.queues ?? []) {
    await assertWorkQueue(channel, queue.name, Boolean(queue.priority));
  }
  let closed = false;
  input.conn.on('close', () => {
    closed = true;
  });
  const lock = `relay:${input.service}`;
  while (!closed) {
    try {
      if (await lead(input.redis, lock, input.bootId)) {
        await publishBatch(input.prisma, channel);
      }
    } catch (error) {
      log('error', 'relay failed', {
        service: input.service,
        error: error instanceof Error ? error.message : String(error),
      });
      if (closed) return;
    }
    await sleep(200);
  }
}

async function lead(redis: Redis, lock: string, bootId: string): Promise<boolean> {
  const current = await redis.get(lock);
  if (current === bootId) {
    await redis.pexpire(lock, 2000);
    return true;
  }
  const acquired = await redis.set(lock, bootId, 'PX', 2000, 'NX');
  return acquired === 'OK';
}

async function publishBatch(prisma: { outbox: OutboxDelegate }, channel: ConfirmChannel): Promise<void> {
  const rows = await prisma.outbox.findMany({
    where: { publishedAt: null },
    orderBy: { createdAt: 'asc' },
    take: 40,
  });
  for (const row of rows) {
    await publishOutbox(channel, row);
    await prisma.outbox.update({ where: { id: row.id }, data: { publishedAt: new Date() } });
  }
}
