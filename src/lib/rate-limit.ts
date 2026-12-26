import type { Redis } from 'ioredis';
import { AppError } from './errors.js';

const WINDOW_SECONDS = 60;
export const DEFAULT_MAX_REQUESTS = 1_200;
export const SUPPORT_MAX_REQUESTS = 12;

export function userRateLimitKey(userId: string, scope = 'default') { return `rate-limit:${scope}:user:${userId}`; }

export async function enforceUserRateLimit(redis: Redis, userId: string, maxRequests = DEFAULT_MAX_REQUESTS, scope = 'default'): Promise<void> {
  const key = userRateLimitKey(userId, scope);
  const count = await redis.incr(key);
  if (count === 1) await redis.expire(key, WINDOW_SECONDS);
  if (count > maxRequests) throw new AppError(429, 'RATE_LIMITED', 'Too many requests; try again shortly');
}
