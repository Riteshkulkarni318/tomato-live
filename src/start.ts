import { migrate } from './db/migrate.js';

await migrate();
await import('./server.js');
