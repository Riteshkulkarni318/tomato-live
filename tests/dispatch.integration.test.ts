import 'dotenv/config';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { createPool } from '../src/db/pool.js';
import { loadConfig } from '../src/lib/config.js';
import { createRedis } from '../src/lib/redis.js';
import type { Config } from '../src/lib/config.js';
import type { Pool } from 'pg';
import type { Redis } from 'ioredis';

const enabled = process.env.RUN_INTEGRATION === 'true';
const integration = describe.runIf(enabled);
const waitFor = async <T>(get: () => Promise<T | undefined>, timeoutMs = 12_000): Promise<T> => {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) { const value = await get(); if (value !== undefined) return value; await new Promise((resolve) => setTimeout(resolve, 100)); }
  throw new Error(`Timed out after ${timeoutMs}ms`);
};

integration('dispatch integration (development Postgres and Redis only)', () => {
  let config: Config; let db: Pool; let redis: Redis; const actorIds: string[] = []; const orderIds: string[] = [];
  let app: Awaited<ReturnType<typeof buildApp>>;
  type Actor = { id: string; token: string; capacity?: number };
  type Scenario = { customer: Actor; restaurant: Actor; riders: Actor[] };

  beforeAll(async () => { config = { ...loadConfig(), NODE_ENV: 'development' }; db = createPool(config); redis = createRedis(config); app = await buildApp({ config, db, redis }); await app.dispatch.start(); }, 30_000);
  afterAll(async () => {
    if (!app) return;
    if (actorIds.length) await db.query('DELETE FROM orders WHERE customer_id = ANY($1::uuid[]) OR restaurant_id = ANY($1::uuid[]) OR rider_id = ANY($1::uuid[])', [actorIds]);
    if (actorIds.length) await db.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [actorIds]);
    await app.close(); await db.end(); await redis.quit();
  }, 90_000);

  const createScenario = async (riderCount: number, capacity: number, lat: number): Promise<Scenario> => {
    const result = await app.inject({ method: 'POST', url: '/api/eval/actors', payload: { riders: riderCount, restaurants: 1, customers: 1, near: { lat, lng: 77.59 }, rider_capacity: capacity } });
    expect(result.statusCode).toBe(201); const actors = result.json();
    const scenario = { customer: actors.customers[0] as Actor, restaurant: actors.restaurants[0] as Actor, riders: actors.riders as Actor[] };
    actorIds.push(scenario.customer.id, scenario.restaurant.id, ...scenario.riders.map((rider) => rider.id));
    for (const rider of scenario.riders) expect((await app.inject({ method: 'POST', url: `/api/riders/${rider.id}/location`, headers: { authorization: `Bearer ${rider.token}` }, payload: { lat, lng: 77.59 } })).statusCode).toBe(200);
    const visible = await redis.call('GEOSEARCH', 'riders:geo', 'FROMLONLAT', 77.59, lat, 'BYRADIUS', 3, 'km', 'ASC') as string[];
    expect(visible).toEqual(expect.arrayContaining(scenario.riders.map((rider) => rider.id)));
    return scenario;
  };
  const readyOrder = async (scenario: Scenario, key: string): Promise<string> => {
    const created = await app.inject({ method: 'POST', url: '/api/orders', headers: { authorization: `Bearer ${scenario.customer.token}`, 'idempotency-key': key }, payload: { restaurant_id: scenario.restaurant.id, total: 100, delivery_location: { lat: 12.98, lng: 77.6 } } });
    expect(created.statusCode).toBe(201); const id = created.json().id as string; orderIds.push(id);
    await db.query("UPDATE orders SET payment_status='PAID' WHERE id=$1", [id]);
    expect((await app.inject({ method: 'POST', url: `/api/orders/${id}/status`, headers: { authorization: `Bearer ${scenario.restaurant.token}` }, payload: { status: 'accepted' } })).statusCode).toBe(200);
    expect((await app.inject({ method: 'POST', url: `/api/orders/${id}/status`, headers: { authorization: `Bearer ${scenario.restaurant.token}` }, payload: { status: 'ready' } })).statusCode).toBe(200);
    return id;
  };
  const offerFor = (orderId: string) => waitFor(async () => {
    const result = await db.query<{ id: string; rider_id: string }>("SELECT id, rider_id FROM offers WHERE order_id=$1 AND status='PENDING' AND expires_at > now()", [orderId]);
    return result.rows[0];
  });

  it('prevents duplicate dispatch and parallel acceptance', async () => {
    const scenario = await createScenario(2, 2, 12.9716); const orderId = await readyOrder(scenario, `parallel-${crypto.randomUUID()}`);
    await Promise.all([app.dispatch.enqueue(orderId), app.dispatch.enqueue(orderId)]);
    const offer = await offerFor(orderId); const rider = scenario.riders.find((candidate) => candidate.id === offer.rider_id)!;
    const accepts = await Promise.all([app.inject({ method: 'POST', url: `/api/riders/${rider.id}/offers/${offer.id}/accept`, headers: { authorization: `Bearer ${rider.token}` } }), app.inject({ method: 'POST', url: `/api/riders/${rider.id}/offers/${offer.id}/accept`, headers: { authorization: `Bearer ${rider.token}` } })]);
    expect(accepts.map((response) => response.statusCode)).toEqual([200, 200]);
    const state = await db.query<{ offers: string; rider_id: string | null }>("SELECT (SELECT count(*)::text FROM offers WHERE order_id=$1 AND status='ACCEPTED') AS offers, rider_id FROM orders WHERE id=$1", [orderId]);
    expect(state.rows[0]).toEqual({ offers: '1', rider_id: rider.id });
  }, 90_000);

  it('rejects late acceptance and safely races cancellation with acceptance', async () => {
    const scenario = await createScenario(1, 2, 13.0716); const expiredOrder = await readyOrder(scenario, `expired-${crypto.randomUUID()}`); const expiredOffer = await offerFor(expiredOrder); const rider = scenario.riders[0]!;
    await db.query("UPDATE offers SET expires_at=now()-interval '1 second' WHERE id=$1", [expiredOffer.id]);
    const late = await app.inject({ method: 'POST', url: `/api/riders/${rider.id}/offers/${expiredOffer.id}/accept`, headers: { authorization: `Bearer ${rider.token}` } });
    expect(late.statusCode).toBe(409); expect(late.json().error.code).toBe('OFFER_EXPIRED');
    const raceOrder = await readyOrder(scenario, `cancel-race-${crypto.randomUUID()}`); const raceOffer = await offerFor(raceOrder);
    const [accept, cancel] = await Promise.all([app.inject({ method: 'POST', url: `/api/riders/${rider.id}/offers/${raceOffer.id}/accept`, headers: { authorization: `Bearer ${rider.token}` } }), app.inject({ method: 'POST', url: `/api/orders/${raceOrder}/status`, headers: { authorization: `Bearer ${scenario.restaurant.token}` }, payload: { status: 'CANCELLED' } })]);
    expect([200, 409]).toContain(accept.statusCode); expect([200, 409]).toContain(cancel.statusCode);
    const final = await db.query<{ status: string; live: string }>("SELECT status, (SELECT count(*)::text FROM offers WHERE order_id=$1 AND status IN ('PENDING','ACCEPTED')) AS live FROM orders WHERE id=$1", [raceOrder]);
    expect(final.rows[0]!.live).toBe('0');
  }, 90_000);

  it('never exceeds capacity and recovers after Redis is flushed', async () => {
    const capacity = await createScenario(1, 1, 14.0716); const first = await readyOrder(capacity, `capacity-a-${crypto.randomUUID()}`); const second = await readyOrder(capacity, `capacity-b-${crypto.randomUUID()}`);
    await Promise.all([app.dispatch.enqueue(first), app.dispatch.enqueue(second)]); await offerFor(first);
    await new Promise((resolve) => setTimeout(resolve, 500));
    const load = await db.query<{ load: number; capacity: number }>('SELECT load, capacity FROM riders WHERE id=$1', [capacity.riders[0]!.id]);
    expect(load.rows[0]!.load).toBeLessThanOrEqual(load.rows[0]!.capacity);
    const flushScenario = await createScenario(1, 1, 15.0716); const recovering = await readyOrder(flushScenario, `flush-${crypto.randomUUID()}`);
    await redis.flushdb();
    expect((await app.inject({ method: 'POST', url: `/api/riders/${flushScenario.riders[0]!.id}/location`, headers: { authorization: `Bearer ${flushScenario.riders[0]!.token}` }, payload: { lat: 15.0716, lng: 77.59 } })).statusCode).toBe(200);
    await offerFor(recovering);
  }, 30_000);
});
