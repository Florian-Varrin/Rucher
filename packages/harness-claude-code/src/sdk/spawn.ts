import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import type { SpawnOptions } from '@anthropic-ai/claude-agent-sdk';

const TAIL = 4000;
// What the process leaves running may hold its stderr open for ever.
const DRAIN_MS = 1000;

/**
 * The SDK's own local spawn, plus the process number. The SDK says less about a process spawned
 * for it, so what the death of one needs is kept here.
 */
export function spawnReporting(started: (pid: number) => void) {
  let tail = '';
  let folderGone: string | undefined;
  let ended: Promise<void> | undefined;
  let exited = Promise.resolve();
  return {
    spawn: ({ command, args, cwd, env, signal }: SpawnOptions) => {
      const child = spawn(command, args, {
        cwd,
        env,
        signal,
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      });
      let over = false;
      exited = new Promise((resolve) => {
        child.once('exit', () => resolve());
        // Without a pid it never started; a kill that fails leaves it running.
        child.on('error', () => {
          if (child.pid === undefined) resolve();
        });
      });
      ended = new Promise((resolve) => {
        const end = () => {
          over = true;
          resolve();
        };
        child.stderr.once('close', end);
        child.once('exit', () => {
          // Read on, not destroyed: a program left running dies writing to a closed pipe.
          setTimeout(() => {
            (child.stderr as { unref?: () => void }).unref?.();
            end();
          }, DRAIN_MS);
        });
        child.once('error', (error: NodeJS.ErrnoException) => {
          if (error.code !== 'ENOENT' || !cwd || existsSync(cwd)) return;
          folderGone = cwd;
          end();
        });
      });
      child.stderr.setEncoding('utf8');
      // Unread, a full pipe would block the process.
      child.stderr.on('data', (chunk: string) => {
        if (!over) tail = (tail + chunk).slice(-TAIL);
      });
      child.stderr.on('error', () => undefined);
      if (child.pid !== undefined) started(child.pid);
      return child;
    },
    /** Once the process it spawned is gone; at once when it spawned none. */
    exited: () => exited,
    /** The SDK's error message, with what it could not know. */
    explain: async (message: string): Promise<string> => {
      if (folderGone) {
        return `Claude Code did not start: its working directory does not exist: ${folderGone}`;
      }
      if (!/process (exited|terminated)/.test(message)) return message;
      await ended;
      const said = tail.trim();
      return said ? `${message}. stderr: ${said}` : message;
    },
  };
}
