import { Pool } from 'pg';
import type { Config } from '../lib/config.js';

export function createPool(config: Config) {
  return new Pool({ connectionString: config.DATABASE_URL, max: 10, ssl: config.DATABASE_URL.includes('sslmode=require') ? { rejectUnauthorized: false } : undefined });
}
