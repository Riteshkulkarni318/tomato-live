import bcrypt from 'bcryptjs';
import type { Pool, PoolClient } from 'pg';
import { AppError } from '../../lib/errors.js';

export const roles = ['customer', 'restaurant', 'rider', 'admin'] as const;
export type Role = typeof roles[number];
type Queryable = Pick<Pool, 'query'> | Pick<PoolClient, 'query'>;

export type Actor = { id: string; email: string; role: Role; display_name: string };

export async function registerActor(db: Queryable, input: { email: string; password: string; role: Exclude<Role, 'admin'>; displayName?: string; capacity?: number }): Promise<Actor> {
  const hash = await bcrypt.hash(input.password, 12);
  try {
    const result = await db.query<Actor>(
      `INSERT INTO users(email, password_hash, role, display_name) VALUES(lower($1), $2, $3, $4)
       RETURNING id, email, role, display_name`,
      [input.email, hash, input.role, input.displayName ?? '']
    );
    const actor = result.rows[0]!;
    if (actor.role === 'restaurant') await db.query('INSERT INTO restaurants(id, name) VALUES($1, $2)', [actor.id, actor.display_name]);
    if (actor.role === 'rider') await db.query('INSERT INTO riders(id, capacity) VALUES($1, $2)', [actor.id, input.capacity ?? 2]);
    return actor;
  } catch (error: unknown) {
    if ((error as { code?: string }).code === '23505') throw new AppError(409, 'EMAIL_EXISTS', 'An account with this email already exists');
    throw error;
  }
}

export async function loginActor(db: Queryable, email: string, password: string): Promise<Actor> {
  const result = await db.query<Actor & { password_hash: string }>(
    'SELECT id, email, role, display_name, password_hash FROM users WHERE email = lower($1)', [email]
  );
  const actor = result.rows[0];
  if (!actor || !(await bcrypt.compare(password, actor.password_hash))) {
    throw new AppError(401, 'INVALID_CREDENTIALS', 'Invalid email or password');
  }
  return actor;
}
