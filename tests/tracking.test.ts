import { describe, expect, it } from 'vitest';
import { etaFor } from '../src/modules/tracking/service.js';

describe('tracking ETA', () => {
  it('counts down from the active delivery phase and ends at delivery', () => {
    const now = new Date('2026-12-26T10:00:00Z');
    expect(etaFor({ status: 'PICKED_UP', placed_at: now, accepted_at: null, ready_at: null, picked_up_at: new Date('2026-12-26T09:55:00Z') }, now)).toBe(300);
    expect(etaFor({ status: 'DELIVERED', placed_at: now, accepted_at: null, ready_at: null, picked_up_at: null }, now)).toBe(0);
  });
});
