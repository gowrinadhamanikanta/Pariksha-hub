import Redis from 'ioredis';

export function createRedis(): Redis {
  const redis = new Redis(process.env.REDIS_URL ?? 'redis://localhost:6379', {
    maxRetriesPerRequest: 3,
    lazyConnect: false,
  });
  redis.on('error', (error) => {
    console.log(JSON.stringify({ level: 'error', message: 'redis error', error: String(error) }));
  });
  return redis;
}
