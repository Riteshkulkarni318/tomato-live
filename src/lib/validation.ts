import { z } from 'zod';
import { AppError } from './errors.js';

export function parse<T>(schema: z.ZodType<T, z.ZodTypeDef, unknown>, input: unknown): T {
  const parsed = schema.safeParse(input);
  if (parsed.success) return parsed.data;
  throw new AppError(400, 'VALIDATION_ERROR', 'Request validation failed', parsed.error.flatten());
}
