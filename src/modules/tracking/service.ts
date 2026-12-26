import type { Pool } from 'pg';
import { AppError } from '../../lib/errors.js';
import type { Role } from '../auth/service.js';

export type TrackingOrder = {
  id: string; customer_id: string; restaurant_id: string; rider_id: string | null; status: string;
  delay_reason: string; placed_at: Date; accepted_at: Date | null; ready_at: Date | null; picked_up_at: Date | null;
};

const remainingSeconds: Record<string, number> = { PLACED: 1_800, ACCEPTED: 1_200, READY: 900, PICKED_UP: 600, DELIVERED: 0, CANCELLED: 0 };

export function etaFor(order: Pick<TrackingOrder, 'status' | 'placed_at' | 'accepted_at' | 'ready_at' | 'picked_up_at'>, now = new Date()): number | null {
  if (order.status === 'CANCELLED') return null;
  const started = order.picked_up_at ?? order.ready_at ?? order.accepted_at ?? order.placed_at;
  return Math.max(0, remainingSeconds[order.status] - Math.floor((now.getTime() - new Date(started).getTime()) / 1_000));
}

export async function trackingSnapshot(db: Pool, id: string, actor: { sub: string; role: Role }) {
  const result = await db.query<TrackingOrder>('SELECT id, customer_id, restaurant_id, rider_id, status, delay_reason, placed_at, accepted_at, ready_at, picked_up_at FROM orders WHERE id=$1', [id]);
  const order = result.rows[0];
  if (!order) throw new AppError(404, 'ORDER_NOT_FOUND', 'Order not found');
  if (actor.role !== 'admin' && ![order.customer_id, order.restaurant_id, order.rider_id].includes(actor.sub)) throw new AppError(403, 'FORBIDDEN', 'You do not have access to this order');
  return { type: 'snapshot', order_id: order.id, status: order.status, delay_reason: order.delay_reason, eta_seconds: etaFor(order) };
}
