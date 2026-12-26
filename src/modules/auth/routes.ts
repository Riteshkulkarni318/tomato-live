import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { parse } from '../../lib/validation.js';
import { AppError } from '../../lib/errors.js';
import { loginActor, registerActor, roles, type Role } from './service.js';

const registrationSchema = z.object({
  email: z.string().email(), password: z.string().min(8).max(200), role: z.enum(['customer', 'restaurant', 'rider']),
  display_name: z.string().max(100).optional(), name: z.string().max(100).optional(), capacity: z.number().int().positive().max(20).optional()
}).passthrough();
const loginSchema = z.object({ email: z.string().email(), password: z.string().min(1) }).passthrough();

export async function authRoutes(app: FastifyInstance) {
  app.post('/api/auth/register', { schema: { tags: ['auth'], summary: 'Register a customer, restaurant, or rider' } }, async (request, reply) => {
    const body = parse(registrationSchema, request.body);
    const actor = await registerActor(app.db, { email: body.email, password: body.password, role: body.role, displayName: body.display_name ?? body.name, capacity: body.capacity });
    const token = app.jwt.sign({ sub: actor.id, email: actor.email, role: actor.role });
    return reply.status(201).send({ actor: publicActor(actor), token });
  });
  app.post('/api/auth/login', { schema: { tags: ['auth'], summary: 'Log in with email and password' } }, async (request) => {
    const body = parse(loginSchema, request.body);
    const actor = await loginActor(app.db, body.email, body.password);
    return { actor: publicActor(actor), token: app.jwt.sign({ sub: actor.id, email: actor.email, role: actor.role }) };
  });
}

function publicActor(actor: { id: string; email: string; role: Role; display_name: string }) {
  return { id: actor.id, email: actor.email, role: actor.role, display_name: actor.display_name };
}

export function assertRole(role: string): asserts role is Role {
  if (!roles.includes(role as Role)) throw new AppError(403, 'FORBIDDEN', 'Insufficient role');
}
