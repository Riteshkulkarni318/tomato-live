import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { parse } from '../../lib/validation.js';
import { answerSupport } from './service.js';

const supportSchema = z.object({ question: z.string().trim().min(1).max(2_000), order_id: z.string().uuid().optional() });

export async function supportRoutes(app: FastifyInstance) {
  app.post('/api/support', { preHandler: app.authenticate, schema: { tags: ['support'], summary: 'Answer an order support question using an LLM tool call or deterministic rules' } }, async (request) => answerSupport(app.db, app.config, request.user, parse(supportSchema, request.body)));
}
