import type { FastifyInstance } from 'fastify';
import { trackingSnapshot } from './service.js';

export async function trackingRoutes(app: FastifyInstance) {
  app.get('/api/orders/:id/tracking', { preHandler: app.authenticate, schema: { tags: ['tracking'], summary: 'Stream authorised order status, ETA, and rider location updates' } }, async (request, reply) => {
    const orderId = (request.params as { id: string }).id;
    const snapshot = await trackingSnapshot(app.db, orderId, request.user);
    const subscriber = app.redis.duplicate();
    await subscriber.subscribe(`tracking:${orderId}`);
    reply.hijack();
    reply.raw.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
    reply.raw.write(`event: tracking\ndata: ${JSON.stringify(snapshot)}\n\n`);
    const heartbeat = setInterval(() => reply.raw.write(': heartbeat\n\n'), 15_000);
    subscriber.on('message', (_channel, message) => reply.raw.write(`event: tracking\ndata: ${message}\n\n`));
    request.raw.on('close', () => { clearInterval(heartbeat); void subscriber.quit(); });
  });
}
