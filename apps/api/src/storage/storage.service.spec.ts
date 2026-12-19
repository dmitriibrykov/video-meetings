import {
  CopyObjectCommand,
  DeleteObjectsCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  NotFound,
  PutObjectCommand,
  S3Client,
  type GetObjectCommandOutput,
} from '@aws-sdk/client-s3';
import { Readable } from 'node:stream';
import { mockClient } from 'aws-sdk-client-mock';
import type { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env.js';
import { SAMPLES } from '../../test/file-samples.js';
import { StorageService } from './storage.service.js';

const env: Partial<Env> = {
  S3_ENDPOINT: 'http://storage.internal:3900',
  S3_PUBLIC_ENDPOINT: 'http://localhost:3900',
  S3_REGION: 'garage',
  S3_BUCKET: 'meeting-files',
  S3_ACCESS_KEY_ID: 'GK0123456789abcdef01234567',
  S3_SECRET_ACCESS_KEY: 'secret',
};
const config = { get: (name: keyof Env) => env[name] } as unknown as ConfigService<Env, true>;

describe('StorageService', () => {
  const s3 = mockClient(S3Client);
  let storage: StorageService;

  beforeEach(() => {
    s3.reset();
    storage = new StorageService(config);
  });

  describe('presignUpload', () => {
    it('signs a POST policy for the public endpoint with the exact key, type and size', async () => {
      const { url, fields } = await storage.presignUpload({
        key: 'meetings/m1/files/f1',
        contentType: 'application/pdf',
        size: 5_000_000,
        expiresIn: 900,
      });

      expect(url).toBe('http://localhost:3900/meeting-files');
      expect(fields).toMatchObject({
        key: 'meetings/m1/files/f1',
        'Content-Type': 'application/pdf',
      });

      const policy = JSON.parse(Buffer.from(fields.Policy ?? '', 'base64').toString()) as {
        conditions: unknown[];
      };
      expect(policy.conditions).toEqual(
        expect.arrayContaining([
          ['eq', '$key', 'meetings/m1/files/f1'],
          ['eq', '$Content-Type', 'application/pdf'],
          ['content-length-range', 5_000_000, 5_000_000],
        ]),
      );
    });
  });

  describe('presignDownload', () => {
    it('signs a GET for the public endpoint with the file name and type, without checksums', async () => {
      const url = new URL(
        await storage.presignDownload('meetings/m1/files/f1', {
          fileName: 'Отчёт.pdf',
          contentType: 'application/pdf',
          expiresIn: 300,
        }),
      );

      expect(url.origin).toBe('http://localhost:3900');
      expect(url.pathname).toBe('/meeting-files/meetings/m1/files/f1');
      expect(url.searchParams.get('response-content-disposition')).toBe(
        `attachment; filename="_____.pdf"; filename*=UTF-8''%D0%9E%D1%82%D1%87%D1%91%D1%82.pdf`,
      );
      expect(url.searchParams.get('response-content-type')).toBe('application/pdf');
      expect(url.searchParams.get('X-Amz-Expires')).toBe('300');
      expect(url.search.toLowerCase()).not.toContain('checksum');
    });

    it('uses inline disposition when asked', async () => {
      const url = new URL(
        await storage.presignDownload('k', {
          fileName: 'clip.mp4',
          contentType: 'video/mp4',
          inline: true,
          expiresIn: 60,
        }),
      );
      expect(url.searchParams.get('response-content-disposition')).toMatch(/^inline; /);
    });

    it('gives the same URL for the same signing date, with the asked Cache-Control', async () => {
      const params = {
        fileName: 'p.webp',
        contentType: 'image/webp',
        inline: true,
        expiresIn: 3600,
        signingDate: new Date('2026-12-19T10:15:00.000Z'),
        cacheControl: 'private, max-age=3600, immutable',
      };

      const first = await storage.presignDownload('k', params);
      const second = await storage.presignDownload('k', params);

      expect(second).toBe(first);
      const url = new URL(first);
      expect(url.searchParams.get('X-Amz-Date')).toBe('20261219T101500Z');
      expect(url.searchParams.get('response-cache-control')).toBe(params.cacheControl);
    });
  });

  describe('head', () => {
    it('returns size and content type', async () => {
      s3.on(HeadObjectCommand, { Bucket: 'meeting-files', Key: 'k' }).resolves({
        ContentLength: 42,
        ContentType: 'application/pdf',
      });

      await expect(storage.head('k')).resolves.toEqual({
        size: 42,
        contentType: 'application/pdf',
      });
    });

    it('returns null when the object does not exist', async () => {
      s3.on(HeadObjectCommand).rejects(new NotFound({ message: 'NotFound', $metadata: {} }));

      await expect(storage.head('missing')).resolves.toBeNull();
    });

    it('rethrows other errors', async () => {
      s3.on(HeadObjectCommand).rejects(new Error('boom'));

      await expect(storage.head('k')).rejects.toThrow('boom');
    });
  });

  describe('copy', () => {
    it('copies within the bucket on the server side', async () => {
      s3.on(CopyObjectCommand).resolves({});

      await storage.copy('meetings/m1/uploads/f1', 'meetings/m1/files/f1');

      expect(s3.commandCalls(CopyObjectCommand)[0]?.args[0].input).toEqual({
        Bucket: 'meeting-files',
        Key: 'meetings/m1/files/f1',
        CopySource: 'meeting-files/meetings/m1/uploads/f1',
      });
    });
  });

  describe('readFirstBytes', () => {
    it('reads with a ranged GET', async () => {
      s3.on(GetObjectCommand).resolves({
        // Only the SDK stream helper the service uses is needed.
        Body: {
          transformToByteArray: () => Promise.resolve(Buffer.from('%PDF-')),
        } as unknown as GetObjectCommandOutput['Body'],
      });

      const bytes = await storage.readFirstBytes('k', 5);

      expect(Buffer.from(bytes).toString()).toBe('%PDF-');
      expect(s3.commandCalls(GetObjectCommand)[0]?.args[0].input).toEqual({
        Bucket: 'meeting-files',
        Key: 'k',
        Range: 'bytes=0-4',
      });
    });
  });

  describe('detectMimeType', () => {
    /** Answers ranged GETs from an in-memory object, like S3 does. */
    function serve(object: Buffer) {
      s3.on(GetObjectCommand).callsFake((input: { Range?: string }) => {
        const [, from, to] = /bytes=(\d+)-(\d*)/.exec(input.Range ?? '') ?? [];
        const start = Number(from ?? 0);
        const end = Math.min(to ? Number(to) : object.length - 1, object.length - 1);
        const body = object.subarray(start, end + 1);
        return {
          Body: Readable.from([body]),
          ContentLength: body.length,
          ContentRange: `bytes ${start}-${end}/${object.length}`,
          AcceptRanges: 'bytes',
        };
      });
    }

    it('detects the type with ranged reads of the object', async () => {
      serve(SAMPLES.docx);

      await expect(storage.detectMimeType('k')).resolves.toBe(
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      );
      const calls = s3.commandCalls(GetObjectCommand);
      expect(calls.length).toBeGreaterThan(0);
      for (const call of calls) {
        expect(call.args[0].input).toMatchObject({ Bucket: 'meeting-files', Key: 'k' });
        expect(call.args[0].input.Range).toMatch(/^bytes=\d+-\d+$/);
      }
    });

    it('returns undefined for content without magic bytes', async () => {
      serve(SAMPLES.txt);

      await expect(storage.detectMimeType('k')).resolves.toBeUndefined();
    });
  });

  describe('getStream', () => {
    it('returns the object body as a Node stream', async () => {
      const body = Readable.from([Buffer.from('bytes')]);
      s3.on(GetObjectCommand, { Bucket: 'meeting-files', Key: 'k' }).resolves({
        Body: body as unknown as GetObjectCommandOutput['Body'],
      });

      await expect(storage.getStream('k')).resolves.toBe(body);
    });
  });

  describe('presignInternalGet', () => {
    it("signs a GET for the internal endpoint, for the api's own tools", async () => {
      const url = new URL(await storage.presignInternalGet('meetings/m1/files/f1/c', 300));

      expect(url.origin).toBe('http://storage.internal:3900');
      expect(url.pathname).toBe('/meeting-files/meetings/m1/files/f1/c');
      expect(url.searchParams.get('X-Amz-Expires')).toBe('300');
      expect(url.search).not.toContain('x-amz-checksum');
    });
  });

  describe('put', () => {
    it('stores the body with its content type', async () => {
      s3.on(PutObjectCommand).resolves({});
      const body = new Uint8Array([1, 2, 3]);

      await storage.put('meetings/m1/previews/f1.webp', body, 'image/webp');

      expect(s3.commandCalls(PutObjectCommand)[0]?.args[0].input).toEqual({
        Bucket: 'meeting-files',
        Key: 'meetings/m1/previews/f1.webp',
        Body: body,
        ContentType: 'image/webp',
      });
    });
  });

  describe('delete', () => {
    it('deletes in batches of 1000 keys', async () => {
      s3.on(DeleteObjectsCommand).resolves({});
      const keys = Array.from({ length: 1500 }, (_, i) => `k${i}`);

      await storage.delete(keys);

      const calls = s3.commandCalls(DeleteObjectsCommand);
      expect(calls.map((call) => call.args[0].input.Delete?.Objects?.length)).toEqual([1000, 500]);
    });

    it('does nothing for an empty list', async () => {
      await storage.delete([]);

      expect(s3.commandCalls(DeleteObjectsCommand)).toHaveLength(0);
    });

    it('throws when the server reports per-key errors', async () => {
      s3.on(DeleteObjectsCommand).resolves({ Errors: [{ Key: 'k', Code: 'AccessDenied' }] });

      await expect(storage.delete(['k'])).rejects.toThrow(/AccessDenied/);
    });

    it('treats a missing key as deleted (Garage reports NoSuchKey)', async () => {
      s3.on(DeleteObjectsCommand).resolves({ Errors: [{ Key: 'k', Code: 'NoSuchKey' }] });

      await expect(storage.delete(['k'])).resolves.toBeUndefined();
    });
  });

  describe('deletePrefix', () => {
    it('lists every page under the prefix and deletes what it finds', async () => {
      s3.on(ListObjectsV2Command)
        .resolvesOnce({ Contents: [{ Key: 'p/a' }], IsTruncated: true, NextContinuationToken: 't' })
        .resolvesOnce({ Contents: [{ Key: 'p/b' }], IsTruncated: false });
      s3.on(DeleteObjectsCommand).resolves({});

      await storage.deletePrefix('p/');

      const lists = s3.commandCalls(ListObjectsV2Command).map((call) => call.args[0].input);
      expect(lists).toEqual([
        { Bucket: 'meeting-files', Prefix: 'p/', ContinuationToken: undefined },
        { Bucket: 'meeting-files', Prefix: 'p/', ContinuationToken: 't' },
      ]);
      const deleted = s3
        .commandCalls(DeleteObjectsCommand)
        .flatMap((call) => call.args[0].input.Delete?.Objects?.map((o) => o.Key));
      expect(deleted).toEqual(['p/a', 'p/b']);
    });

    it('sends no delete when nothing is under the prefix', async () => {
      s3.on(ListObjectsV2Command).resolves({ IsTruncated: false });

      await storage.deletePrefix('p/');

      expect(s3.commandCalls(DeleteObjectsCommand)).toHaveLength(0);
    });
  });
});
