import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { parse } from '../../lib/validation.js';
import { AppError } from '../../lib/errors.js';
import { applyPayment, verifyWebhookSignature } from './service.js';

const paymentSchema = z.object({ id: z.string().min(1).max(200), type: z.literal('payment.succeeded'), data: z.object({ order_id: z.string().uuid(), amount: z.number().int().positive() }) }).passthrough();

export async function paymentRoutes(app: FastifyInstance) {
  app.post('/api/payments/webhook', { config: { rawBody: true }, schema: { tags: ['payments'], summary: 'Receive a signed payment event' } }, async (request) => {
    const raw = request.rawBody;
    if (!raw || !Buffer.isBuffer(raw)) throw new AppError(400, 'RAW_BODY_REQUIRED', 'Raw request body is required');
    const signature = request.headers['x-signature'];
    verifyWebhookSignature(raw, typeof signature === 'string' ? signature : undefined, app.config.WEBHOOK_SECRET);
    const event = parse(paymentSchema, request.body);
    return applyPayment(app.db, event);
  });
}
