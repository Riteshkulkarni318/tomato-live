import { describe, expect, it } from 'vitest';
import { rulesAnswer } from '../src/modules/support/service.js';

describe('support rules fallback', () => {
  it('returns the persisted delay explanation without an LLM', () => {
    expect(rulesAnswer({ status: 'READY', delay_reason: 'RIDER_SEARCH' })).toBe('We are finding an available rider.');
  });
});
