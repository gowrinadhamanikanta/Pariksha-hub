import type Redis from 'ioredis';

const KEY = 'pariksha:clock';

export async function now(redis: Redis): Promise<Date> {
  const value = await redis.get(KEY);
  return value ? new Date(value) : new Date();
}

export async function setClock(redis: Redis, iso: string | null): Promise<Date> {
  if (!iso) {
    await redis.del(KEY);
    return new Date();
  }
  await redis.set(KEY, iso);
  return new Date(iso);
}
