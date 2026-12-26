import Fastify, { type FastifyInstance } from 'fastify';
import jwt from '@fastify/jwt';
import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import rawBody from 'fastify-raw-body';
import type { Pool } from 'pg';
import type { Redis } from 'ioredis';
import { loadConfig, type Config } from './lib/config.js';
import { AppError, fail } from './lib/errors.js';
import { createPool } from './db/pool.js';
import { createRedis } from './lib/redis.js';
import { authRoutes } from './modules/auth/routes.js';
import { evalRoutes } from './modules/eval/routes.js';
import { orderRoutes } from './modules/orders/routes.js';
import { paymentRoutes } from './modules/payments/routes.js';
import { DispatchService } from './modules/dispatch/service.js';
import { riderRoutes } from './modules/riders/routes.js';
import { trackingRoutes } from './modules/tracking/routes.js';
import { supportRoutes } from './modules/support/routes.js';
import { enforceUserRateLimit } from './lib/rate-limit.js';

export async function buildApp(options: { config?: Config; db?: Pool; redis?: Redis } = {}): Promise<FastifyInstance> {
  const config = options.config ?? loadConfig();
  const app = Fastify({ logger: config.NODE_ENV === 'test' ? false : { transport: config.NODE_ENV === 'development' ? { target: 'pino-pretty' } : undefined } });
  app.decorate('config', config);
  app.decorate('db', options.db ?? createPool(config));
  app.decorate('redis', options.redis ?? createRedis(config, config.NODE_ENV === 'test'));
  app.decorate('dispatch', new DispatchService(app.db, app.redis, config.NODE_ENV !== 'test' || process.env.RUN_INTEGRATION === 'true'));
  await app.register(jwt, { secret: config.JWT_SECRET });
  await app.register(rawBody, { global: false, encoding: false, runFirst: true });
  await app.register(swagger, { openapi: { info: { title: 'Tomato Live API', version: '0.1.0' }, tags: [{ name: 'auth' }, { name: 'eval' }, { name: 'orders' }, { name: 'payments' }, { name: 'riders' }, { name: 'tracking' }, { name: 'support' }] } });
  await app.register(swaggerUi, { routePrefix: '/docs' });

  app.decorate('authenticate', async (request) => {
    try { await request.jwtVerify(); } catch { throw new AppError(401, 'UNAUTHORIZED', 'A valid bearer token is required'); }
    await enforceUserRateLimit(app.redis, request.user.sub);
  });
  app.decorate('requireRoles', (roles) => async (request) => {
    await app.authenticate(request);
    if (!roles.includes(request.user.role)) throw new AppError(403, 'FORBIDDEN', 'Insufficient role');
  });
  app.setNotFoundHandler((_request, reply) => fail(reply, new AppError(404, 'NOT_FOUND', 'Route not found')));
  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof AppError) return fail(reply, error);
    app.log.error(error);
    return fail(reply, new AppError(500, 'INTERNAL_ERROR', 'An unexpected error occurred'));
  });
  app.get('/', { schema: { tags: ['system'], summary: 'Redirect to API documentation' } }, async (_request, reply) => reply.redirect('/docs'));
  app.get('/health', { schema: { tags: ['system'], summary: 'Liveness endpoint; does not query dependencies' } }, async () => ({ status: 'ok' }));
  await app.register(authRoutes);
  await app.register(evalRoutes);
  await app.register(orderRoutes);
  await app.register(paymentRoutes);
  await app.register(riderRoutes);
  await app.register(trackingRoutes);
  await app.register(supportRoutes);
  app.addHook('onClose', async () => { await app.dispatch.stop(); if (!options.db) await app.db.end(); if (!options.redis) await app.redis.quit(); });
  return app;
}
