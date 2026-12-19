import { spawn } from 'node:child_process';

/** The last bytes of stderr kept for the error message. */
const STDERR_TAIL = 4 * 1024;

export interface RunToolOptions {
  /** Kills the process (SIGKILL) when aborted. */
  signal: AbortSignal;
  /** More stdout than this kills the process: a preview never needs that much. */
  maxStdout: number;
}

/** A native tool exited with an error, was killed, or produced too much output. */
export class ToolError extends Error {
  constructor(
    message: string,
    /** The exit code, or null when the process was killed or could not start. */
    readonly exitCode: number | null,
  ) {
    super(message);
    this.name = 'ToolError';
  }
}

/**
 * Runs a native tool (ffmpeg, pdftoppm) and returns its stdout. A separate process keeps the api
 * safe from a crash or hang on a malicious or corrupted file, and the event loop free.
 */
export function runTool(command: string, args: string[], options: RunToolOptions): Promise<Buffer> {
  const { signal, maxStdout } = options;
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new ToolError(`${command} was aborted before it started`, null));
      return;
    }
    const child = spawn(command, args, {
      stdio: ['ignore', 'pipe', 'pipe'],
      signal,
      killSignal: 'SIGKILL',
    });

    const stdout: Buffer[] = [];
    let stdoutBytes = 0;
    let stderr = '';
    let failure: ToolError | null = null;

    child.stdout.on('data', (chunk: Buffer) => {
      stdoutBytes += chunk.length;
      if (stdoutBytes > maxStdout) {
        failure ??= new ToolError(`${command} produced more than ${maxStdout} bytes`, null);
        child.kill('SIGKILL');
        return;
      }
      stdout.push(chunk);
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderr = (stderr + chunk.toString('utf8')).slice(-STDERR_TAIL);
    });

    // A process that cannot start (or is aborted) may never emit 'close': settle here too.
    // The promise settles once, so a later 'close' changes nothing.
    child.once('error', (error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') failure ??= new ToolError(`${command} is not installed`, null);
      else if (signal.aborted) failure ??= new ToolError(`${command} was aborted`, null);
      else failure ??= new ToolError(`${command} failed: ${error.message}`, null);
      reject(failure);
    });

    child.once('close', (code) => {
      if (signal.aborted) failure ??= new ToolError(`${command} was aborted`, null);
      if (failure) reject(failure);
      else if (code !== 0) {
        reject(new ToolError(`${command} exited with ${code}: ${redactUrls(stderr.trim())}`, code));
      } else resolve(Buffer.concat(stdout));
    });
  });
}

/**
 * Tools echo their input URL in errors, and a presigned URL carries its signature in the query
 * string: drop the query before the message reaches a log.
 */
export function redactUrls(text: string): string {
  return text.replace(/(https?:\/\/[^\s?]+)\?[^\s]*/g, '$1?…');
}
