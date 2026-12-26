import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { AppError } from '../../lib/errors.js';
import { parse } from '../../lib/validation.js';
import { createOrder, getOrder, publicOrder, updateOrderStatus, type OrderStatus } from './service.js';

const location = z.object({ lat: z.number().gte(-90).lte(90), lng: z.number().gte(-180).lte(180) });
const orderSchema = z.object({
  restaurant_id: z.string().uuid().optional(), restaurantId: z.string().uuid().optional(),
  total: z.number().int().positive().optional(), items: z.array(z.unknown()).optional(),
  delivery_location: location.optional(), delivery: location.optional(), drop: location.optional(), location: location.optional()
}).passthrough().transform((value, ctx) => {
  const restaurantId = value.restaurant_id ?? value.restaurantId;
  if (!restaurantId) { ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'restaurant_id is required', path: ['restaurant_id'] }); return z.NEVER; }
  const items = value.items ?? [];
  const computedTotal = items.reduce<number>((sum, item) => sum + (typeof item === 'object' && item !== null && typeof (item as { price?: unknown }).price === 'number' ? (item as { price: number }).price : 0), 0);
  return { restaurantId, total: value.total ?? (computedTotal > 0 ? computedTotal : 100), items, delivery: value.delivery_location ?? value.delivery ?? value.drop ?? value.location };
});
const statusSchema = z.object({ status: z.string().transform((status) => status.toUpperCase()).pipe(z.enum(['ACCEPTED', 'READY', 'PICKED_UP', 'DELIVERED', 'CANCELLED'])) }).passthrough();

export async function orderRoutes(app: FastifyInstance) {
  app.post('/api/orders', { preHandler: app.requireRoles(['customer']), schema: { tags: ['orders'], summary: 'Create an order', headers: { type: 'object', required: ['idempotency-key'], properties: { 'idempotency-key': { type: 'string' } } } } }, async (request, reply) => {
    const key = request.headers['idempotency-key'];
    if (typeof key !== 'string' || !key.trim()) throw new AppError(400, 'IDEMPOTENCY_KEY_REQUIRED', 'Idempotency-Key header is required');
    const body = parse(orderSchema, request.body);
    const created = await createOrder(app.db, request.user.sub, body, key);
    return reply.status(created.replayed ? 200 : 201).send(publicOrder(created.order));
  });
  app.get('/api/orders/:id', { preHandler: app.authenticate, schema: { tags: ['orders'], summary: 'Get an order' } }, async (request) => publicOrder(await getOrder(app.db, (request.params as { id: string }).id, request.user)));
  app.post('/api/orders/:id/status', { preHandler: app.authenticate, schema: { tags: ['orders'], summary: 'Change order status' } }, async (request) => {
    const body = parse(statusSchema, request.body);
    const order = await updateOrderStatus(app.db, (request.params as { id: string }).id, request.user, body.status as OrderStatus);
    if (order.status === 'READY') await app.dispatch.enqueue(order.id);
    if (order.status === 'DELIVERED' || order.status === 'CANCELLED') await app.dispatch.terminal(order.id, order.rider_id);
    await app.redis.publish(`tracking:${order.id}`, JSON.stringify({ type: 'status', order_id: order.id, status: order.status }));
    return publicOrder(order);
  });
}
