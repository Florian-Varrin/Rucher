import { createHash } from 'node:crypto';
import { isAbsolute, join } from 'node:path';
import type { CommandChannel } from '@rucher/protocol';
import { readUntrusted } from '@rucher/system';
import { quotedTexts } from './shell.ts';

// `rucher run` and the server talk through files, not through the server's socket: that socket
// gives full control of Rucher, and a sandboxed command cannot reach it. A command writes one file,
// in the only folder it may write, and the server answers in one it may only read. All it can ask
// for is points, for the conversation its folder belongs to.

// Set for what a conversation runs: its folder.
export const COMMAND_CHANNEL = 'RUCHER_COMMAND_CHANNEL';
// How often a command writes its file again, which shows it is still there.
export const COMMAND_BEAT_MS = 2000;

const FILE_BYTES = 256 * 1024;
const PATH_CHARACTERS = 4096;
const ID = /^[0-9a-f-]{36}$/;

/** What a command says of itself. */
export interface CommandRequest {
  state: 'asking' | 'running' | 'ended';
  command: string;
  // Where it runs.
  folder?: string;
  // The note it answers, when an adapter left one.
  note?: string;
  beat: number;
  // Once running, as it sees itself: a sandbox numbers processes its own way.
  pid?: number;
  // Null when a signal ended it.
  exitCode?: number | null;
}

/** What the server answers. */
export type CommandAnswer =
  // `text` says why in a sentence; `reason` only changes when the cause does.
  | { state: 'waiting'; points: number; reason: string; text?: string }
  | { state: 'granted'; points: number }
  // Whoever ran it was stopped.
  | { state: 'dropped' };

export const channelFolders = (directory: string) => ({
  requests: join(directory, 'in'),
  answers: join(directory, 'out'),
  notes: join(directory, 'notes'),
  programs: join(directory, 'bin'),
  owner: join(directory, 'owner.json'),
});

export function commandChannel(directory: string, rucher: readonly string[]): CommandChannel {
  const { requests, notes } = channelFolders(directory);
  return { directory, writable: requests, notes, rucher };
}

export const commandFile = (folder: string, id: string) => join(folder, `${id}.json`);

/** The command a file of the channel is for. */
export function commandIdOf(file: string): string | undefined {
  const id = file.endsWith('.json') ? file.slice(0, -'.json'.length) : '';
  return ID.test(id) ? id : undefined;
}

function parsed(path: string): Record<string, unknown> | undefined {
  const text = readUntrusted(path, FILE_BYTES);
  if (text === undefined) return undefined;
  try {
    const value = JSON.parse(text) as unknown;
    return typeof value === 'object' && value !== null
      ? (value as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

const whole = (value: unknown): value is number => Number.isSafeInteger(value);

const isFolder = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length <= PATH_CHARACTERS &&
  isAbsolute(value) &&
  !value.includes('\0');

export function readRequest(path: string): CommandRequest | undefined {
  const { state, command, folder, note, beat, pid, exitCode } = parsed(path) ?? {};
  if (state !== 'asking' && state !== 'running' && state !== 'ended') return undefined;
  if (typeof command !== 'string' || !whole(beat)) return undefined;
  return {
    state,
    command,
    beat,
    ...(isFolder(folder) ? { folder } : {}),
    ...(typeof note === 'string' ? { note } : {}),
    ...(whole(pid) && pid > 0 ? { pid } : {}),
    exitCode: whole(exitCode) ? exitCode : null,
  };
}

export const readAnswer = (path: string) => parsed(path) as CommandAnswer | undefined;

/** The name a command is noted by. */
export function noteName(command: string): string {
  return createHash('sha256').update(command).digest('hex');
}

/** The noted command that one of these arguments runs, however deep it is quoted. */
export function notedCommand(
  args: readonly string[],
  notes: readonly string[],
): { note: string; command: string } | undefined {
  const known = new Set(notes);
  for (const text of args.flatMap((arg) => [arg, ...quotedTexts(arg)])) {
    const note = noteName(text);
    if (known.has(note)) return { note, command: text };
  }
  return undefined;
}
