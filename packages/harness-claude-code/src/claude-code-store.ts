import { closeSync, fstatSync, openSync, readSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const TRANSCRIPT_TAIL_BYTES = 256 * 1024;
const TRANSCRIPT_HEAD_BYTES = 64 * 1024;
const TITLE_PATTERN = /"type":"custom-title","customTitle":("(?:[^"\\]|\\.)*")/g;

// A slice of the file, so a long transcript is never read whole.
function readSlice(path: string, from: 'start' | 'end', bytes: number): string | undefined {
  let descriptor: number | undefined;
  try {
    descriptor = openSync(path, 'r');
    const size = fstatSync(descriptor).size;
    const length = Math.min(size, bytes);
    const buffer = Buffer.alloc(length);
    readSync(descriptor, buffer, 0, length, from === 'end' ? size - length : 0);
    return buffer.toString('utf8');
  } catch {
    return undefined;
  } finally {
    if (descriptor !== undefined) closeSync(descriptor);
  }
}

export function transcriptTitle(path: string): string | undefined {
  const tail = readSlice(path, 'end', TRANSCRIPT_TAIL_BYTES);
  if (tail === undefined) return undefined;
  const last = [...tail.matchAll(TITLE_PATTERN)].at(-1)?.[1];
  return last === undefined ? undefined : (JSON.parse(last) as string);
}

function records(text: string | undefined): Record<string, unknown>[] {
  return (text ?? '').split('\n').flatMap((line) => {
    try {
      const value = JSON.parse(line) as unknown;
      return value && typeof value === 'object' ? [value as Record<string, unknown>] : [];
    } catch {
      return [];
    }
  });
}

// Claude Code hands a conversation over to a new id (Remote Control, its daemon) by forking it:
// the old transcript ends with continued-in, the new one opens with derived-from.
export function continuesConversation(
  parentFile: string,
  childFile: string,
  parentId: string,
  childId: string,
): boolean {
  const handedOver = records(readSlice(parentFile, 'end', TRANSCRIPT_TAIL_BYTES)).some(
    (record) => record.type === 'continued-in' && record.continuedInSessionId === childId,
  );
  if (handedOver) return true;
  return records(readSlice(childFile, 'start', TRANSCRIPT_HEAD_BYTES)).some(
    (record) =>
      record.type === 'derived-from' &&
      Array.isArray(record.sessions) &&
      record.sessions.some(
        (source: unknown) =>
          !!source &&
          typeof source === 'object' &&
          (source as Record<string, unknown>).id === parentId &&
          (source as Record<string, unknown>).via === 'resume',
      ),
  );
}

export function projectsDirectory(env: NodeJS.ProcessEnv): string {
  return join(env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'projects');
}

// Folder names are prefixes of each other (shop, shop-web): always compute the exact one.
export function claudeProjectFolder(cwd: string, env: NodeJS.ProcessEnv = process.env): string {
  return join(projectsDirectory(env), cwd.replace(/[^a-zA-Z0-9]/g, '-'));
}

export function claudeConfigFile(env: NodeJS.ProcessEnv = process.env): string {
  return env.CLAUDE_CONFIG_DIR
    ? join(env.CLAUDE_CONFIG_DIR, '.claude.json')
    : join(env.HOME || homedir(), '.claude.json');
}
