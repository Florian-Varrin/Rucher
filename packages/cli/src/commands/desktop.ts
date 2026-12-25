import { spawn } from 'node:child_process';
import { accessSync, constants } from 'node:fs';
import { delimiter, isAbsolute, join } from 'node:path';
import type { Io } from '../io.ts';
import { type ChatTarget, connectServer, serverChat } from './server.ts';

const DESKTOP_BINARY = 'rucher-desktop';

export function findOnPath(env: NodeJS.ProcessEnv, name: string): string | null {
  for (const directory of (env.PATH ?? '').split(delimiter)) {
    if (!isAbsolute(directory)) continue;
    const candidate = join(directory, name);
    try {
      accessSync(candidate, constants.X_OK);
      return candidate;
    } catch {
      continue;
    }
  }
  return null;
}

export function findDesktop(env: NodeJS.ProcessEnv): string | null {
  return findOnPath(env, DESKTOP_BINARY);
}

export interface DesktopDeps {
  find(env: NodeJS.ProcessEnv): string | null;
  launch(
    binary: string,
    args: string[],
    env: NodeJS.ProcessEnv,
    onError: (message: string) => void,
  ): void;
  chat(io: Io, target: ChatTarget): Promise<number>;
}

export const desktopDeps: DesktopDeps = {
  find: findDesktop,
  launch(binary, args, env, onError) {
    const child = spawn(binary, args, { detached: true, stdio: 'ignore', env });
    child.once('error', (error) => onError(error.message));
    child.unref();
  },
  chat: (io, target) => serverChat(io, target),
};

// The app when it is installed (an open one takes the session through its single instance), else
// the terminal chat.
export async function openInterface(
  io: Io,
  target: ChatTarget,
  deps: DesktopDeps = desktopDeps,
): Promise<number> {
  const binary = deps.find(io.env);
  if (!binary) {
    io.stderr(`${DESKTOP_BINARY} is not on the PATH: opening the terminal chat instead\n`);
    return deps.chat(io, target);
  }
  const client = await connectServer(io, true);
  let session: string;
  try {
    session = target.create
      ? (
          await client.request('session.create', {
            workspace: target.create.workspace,
            ...(target.create.name ? { name: target.create.name } : {}),
            kind: target.create.temp ? 'temp' : 'active',
          })
        ).session.id
      : (await client.request('session.resume', { session: target.session! })).session.id;
  } finally {
    client.close();
  }
  deps.launch(binary, ['--session', session], io.env, (message) =>
    io.stderr(`${DESKTOP_BINARY} did not start: ${message}\n`),
  );
  io.stdout(`session ${session.slice(0, 8)} opened in ${DESKTOP_BINARY}\n`);
  return 0;
}
