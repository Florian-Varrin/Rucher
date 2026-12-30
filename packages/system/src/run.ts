import { spawn, spawnSync, type StdioOptions } from 'node:child_process';
import { closeSync, openSync, readFileSync } from 'node:fs';
import { SystemError } from './system-error.ts';

export interface RunOptions {
  cwd?: string | undefined;
  env?: NodeJS.ProcessEnv | undefined;
  input?: string | undefined;
  stdio?: StdioOptions | undefined;
  shell?: boolean | undefined;
  timeout?: number | undefined;
  maxBuffer?: number | undefined;
}

export interface RunResult {
  // Null when the command could not start or was killed.
  status: number | null;
  stdout: string;
  stderr: string;
  error?: Error | undefined;
}

export function runCommand(
  command: string,
  args: readonly string[] = [],
  options: RunOptions = {},
): RunResult {
  const result = spawnSync(command, args, {
    cwd: options.cwd,
    env: options.env,
    input: options.input,
    stdio: options.stdio ?? 'pipe',
    shell: options.shell,
    timeout: options.timeout,
    ...(options.maxBuffer ? { maxBuffer: options.maxBuffer } : {}),
    encoding: 'utf8',
  });
  return {
    status: result.status,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
    error: result.error,
  };
}

export function git(cwd: string, args: readonly string[], timeout = 30_000): string {
  const result = runCommand('git', ['-C', cwd, ...args], { timeout });
  if (result.status !== 0) {
    const reason = result.stderr.trim() || result.error?.message || `exit ${result.status}`;
    throw new SystemError(`git ${args.join(' ')} failed in ${cwd}: ${reason}`, 'git');
  }
  return result.stdout;
}

export interface RunAsyncOptions {
  cwd?: string | undefined;
  env?: NodeJS.ProcessEnv | undefined;
  input?: Uint8Array | string | undefined;
  shell?: boolean | undefined;
  // Aborting kills the command with everything it started.
  signal?: AbortSignal | undefined;
  // Puts the command out of reach of what stops this process's group.
  detached?: boolean | undefined;
  started?: ((processId: number) => void) | undefined;
  // A file that takes both outputs, given back as `stdout`: with pipes, a command that outlives this
  // process is killed by its next print.
  output?: string | undefined;
  // Only the end of each output is kept past this many bytes.
  keep?: number | undefined;
}

export interface RunAsyncResult {
  status: number | null;
  stdout: Buffer;
  stderr: Buffer;
  error?: Error | undefined;
  aborted: boolean;
}

function collector(keep: number) {
  let chunks: Buffer[] = [];
  let size = 0;
  return {
    add(chunk: Buffer): void {
      chunks.push(chunk);
      size += chunk.length;
      if (size > keep * 2) {
        chunks = [Buffer.from(Buffer.concat(chunks).subarray(-keep))];
        size = keep;
      }
    },
    read(): Buffer {
      const all = Buffer.concat(chunks);
      return all.length > keep ? all.subarray(-keep) : all;
    },
  };
}

/** Like runCommand without blocking the process. Never rejects. */
export function runAsync(
  command: string,
  args: readonly string[] = [],
  options: RunAsyncOptions = {},
): Promise<RunAsyncResult> {
  const { signal } = options;
  const none = Buffer.alloc(0);
  if (signal?.aborted) {
    return Promise.resolve({ status: null, stdout: none, stderr: none, aborted: true });
  }
  return new Promise((resolve) => {
    const group = (signal !== undefined || options.detached) && process.platform !== 'win32';
    const out = collector(options.keep ?? Number.MAX_SAFE_INTEGER);
    const err = collector(options.keep ?? Number.MAX_SAFE_INTEGER);
    let aborted = false;
    let failure: Error | undefined;
    let drain: NodeJS.Timeout | undefined;
    const file = options.output === undefined ? undefined : openSync(options.output, 'a');
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: options.env,
      shell: options.shell,
      detached: group,
      stdio: ['pipe', file ?? 'pipe', file ?? 'pipe'],
    });
    if (file !== undefined) closeSync(file);
    if (child.pid) options.started?.(child.pid);
    const abort = () => {
      aborted = true;
      try {
        if (group && child.pid) process.kill(-child.pid, 'SIGKILL');
        else child.kill('SIGKILL');
      } catch {
        // Already gone.
      }
    };
    signal?.addEventListener('abort', abort, { once: true });
    child.stdout?.on('data', (chunk: Buffer) => out.add(chunk));
    child.stderr?.on('data', (chunk: Buffer) => err.add(chunk));
    child.on('error', (error) => (failure = error));
    // A command may end without reading its input.
    child.stdin!.on('error', () => undefined);
    child.stdin!.end(options.input);
    // A process it leaves behind may hold the pipes open for ever.
    child.on('exit', () => {
      drain = setTimeout(() => {
        child.stdout?.destroy();
        child.stderr?.destroy();
      }, 500);
    });
    child.on('close', (status) => {
      clearTimeout(drain);
      signal?.removeEventListener('abort', abort);
      if (options.output !== undefined) out.add(readFileSync(options.output));
      resolve({ status, stdout: out.read(), stderr: err.read(), error: failure, aborted });
    });
  });
}

export interface RunStreamingOptions {
  cwd?: string | undefined;
  env?: NodeJS.ProcessEnv | undefined;
  // The terminal's own input, for a command that asks something.
  input?: 'inherit' | 'ignore' | undefined;
  onStdout(line: string): void;
  onStderr(chunk: string): void;
}

/** Runs a command and hands its output over as it comes. Never rejects. */
export function runStreaming(
  command: string,
  args: readonly string[],
  options: RunStreamingOptions,
): Promise<{ status: number | null; error?: Error | undefined }> {
  return new Promise((resolve) => {
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: options.env,
      stdio: [options.input ?? 'ignore', 'pipe', 'pipe'],
    });
    let pending = '';
    let failure: Error | undefined;
    child.stdout!.setEncoding('utf8').on('data', (chunk: string) => {
      const lines = (pending + chunk).split('\n');
      pending = lines.pop()!;
      for (const line of lines) options.onStdout(line);
    });
    child.stderr!.setEncoding('utf8').on('data', (chunk: string) => options.onStderr(chunk));
    child.on('error', (error) => (failure = error));
    child.on('close', (status) => {
      if (pending) options.onStdout(pending);
      resolve({ status, error: failure });
    });
  });
}
