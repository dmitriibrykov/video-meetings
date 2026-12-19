import { Injectable } from '@nestjs/common';
import type { MeetingFileKind } from '../../generated/prisma/client.js';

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

/** Renders the preview image of a file. Must stop when `signal` aborts (the job's timeout). */
@Injectable()
export class PreviewGenerator {
  generate(_job: PreviewJob, _signal: AbortSignal): Promise<PreviewResult> {
    // Renderers per type come next; until then no file has a preview.
    return Promise.resolve({ state: 'unsupported' });
  }
}
