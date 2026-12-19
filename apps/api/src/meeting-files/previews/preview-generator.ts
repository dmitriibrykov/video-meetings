import { createWriteStream } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import sharp, { type Sharp } from 'sharp';
import type { Env } from '../../config/env.js';
import type { MeetingFileKind } from '../../generated/prisma/client.js';
import { StorageService } from '../../storage/storage.service.js';
import { runTool } from './run-tool.js';

/** One claimed preview job: the file to render, as the worker read it from its row. */
export interface PreviewJob {
  id: string;
  meetingId: string;
  /** The checked copy; previews never read the upload key. */
  storageKey: string;
  mimeType: string;
  kind: MeetingFileKind;
  /** Attempts so far, this one included. */
  attempts: number;
}

/** What rendering a preview gave: a WebP image, or nothing because the type has no preview. */
export type PreviewResult = { state: 'ready'; body: Uint8Array } | { state: 'unsupported' };

/** Longest side of a preview, in pixels: enough for the viewer, small enough for the list. */
export const PREVIEW_MAX_SIDE = 960;
/** Larger images are refused instead of decoded: stops decompression bombs. */
const MAX_INPUT_PIXELS = 50_000_000;
/** A PNG frame from ffmpeg or pdftoppm is never this big at PREVIEW_MAX_SIDE. */
const MAX_FRAME_BYTES = 20 * 1024 ** 2;
/** Lifetime of the URL ffmpeg reads the video through; a job never runs longer. */
const VIDEO_URL_TTL = 5 * 60;
/** Where in a video the poster frame is taken, in seconds (the first frame is often black). */
const POSTER_AT = 1;

type Renderer = (job: PreviewJob, signal: AbortSignal) => Promise<Uint8Array>;

/**
 * Renders the preview image of a file: a thumbnail for images, the first page for PDFs and a
 * poster frame for videos, always as WebP. Must stop when `signal` aborts (the job's timeout).
 */
@Injectable()
export class PreviewGenerator {
  private readonly ffmpeg: string;
  private readonly pdftoppm: string;
  /** Renderers by the stored (canonical) MIME type; other types have no preview. */
  private readonly renderers: Readonly<Record<string, Renderer>> = {
    'image/png': (job, signal) => this.renderImage(job, signal),
    'image/jpeg': (job, signal) => this.renderImage(job, signal),
    'image/webp': (job, signal) => this.renderImage(job, signal),
    'application/pdf': (job, signal) => this.renderPdf(job, signal),
    'video/mp4': (job, signal) => this.renderVideo(job, signal),
    'video/webm': (job, signal) => this.renderVideo(job, signal),
  };

  constructor(
    private readonly storage: StorageService,
    config: ConfigService<Env, true>,
  ) {
    this.ffmpeg = config.get('FFMPEG_PATH', { infer: true });
    this.pdftoppm = config.get('PDFTOPPM_PATH', { infer: true });
  }

  async generate(job: PreviewJob, signal: AbortSignal): Promise<PreviewResult> {
    const render = this.renderers[job.mimeType];
    if (!render) return { state: 'unsupported' };
    return { state: 'ready', body: await render(job, signal) };
  }

  /** Streams the image into sharp, never holding the original in memory. */
  private async renderImage(job: PreviewJob, signal: AbortSignal): Promise<Uint8Array> {
    const source = await this.storage.getStream(job.storageKey, signal);
    const image = sharp({ limitInputPixels: MAX_INPUT_PIXELS });
    // Both together: if either fails, the other's rejection is handled too.
    const [, output] = await Promise.all([
      pipeline(source, image, { signal }),
      toWebp(image).toBuffer(),
    ]);
    return output;
  }

  /**
   * pdftoppm needs a seekable file (the cross-reference table is at the end), so the PDF (at most
   * 100 MB) is copied to a temporary directory, removed afterwards whatever happens.
   */
  private async renderPdf(job: PreviewJob, signal: AbortSignal): Promise<Uint8Array> {
    const dir = await mkdtemp(join(tmpdir(), 'preview-'));
    try {
      const input = join(dir, 'input.pdf');
      await pipeline(
        await this.storage.getStream(job.storageKey, signal),
        createWriteStream(input),
        {
          signal,
        },
      );
      // No output root: with -singlefile, the PNG goes to stdout.
      const png = await runTool(
        this.pdftoppm,
        ['-f', '1', '-l', '1', '-singlefile', '-png', '-scale-to', String(PREVIEW_MAX_SIDE), input],
        { signal, maxStdout: MAX_FRAME_BYTES },
      );
      if (png.length === 0) throw new Error('pdftoppm rendered no page');
      return await fromFrame(png);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  /**
   * ffmpeg reads the video through a presigned URL and seeks with Range requests: it fetches the
   * headers, the index and a few KB around the frame, never the whole recording.
   */
  private async renderVideo(job: PreviewJob, signal: AbortSignal): Promise<Uint8Array> {
    const url = await this.storage.presignInternalGet(job.storageKey, VIDEO_URL_TTL);
    let frame = await this.videoFrame(url, POSTER_AT, signal);
    // A clip shorter than POSTER_AT gives no frame there: take the first one.
    if (frame.length === 0) frame = await this.videoFrame(url, 0, signal);
    if (frame.length === 0) throw new Error('The video has no frame to show');
    return fromFrame(frame);
  }

  private videoFrame(url: string, at: number, signal: AbortSignal): Promise<Buffer> {
    return runTool(
      this.ffmpeg,
      [
        '-hide_banner',
        '-loglevel',
        'error',
        '-nostdin',
        // Before -i: a fast seek in the input.
        '-ss',
        String(at),
        '-i',
        url,
        '-frames:v',
        '1',
        '-vf',
        `scale='min(${PREVIEW_MAX_SIDE},iw)':-2`,
        '-f',
        'image2pipe',
        '-c:v',
        'png',
        'pipe:1',
      ],
      { signal, maxStdout: MAX_FRAME_BYTES },
    );
  }
}

/** The common output: EXIF orientation applied, at most PREVIEW_MAX_SIDE, WebP. */
function toWebp(image: Sharp): Sharp {
  return image
    .rotate()
    .resize(PREVIEW_MAX_SIDE, PREVIEW_MAX_SIDE, { fit: 'inside', withoutEnlargement: true })
    .webp({ quality: 80 });
}

async function fromFrame(png: Buffer): Promise<Uint8Array> {
  return toWebp(sharp(png, { limitInputPixels: MAX_INPUT_PIXELS })).toBuffer();
}
