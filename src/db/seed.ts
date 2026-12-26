import 'dotenv/config';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '../lib/config.js';
import { createPool } from './pool.js';
import { registerActor } from '../modules/auth/service.js';

export async function seed(): Promise<void> {
  const config = loadConfig();
  const db = createPool(config);
  const actors = [
    ['admin', 'demo-admin@tomato.local', config.DEMO_ADMIN_PASSWORD],
    ['customer', 'demo-customer@tomato.local', config.DEMO_CUSTOMER_PASSWORD],
    ['restaurant', 'demo-restaurant@tomato.local', config.DEMO_RESTAURANT_PASSWORD],
    ['rider', 'demo-rider@tomato.local', config.DEMO_RIDER_PASSWORD]
  ] as const;
  try {
    for (const [role, email, password] of actors) {
      const exists = await db.query('SELECT 1 FROM users WHERE email=$1', [email]);
      if (exists.rowCount) continue;
      if (role === 'admin') {
        const bcrypt = await import('bcryptjs');
        await db.query('INSERT INTO users(email, password_hash, role, display_name) VALUES($1, $2, $3, $4)', [email, await bcrypt.default.hash(password, 12), role, 'Demo admin']);
      } else await registerActor(db, { email, password, role, displayName: `Demo ${role}` });
    }
  } finally { await db.end(); }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) seed();
