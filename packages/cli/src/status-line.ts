import { type Carnet, statusLinePath, writeStatusLine } from '@rucher/carnet';
import { readFileSync } from 'node:fs';
import { CLI_VERSION, isOlderVersion } from './plugin.ts';

const LAG_LINE = 'plugin behind the CLI: update it';

// The status line must never break a hook or a tool call: a failed write only leaves the old line.
export function refreshStatusLine(carnet: Carnet, sessionId: string, env: NodeJS.ProcessEnv): void {
  try {
    const version = carnet.sessions.get(sessionId)?.pluginVersion ?? null;
    const lag = version && isOlderVersion(version, CLI_VERSION) ? LAG_LINE : null;
    writeStatusLine(carnet, sessionId, { env, lag });
  } catch {
    return;
  }
}

export function readStatusLine(sessionId: string, env: NodeJS.ProcessEnv): string {
  try {
    return readFileSync(statusLinePath(sessionId, env), 'utf8').trimEnd();
  } catch {
    return '';
  }
}
