import { join } from 'node:path';
import type { Carnet } from '../carnet.ts';
import { removeFile, rucherPaths, writeFileAtomic } from '@rucher/system';
import { renderStatusLine } from '@rucher/render';

export function statusLinePath(sessionId: string, env?: NodeJS.ProcessEnv): string {
  return join(rucherPaths(env).state, 'status', `${sessionId}.txt`);
}

export interface StatusLineOptions {
  env?: NodeJS.ProcessEnv | undefined;
}

// Claude Code reads this file on every refresh, so it is written once per change instead of
// computed by a process per refresh.
export function writeStatusLine(
  carnet: Carnet,
  sessionId: string,
  options: StatusLineOptions = {},
): void {
  const path = statusLinePath(sessionId, options.env);
  const session = carnet.sessions.get(sessionId);
  if (!session || session.archivedAt !== null) {
    removeFile(path);
    return;
  }
  const line = renderStatusLine(carnet.status.session(session));
  writeFileAtomic(path, line ? `${line}\n` : '');
}
