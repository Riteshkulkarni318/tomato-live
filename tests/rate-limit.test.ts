import { describe, expect, it } from 'vitest';
import { userRateLimitKey } from '../src/lib/rate-limit.js';

describe('user rate limiting', () => {
  it('keys limits by authenticated user identity, not a network address', () => {
    expect(userRateLimitKey('user-a')).toBe('rate-limit:user:user-a');
    expect(userRateLimitKey('user-a')).not.toBe(userRateLimitKey('user-b'));
  });
});
