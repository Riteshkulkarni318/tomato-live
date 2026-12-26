import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { parse } from '../../lib/validation.js';
import { answerSupport } from './service.js';
import { enforceUserRateLimit, SUPPORT_MAX_REQUESTS } from '../../lib/rate-limit.js';

const supportSchema = z.object({ question: z.string().trim().min(1).max(2_000), order_id: z.string().uuid().optional(), orderId: z.string().uuid().optional() }).transform((value) => ({ question: value.question, orderId: value.order_id ?? value.orderId }));

export async function supportRoutes(app: FastifyInstance) {
  app.post('/api/support/ask', { preHandler: app.authenticate, schema: { tags: ['support'], summary: 'Answer an order support question using an LLM tool call or deterministic rules' } }, async (request) => {
    await enforceUserRateLimit(app.redis, request.user.sub, SUPPORT_MAX_REQUESTS, 'support');
    return answerSupport(app.db, app.config, request.user, parse(supportSchema, request.body), app.log);
  });
}
