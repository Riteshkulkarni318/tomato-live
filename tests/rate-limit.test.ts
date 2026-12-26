import { describe, expect, it } from 'vitest';
import { DEFAULT_MAX_REQUESTS, SUPPORT_MAX_REQUESTS, userRateLimitKey } from '../src/lib/rate-limit.js';

describe('user rate limiting', () => {
  it('keys limits by authenticated user identity, not a network address', () => {
    expect(DEFAULT_MAX_REQUESTS).toBe(1_200);
    expect(SUPPORT_MAX_REQUESTS).toBeLessThan(DEFAULT_MAX_REQUESTS);
    expect(userRateLimitKey('user-a')).toBe('rate-limit:default:user:user-a');
    expect(userRateLimitKey('user-a', 'support')).toBe('rate-limit:support:user:user-a');
    expect(userRateLimitKey('user-a')).not.toBe(userRateLimitKey('user-b'));
  });
});
