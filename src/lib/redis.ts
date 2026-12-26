import { Redis } from 'ioredis';
import type { Config } from './config.js';

export function createRedis(config: Config, lazyConnect = false): Redis {
  return new Redis(config.REDIS_URL, { maxRetriesPerRequest: null, lazyConnect });
}
