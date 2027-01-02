import { chmodSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import {
  channelFolders,
  COMMAND_BEAT_MS,
  COMMAND_CHANNEL,
  type CommandAnswer,
  commandChannel,
  commandFile,
  commandIdOf,
  commandPoints,
  type CommandRequest,
  type HeavyCommandUsage,
  type HeavyEntry,
  noteName,
  readAnswer,
  readRequest,
  roomSettings,
  SENSOR_LIMITS,
  sensorLimits,
  shellQuote,
} from '@rucher/core';
import type { CommandChannel } from '@rucher/protocol';
import {
  commandsDirectory,
  type MachineMonitor,
  processParent,
  type ProcessOwner,
  readUntrusted,
  writeFileAtomic,
} from '@rucher/system';

const POLL_MS = 250;
// A command that has not written its file for this long is gone, unless its processes run.
const SILENT_MS = COMMAND_BEAT_MS * 10;
// What one conversation may have waiting and running at once.
const MOST_REQUESTS = 32;
// A noted command whose call was refused never starts.
const NOTE_KEEP_MS = 10 * 60_000;
// Well under what a command waits for an answer before it starts on its own.
const START_CODE_MS = 2000;

/** A heavy command, for whoever shares out the points. */
export interface HeavyTicket {
  key: string;
  owner: ProcessOwner;
  command: string;
  points: number;
  // Milliseconds since the epoch.
  since: number;
  // Absent while it waits.
  startedAt?: number | undefined;
  // In the journal.
  row: number;
}

/** Whoever shares out the points between the agents and the heavy commands. */
export interface CommandRoom {
  // `start` is called once, when the points are held; `held` each time why it waits changes.
  ask(
    ticket: HeavyTicket,
    on: { start(): void; held(reason: string, sentence?: string): void },
  ): void;
  // Points an earlier server gave to a command that still runs.
  keep(ticket: HeavyTicket): void;
  // It waits no more, or gives its points back.
  leave(key: string): void;
}

/** Where the heavy commands are kept for later. */
export interface CommandJournal {
  ask(owner: ProcessOwner, command: string, points: number, folder: string | undefined): number;
  start(id: number): void;
  end(id: number, end: { exitCode: number | null; usage: HeavyCommandUsage | null }): void;
  open(): number[];
  // Said after its end.
  code(id: number, code: string): void;
}

export interface EndedCommand {
  owner: ProcessOwner;
  command: string;
  // Null when a signal ended it, or its end was not seen.
  exitCode: number | null;
  // It started under an earlier server: the harness of its conversation no longer follows it.
  recovered: boolean;
}

export interface HeavyCommandsOptions {
  env: NodeJS.ProcessEnv;
  room: CommandRoom;
  machine: MachineMonitor;
  journal: CommandJournal;
  heavy: (session: string) => readonly HeavyEntry[];
  // The code a command run from this folder would test; undefined when that is not certain.
  code: (
    owner: ProcessOwner,
    command: string,
    folder: string,
    signal?: AbortSignal,
  ) => Promise<string | undefined>;
  // How this machine runs `rucher`.
  rucher: readonly string[];
  ended: (command: EndedCommand) => void;
  // Its processes are held where they are: they write nothing.
  frozen: (owner: ProcessOwner) => boolean;
  log: (line: string) => void;
  pollMs?: number | undefined;
  silentMs?: number | undefined;
}

// What the server wrote for a command, which it finds again after a restart.
type Kept = Exclude<CommandAnswer, { state: 'dropped' }> & {
  since: number;
  row: number;
  startedAt?: number;
};

interface Running {
  ticket: HeavyTicket;
  granted: boolean;
  recovered: boolean;
  tracked: boolean;
  // Its conversation was told that handing in ends it.
  warned: boolean;
  // What its file last said, and for how many polls it has said nothing new.
  beat: number;
  silent: number;
  use: { samples: number; cpu: number; peakCpu: number; peakMemory: number };
  folder?: string | undefined;
  startCode?: string | undefined;
  // Granted, but not told yet: it has not started.
  reading?: boolean;
}

interface Channel {
  owner: ProcessOwner;
  directory: string;
  commands: Map<string, Running>;
  // Refused for good, until its file is gone.
  dropped: Set<string>;
  // When each command was noted.
  notes: Map<string, number>;
}

/** What a conversation starts with, its command channel included. */
export function commandStart(
  commands: HeavyCommands,
  owner: ProcessOwner,
  env: Record<string, string>,
): { env: Record<string, string>; commands: CommandChannel } {
  const opened = commands.open(owner);
  return { env: { ...env, ...opened.env }, commands: opened.commands };
}

const ownerName = ({ session, agent }: ProcessOwner) => `${session}-${agent ?? 'main'}`;

// An id is chosen by its client, who may have read another's.
const ticketKey = (owner: ProcessOwner, id: string) => `${ownerName(owner)}/${id}`;

function entries(folder: string): string[] {
  try {
    return readdirSync(folder);
  } catch {
    return [];
  }
}

/**
 * Hears what the conversations' `rucher run` ask for, each through a folder of its own, and tells
 * them when to start. It runs nothing itself.
 */
export class HeavyCommands {
  private readonly channels = new Map<string, Channel>();
  private readonly timer: NodeJS.Timeout;
  private readonly unread: () => void;
  private stopped = false;

  constructor(private readonly options: HeavyCommandsOptions) {
    this.recover();
    this.timer = setInterval(() => this.poll(), options.pollMs ?? POLL_MS);
    this.timer.unref();
    this.unread = options.machine.onReading(() => this.measure());
  }

  /** Opens the channel of a conversation about to start. */
  open(owner: ProcessOwner): { commands: CommandChannel; env: Record<string, string> } {
    const { directory } = this.channel(owner);
    const { programs } = channelFolders(directory);
    const { env, rucher, machine } = this.options;
    if (process.platform !== 'win32') {
      const program = join(programs, 'rucher');
      writeFileAtomic(program, `#!/bin/sh\nexec ${rucher.map(shellQuote).join(' ')} "$@"\n`);
      chmodSync(program, 0o700);
    }
    return {
      commands: commandChannel(directory, rucher),
      env: {
        [COMMAND_CHANNEL]: directory,
        [SENSOR_LIMITS]: sensorLimits(roomSettings(env, machine)),
        PATH: [programs, env.PATH].filter(Boolean).join(delimiter),
      },
    };
  }

  /** An adapter took `rucher run` out of a call: its command reserves once it starts. */
  note(owner: ProcessOwner, command: string): void {
    const channel = this.channel(owner);
    const name = noteName(command);
    channel.notes.set(name, Date.now());
    writeFileAtomic(join(channelFolders(channel.directory).notes, name), '');
  }

  /** Whether one of its commands waits or runs: it is then not idle. */
  busy(owner: ProcessOwner): boolean {
    return (this.channels.get(ownerName(owner))?.commands.size ?? 0) > 0;
  }

  /** The commands that still run and that a hand-in would end; each is named once. */
  warnOfEnd(owner: ProcessOwner): string[] {
    const channel = this.channels.get(ownerName(owner));
    if (!channel) return [];
    // One that just ended is no longer in the way.
    this.read(channel);
    const running = [...channel.commands.values()].filter((one) => one.granted && !one.warned);
    for (const one of running) one.warned = true;
    return running.map(({ ticket }) => ticket.command);
  }

  /** The conversation was interrupted: what waits never starts, what runs keeps its points. */
  dropWaiting(owner: ProcessOwner): void {
    const channel = this.channels.get(ownerName(owner));
    for (const [id, one] of channel?.commands ?? []) {
      if (one.granted && !one.reading) continue;
      channel!.commands.delete(id);
      this.leave(one, null);
      this.drop(channel!, id);
    }
  }

  /** The conversation is over: what it asked for goes with it. */
  close(owner: ProcessOwner): void {
    const channel = this.channels.get(ownerName(owner));
    if (!channel) return;
    this.channels.delete(ownerName(owner));
    for (const [id, one] of channel.commands) {
      // The next server tells its end.
      if (this.stopped && one.granted) continue;
      this.leave(one, null);
      // One that outlives its conversation must not start, nor be found again.
      this.drop(channel, id);
    }
    // Kept only for those still to read it: the next start clears it.
    if (channel.commands.size === 0) rmSync(channel.directory, { recursive: true, force: true });
  }

  /** Leaves what runs to the next server. */
  stop(): void {
    this.stopped = true;
    clearInterval(this.timer);
    this.unread();
  }

  private channel(owner: ProcessOwner): Channel {
    const name = ownerName(owner);
    const known = this.channels.get(name);
    if (known) return known;
    const directory = join(commandsDirectory(this.options.env), name);
    rmSync(directory, { recursive: true, force: true });
    const channel: Channel = {
      owner,
      directory,
      commands: new Map(),
      dropped: new Set(),
      notes: new Map(),
    };
    const folders = channelFolders(directory);
    for (const folder of [folders.requests, folders.answers, folders.notes, folders.programs]) {
      mkdirSync(folder, { recursive: true, mode: 0o700 });
    }
    writeFileAtomic(folders.owner, JSON.stringify(owner));
    this.channels.set(name, channel);
    return channel;
  }

  private answer(channel: Channel, id: string, answer: CommandAnswer | Kept): void {
    try {
      const { answers } = channelFolders(channel.directory);
      writeFileAtomic(commandFile(answers, id), JSON.stringify(answer));
    } catch (error) {
      this.options.log(`command ${id} not answered: ${(error as Error).message}`);
    }
  }

  private drop(channel: Channel, id: string): void {
    channel.dropped.add(id);
    this.answer(channel, id, { state: 'dropped' });
  }

  private poll(): void {
    for (const channel of this.channels.values()) {
      try {
        this.read(channel);
      } catch (error) {
        this.options.log(
          `commands of ${ownerName(channel.owner)} not read: ${(error as Error).message}`,
        );
      }
    }
  }

  private read(channel: Channel): void {
    const { requests } = channelFolders(channel.directory);
    const ids = entries(requests).flatMap((file) => commandIdOf(file) ?? []);
    for (const id of channel.dropped) {
      if (ids.includes(id)) continue;
      channel.dropped.delete(id);
      this.forget(channel, id);
    }
    const heard = new Set<string>();
    for (const id of ids) {
      if (channel.dropped.has(id)) continue;
      const known = channel.commands.get(id);
      if (!known && channel.commands.size >= MOST_REQUESTS) continue;
      const request = readRequest(commandFile(requests, id));
      if (!request) continue;
      // Its processes are told by this id alone: only the first to use it has them.
      if (!known && this.taken(id)) continue;
      if (request.state === 'ended') {
        if (known) this.end(channel, id, known, request.exitCode ?? null);
        this.forget(channel, id);
        continue;
      }
      if (!known) {
        if (request.state === 'asking') this.ask(channel, id, request);
        continue;
      }
      if (request.beat !== known.beat) {
        known.beat = request.beat;
        known.silent = 0;
        heard.add(id);
      }
      if (request.state === 'running' && known.granted && !known.tracked) {
        known.tracked = true;
        this.options.machine.trackCommand(channel.owner, id, this.processOf(channel, request));
      }
    }
    for (const [id, one] of channel.commands) if (!heard.has(id)) this.unheard(channel, id, one);
    for (const [name, at] of channel.notes) {
      if (Date.now() - at > NOTE_KEEP_MS) this.unnote(channel, name);
    }
  }

  private taken(id: string): boolean {
    return [...this.channels.values()].some(({ commands }) => commands.has(id));
  }

  // Counted in polls: a machine asleep silences both sides.
  private unheard(channel: Channel, id: string, one: Running): void {
    if (this.options.frozen(channel.owner)) return;
    one.silent += 1;
    const { pollMs = POLL_MS, silentMs = SILENT_MS, machine } = this.options;
    if (one.silent * pollMs < silentMs) return;
    if (one.tracked && machine.commands().some(({ mark }) => mark === id)) return;
    this.end(channel, id, one, null);
    this.forget(channel, id);
  }

  private ask(channel: Channel, id: string, request: CommandRequest): void {
    const { owner } = channel;
    const { room, journal, heavy } = this.options;
    if (request.note !== undefined) this.unnote(channel, request.note);
    const points = commandPoints(request.command, heavy(owner.session));
    const row = journal.ask(owner, request.command, points, request.folder);
    const ticket = {
      key: ticketKey(owner, id),
      owner,
      command: request.command,
      points,
      since: Date.now(),
      row,
    };
    const one = this.running(ticket, request.beat);
    one.folder = request.folder;
    channel.commands.set(id, one);
    const kept = { points, since: ticket.since, row };
    room.ask(ticket, {
      start: () => {
        if (channel.commands.get(id) !== one || one.granted) return;
        one.granted = true;
        const answer = () => {
          one.reading = false;
          journal.start(row);
          this.answer(channel, id, { state: 'granted', ...kept, startedAt: Date.now() });
        };
        if (one.folder === undefined) return answer();
        one.reading = true;
        // Read before the command may start, else what changes early would pass for its own.
        void this.startCode(owner, request.command, one.folder).then((code) => {
          const name = ownerName(owner);
          if (this.channels.get(name) !== channel || channel.commands.get(id) !== one) return;
          one.startCode = code;
          answer();
        });
      },
      held: (reason, sentence) => {
        if (channel.commands.get(id) !== one || one.granted) return;
        const said = sentence === undefined ? {} : { text: sentence };
        this.answer(channel, id, { state: 'waiting', reason, ...said, ...kept });
      },
    });
  }

  private running(ticket: HeavyTicket, beat: number): Running {
    return {
      ticket,
      beat,
      granted: false,
      recovered: false,
      tracked: false,
      warned: false,
      silent: 0,
      use: { samples: 0, cpu: 0, peakCpu: 0, peakMemory: 0 },
    };
  }

  // Its own number means nothing on Linux, where a sandbox has its own, and its mark is read. One
  // that is not under its conversation's processes is not believed.
  private processOf(channel: Channel, { pid }: CommandRequest): number {
    if (process.platform === 'linux' || pid === undefined) return 0;
    const { session, agent } = channel.owner;
    const own = new Set(
      this.options.machine
        .usage()
        .filter(({ owner }) => owner.session === session && owner.agent === agent)
        .flatMap(({ processes }) => processes.map((one) => one.pid)),
    );
    const walked = new Set<number>();
    for (let at: number | null = pid; at && !walked.has(at); at = processParent(at)) {
      if (own.has(at)) return pid;
      walked.add(at);
    }
    return 0;
  }

  private leave({ ticket, use }: Running, exitCode: number | null): void {
    this.options.room.leave(ticket.key);
    const { samples, cpu, peakCpu, peakMemory } = use;
    const usage = samples > 0 ? { averageCpu: cpu / samples, peakCpu, peakMemory } : null;
    this.options.journal.end(ticket.row, { exitCode, usage });
  }

  private end(channel: Channel, id: string, one: Running, exitCode: number | null): void {
    channel.commands.delete(id);
    this.leave(one, exitCode);
    if (!one.granted) return;
    if (exitCode !== null) this.keepCode(channel.owner, one);
    const { command } = one.ticket;
    this.options.ended({ owner: channel.owner, command, exitCode, recovered: one.recovered });
  }

  private async code(
    owner: ProcessOwner,
    command: string,
    folder: string,
    signal?: AbortSignal,
  ): Promise<string | undefined> {
    try {
      return await this.options.code(owner, command, folder, signal);
    } catch (error) {
      this.options.log(`code of a command not read: ${(error as Error).message}`);
      return undefined;
    }
  }

  private async startCode(
    owner: ProcessOwner,
    command: string,
    folder: string,
  ): Promise<string | undefined> {
    const limit = new AbortController();
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<undefined>((resolve) => {
      timer = setTimeout(() => {
        limit.abort();
        resolve(undefined);
      }, START_CODE_MS);
    });
    try {
      return await Promise.race([this.code(owner, command, folder, limit.signal), late]);
    } finally {
      clearTimeout(timer);
    }
  }

  // Kept only when it is the same at its end as at its start.
  private keepCode(owner: ProcessOwner, { ticket, folder, startCode }: Running): void {
    if (folder === undefined || startCode === undefined) return;
    void this.code(owner, ticket.command, folder)
      .then((code) => {
        if (code === startCode && !this.stopped) this.options.journal.code(ticket.row, code);
      })
      .catch((error: Error) => this.options.log(`code of a command not kept: ${error.message}`));
  }

  private forget(channel: Channel, id: string): void {
    const { requests, answers } = channelFolders(channel.directory);
    for (const folder of [requests, answers]) rmSync(commandFile(folder, id), { force: true });
  }

  private unnote(channel: Channel, name: string): void {
    // Only what this server wrote is removed, whatever a request names.
    if (!channel.notes.delete(name)) return;
    rmSync(join(channelFolders(channel.directory).notes, name), { force: true });
  }

  private measure(): void {
    const known = new Map([...this.channels.values()].flatMap((channel) => [...channel.commands]));
    for (const { mark, cpu, memory } of this.options.machine.commands()) {
      const use = known.get(mark)?.use;
      if (!use || cpu === undefined) continue;
      use.samples += 1;
      use.cpu += cpu;
      use.peakCpu = Math.max(use.peakCpu, cpu);
      use.peakMemory = Math.max(use.peakMemory, memory);
    }
  }

  // What an earlier server gave still counts, for a command that outlived it. A conversation with
  // none left is over, and what it was waiting for with it.
  private recover(): void {
    const { env, room, journal } = this.options;
    const root = commandsDirectory(env);
    const kept = new Set<number>();
    for (const name of entries(root)) {
      const directory = join(root, name);
      const folders = channelFolders(directory);
      const owner = this.ownerIn(folders.owner, name);
      const channel: Channel | undefined = owner && {
        owner,
        directory,
        commands: new Map(),
        dropped: new Set(),
        notes: new Map(),
      };
      for (const file of channel ? entries(folders.requests) : []) {
        const id = commandIdOf(file);
        const request = id && readRequest(commandFile(folders.requests, id));
        const given = id && (readAnswer(commandFile(folders.answers, id)) as Kept | undefined);
        if (!channel || !id || !request) continue;
        if (!given || given.state !== 'granted' || this.taken(id)) {
          this.drop(channel, id);
          continue;
        }
        const { points, since, row, startedAt = since } = given;
        const key = ticketKey(channel.owner, id);
        const ticket = {
          key,
          owner: channel.owner,
          command: request.command,
          points,
          since,
          startedAt,
          row,
        };
        const one = this.running(ticket, request.beat);
        channel.commands.set(id, { ...one, granted: true, recovered: true });
        kept.add(row);
        room.keep(ticket);
      }
      if (channel?.commands.size) {
        for (const note of entries(folders.notes)) rmSync(join(folders.notes, note));
        this.channels.set(name, channel);
      } else rmSync(directory, { recursive: true, force: true });
    }
    for (const row of journal.open()) {
      if (!kept.has(row)) journal.end(row, { exitCode: null, usage: null });
    }
  }

  private ownerIn(path: string, name: string): ProcessOwner | undefined {
    try {
      const owner = JSON.parse(readUntrusted(path, 4096) ?? '') as ProcessOwner;
      return ownerName(owner) === name ? owner : undefined;
    } catch {
      return undefined;
    }
  }
}
