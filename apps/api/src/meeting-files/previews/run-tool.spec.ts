import { redactUrls, runTool, ToolError } from './run-tool.js';

// `node` is always there, so these tests need no ffmpeg or poppler.
const node = process.execPath;
const options = () => ({ signal: new AbortController().signal, maxStdout: 1024 });

describe('runTool', () => {
  it('returns stdout of a successful run', async () => {
    const out = await runTool(node, ['-e', 'process.stdout.write("frame")'], options());
    expect(out.toString()).toBe('frame');
  });

  it('rejects with the exit code and the end of stderr', async () => {
    const error = await runTool(
      node,
      ['-e', 'process.stderr.write("broken file"); process.exit(3)'],
      options(),
    ).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ToolError);
    expect(error).toMatchObject({ exitCode: 3, message: expect.stringContaining('broken file') });
  });

  it('drops the query string (a presigned signature) of URLs in the error', async () => {
    const error = await runTool(
      node,
      [
        '-e',
        'process.stderr.write("Error opening input file http://s3:3900/b/k?X-Amz-Signature=secret."); process.exit(1)',
      ],
      options(),
    ).catch((e: unknown) => e);

    expect((error as Error).message).toContain('http://s3:3900/b/k?…');
    expect((error as Error).message).not.toContain('secret');
  });

  it('leaves text without URLs alone', () => {
    expect(redactUrls('moov atom not found')).toBe('moov atom not found');
  });

  it('kills a process that writes more than maxStdout', async () => {
    const error = await runTool(
      node,
      ['-e', 'setInterval(() => process.stdout.write("x".repeat(4096)), 1)'],
      options(),
    ).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ToolError);
    expect((error as Error).message).toContain('more than 1024 bytes');
  });

  it('kills the process when the signal aborts', async () => {
    const controller = new AbortController();
    const run = runTool(node, ['-e', 'setInterval(() => {}, 1000)'], {
      signal: controller.signal,
      maxStdout: 1024,
    });
    setTimeout(() => controller.abort(), 50);

    await expect(run).rejects.toThrow('was aborted');
  });

  it('reports a missing tool clearly', async () => {
    await expect(runTool('no-such-tool-for-previews', [], options())).rejects.toThrow(
      'no-such-tool-for-previews is not installed',
    );
  });
});
