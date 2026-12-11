import { z } from 'zod';

const envSchema = z.object({
  DATABASE_URL: z.url(),
  JWT_SECRET: z.string().min(32, 'JWT_SECRET must be at least 32 characters long'),
  JWT_EXPIRES_IN: z
    .string()
    .regex(
      /^\d+(ms|s|m|h|d|w|y)?$/,
      'JWT_EXPIRES_IN must be seconds or a duration like 15m, 1h, 7d',
    )
    .default('1h'),
});

export type Env = z.infer<typeof envSchema>;

/** Used by ConfigModule: fails app startup with a readable message when the env is invalid. */
export function validateEnv(config: Record<string, unknown>): Env {
  const result = envSchema.safeParse(config);
  if (!result.success) {
    throw new Error(`Invalid environment variables:\n${z.prettifyError(result.error)}`);
  }
  return result.data;
}
