import { spawnSync, type StdioOptions } from 'node:child_process';
import { SystemError } from './system-error.ts';

export interface RunOptions {
  cwd?: string | undefined;
  env?: NodeJS.ProcessEnv | undefined;
  input?: string | undefined;
  stdio?: StdioOptions | undefined;
  shell?: boolean | undefined;
  timeout?: number | undefined;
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
