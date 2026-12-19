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
  /** S3 endpoint the api talks to (HEAD, GET, DELETE). */
  S3_ENDPOINT: z.url(),
  /** Endpoint browsers reach. Used only to sign upload/download URLs (a signature covers Host). */
  S3_PUBLIC_ENDPOINT: z.url(),
  S3_REGION: z.string().min(1),
  S3_BUCKET: z.string().min(1),
  S3_ACCESS_KEY_ID: z.string().min(1),
  S3_SECRET_ACCESS_KEY: z.string().min(1),
  /** ffmpeg binary for video poster frames (a name on PATH or an absolute path). */
  FFMPEG_PATH: z.string().min(1).default('ffmpeg'),
  /** pdftoppm binary (poppler-utils) for the first page of PDFs. */
  PDFTOPPM_PATH: z.string().min(1).default('pdftoppm'),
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
