import { type ChildProcess, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, readdirSync, rmSync } from 'node:fs';
import { constants } from 'node:os';
import {
  channelFolders,
  COMMAND_BEAT_MS,
  COMMAND_CHANNEL,
  type CommandAnswer,
  commandFile,
  type CommandRequest,
  notedCommand,
  readAnswer,
  shellQuote,
} from '@rucher/core';
import { COMMAND_MARK, writeFileAtomic } from '@rucher/system';
import type { Io } from '../io.ts';

const POLL_MS = 100;
// How long a server is given to take a request: one that runs answers within a second.
const ANSWER_MS = 5000;
const SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const;

export const RUN_USAGE = 'usage: rucher run -- <command>';

export interface RunTimes {
  pollMs?: number;
  answerMs?: number;
  beatMs?: number;
}

export interface RunEnd {
  code: number;
  // The signal that ended the command, to end by in turn.
  signal?: NodeJS.Signals;
}

const quoted = (word: string) => (/^[\w@%+=:,./-]+$/.test(word) ? word : shellQuote(word));

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** The words of the real command, and the variables set before it. */
function realCommand(words: readonly string[]): { words: string[]; env: Record<string, string> } {
  const first = words.findIndex((word) => !/^[A-Za-z_]\w*=/.test(word));
  const assigned = first === -1 ? words : words.slice(0, first);
  const env = Object.fromEntries(
    assigned.map((word) => {
      const at = word.indexOf('=');
      return [word.slice(0, at), word.slice(at + 1)];
    }),
  );
  return { words: words.slice(assigned.length), env };
}

// This command's side of the channel.
class Request {
  readonly id = randomUUID();
  private readonly folders: ReturnType<typeof channelFolders>;
  private request: CommandRequest;
  private timer: NodeJS.Timeout | undefined;

  constructor(
    directory: string,
    asked: Pick<CommandRequest, 'command' | 'folder' | 'note'>,
    beatMs: number,
  ) {
    this.folders = channelFolders(directory);
    this.request = { state: 'asking', beat: 0, ...asked };
    this.write();
    this.timer = setInterval(() => this.write(), beatMs);
    this.timer.unref();
  }

  private write(): boolean {
    this.request.beat += 1;
    // Never made again here: its conversation is over once it is gone.
    if (!existsSync(this.folders.requests)) return false;
    try {
      writeFileAtomic(commandFile(this.folders.requests, this.id), JSON.stringify(this.request));
      return true;
    } catch {
      return false;
    }
  }

  answer(): CommandAnswer | undefined {
    return readAnswer(commandFile(this.folders.answers, this.id));
  }

  get open(): boolean {
    return existsSync(this.folders.requests);
  }

  running(pid: number | undefined): void {
    this.request = { ...this.request, state: 'running', ...(pid ? { pid } : {}) };
    this.write();
  }

  ended(exitCode: number | null): void {
    clearInterval(this.timer);
    this.request = { ...this.request, state: 'ended', exitCode };
    this.write();
  }

  withdraw(): void {
    clearInterval(this.timer);
    rmSync(commandFile(this.folders.requests, this.id), { force: true });
  }
}

type Admission = 'granted' | 'alone' | 'dropped' | 'stopped';

async function admitted(
  request: Request,
  say: (line: string) => void,
  stopped: () => boolean,
  { pollMs, answerMs, beatMs }: Required<RunTimes>,
): Promise<Admission> {
  let heard = false;
  let said: string | undefined;
  for (let silent = 0; ; silent += pollMs) {
    if (stopped()) return 'stopped';
    const answer = request.answer();
    if (answer?.state === 'dropped' || (heard && !request.open)) return 'dropped';
    if (answer) heard = true;
    if (answer?.state === 'granted') {
      if (said !== undefined) say('starting now');
      return 'granted';
    }
    if (answer?.state === 'waiting' && answer.reason !== said) {
      said = answer.reason;
      const sentence = answer.text ?? `Waiting for room: ${said}.`;
      say(sentence.charAt(0).toLowerCase() + sentence.slice(1));
    }
    // Counted in polls: the clock also runs while the machine sleeps.
    if (!heard && silent >= Math.max(answerMs, beatMs)) return 'alone';
    await wait(pollMs);
  }
}

function started(
  words: readonly string[],
  env: NodeJS.ProcessEnv,
  io: Io,
): { child: ChildProcess; end: Promise<RunEnd> } {
  const [program = '', ...args] = words;
  const child = spawn(program, args, { cwd: io.cwd, env, stdio: 'inherit' });
  const end = new Promise<RunEnd>((resolve) => {
    child.once('error', (error: NodeJS.ErrnoException) => {
      if (child.pid !== undefined) return;
      const missing = error.code === 'ENOENT';
      io.stderr(`rucher run: ${program}: ${missing ? 'command not found' : error.message}\n`);
      resolve({ code: missing ? 127 : 126 });
    });
    child.once('exit', (code, signal) =>
      resolve(signal ? { code: 128 + constants.signals[signal], signal } : { code: code ?? 1 }),
    );
  });
  return { child, end };
}

/**
 * Runs a command once the server has given it its room, as if it had been run alone: same folder,
 * same input and outputs, same return code. What it says itself goes to the error output.
 */
export async function run(args: readonly string[], io: Io, times: RunTimes = {}): Promise<RunEnd> {
  const { pollMs = POLL_MS, answerMs = ANSWER_MS, beatMs = COMMAND_BEAT_MS } = times;
  // Put by an adapter around what it runs: only a command it noted reserves.
  const noted = args[0] === '--noted';
  const rest = noted ? args.slice(1) : args;
  const { words, env: assigned } = realCommand(rest.slice(1));
  if (rest[0] !== '--' || words.length === 0) {
    io.stderr(`${RUN_USAGE}\n`);
    return { code: 2 };
  }
  const say = (line: string) => io.stderr(`rucher run: ${line}\n`);
  const env = { ...io.env, ...assigned };
  let request: Request | undefined;
  let child: ChildProcess | undefined;
  let stopped: NodeJS.Signals | undefined;
  const passOn = (signal: NodeJS.Signals) => {
    stopped = signal;
    // Ctrl+C reaches the command by itself.
    if (signal !== 'SIGINT' || !process.stdin.isTTY) child?.kill(signal);
  };
  for (const signal of SIGNALS) process.on(signal, passOn);
  try {
    const directory = io.env[COMMAND_CHANNEL];
    // Inside another one, whose room it would wait for.
    const nested = Boolean(io.env[COMMAND_MARK]);
    const open = directory && existsSync(channelFolders(directory).requests);
    const found =
      noted && open && !nested
        ? notedCommand(words, readdirSync(channelFolders(directory).notes))
        : undefined;
    if (!nested && (noted ? found : true)) {
      if (open) {
        const command = found?.command ?? rest.slice(1).map(quoted).join(' ');
        const asked = { command, folder: io.cwd, ...(found ? { note: found.note } : {}) };
        request = new Request(directory, asked, beatMs);
        const admission = await admitted(request, say, () => stopped !== undefined, {
          pollMs,
          answerMs,
          beatMs,
        });
        if (admission === 'dropped') {
          request.withdraw();
          say('what ran this was stopped, so the command does not start');
          return { code: 1 };
        }
        if (admission !== 'granted') {
          request.withdraw();
          request = undefined;
        }
        if (admission === 'alone') say('no server answers, so the command starts without waiting');
      } else say('no server to ask here, so the command starts without waiting');
      if (stopped) return { code: 128 + constants.signals[stopped], signal: stopped };
      env[COMMAND_MARK] = request?.id ?? randomUUID();
    }
    const command = started(words, env, io);
    child = command.child;
    request?.running(child.pid);
    const end = await command.end;
    request?.ended(end.signal ? null : end.code);
    return end;
  } finally {
    for (const signal of SIGNALS) process.off(signal, passOn);
  }
}

/** Ends this process the way the command ended. */
export function endAs({ code, signal }: RunEnd): never {
  if (signal && process.platform !== 'win32') process.kill(process.pid, signal);
  // A signal this process cannot end by, such as one its parent ignores.
  process.exit(code);
}
