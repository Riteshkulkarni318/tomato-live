import { beforeEach, describe, expect, it } from 'vitest';
import type { Pool } from 'pg';
import { buildApp } from '../src/app.js';
import type { Config } from '../src/lib/config.js';

const config: Config = {
  DATABASE_URL: 'postgresql://dev:dev@localhost/dev', REDIS_URL: 'redis://localhost:6379', JWT_SECRET: 'a-very-long-test-secret-that-is-at-least-32-characters',
  WEBHOOK_SECRET: 'whsec_test', ENABLE_EVAL: 'true', PORT: 3000, NODE_ENV: 'test',
  DEMO_ADMIN_PASSWORD: 'demo-password', DEMO_CUSTOMER_PASSWORD: 'demo-password', DEMO_RESTAURANT_PASSWORD: 'demo-password', DEMO_RIDER_PASSWORD: 'demo-password',
  LLM_BASE_URL: '', LLM_API_KEY: undefined, LLM_MODEL: undefined
};

class MemoryDb {
  users: Array<{ id: string; email: string; password_hash: string; role: string; display_name: string }> = [];
  private id = 0;
  async query<T = { id: string; email: string; password_hash: string; role: string; display_name: string }>(sql: string, values: unknown[] = []): Promise<{ rows: T[]; rowCount: number }> {
    if (sql.startsWith('INSERT INTO users')) {
      const [email, password_hash, role, display_name] = values as string[];
      if (this.users.some((user) => user.email === email.toLowerCase())) { const error = Object.assign(new Error('duplicate'), { code: '23505' }); throw error; }
      const user = { id: `actor-${++this.id}`, email: email.toLowerCase(), password_hash, role, display_name };
      this.users.push(user); return { rows: [user as T], rowCount: 1 };
    }
    if (sql.startsWith('SELECT id, email, role, display_name, password_hash')) {
      const user = this.users.find((candidate) => candidate.email === String(values[0]).toLowerCase());
      return { rows: (user ? [user] : []) as T[], rowCount: user ? 1 : 0 };
    }
    if (sql.startsWith('BEGIN') || sql.startsWith('COMMIT') || sql.startsWith('ROLLBACK') || sql.startsWith('INSERT INTO restaurants') || sql.startsWith('INSERT INTO riders') || sql.startsWith('UPDATE restaurants')) return { rows: [], rowCount: 1 };
    throw new Error(`Unexpected SQL: ${sql}`);
  }
  async connect() { return this; }
  release() {}
  async end() {}
}

describe('foundation API', () => {
  let db: MemoryDb;
  beforeEach(() => { db = new MemoryDb(); });
  async function app() { return buildApp({ config, db: db as unknown as Pool }); }

  it('serves health without touching the database and exposes docs', async () => {
    const server = await app();
    const health = await server.inject({ method: 'GET', url: '/health' });
    expect(health.statusCode).toBe(200);
    expect(health.json()).toEqual({ status: 'ok' });
    expect((await server.inject({ method: 'GET', url: '/docs' })).statusCode).toBe(200);
    await server.close();
  });

  it('registers and logs in an allowed role', async () => {
    const server = await app();
    const registered = await server.inject({ method: 'POST', url: '/api/auth/register', payload: { email: 'customer@test.local', password: 'password123', role: 'customer' } });
    expect(registered.statusCode).toBe(201);
    expect(registered.json().actor.role).toBe('customer');
    expect(registered.json().token).toBeTypeOf('string');
    const loggedIn = await server.inject({ method: 'POST', url: '/api/auth/login', payload: { email: 'customer@test.local', password: 'password123' } });
    expect(loggedIn.statusCode).toBe(200);
    await server.close();
  });

  it('rejects admin public registration and keeps one error shape', async () => {
    const server = await app();
    const response = await server.inject({ method: 'POST', url: '/api/auth/register', payload: { email: 'admin@test.local', password: 'password123', role: 'admin' } });
    expect(response.statusCode).toBe(400);
    expect(response.json().error.code).toBe('VALIDATION_ERROR');
    expect(response.json().error.message).toBeTruthy();
    const unknown = await server.inject({ method: 'GET', url: '/missing' });
    expect(unknown.statusCode).toBe(404);
    expect(unknown.json()).toEqual({ error: { code: 'NOT_FOUND', message: 'Route not found' } });
    await server.close();
  });

  it('enforces JWT and roles', async () => {
    const server = await app();
    server.get('/test/admin', { preHandler: server.requireRoles(['admin']) }, async () => ({ ok: true }));
    const customer = await server.inject({ method: 'POST', url: '/api/auth/register', payload: { email: 'customer@test.local', password: 'password123', role: 'customer' } });
    expect((await server.inject({ method: 'GET', url: '/test/admin' })).statusCode).toBe(401);
    const denied = await server.inject({ method: 'GET', url: '/test/admin', headers: { authorization: `Bearer ${customer.json().token}` } });
    expect(denied.statusCode).toBe(403);
    expect(denied.json().error.code).toBe('FORBIDDEN');
    await server.close();
  });

  it('creates evaluator actors with long-lived tokens', async () => {
    const server = await app();
    const response = await server.inject({ method: 'POST', url: '/api/eval/actors', payload: { riders: 1, restaurants: 1, customers: 1, near: { lat: 12.97, lng: 77.59 } } });
    expect(response.statusCode).toBe(201);
    const body = response.json();
    expect(body.riders[0].capacity).toBe(2);
    const claims = server.jwt.decode(body.riders[0].token) as { exp: number; iat: number };
    expect(claims.exp).toBeGreaterThan(claims.iat + 60 * 60 * 24 * 6);
    await server.close();
  });
});
