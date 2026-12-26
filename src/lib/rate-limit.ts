import type { Redis } from 'ioredis';
import { AppError } from './errors.js';

const WINDOW_SECONDS = 60;
const MAX_REQUESTS = 120;

export function userRateLimitKey(userId: string) { return `rate-limit:user:${userId}`; }

export async function enforceUserRateLimit(redis: Redis, userId: string): Promise<void> {
  const key = userRateLimitKey(userId);
  const count = await redis.incr(key);
  if (count === 1) await redis.expire(key, WINDOW_SECONDS);
  if (count > MAX_REQUESTS) throw new AppError(429, 'RATE_LIMITED', 'Too many requests; try again shortly');
}
