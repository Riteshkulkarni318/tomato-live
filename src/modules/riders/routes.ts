import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { AppError } from '../../lib/errors.js';
import { parse } from '../../lib/validation.js';

const locationSchema = z.object({ lat: z.number().gte(-90).lte(90).optional(), lng: z.number().gte(-180).lte(180).optional(), latitude: z.number().gte(-90).lte(90).optional(), longitude: z.number().gte(-180).lte(180).optional() }).passthrough().transform((value, ctx) => {
  const lat = value.lat ?? value.latitude; const lng = value.lng ?? value.longitude;
  if (lat === undefined || lng === undefined) { ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'lat and lng are required' }); return z.NEVER; }
  return { lat, lng };
});

function ownRider(request: { user: { sub: string } }, riderId: string) {
  if (request.user.sub !== riderId) throw new AppError(403, 'FORBIDDEN', 'You can only access your own rider resource');
}

export async function riderRoutes(app: FastifyInstance) {
  app.post('/api/riders/:id/location', { preHandler: app.requireRoles(['rider']), schema: { tags: ['riders'], summary: 'Report current rider location' } }, async (request) => {
    const riderId = (request.params as { id: string }).id; ownRider(request, riderId);
    const body = parse(locationSchema, request.body);
    await app.dispatch.ping(riderId, body.lat, body.lng);
    const activeOrders = await app.redis.smembers(`rider:${riderId}:active-orders`);
    await Promise.all(activeOrders.map((orderId) => app.redis.publish(`tracking:${orderId}`, JSON.stringify({ type: 'location', rider_id: riderId, lat: body.lat, lng: body.lng }))));
    return { ok: true };
  });
  app.get('/api/riders/:id/offers', { preHandler: app.requireRoles(['rider']), schema: { tags: ['riders'], summary: 'List a rider’s pending offers' } }, async (request) => {
    const riderId = (request.params as { id: string }).id; ownRider(request, riderId);
    return { offers: await app.dispatch.offersFor(riderId) };
  });
  app.post('/api/riders/:id/offers/:offerId/accept', { preHandler: app.requireRoles(['rider']), schema: { tags: ['riders'], summary: 'Accept a pending offer' } }, async (request) => {
    const params = request.params as { id: string; offerId: string }; ownRider(request, params.id);
    return app.dispatch.accept(params.id, params.offerId);
  });
}
