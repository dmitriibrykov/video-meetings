import { Readable } from 'node:stream';
import type { ConfigService } from '@nestjs/config';
import sharp from 'sharp';
import type { Env } from '../../config/env.js';
import type { StorageService } from '../../storage/storage.service.js';
import {
  PREVIEW_MAX_SIDE,
  PreviewGenerator,
  THUMBNAIL_SIDE,
  UnrenderableFileError,
  type PreviewJob,
} from './preview-generator.js';
import { runTool, ToolError } from './run-tool.js';

vi.mock('./run-tool.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./run-tool.js')>()),
  runTool: vi.fn(),
}));

const runToolMock = vi.mocked(runTool);

const job = (mimeType: string, kind: PreviewJob['kind'] = 'document'): PreviewJob => ({
  id: 'file',
  meetingId: 'meeting',
  storageKey: 'meetings/meeting/files/file/copy',
  mimeType,
  kind,
  attempts: 1,
});

function png(width: number, height: number): Promise<Buffer> {
  return sharp({
    create: { width, height, channels: 3, background: { r: 200, g: 50, b: 50 } },
  })
    .png()
    .toBuffer();
}

async function expectWebp(body: Uint8Array, width: number, height: number) {
  const meta = await sharp(body).metadata();
  expect(meta).toMatchObject({ format: 'webp', width, height });
}

describe('PreviewGenerator', () => {
  const storage = { getStream: vi.fn(), presignInternalGet: vi.fn() };
  const tools: Record<string, string> = { FFMPEG_PATH: 'ffmpeg', PDFTOPPM_PATH: 'pdftoppm' };
  const config = { get: (key: string) => tools[key] };
  const generator = new PreviewGenerator(
    storage as unknown as StorageService,
    config as unknown as ConfigService<Env, true>,
  );
  const signal = () => new AbortController().signal;

  beforeEach(() => vi.resetAllMocks());

  it.each(['image/png', 'image/jpeg', 'image/webp'])(
    'turns a %s into a WebP no larger than the preview size',
    async (mimeType) => {
      const source = await sharp(await png(2400, 1200))
        .toFormat(mimeType.split('/')[1] as 'png' | 'jpeg' | 'webp')
        .toBuffer();
      storage.getStream.mockResolvedValue(Readable.from([source]));

      const result = await generator.generate(job(mimeType), signal());

      expect(storage.getStream).toHaveBeenCalledWith(job(mimeType).storageKey, expect.anything());
      expect(result.state).toBe('ready');
      if (result.state !== 'ready') return;
      await expectWebp(result.body, PREVIEW_MAX_SIDE, 480);
      // The list's thumbnail: a square crop, not the whole 960 px preview.
      await expectWebp(result.thumbnail, THUMBNAIL_SIDE, THUMBNAIL_SIDE);
    },
  );

  it('does not enlarge a small image', async () => {
    storage.getStream.mockResolvedValue(Readable.from([await png(100, 50)]));

    const result = await generator.generate(job('image/png'), signal());

    if (result.state !== 'ready') throw new Error('expected a preview');
    await expectWebp(result.body, 100, 50);
  });

  it('reports bytes that are not an image as unrenderable', async () => {
    storage.getStream.mockResolvedValue(Readable.from([Buffer.from('not an image')]));

    await expect(generator.generate(job('image/png'), signal())).rejects.toBeInstanceOf(
      UnrenderableFileError,
    );
  });

  it('keeps a download error retryable', async () => {
    storage.getStream.mockRejectedValue(new Error('storage timeout'));

    const error = await generator.generate(job('image/png'), signal()).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(UnrenderableFileError);
  });

  it.each([
    ['audio/mpeg', 'recording'],
    ['audio/mp4', 'recording'],
    ['audio/wav', 'recording'],
    ['application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'document'],
    ['application/vnd.openxmlformats-officedocument.presentationml.presentation', 'document'],
    ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'document'],
    ['text/plain', 'document'],
    ['text/markdown', 'document'],
  ] as const)('marks %s unsupported without reading it', async (mimeType, kind) => {
    await expect(generator.generate(job(mimeType, kind), signal())).resolves.toEqual({
      state: 'unsupported',
    });
    expect(storage.getStream).not.toHaveBeenCalled();
    expect(runToolMock).not.toHaveBeenCalled();
  });

  it('renders the first page of a PDF from a temporary copy', async () => {
    storage.getStream.mockResolvedValue(Readable.from([Buffer.from('%PDF-1.7\n')]));
    runToolMock.mockResolvedValue(await png(960, 1358));

    const result = await generator.generate(job('application/pdf'), signal());

    expect(runToolMock).toHaveBeenCalledWith(
      'pdftoppm',
      expect.arrayContaining(['-f', '1', '-l', '1', '-singlefile', '-png']),
      expect.objectContaining({ signal: expect.any(AbortSignal) as unknown }),
    );
    const args = runToolMock.mock.calls[0]?.[1] ?? [];
    expect(args.at(-1)).toMatch(/preview-.+[/\\]input$/);
    if (result.state !== 'ready') throw new Error('expected a preview');
    await expectWebp(result.body, 679, PREVIEW_MAX_SIDE);
    await expectWebp(result.thumbnail, THUMBNAIL_SIDE, THUMBNAIL_SIDE);
  });

  it('crops the thumbnail of a PDF page from the top, where its title is', async () => {
    storage.getStream.mockResolvedValue(Readable.from([Buffer.from('%PDF-1.7\n')]));
    // A white page with a black band across its top 200 px.
    const page = await sharp({
      create: { width: 960, height: 1358, channels: 3, background: '#ffffff' },
    })
      .composite([
        {
          input: { create: { width: 960, height: 200, channels: 3, background: '#000000' } },
          top: 0,
          left: 0,
        },
      ])
      .png()
      .toBuffer();
    runToolMock.mockResolvedValue(page);

    const result = await generator.generate(job('application/pdf'), signal());

    if (result.state !== 'ready') throw new Error('expected a preview');
    const { data } = await sharp(result.thumbnail)
      .extract({ left: 80, top: 2, width: 1, height: 1 })
      .raw()
      .toBuffer({ resolveWithObject: true });
    // A centred crop would start below the band and show white here.
    expect(data[0]).toBeLessThan(64);
  });

  it('reports a PDF that pdftoppm rejects as unrenderable', async () => {
    storage.getStream.mockResolvedValue(Readable.from([Buffer.from('%PDF-1.7\ngarbage')]));
    runToolMock.mockRejectedValue(new ToolError("pdftoppm exited with 1: Couldn't read xref", 1));

    await expect(generator.generate(job('application/pdf'), signal())).rejects.toBeInstanceOf(
      UnrenderableFileError,
    );
  });

  it('keeps a tool killed by the timeout retryable', async () => {
    const controller = new AbortController();
    storage.getStream.mockResolvedValue(Readable.from([Buffer.from('%PDF-1.7\n')]));
    runToolMock.mockImplementation(() => {
      controller.abort();
      return Promise.reject(new ToolError('pdftoppm was aborted', null));
    });

    const error = await generator
      .generate(job('application/pdf'), controller.signal)
      .catch((e: unknown) => e);

    expect(error).not.toBeInstanceOf(UnrenderableFileError);
  });

  it('fails when pdftoppm renders nothing', async () => {
    storage.getStream.mockResolvedValue(Readable.from([Buffer.from('%PDF-1.7\n')]));
    runToolMock.mockResolvedValue(Buffer.alloc(0));

    await expect(generator.generate(job('application/pdf'), signal())).rejects.toThrow(
      'rendered no page',
    );
  });

  it.each(['video/mp4', 'video/webm'])(
    'takes a poster frame of a %s from a presigned URL, never downloading it',
    async (mimeType) => {
      storage.presignInternalGet.mockResolvedValue('http://storage/video?sig');
      runToolMock.mockResolvedValue(await png(1280, 720));

      const result = await generator.generate(job(mimeType, 'recording'), signal());

      expect(storage.getStream).not.toHaveBeenCalled();
      const args = runToolMock.mock.calls[0]?.[1] ?? [];
      expect(runToolMock.mock.calls[0]?.[0]).toBe('ffmpeg');
      expect(args.slice(args.indexOf('-ss'), args.indexOf('-ss') + 4)).toEqual([
        '-ss',
        '1',
        '-i',
        'http://storage/video?sig',
      ]);
      if (result.state !== 'ready') throw new Error('expected a preview');
      await expectWebp(result.body, PREVIEW_MAX_SIDE, 540);
    },
  );

  it('marks a video without a video track (an audio-only WebM) unsupported', async () => {
    storage.presignInternalGet.mockResolvedValue('http://storage/video?sig');
    runToolMock.mockRejectedValue(
      new ToolError('ffmpeg exited with 234: Output file does not contain any stream', 234),
    );

    await expect(generator.generate(job('video/webm', 'recording'), signal())).resolves.toEqual({
      state: 'unsupported',
    });
  });

  it.each([
    'ffmpeg exited with 195: Error opening input: Connection refused',
    'ffmpeg exited with 8: Error opening input: Server returned 5XX Server Error reply',
  ])('keeps a storage outage while reading a video retryable (%s)', async (message) => {
    storage.presignInternalGet.mockResolvedValue('http://storage/video?sig');
    runToolMock.mockRejectedValue(new ToolError(message, 1));

    const error = await generator
      .generate(job('video/mp4', 'recording'), signal())
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(UnrenderableFileError);
  });

  it.each([
    ['video/mp4', 'mov'],
    ['video/webm', 'matroska'],
  ])(
    'reads a %s only over HTTP(S) and with the %s demuxer, never a guessed one',
    async (mimeType, demuxer) => {
      storage.presignInternalGet.mockResolvedValue('http://storage/video?sig');
      runToolMock.mockResolvedValue(await png(320, 240));

      await generator.generate(job(mimeType, 'recording'), signal());

      const args = runToolMock.mock.calls[0]?.[1] ?? [];
      const input = args.indexOf('-i');
      expect(args.slice(0, input)).toEqual(
        expect.arrayContaining(['-protocol_whitelist', 'http,https,tcp,tls']),
      );
      expect(args[args.indexOf('-f')]).toBe('-f');
      expect(args[args.indexOf('-f') + 1]).toBe(demuxer);
      expect(args.indexOf('-f')).toBeLessThan(input);
    },
  );

  it('reports an unreadable video as unrenderable', async () => {
    storage.presignInternalGet.mockResolvedValue('http://storage/video?sig');
    runToolMock.mockRejectedValue(new ToolError('ffmpeg exited with 1: moov atom not found', 1));

    await expect(
      generator.generate(job('video/mp4', 'recording'), signal()),
    ).rejects.toBeInstanceOf(UnrenderableFileError);
  });

  it('logs a missing tool at startup without failing', async () => {
    runToolMock
      .mockResolvedValueOnce(Buffer.from('ffmpeg version 8'))
      .mockRejectedValueOnce(new ToolError('pdftoppm is not installed', null));
    const log = vi.spyOn(
      Reflect.get(generator, 'logger') as { error: (message: string) => void },
      'error',
    );

    await expect(generator.checkTools()).resolves.toBeUndefined();

    expect(log).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[0]?.[0]).toContain('pdftoppm is not installed');
  });

  it('takes the first frame of a clip shorter than a second', async () => {
    storage.presignInternalGet.mockResolvedValue('http://storage/video?sig');
    runToolMock.mockResolvedValueOnce(Buffer.alloc(0)).mockResolvedValueOnce(await png(320, 240));

    const result = await generator.generate(job('video/mp4', 'recording'), signal());

    expect(runToolMock).toHaveBeenCalledTimes(2);
    expect(runToolMock.mock.calls[1]?.[1]).toEqual(expect.arrayContaining(['-ss', '0']));
    expect(result.state).toBe('ready');
  });
});
