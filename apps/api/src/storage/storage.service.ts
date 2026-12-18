import { Injectable, type OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  CopyObjectCommand,
  DeleteObjectsCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  NotFound,
  S3Client,
  type S3ClientConfig,
} from '@aws-sdk/client-s3';
import { createPresignedPost } from '@aws-sdk/s3-presigned-post';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import type { Env } from '../config/env.js';
import { contentDisposition } from './content-disposition.js';

export interface PresignedUpload {
  /** URL to POST a multipart form to. */
  url: string;
  /** Form fields to send before the `file` field (which must be last). */
  fields: Record<string, string>;
}

export interface ObjectMetadata {
  size: number;
  contentType: string | undefined;
}

/** S3 DeleteObjects accepts at most 1000 keys per request. */
const DELETE_BATCH = 1000;

/**
 * Thin wrapper around the S3 API (Garage locally, any S3-compatible server elsewhere).
 * Keys are opaque to this service; callers decide the layout.
 */
@Injectable()
export class StorageService implements OnModuleDestroy {
  private readonly bucket: string;
  /** Talks to the server: HEAD, GET, DELETE, LIST. */
  private readonly client: S3Client;
  /** Only signs URLs for the endpoint browsers reach; never sends requests. */
  private readonly signer: S3Client;

  constructor(config: ConfigService<Env, true>) {
    this.bucket = config.get('S3_BUCKET', { infer: true });
    const common: S3ClientConfig = {
      region: config.get('S3_REGION', { infer: true }),
      credentials: {
        accessKeyId: config.get('S3_ACCESS_KEY_ID', { infer: true }),
        secretAccessKey: config.get('S3_SECRET_ACCESS_KEY', { infer: true }),
      },
      // http://host:port/bucket/key, no bucket subdomains.
      forcePathStyle: true,
      // The SDK adds CRC32 checksums by default; in presigned URLs they break browser uploads and
      // many non-AWS servers (SignatureDoesNotMatch).
      requestChecksumCalculation: 'WHEN_REQUIRED',
      responseChecksumValidation: 'WHEN_REQUIRED',
    };
    this.client = new S3Client({ ...common, endpoint: config.get('S3_ENDPOINT', { infer: true }) });
    this.signer = new S3Client({
      ...common,
      endpoint: config.get('S3_PUBLIC_ENDPOINT', { infer: true }),
    });
  }

  onModuleDestroy(): void {
    this.client.destroy();
    this.signer.destroy();
  }

  /**
   * A presigned POST (POST policy) for exactly one object: the key, the Content-Type and the
   * exact size are part of the signed policy, so the server rejects anything else.
   */
  async presignUpload(params: {
    key: string;
    contentType: string;
    size: number;
    expiresIn: number;
  }): Promise<PresignedUpload> {
    const { key, contentType, size, expiresIn } = params;
    const { url, fields } = await createPresignedPost(this.signer, {
      Bucket: this.bucket,
      Key: key,
      Conditions: [
        ['eq', '$key', key],
        ['eq', '$Content-Type', contentType],
        ['content-length-range', size, size],
      ],
      Fields: { 'Content-Type': contentType },
      Expires: expiresIn,
    });
    return { url, fields };
  }

  /**
   * A presigned GET whose response carries the original file name and MIME type.
   * `inline` lets the browser render the response: only use it for allowlisted, safe types
   * (never text/html or image/svg+xml), since `contentType` is sent back as given.
   */
  presignDownload(
    key: string,
    params: { fileName: string; contentType: string; inline?: boolean; expiresIn: number },
  ): Promise<string> {
    return getSignedUrl(
      this.signer,
      new GetObjectCommand({
        Bucket: this.bucket,
        Key: key,
        ResponseContentDisposition: contentDisposition(
          params.fileName,
          params.inline ? 'inline' : 'attachment',
        ),
        ResponseContentType: params.contentType,
      }),
      { expiresIn: params.expiresIn },
    );
  }

  /** Object size and type, or null when the object does not exist. */
  async head(key: string): Promise<ObjectMetadata | null> {
    try {
      const res = await this.client.send(new HeadObjectCommand({ Bucket: this.bucket, Key: key }));
      return { size: res.ContentLength ?? 0, contentType: res.ContentType };
    } catch (error) {
      if (error instanceof NotFound || isStatus(error, 404)) return null;
      throw error;
    }
  }

  /**
   * Server-side copy within the bucket (no bytes pass through the api). Up to 5 GB in one request,
   * which covers the 2 GB recording limit.
   */
  async copy(sourceKey: string, destinationKey: string): Promise<void> {
    await this.client.send(
      new CopyObjectCommand({
        Bucket: this.bucket,
        Key: destinationKey,
        CopySource: `${this.bucket}/${encodeURI(sourceKey)}`,
      }),
    );
  }

  /** Reads up to `length` bytes from the start of the object (a ranged GET). */
  async readFirstBytes(key: string, length: number): Promise<Uint8Array> {
    const res = await this.client.send(
      new GetObjectCommand({ Bucket: this.bucket, Key: key, Range: `bytes=0-${length - 1}` }),
    );
    if (!res.Body) return new Uint8Array();
    return res.Body.transformToByteArray();
  }

  /** Deletes the objects; missing keys are not an error. */
  async delete(keys: readonly string[]): Promise<void> {
    for (let i = 0; i < keys.length; i += DELETE_BATCH) {
      const batch = keys.slice(i, i + DELETE_BATCH);
      const res = await this.client.send(
        new DeleteObjectsCommand({
          Bucket: this.bucket,
          Delete: { Objects: batch.map((Key) => ({ Key })), Quiet: true },
        }),
      );
      if (res.Errors?.length) {
        const first = res.Errors[0];
        throw new Error(
          `Failed to delete ${res.Errors.length} object(s), e.g. ${first?.Key}: ${first?.Code}`,
        );
      }
    }
  }

  /** Deletes every object whose key starts with `prefix`. */
  async deletePrefix(prefix: string): Promise<void> {
    let token: string | undefined;
    do {
      const page = await this.client.send(
        new ListObjectsV2Command({
          Bucket: this.bucket,
          Prefix: prefix,
          ContinuationToken: token,
        }),
      );
      const keys = (page.Contents ?? []).flatMap((object) => (object.Key ? [object.Key] : []));
      if (keys.length > 0) await this.delete(keys);
      token = page.IsTruncated ? page.NextContinuationToken : undefined;
    } while (token);
  }
}

function isStatus(error: unknown, status: number): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    '$metadata' in error &&
    (error as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode === status
  );
}
