import amqp, { type Channel, type ConfirmChannel, type ConsumeMessage } from 'amqplib';
import { log } from './log';
import { sleep } from './http';

export const EXCHANGE = 'pariksha.events';

export type BrokerConnection = Awaited<ReturnType<typeof amqp.connect>>;

export type OutboxRow = {
  id: string;
  kind: string;
  destination: string;
  payload: unknown;
  traceId: string;
  priority: number;
};

const RETRY_DELAYS = [500, 1000, 2000, 4000, 8000];

export async function runWithBroker(url: string, setup: (conn: BrokerConnection) => Promise<void>): Promise<void> {
  for (;;) {
    try {
      const conn = await amqp.connect(url);
      conn.on('error', (error) => {
        log('error', 'broker connection error', { error: String(error) });
      });
      const closed = new Promise<void>((resolve) => {
        conn.on('close', () => resolve());
      });
      await setup(conn);
      log('info', 'broker connected');
      await closed;
      log('info', 'broker connection closed');
    } catch (error) {
      log('error', 'broker connect failed', { error: error instanceof Error ? error.message : String(error) });
    }
    await sleep(1000);
  }
}

export async function eventChannel(conn: BrokerConnection): Promise<ConfirmChannel> {
  const channel = await conn.createConfirmChannel();
  await channel.assertExchange(EXCHANGE, 'topic', { durable: true });
  return channel;
}

export async function assertWorkQueue(channel: Channel, name: string, priority = false): Promise<void> {
  const dlq = `${name}.dlq`;
  await channel.assertQueue(dlq, { durable: true });
  await channel.assertQueue(name, {
    durable: true,
    arguments: {
      ...(priority ? { 'x-max-priority': 10 } : {}),
      'x-dead-letter-exchange': '',
      'x-dead-letter-routing-key': dlq,
    },
  });
  for (const delay of RETRY_DELAYS) {
    await channel.assertQueue(`${name}.retry.${delay}`, {
      durable: true,
      arguments: {
        'x-message-ttl': delay,
        'x-dead-letter-exchange': '',
        'x-dead-letter-routing-key': name,
      },
    });
  }
}

export async function publishOutbox(channel: ConfirmChannel, row: OutboxRow): Promise<void> {
  const body = Buffer.from(JSON.stringify({
    id: row.id,
    type: row.destination,
    version: 1,
    traceId: row.traceId,
    payload: row.payload,
  }));
  const options = {
    persistent: true,
    messageId: row.id,
    contentType: 'application/json',
    priority: row.priority,
    headers: { traceId: row.traceId, version: 1, attempts: 0 },
  };
  if (row.kind === 'event') {
    channel.publish(EXCHANGE, row.destination, body, options);
  } else {
    channel.sendToQueue(row.destination, body, options);
  }
  await channel.waitForConfirms();
}

export async function consumeQueue(
  conn: BrokerConnection,
  queue: string,
  handler: (payload: unknown, message: ConsumeMessage) => Promise<void>,
  priority = false,
): Promise<void> {
  const channel = await conn.createChannel();
  await assertWorkQueue(channel, queue, priority);
  await channel.prefetch(1);
  await channel.consume(queue, (message) => {
    if (!message) return;
    void handleMessage(channel, queue, message, handler);
  });
}

async function handleMessage(
  channel: Channel,
  queue: string,
  message: ConsumeMessage,
  handler: (payload: unknown, message: ConsumeMessage) => Promise<void>,
): Promise<void> {
  try {
    const parsed = JSON.parse(message.content.toString()) as { payload?: unknown };
    const payload = parsed && typeof parsed === 'object' && 'payload' in parsed ? parsed.payload : parsed;
    await handler(payload, message);
    channel.ack(message);
  } catch (error) {
    const attempts = Number(message.properties.headers?.attempts ?? 0) + 1;
    const traceId = String(message.properties.headers?.traceId ?? '');
    log('error', 'job failed', { queue, attempts, traceId, error: error instanceof Error ? error.message : String(error) });
    if (attempts >= 5) {
      channel.sendToQueue(`${queue}.dlq`, message.content, {
        persistent: true,
        headers: { ...message.properties.headers, attempts, error: error instanceof Error ? error.message : String(error) },
      });
      channel.ack(message);
      return;
    }
    const delay = RETRY_DELAYS[Math.min(attempts - 1, RETRY_DELAYS.length - 1)];
    channel.sendToQueue(`${queue}.retry.${delay}`, message.content, {
      persistent: true,
      priority: message.properties.priority,
      messageId: message.properties.messageId,
      headers: { ...message.properties.headers, attempts },
    });
    channel.ack(message);
  }
}

export async function bindEventQueue(conn: BrokerConnection, queue: string, routingKeys: string[]): Promise<Channel> {
  const channel = await conn.createChannel();
  await channel.assertExchange(EXCHANGE, 'topic', { durable: true });
  await assertWorkQueue(channel, queue, false);
  for (const key of routingKeys) {
    await channel.bindQueue(queue, EXCHANGE, key);
  }
  await channel.prefetch(8);
  return channel;
}
