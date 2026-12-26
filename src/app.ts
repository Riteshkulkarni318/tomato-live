import Fastify, { type FastifyInstance } from 'fastify';
import jwt from '@fastify/jwt';
import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import rawBody from 'fastify-raw-body';
import type { Pool } from 'pg';
import { loadConfig, type Config } from './lib/config.js';
import { AppError, fail } from './lib/errors.js';
import { createPool } from './db/pool.js';
import { authRoutes } from './modules/auth/routes.js';
import { evalRoutes } from './modules/eval/routes.js';
import { orderRoutes } from './modules/orders/routes.js';
import { paymentRoutes } from './modules/payments/routes.js';

export async function buildApp(options: { config?: Config; db?: Pool } = {}): Promise<FastifyInstance> {
  const config = options.config ?? loadConfig();
  const app = Fastify({ logger: config.NODE_ENV === 'test' ? false : { transport: config.NODE_ENV === 'development' ? { target: 'pino-pretty' } : undefined } });
  app.decorate('config', config);
  app.decorate('db', options.db ?? createPool(config));
  await app.register(jwt, { secret: config.JWT_SECRET });
  await app.register(rawBody, { global: false, encoding: false, runFirst: true });
  await app.register(swagger, { openapi: { info: { title: 'Tomato Live API', version: '0.1.0' }, tags: [{ name: 'auth' }, { name: 'eval' }, { name: 'orders' }, { name: 'payments' }] } });
  await app.register(swaggerUi, { routePrefix: '/docs' });

  app.decorate('authenticate', async (request) => {
    try { await request.jwtVerify(); } catch { throw new AppError(401, 'UNAUTHORIZED', 'A valid bearer token is required'); }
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
  app.get('/health', { schema: { tags: ['system'], summary: 'Liveness endpoint; does not query dependencies' } }, async () => ({ status: 'ok' }));
  await app.register(authRoutes);
  await app.register(evalRoutes);
  await app.register(orderRoutes);
  await app.register(paymentRoutes);
  app.addHook('onClose', async () => { if (!options.db) await app.db.end(); });
  return app;
}
