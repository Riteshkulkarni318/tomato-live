import { createHash } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { AppError } from '../../lib/errors.js';
import type { Role } from '../auth/service.js';

type Queryable = Pick<Pool, 'query'> | Pick<PoolClient, 'query'>;
export type OrderStatus = 'PLACED' | 'ACCEPTED' | 'READY' | 'PICKED_UP' | 'DELIVERED' | 'CANCELLED';

export type OrderRow = {
  id: string; customer_id: string; restaurant_id: string; rider_id: string | null; status: OrderStatus; payment_status: string; total: number;
  items: unknown; delivery_lat: number; delivery_lng: number; created_at: string;
};

export function stableHash(value: unknown): string {
  const normalize = (item: unknown): unknown => {
    if (Array.isArray(item)) return item.map(normalize);
    if (item && typeof item === 'object') return Object.fromEntries(Object.entries(item as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b)).map(([key, child]) => [key, normalize(child)]));
    return item;
  };
  return createHash('sha256').update(JSON.stringify(normalize(value))).digest('hex');
}

export function publicOrder(order: OrderRow) {
  return { id: order.id, status: order.status, total: order.total, payment_status: order.payment_status, restaurant_id: order.restaurant_id, rider_id: order.rider_id, items: order.items, delivery_location: { lat: order.delivery_lat, lng: order.delivery_lng }, created_at: order.created_at };
}

export async function createOrder(db: Pool, customerId: string, input: { restaurantId: string; total: number; items: unknown[]; delivery?: { lat: number; lng: number } }, key: string): Promise<{ order: OrderRow; replayed: boolean }> {
  const requestHash = stableHash(input);
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    const restaurant = await client.query<{ lat: number; lng: number }>('SELECT lat, lng FROM restaurants WHERE id=$1', [input.restaurantId]);
    if (!restaurant.rowCount) throw new AppError(404, 'RESTAURANT_NOT_FOUND', 'Restaurant not found');
    const location = input.delivery ?? restaurant.rows[0]!;
    const orderResult = await client.query<OrderRow>(
      `INSERT INTO orders(customer_id, restaurant_id, total, items, restaurant_lat, restaurant_lng, delivery_lat, delivery_lng)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id, customer_id, restaurant_id, rider_id, status, payment_status, total, items, delivery_lat, delivery_lng, created_at`,
      [customerId, input.restaurantId, input.total, JSON.stringify(input.items), restaurant.rows[0]!.lat, restaurant.rows[0]!.lng, location.lat, location.lng]
    );
    const order = orderResult.rows[0]!;
    await client.query('INSERT INTO idempotency_keys(customer_id, key, request_hash, order_id) VALUES($1,$2,$3,$4)', [customerId, key, requestHash, order.id]);
    await client.query('INSERT INTO order_events(order_id, actor_id, to_status) VALUES($1,$2,$3)', [order.id, customerId, 'PLACED']);
    await client.query('COMMIT');
    return { order, replayed: false };
  } catch (error: unknown) {
    await client.query('ROLLBACK');
    if ((error as { code?: string }).code !== '23505') throw error;
    const existing = await db.query<OrderRow & { request_hash: string }>(
      `SELECT o.id, o.customer_id, o.restaurant_id, o.rider_id, o.status, o.payment_status, o.total, o.items, o.delivery_lat, o.delivery_lng, o.created_at, k.request_hash
       FROM idempotency_keys k JOIN orders o ON o.id=k.order_id WHERE k.customer_id=$1 AND k.key=$2`, [customerId, key]
    );
    const found = existing.rows[0];
    if (!found) throw error;
    if (found.request_hash !== requestHash) throw new AppError(422, 'IDEMPOTENCY_KEY_REUSED', 'Idempotency-Key was already used with a different request');
    return { order: found, replayed: true };
  } finally { client.release(); }
}

export async function getOrder(db: Queryable, id: string, actor: { sub: string; role: Role }): Promise<OrderRow> {
  const result = await db.query<OrderRow>('SELECT id, customer_id, restaurant_id, rider_id, status, payment_status, total, items, delivery_lat, delivery_lng, created_at FROM orders WHERE id=$1', [id]);
  const order = result.rows[0];
  if (!order) throw new AppError(404, 'ORDER_NOT_FOUND', 'Order not found');
  if (actor.role !== 'admin' && actor.sub !== order.customer_id && actor.sub !== order.restaurant_id && actor.sub !== order.rider_id) throw new AppError(403, 'FORBIDDEN', 'You do not have access to this order');
  return order;
}

export function nextStatus(order: Pick<OrderRow, 'status' | 'payment_status' | 'customer_id' | 'restaurant_id' | 'rider_id'>, actor: { sub: string; role: Role }, requested: OrderStatus): OrderStatus {
  const current = order.status;
  if (requested === 'CANCELLED') {
    const allowed = actor.role === 'admin' ? current !== 'DELIVERED' && current !== 'CANCELLED'
      : actor.role === 'customer' ? actor.sub === order.customer_id && (current === 'PLACED' || current === 'ACCEPTED')
        : actor.role === 'restaurant' ? actor.sub === order.restaurant_id && !['PICKED_UP', 'DELIVERED', 'CANCELLED'].includes(current) : false;
    if (!allowed) throw new AppError(409, 'ILLEGAL_TRANSITION', 'This order cannot be cancelled');
    return 'CANCELLED';
  }
  const rules: Record<Exclude<Role, 'admin'>, Partial<Record<OrderStatus, OrderStatus[]>>> = {
    customer: {}, restaurant: { PLACED: ['ACCEPTED'], ACCEPTED: ['READY'] }, rider: { READY: ['PICKED_UP'], PICKED_UP: ['DELIVERED'] }
  };
  const adminRules: Partial<Record<OrderStatus, OrderStatus[]>> = { PLACED: ['ACCEPTED'], ACCEPTED: ['READY'], READY: ['PICKED_UP'], PICKED_UP: ['DELIVERED'] };
  const roleAllows = actor.role === 'admin' ? (adminRules[current] ?? []).includes(requested)
    : (rules[actor.role][current] ?? []).includes(requested);
  const owns = actor.role === 'admin' || (actor.role === 'restaurant' && actor.sub === order.restaurant_id) || (actor.role === 'rider' && actor.sub === order.rider_id);
  if (!owns || !roleAllows) throw new AppError(409, 'ILLEGAL_TRANSITION', 'Illegal order status transition');
  if (requested === 'ACCEPTED' && order.payment_status !== 'PAID') throw new AppError(409, 'PAYMENT_REQUIRED', 'Payment is required before accepting this order');
  return requested;
}

export async function updateOrderStatus(db: Pool, id: string, actor: { sub: string; role: Role }, requested: OrderStatus): Promise<OrderRow> {
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    const result = await client.query<OrderRow>('SELECT id, customer_id, restaurant_id, rider_id, status, payment_status, total, items, delivery_lat, delivery_lng, created_at FROM orders WHERE id=$1 FOR UPDATE', [id]);
    const order = result.rows[0];
    if (!order) throw new AppError(404, 'ORDER_NOT_FOUND', 'Order not found');
    const status = nextStatus(order, actor, requested);
    const timestampColumn: Partial<Record<OrderStatus, string>> = { ACCEPTED: 'accepted_at', READY: 'ready_at', PICKED_UP: 'picked_up_at', DELIVERED: 'delivered_at', CANCELLED: 'cancelled_at' };
    const delayReason: Partial<Record<OrderStatus, string>> = { ACCEPTED: 'RESTAURANT_PREPARING', READY: 'RIDER_SEARCH', PICKED_UP: 'ON_ROUTE', DELIVERED: 'NONE', CANCELLED: 'CANCELLED' };
    const changed = await client.query<OrderRow>(`UPDATE orders SET status=$2, delay_reason=$3, ${timestampColumn[status]}=now(), updated_at=now() WHERE id=$1 RETURNING id, customer_id, restaurant_id, rider_id, status, payment_status, total, items, delivery_lat, delivery_lng, created_at`, [id, status, delayReason[status] ?? order.status]);
    if (status === 'DELIVERED' || status === 'CANCELLED') {
      const released = await client.query<{ rider_id: string }>("UPDATE offers SET status='CANCELLED' WHERE order_id=$1 AND status IN ('PENDING','ACCEPTED') RETURNING rider_id", [id]);
      for (const offer of released.rows) await client.query('UPDATE riders SET load=GREATEST(load-1,0) WHERE id=$1', [offer.rider_id]);
    }
    await client.query('INSERT INTO order_events(order_id, actor_id, from_status, to_status) VALUES($1,$2,$3,$4)', [id, actor.sub, order.status, status]);
    await client.query('COMMIT');
    return changed.rows[0]!;
  } catch (error) { await client.query('ROLLBACK'); throw error; } finally { client.release(); }
}
