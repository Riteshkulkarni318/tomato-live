import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { parse } from '../../lib/validation.js';
import { AppError } from '../../lib/errors.js';
import { registerActor, type Role } from '../auth/service.js';

const actorsSchema = z.object({
  riders: z.number().int().min(0).max(500), restaurants: z.number().int().min(0).max(500), customers: z.number().int().min(0).max(500),
  near: z.object({ lat: z.number().gte(-90).lte(90), lng: z.number().gte(-180).lte(180) }),
  rider_capacity: z.number().int().min(1).max(20).default(2)
}).passthrough();

export async function evalRoutes(app: FastifyInstance) {
  app.post('/api/eval/actors', { schema: { tags: ['eval'], summary: 'Create test actors when ENABLE_EVAL is true' } }, async (request, reply) => {
    if (app.config.ENABLE_EVAL !== 'true') throw new AppError(404, 'NOT_FOUND', 'Route not found');
    const body = parse(actorsSchema, request.body);
    const client = await app.db.connect();
    try {
      await client.query('BEGIN');
      const created = { riders: [] as unknown[], restaurants: [] as unknown[], customers: [] as unknown[] };
      for (const [role, count, target] of [['rider', body.riders, created.riders], ['restaurant', body.restaurants, created.restaurants], ['customer', body.customers, created.customers]] as const) {
        for (let index = 0; index < count; index += 1) {
          const actor = await registerActor(client, { email: `eval-${role}-${crypto.randomUUID()}@tomato.local`, password: crypto.randomUUID(), role, displayName: `Eval ${role}`, capacity: body.rider_capacity });
          if (role === 'restaurant') await client.query('UPDATE restaurants SET lat=$2, lng=$3 WHERE id=$1', [actor.id, body.near.lat, body.near.lng]);
          const token = app.jwt.sign({ sub: actor.id, email: actor.email, role: actor.role }, { expiresIn: '7d' });
          target.push(role === 'rider' ? { id: actor.id, token, capacity: body.rider_capacity } : { id: actor.id, token });
        }
      }
      await client.query('COMMIT');
      return reply.status(201).send(created);
    } catch (error) { await client.query('ROLLBACK'); throw error; } finally { client.release(); }
  });
}
