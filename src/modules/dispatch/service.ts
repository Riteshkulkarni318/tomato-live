import { Queue, Worker } from 'bullmq';
import type { Redis } from 'ioredis';
import type { Pool, PoolClient } from 'pg';
import { AppError } from '../../lib/errors.js';

type Order = { id: string; status: string; rider_id: string | null; restaurant_lat: number; restaurant_lng: number; created_at: Date };
type Offer = { id: string; order_id: string; rider_id: string; status: string; expires_at: Date };
const queueName = 'tomato-dispatch';

function isRetryable(error: unknown) { return ['40P01', '40001'].includes((error as { code?: string }).code ?? ''); }
async function transaction<T>(pool: Pool, work: (client: PoolClient) => Promise<T>): Promise<T> {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const client = await pool.connect();
    try { await client.query('BEGIN'); const result = await work(client); await client.query('COMMIT'); return result; }
    catch (error) { await client.query('ROLLBACK'); if (attempt === 2 || !isRetryable(error)) throw error; }
    finally { client.release(); }
  }
  throw new Error('unreachable');
}

export class DispatchService {
  private readonly queue?: Queue;
  private worker?: Worker;
  private recoveryTimer?: NodeJS.Timeout;
  private offlineTimer?: NodeJS.Timeout;

  constructor(private readonly db: Pool, private readonly redis: Redis, enabled = true) {
    if (enabled) this.queue = new Queue(queueName, { connection: redis });
  }

  async start(): Promise<void> {
    if (!this.queue) return;
    await this.queue.waitUntilReady();
    this.worker = new Worker(queueName, async (job) => {
      if (job.name === 'dispatch') return this.dispatch(job.data.orderId, job.data.radiusKm ?? 3);
      if (job.name === 'expire') await this.expire(job.data.offerId);
    }, { connection: this.redis.duplicate() });
    await this.worker.waitUntilReady();
    await this.reconcile();
    this.recoveryTimer = setInterval(() => { void this.recover(); }, 2_000);
    this.offlineTimer = setInterval(() => { void this.removeOffline(); }, 5_000);
  }

  async stop(): Promise<void> {
    if (this.recoveryTimer) clearInterval(this.recoveryTimer);
    if (this.offlineTimer) clearInterval(this.offlineTimer);
    await this.worker?.close(); await this.queue?.close();
  }

  async enqueue(orderId: string, delay = 0, radiusKm = 3): Promise<void> {
    await this.redis.sadd('dispatch:open-orders', orderId);
    void this.queue?.add('dispatch', { orderId, radiusKm }, { delay, removeOnComplete: true, removeOnFail: 100, jobId: `dispatch-${orderId}-${Date.now()}-${Math.random()}` }).catch(() => undefined);
  }

  async ping(riderId: string, lat: number, lng: number): Promise<void> {
    const now = Date.now();
    const previous = Number(await this.redis.zscore('riders:lastseen', riderId));
    await this.redis.pipeline().geoadd('riders:geo', lng, lat, riderId).zadd('riders:lastseen', now, riderId).exec();
    const open = await this.redis.smembers('dispatch:open-orders');
    await Promise.all(open.map((id) => this.enqueue(id)));
    if (!Number.isFinite(previous) || previous < now - 60_000) await this.retryWaitingOrders();
  }

  async offersFor(riderId: string) {
    const result = await this.db.query<{ offer_id: string; order_id: string }>("SELECT id AS offer_id, order_id FROM offers WHERE rider_id=$1 AND status='PENDING' AND expires_at > now() ORDER BY created_at", [riderId]);
    return result.rows;
  }

  async accept(riderId: string, offerId: string): Promise<{ orderId: string; repeated: boolean }> {
    const result = await transaction(this.db, async (client) => {
      const lookup = await client.query<{ order_id: string }>('SELECT order_id FROM offers WHERE id=$1', [offerId]);
      if (!lookup.rowCount) throw new AppError(404, 'OFFER_NOT_FOUND', 'Offer not found');
      const orderResult = await client.query<Order>('SELECT id, status, rider_id, restaurant_lat, restaurant_lng, created_at FROM orders WHERE id=$1 FOR UPDATE', [lookup.rows[0]!.order_id]);
      const order = orderResult.rows[0]!;
      const offerResult = await client.query<Offer>('SELECT id, order_id, rider_id, status, expires_at FROM offers WHERE id=$1 FOR UPDATE', [offerId]);
      const offer = offerResult.rows[0]!;
      if (offer.rider_id !== riderId) throw new AppError(403, 'FORBIDDEN', 'Offer belongs to another rider');
      if (offer.status === 'ACCEPTED' && order.rider_id === riderId) return { orderId: order.id, repeated: true };
      if (offer.status !== 'PENDING' || offer.expires_at <= new Date()) throw new AppError(409, 'OFFER_EXPIRED', 'Offer has expired');
      if (order.status !== 'READY' || order.rider_id) throw new AppError(409, 'OFFER_EXPIRED', 'Offer is no longer available');
      await client.query("UPDATE offers SET status='ACCEPTED', accepted_at=now() WHERE id=$1", [offerId]);
      await client.query('UPDATE orders SET rider_id=$2, updated_at=now() WHERE id=$1', [order.id, riderId]);
      await client.query('INSERT INTO order_events(order_id, actor_id, from_status, to_status, metadata) VALUES($1,$2,$3,$3,$4)', [order.id, riderId, order.status, JSON.stringify({ offer_id: offerId, assigned: true })]);
      return { orderId: order.id, repeated: false };
    });
    await this.redis.srem('dispatch:open-orders', result.orderId);
    await this.redis.sadd(`rider:${riderId}:active-orders`, result.orderId);
    return result;
  }

  async terminal(orderId: string, riderId: string | null): Promise<void> {
    await this.redis.srem('dispatch:open-orders', orderId);
    if (riderId) await this.redis.srem(`rider:${riderId}:active-orders`, orderId);
  }

  private async dispatch(orderId: string, radiusKm: number): Promise<{ outcome: 'offered' | 'retrying'; offerId?: string }> {
    const created = await transaction(this.db, async (client) => {
      const orderResult = await client.query<Order>('SELECT id, status, rider_id, restaurant_lat, restaurant_lng, created_at FROM orders WHERE id=$1 FOR UPDATE', [orderId]);
      const order = orderResult.rows[0];
      if (!order || order.status !== 'READY' || order.rider_id) return undefined;
      const live = await client.query('SELECT id FROM offers WHERE order_id=$1 AND status IN (\'PENDING\',\'ACCEPTED\') FOR UPDATE', [orderId]);
      if (live.rowCount) return undefined;
      const rawCandidates = await this.redis.call('GEOSEARCH', 'riders:geo', 'FROMLONLAT', order.restaurant_lng, order.restaurant_lat, 'BYRADIUS', radiusKm, 'km', 'ASC', 'COUNT', 100) as string[];
      const fresh = await Promise.all(rawCandidates.map(async (id) => ({ id, lastSeen: Number(await this.redis.zscore('riders:lastseen', id)) })));
      const online = fresh.filter(({ lastSeen }) => Number.isFinite(lastSeen) && lastSeen >= Date.now() - 60_000).map(({ id }) => id);
      const expired = await client.query<{ rider_id: string }>("SELECT rider_id FROM offers WHERE order_id=$1 AND status='EXPIRED'", [orderId]);
      let candidates = online.filter((id) => !expired.rows.some((row) => row.rider_id === id));
      const round = candidates.length ? 1 : 2;
      if (!candidates.length) candidates = online;
      for (const riderId of candidates) {
        const reserved = await client.query<{ id: string }>('UPDATE riders SET load=load+1 WHERE id=$1 AND load<capacity RETURNING id', [riderId]);
        if (!reserved.rowCount) continue;
        const offer = await client.query<{ id: string }>("INSERT INTO offers(order_id, rider_id, status, expires_at, round) VALUES($1,$2,'PENDING',now()+interval '30 seconds',$3) RETURNING id", [orderId, riderId, round]);
        return offer.rows[0]!.id;
      }
      return null;
    });
    if (created) { void this.queue?.add('expire', { offerId: created }, { delay: 30_000, removeOnComplete: true, removeOnFail: 100, jobId: `expire-${created}` }).catch(() => undefined); return { outcome: 'offered', offerId: created }; }
    await this.enqueue(orderId, 1_000, Math.min(radiusKm * 2, 20));
    return { outcome: 'retrying' };
  }

  private async expire(offerId: string): Promise<void> {
    const orderId = await transaction(this.db, async (client) => {
      const lookup = await client.query<{ order_id: string }>('SELECT order_id FROM offers WHERE id=$1', [offerId]);
      if (!lookup.rowCount) return undefined;
      const order = await client.query<Order>('SELECT id, status, rider_id, restaurant_lat, restaurant_lng, created_at FROM orders WHERE id=$1 FOR UPDATE', [lookup.rows[0]!.order_id]);
      const offer = await client.query<Offer>('SELECT id, order_id, rider_id, status, expires_at FROM offers WHERE id=$1 FOR UPDATE', [offerId]);
      const row = offer.rows[0];
      if (!row || row.status !== 'PENDING' || row.expires_at > new Date()) return undefined;
      const changed = await client.query("UPDATE offers SET status='EXPIRED' WHERE id=$1 AND status='PENDING' RETURNING rider_id", [offerId]);
      if (!changed.rowCount) return undefined;
      await client.query('UPDATE riders SET load=GREATEST(load-1,0) WHERE id=$1', [row.rider_id]);
      return order.rows[0]?.status === 'READY' && !order.rows[0]?.rider_id ? row.order_id : undefined;
    });
    if (orderId) await this.enqueue(orderId);
  }

  private async removeOffline(): Promise<void> {
    const stale = await this.redis.zrangebyscore('riders:lastseen', 0, Date.now() - 60_000);
    if (stale.length) await this.redis.zrem('riders:geo', ...stale);
  }

  private async reconcile(): Promise<void> {
    const rows = await this.db.query<{ id: string }>("SELECT id FROM orders WHERE status='READY' AND rider_id IS NULL AND created_at >= now()-interval '30 minutes'");
    if (rows.rowCount) await this.redis.sadd('dispatch:open-orders', ...rows.rows.map((row) => row.id));
    await Promise.all(rows.rows.map((row) => this.enqueue(row.id)));
  }

  private async recover(): Promise<void> {
    const open = await this.redis.smembers('dispatch:open-orders');
    if (!open.length) return;
    const expired = await this.db.query<{ id: string }>("SELECT id FROM offers WHERE order_id = ANY($1::uuid[]) AND status='PENDING' AND expires_at <= now()", [open]);
    await Promise.all(expired.rows.map((offer) => this.expire(offer.id)));
    const rows = await this.db.query<{ id: string; status: string; rider_id: string | null; old: boolean; offer_id: string | null }>(
      `SELECT o.id, o.status, o.rider_id, o.created_at < now()-interval '30 minutes' AS old,
       (SELECT id FROM offers WHERE order_id=o.id AND status IN ('PENDING','ACCEPTED') AND expires_at > now() LIMIT 1) AS offer_id
       FROM orders o WHERE o.id = ANY($1::uuid[])`, [open]
    );
    for (const row of rows.rows) {
      if (row.status !== 'READY' || row.rider_id || row.old) { await this.redis.srem('dispatch:open-orders', row.id); continue; }
      if (!row.offer_id) await this.enqueue(row.id);
    }
  }

  private async retryWaitingOrders(): Promise<void> {
    const rows = await this.db.query<{ id: string }>("SELECT id FROM orders WHERE status='READY' AND rider_id IS NULL AND created_at >= now()-interval '30 minutes' ORDER BY created_at LIMIT 100");
    await Promise.all(rows.rows.map((row) => this.enqueue(row.id)));
  }
}
