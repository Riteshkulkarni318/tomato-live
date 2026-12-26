import { createHmac, timingSafeEqual } from 'node:crypto';
import type { Pool } from 'pg';
import { AppError } from '../../lib/errors.js';

export type PaymentEvent = { id: string; type: 'payment.succeeded'; data: { order_id: string; amount: number } };

export function verifyWebhookSignature(rawBody: Buffer, header: string | undefined, secret: string, now = Math.floor(Date.now() / 1000)): void {
  if (!header) throw new AppError(401, 'INVALID_SIGNATURE', 'Webhook signature is required');
  const fields = Object.fromEntries(header.split(',').map((part) => part.trim().split('=', 2)).filter(([key, value]) => key && value));
  const timestamp = Number(fields.t);
  const signature = fields.v1;
  if (!Number.isSafeInteger(timestamp) || !signature || Math.abs(now - timestamp) > 300) throw new AppError(401, 'INVALID_SIGNATURE', 'Webhook signature is invalid or stale');
  const expected = createHmac('sha256', secret).update(`${timestamp}.${rawBody.toString('utf8')}`).digest('hex');
  const actualBuffer = Buffer.from(signature, 'hex');
  const expectedBuffer = Buffer.from(expected, 'hex');
  if (actualBuffer.length !== expectedBuffer.length || !timingSafeEqual(actualBuffer, expectedBuffer)) throw new AppError(401, 'INVALID_SIGNATURE', 'Webhook signature is invalid or stale');
}

export async function applyPayment(db: Pool, event: PaymentEvent): Promise<{ duplicate: boolean }> {
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    const order = await client.query<{ id: string; total: number; payment_status: string }>('SELECT id, total, payment_status FROM orders WHERE id=$1 FOR UPDATE', [event.data.order_id]);
    const found = order.rows[0];
    if (!found) throw new AppError(404, 'ORDER_NOT_FOUND', 'Order not found');
    if (found.total !== event.data.amount) throw new AppError(422, 'PAYMENT_AMOUNT_MISMATCH', 'Payment amount does not match order total');
    const inserted = await client.query('INSERT INTO payment_events(id, order_id, amount, event_type) VALUES($1,$2,$3,$4) ON CONFLICT (id) DO NOTHING RETURNING id', [event.id, found.id, event.data.amount, event.type]);
    if (!inserted.rowCount) { await client.query('COMMIT'); return { duplicate: true }; }
    if (found.payment_status !== 'PAID') await client.query("UPDATE orders SET payment_status='PAID', delay_reason='RESTAURANT_PREPARING', updated_at=now() WHERE id=$1", [found.id]);
    await client.query('COMMIT');
    return { duplicate: false };
  } catch (error) { await client.query('ROLLBACK'); throw error; } finally { client.release(); }
}
