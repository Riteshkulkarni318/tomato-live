import { createHmac } from 'node:crypto';
import type { Pool } from 'pg';
import { describe, expect, it } from 'vitest';
import { AppError } from '../src/lib/errors.js';
import { createOrder, nextStatus, stableHash } from '../src/modules/orders/service.js';
import { applyPayment, verifyWebhookSignature } from '../src/modules/payments/service.js';

type Row = { id: string; customer_id: string; restaurant_id: string; rider_id: string | null; status: 'PLACED'; payment_status: string; total: number; items: unknown[]; delivery_lat: number; delivery_lng: number; created_at: string };
class OrderDb {
  orders = new Map<string, Row>();
  keys = new Map<string, { hash: string; orderId: string; done: Promise<void>; release: () => void }>();
  serial = 0;
  async connect() { return new OrderTx(this); }
  async query<T>(sql: string, values: unknown[]): Promise<{ rows: T[]; rowCount: number }> {
    if (sql.startsWith('SELECT o.id')) {
      const key = `${values[0]}:${values[1]}`; const record = this.keys.get(key)!; const order = this.orders.get(record.orderId)!;
      return { rows: [{ ...order, request_hash: record.hash } as T], rowCount: 1 };
    }
    throw new Error(`Unexpected shared SQL ${sql}`);
  }
}
class OrderTx {
  local?: Row; record?: { key: string; hash: string; orderId: string; done: Promise<void>; release: () => void };
  constructor(private readonly db: OrderDb) {}
  async query<T>(sql: string, values: unknown[] = []): Promise<{ rows: T[]; rowCount: number }> {
    if (sql === 'BEGIN' || sql === 'ROLLBACK') return { rows: [], rowCount: 0 };
    if (sql === 'COMMIT') { if (this.local && this.record) { this.db.orders.set(this.local.id, this.local); this.db.keys.set(this.record.key, { hash: this.record.hash, orderId: this.record.orderId, done: this.record.done, release: this.record.release }); this.record.release(); } return { rows: [], rowCount: 0 }; }
    if (sql.startsWith('SELECT lat')) return { rows: [{ lat: 1, lng: 2 } as T], rowCount: 1 };
    if (sql.startsWith('INSERT INTO orders')) {
      this.local = { id: `order-${++this.db.serial}`, customer_id: String(values[0]), restaurant_id: String(values[1]), rider_id: null, status: 'PLACED', payment_status: 'PENDING', total: Number(values[2]), items: JSON.parse(String(values[3])), delivery_lat: Number(values[6]), delivery_lng: Number(values[7]), created_at: 'now' };
      return { rows: [this.local as T], rowCount: 1 };
    }
    if (sql.startsWith('INSERT INTO idempotency_keys')) {
      const key = `${values[0]}:${values[1]}`; const current = this.db.keys.get(key);
      if (current) { await current.done; throw Object.assign(new Error('duplicate'), { code: '23505' }); }
      let release!: () => void; const done = new Promise<void>((resolve) => { release = resolve; });
      this.record = { key, hash: String(values[2]), orderId: String(values[3]), done, release };
      this.db.keys.set(key, { hash: this.record.hash, orderId: this.record.orderId, done, release });
      return { rows: [], rowCount: 1 };
    }
    if (sql.startsWith('INSERT INTO order_events')) return { rows: [], rowCount: 1 };
    throw new Error(`Unexpected tx SQL ${sql}`);
  }
  release() {}
}

class PaymentDb {
  events = new Set<string>();
  order = { id: '11111111-1111-1111-1111-111111111111', total: 500, payment_status: 'PENDING' };
  async connect() { return this; }
  release() {}
  async query<T>(sql: string, values: unknown[] = []): Promise<{ rows: T[]; rowCount: number }> {
    if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') return { rows: [], rowCount: 0 };
    if (sql.startsWith('SELECT id, total')) return { rows: values[0] === this.order.id ? [this.order as T] : [], rowCount: values[0] === this.order.id ? 1 : 0 };
    if (sql.startsWith('INSERT INTO payment_events')) { const inserted = !this.events.has(String(values[0])); this.events.add(String(values[0])); return { rows: inserted ? [{ id: values[0] } as T] : [], rowCount: inserted ? 1 : 0 }; }
    if (sql.startsWith('UPDATE orders')) { this.order.payment_status = 'PAID'; return { rows: [], rowCount: 1 }; }
    throw new Error(`Unexpected payment SQL ${sql}`);
  }
}

describe('orders and payments', () => {
  it('makes parallel same-key order creation return one order', async () => {
    const db = new OrderDb(); const input = { restaurantId: 'restaurant-1', total: 100, items: [], delivery: { lat: 3, lng: 4 } };
    const [first, second] = await Promise.all([createOrder(db as unknown as Pool, 'customer-1', input, 'same-key'), createOrder(db as unknown as Pool, 'customer-1', input, 'same-key')]);
    expect(first.order.id).toBe(second.order.id);
    expect(db.orders.size).toBe(1);
    expect([first.replayed, second.replayed].filter(Boolean)).toHaveLength(1);
    await expect(createOrder(db as unknown as Pool, 'customer-1', { ...input, total: 101 }, 'same-key')).rejects.toMatchObject({ code: 'IDEMPOTENCY_KEY_REUSED' });
    expect(stableHash({ b: 1, a: 2 })).toBe(stableHash({ a: 2, b: 1 }));
  });

  it('enforces transition roles, payment, and cancellation rules', () => {
    const order = { status: 'PLACED' as const, payment_status: 'PENDING', customer_id: 'customer', restaurant_id: 'restaurant', rider_id: 'rider' };
    expect(() => nextStatus(order, { sub: 'restaurant', role: 'restaurant' }, 'ACCEPTED')).toThrow('Payment is required');
    expect(() => nextStatus(order, { sub: 'customer', role: 'customer' }, 'READY')).toThrow('Illegal order status transition');
    expect(nextStatus(order, { sub: 'customer', role: 'customer' }, 'CANCELLED')).toBe('CANCELLED');
    expect(() => nextStatus({ ...order, status: 'DELIVERED' as const }, { sub: 'customer', role: 'customer' }, 'CANCELLED')).toThrow('cannot be cancelled');
  });

  it('rejects forged and stale webhooks, and handles duplicates and wrong amounts', async () => {
    const raw = Buffer.from('{"id":"event-1"}'); const timestamp = 1000; const secret = 'whsec_test';
    const signature = createHmac('sha256', secret).update(`${timestamp}.${raw.toString()}`).digest('hex');
    expect(() => verifyWebhookSignature(raw, `t=${timestamp},v1=${signature}`, secret, timestamp + 301)).toThrow('invalid or stale');
    expect(() => verifyWebhookSignature(raw, `t=${timestamp},v1=00`, secret, timestamp)).toThrow('invalid or stale');
    verifyWebhookSignature(raw, `t=${timestamp},v1=${signature}`, secret, timestamp);
    const db = new PaymentDb(); const event = { id: 'event-1', type: 'payment.succeeded' as const, data: { order_id: db.order.id, amount: 500 } };
    expect(await applyPayment(db as unknown as Pool, event)).toEqual({ duplicate: false });
    expect(await applyPayment(db as unknown as Pool, event)).toEqual({ duplicate: true });
    await expect(applyPayment(db as unknown as Pool, { ...event, id: 'event-2', data: { ...event.data, amount: 499 } })).rejects.toBeInstanceOf(AppError);
  });
});
