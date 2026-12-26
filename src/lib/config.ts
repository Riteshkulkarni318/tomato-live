import 'dotenv/config';
import { z } from 'zod';

const configSchema = z.object({
  DATABASE_URL: z.string().url(),
  REDIS_URL: z.string().url(),
  JWT_SECRET: z.string().min(32),
  WEBHOOK_SECRET: z.string().min(1),
  ENABLE_EVAL: z.enum(['true', 'false']).default('false'),
  PORT: z.coerce.number().int().positive().default(3000),
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  DEMO_ADMIN_PASSWORD: z.string().min(8),
  DEMO_CUSTOMER_PASSWORD: z.string().min(8),
  DEMO_RESTAURANT_PASSWORD: z.string().min(8),
  DEMO_RIDER_PASSWORD: z.string().min(8),
  LLM_BASE_URL: z.string().url().optional().or(z.literal('')),
  LLM_API_KEY: z.string().optional(),
  LLM_MODEL: z.string().optional()
});

export type Config = z.infer<typeof configSchema>;

export function loadConfig(source: NodeJS.ProcessEnv = process.env): Config {
  return configSchema.parse(source);
}
