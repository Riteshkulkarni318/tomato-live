import '@fastify/jwt';
import 'fastify';
import type { Pool } from 'pg';
import type { Config } from '../lib/config.js';

declare module '@fastify/jwt' {
  interface FastifyJWT {
    payload: { sub: string; role: 'customer' | 'restaurant' | 'rider' | 'admin'; email: string };
    user: { sub: string; role: 'customer' | 'restaurant' | 'rider' | 'admin'; email: string };
  }
}

declare module 'fastify' {
  interface FastifyRequest {
    rawBody?: Buffer;
  }
  interface FastifyInstance {
    db: Pool;
    config: Config;
    authenticate: (request: FastifyRequest) => Promise<void>;
    requireRoles: (roles: Array<'customer' | 'restaurant' | 'rider' | 'admin'>) => (request: FastifyRequest) => Promise<void>;
  }
}
