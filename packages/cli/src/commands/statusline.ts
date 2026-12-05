import { labelStatusLine, statusLinePath } from '@rucher/carnet';
import { dirname } from 'node:path';
import type { Io } from '../io.ts';
import { readStatusLine } from '../status-line.ts';

export function statusLineDirectory(io: Io): number {
  io.stdout(`${dirname(statusLinePath('session', io.env))}\n`);
  return 0;
}

// Runs on every Claude Code refresh: it reads the precomputed line and never opens the database.
export function statusLine(stdinText: string, io: Io): number {
  let sessionId: unknown;
  try {
    sessionId = (JSON.parse(stdinText) as { session_id?: unknown }).session_id;
  } catch {
    return 0;
  }
  if (typeof sessionId !== 'string' || !/^[\w-]+$/.test(sessionId)) return 0;
  const line = labelStatusLine(readStatusLine(sessionId, io.env));
  if (line) io.stdout(`${line}\n`);
  return 0;
}
