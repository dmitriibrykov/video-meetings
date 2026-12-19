import { Readable } from 'node:stream';
import type { ConfigService } from '@nestjs/config';
import sharp from 'sharp';
import type { Env } from '../../config/env.js';
import type { StorageService } from '../../storage/storage.service.js';
import { PREVIEW_MAX_SIDE, PreviewGenerator, type PreviewJob } from './preview-generator.js';
import { runTool } from './run-tool.js';

vi.mock('./run-tool.js', () => ({ runTool: vi.fn() }));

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
      if (result.state === 'ready') await expectWebp(result.body, PREVIEW_MAX_SIDE, 480);
    },
  );

  it('does not enlarge a small image', async () => {
    storage.getStream.mockResolvedValue(Readable.from([await png(100, 50)]));

    const result = await generator.generate(job('image/png'), signal());

    if (result.state !== 'ready') throw new Error('expected a preview');
    await expectWebp(result.body, 100, 50);
  });

  it('fails on bytes that are not an image', async () => {
    storage.getStream.mockResolvedValue(Readable.from([Buffer.from('not an image')]));

    await expect(generator.generate(job('image/png'), signal())).rejects.toThrow();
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
    expect(args.at(-1)).toMatch(/preview-.+[/\\]input\.pdf$/);
    if (result.state !== 'ready') throw new Error('expected a preview');
    await expectWebp(result.body, 679, PREVIEW_MAX_SIDE);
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

  it('takes the first frame of a clip shorter than a second', async () => {
    storage.presignInternalGet.mockResolvedValue('http://storage/video?sig');
    runToolMock.mockResolvedValueOnce(Buffer.alloc(0)).mockResolvedValueOnce(await png(320, 240));

    const result = await generator.generate(job('video/mp4', 'recording'), signal());

    expect(runToolMock).toHaveBeenCalledTimes(2);
    expect(runToolMock.mock.calls[1]?.[1]).toEqual(expect.arrayContaining(['-ss', '0']));
    expect(result.state).toBe('ready');
  });
});
