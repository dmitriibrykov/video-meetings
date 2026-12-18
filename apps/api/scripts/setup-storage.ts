/**
 * Idempotent setup of the local Garage S3 server (docker-compose.yml, service `garage`):
 * cluster layout, access key, bucket and the bucket CORS rule for browser uploads.
 *
 * Run with `npm run storage:setup -w api` (also part of the root `npm run db:up`).
 * Node runs this file directly through type stripping, so keep it free of TS-only syntax.
 */
import { existsSync } from 'node:fs';
import { PutBucketCorsCommand, S3Client } from '@aws-sdk/client-s3';

// Same lookup as the api: apps/api/.env first, then the monorepo root .env.
for (const file of ['.env', '../../.env']) {
  if (existsSync(file)) process.loadEnvFile(file);
}

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set (see .env.example)`);
  return value;
}

const adminUrl = process.env.GARAGE_ADMIN_URL ?? 'http://localhost:3903';
const adminToken = required('GARAGE_ADMIN_TOKEN');
const bucket = required('S3_BUCKET');
const accessKeyId = required('S3_ACCESS_KEY_ID');
const secretAccessKey = required('S3_SECRET_ACCESS_KEY');
const webOrigin = required('WEB_ORIGIN');

class AuthError extends Error {}

function checkAuth(res: Response): void {
  if (res.status === 401 || res.status === 403) {
    throw new AuthError(
      `Garage admin API rejected GARAGE_ADMIN_TOKEN (${res.status}). It must match the token ` +
        'the garage container was started with; after changing it, recreate the container: ' +
        'docker compose up -d --force-recreate garage',
    );
  }
}

async function admin<T>(path: string, body?: unknown): Promise<T> {
  const res = await fetch(`${adminUrl}/v2/${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  checkAuth(res);
  if (!res.ok) {
    throw new Error(`Garage admin ${path} failed: ${res.status} ${await res.text()}`);
  }
  return (await res.json()) as T;
}

/** GET that returns null on 404 / 400 "not found" instead of throwing. */
async function adminFind<T>(path: string): Promise<T | null> {
  const res = await fetch(`${adminUrl}/v2/${path}`, {
    headers: { Authorization: `Bearer ${adminToken}` },
  });
  checkAuth(res);
  if (res.status === 404 || res.status === 400) return null;
  if (!res.ok) throw new Error(`Garage admin ${path} failed: ${res.status} ${await res.text()}`);
  return (await res.json()) as T;
}

async function waitForAdmin(): Promise<void> {
  for (let attempt = 0; attempt < 60; attempt++) {
    try {
      await admin('GetClusterStatus');
      return;
    } catch (error) {
      // A wrong token will not fix itself by waiting.
      if (error instanceof AuthError) throw error;
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
  }
  throw new Error(`Garage admin API at ${adminUrl} did not become reachable`);
}

async function ensureLayout(): Promise<void> {
  const layout = await admin<{ version: number; roles: unknown[] }>('GetClusterLayout');
  if (layout.roles.length > 0) return;

  const status = await admin<{ nodes: { id: string }[] }>('GetClusterStatus');
  const node = status.nodes[0];
  if (!node) throw new Error('Garage reports no nodes');

  await admin('UpdateClusterLayout', {
    roles: [{ id: node.id, zone: 'dc1', capacity: 1_000_000_000, tags: [] }],
  });
  await admin('ApplyClusterLayout', { version: layout.version + 1 });
  console.log('Garage: cluster layout applied');
}

async function ensureKey(): Promise<void> {
  const existing = await adminFind<{ secretAccessKey?: string }>(
    `GetKeyInfo?id=${encodeURIComponent(accessKeyId)}&showSecretKey=true`,
  );
  if (existing?.secretAccessKey === secretAccessKey) return;
  if (existing) {
    // Garage never re-imports a key id, even after deleting it, so the secret cannot be changed
    // in place. Fail clearly instead of letting the api hit SignatureDoesNotMatch later.
    throw new Error(
      `S3_SECRET_ACCESS_KEY does not match the secret Garage has for ${accessKeyId}. ` +
        'Restore the previous secret, or set a new key pair in .env ' +
        '(S3_ACCESS_KEY_ID=GK$(openssl rand -hex 12), S3_SECRET_ACCESS_KEY=$(openssl rand -hex 32)) ' +
        'and run this script again.',
    );
  }
  await admin('ImportKey', { accessKeyId, secretAccessKey, name: 'video-meetings-api' });
  console.log(`Garage: access key ${accessKeyId} imported`);
}

async function ensureBucket(): Promise<void> {
  let info = await adminFind<{ id: string }>(
    `GetBucketInfo?globalAlias=${encodeURIComponent(bucket)}`,
  );
  if (!info) {
    info = await admin<{ id: string }>('CreateBucket', { globalAlias: bucket });
    console.log(`Garage: bucket ${bucket} created`);
  }
  // `owner` lets this key set the bucket CORS below. Fine for local development; in production,
  // configure the bucket with a separate admin key and give the api only read and write.
  await admin('AllowBucketKey', {
    bucketId: info.id,
    accessKeyId,
    permissions: { read: true, write: true, owner: true },
  });
}

async function ensureCors(): Promise<void> {
  const s3 = new S3Client({
    endpoint: required('S3_ENDPOINT'),
    region: required('S3_REGION'),
    credentials: { accessKeyId, secretAccessKey },
    forcePathStyle: true,
  });
  // Only the browser upload (POST policy) needs CORS; <a>, <img>, <video> load without it.
  await s3.send(
    new PutBucketCorsCommand({
      Bucket: bucket,
      CORSConfiguration: {
        CORSRules: [
          {
            AllowedOrigins: [webOrigin],
            AllowedMethods: ['GET', 'HEAD', 'POST'],
            AllowedHeaders: ['*'],
            ExposeHeaders: ['ETag'],
            MaxAgeSeconds: 3600,
          },
        ],
      },
    }),
  );
}

await waitForAdmin();
await ensureLayout();
await ensureKey();
await ensureBucket();
await ensureCors();
console.log(`Garage: bucket ${bucket} is ready (CORS for ${webOrigin})`);
