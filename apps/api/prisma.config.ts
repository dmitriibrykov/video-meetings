import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig, env } from 'prisma/config';

// The monorepo keeps a single .env at the root; an apps/api/.env, if present, wins.
for (const file of [
  resolve(import.meta.dirname, '.env'),
  resolve(import.meta.dirname, '../../.env'),
]) {
  if (existsSync(file)) process.loadEnvFile(file);
}

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: { path: 'prisma/migrations' },
  datasource: { url: env('DATABASE_URL') },
});
