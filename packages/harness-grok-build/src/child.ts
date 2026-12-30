import { spawn } from 'node:child_process';
import { extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { endMarked, PROCESS_MARK } from '@rucher/system';
import type { FromWorker, ToWorker } from './ipc.ts';

// How long a worker is given to close its agent before it is killed.
const CLOSE_MS = 5000;

export interface WorkerHost {
  // The worker's script, when this package is bundled away from it.
  worker?: string;
  // What the worker imports as the SDK.
  sdk?: string;
}

export interface Worker {
  pid: number | undefined;
  send(message: ToWorker): void;
  close(): Promise<void>;
}

export function startWorker(
  host: WorkerHost,
  env: NodeJS.ProcessEnv,
  on: {
    message(message: FromWorker): void;
    // Once, with why it is gone.
    exit(reason: string): void;
  },
): Worker {
  const script =
    host.worker ?? fileURLToPath(new URL(`./worker${extname(import.meta.url)}`, import.meta.url));
  // Its output is the SDK's own logs, which may name the account: it is read by no one.
  const child = spawn(process.execPath, [script, host.sdk ?? '@cursor/sdk'], {
    env,
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    windowsHide: true,
  });
  let over = false;
  let ended!: () => void;
  const exited = new Promise<void>((resolve) => (ended = resolve));
  const end = (reason: string) => {
    if (over) return;
    over = true;
    ended();
    on.exit(reason);
  };
  child.on('message', (message) => on.message(message as FromWorker));
  // Not 'exit': what it sent last may still be on its way.
  child.on('close', (code, signal) => {
    const reason = signal ? `signal ${signal}` : `exit code ${code}`;
    const mark = env[PROCESS_MARK];
    // It did not close its agent: what that agent started may still run.
    if (code === 0 || mark === undefined) return end(reason);
    void endMarked(mark).finally(() => end(reason));
  });
  child.on('error', (error) => {
    if (child.pid === undefined) end(error.message);
  });
  const send = (message: ToWorker) => {
    if (child.connected) child.send(message, () => undefined);
  };
  return {
    pid: child.pid,
    send,
    close: async () => {
      send({ type: 'close' });
      const timer = setTimeout(() => child.kill('SIGKILL'), CLOSE_MS);
      await exited;
      clearTimeout(timer);
    },
  };
}
