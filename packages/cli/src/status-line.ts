import { type Carnet, statusLinePath, writeStatusLine } from '@rucher/core';
import { readFileSync } from 'node:fs';

// The status line must never break a hook or a tool call: a failed write only leaves the old line.
export function refreshStatusLine(carnet: Carnet, sessionId: string, env: NodeJS.ProcessEnv): void {
  try {
    writeStatusLine(carnet, sessionId, { env });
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
