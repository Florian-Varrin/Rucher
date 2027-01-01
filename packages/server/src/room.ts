import {
  type AgentPoints,
  CALM_MS,
  type Carnet,
  type Decider,
  followPoints,
  followTotal,
  hotSensor,
  limitPassed,
  type LoadState,
  type LoadWaitOutcome,
  type MovingTotal,
  NOT_CALM,
  pointsDecider,
  pointsOnCommand,
  type PointsCause,
  type PointsState,
  type PointsWaiting,
  ROOM_FULL,
  roomSettings,
  roomShare,
  sensorProblem,
  startPoints,
  startTotal,
  type SurvivedBy,
  type Usage,
  waitSentence,
  withLimit,
} from '@rucher/core';
import { type Level, pointsWord, type RoomCommand, type RoomLowered } from '@rucher/protocol';
import type { MachineMonitor, ProcessOwner } from '@rucher/system';
import type { Chooser, Lead } from './chooser.ts';
import type { CommandRoom, HeavyTicket } from './heavy-commands.ts';

// How many processes resume at once.
const BOOT_SLOTS = 2;
const CANDIDATE = 'candidate';
const ASKING = 'the orchestrator is choosing';
const LEFT = 'the orchestrator chose others first';

// For the journal, when its use tells nothing.
const UNMEASURED = 'not measured';

export interface Ticket {
  // The agent's id.
  key: string;
  owner: ProcessOwner;
  level: () => Level;
  // What it held when the machine paused it.
  points?: number | undefined;
  // Milliseconds since the epoch.
  since: number;
  boot: boolean;
  // Lists what it starts before it first waits; resolves once started.
  start: () => Promise<void>;
  // It has no room: told again only when why changes.
  held: (reason: string, sentence: string) => void;
  paused?: boolean;
}

/** An agent that holds points. */
export interface RunningAgent {
  id: number;
  session: string;
  name: string;
  level: Level;
}

type Check = NonNullable<RoomCommand['check']>;

// A heavy command, or an `apply.check`, which no agent runs.
interface Command extends HeavyTicket {
  check?: Check;
}

interface Queued extends Omit<Ticket, 'level' | 'points'> {
  cost: () => number;
  command?: Command;
  // Why it waits, as last told.
  reason?: string;
  // Why it waits now; absent when only for a boot slot.
  now?: string | undefined;
  // Its row in the journal, once it was told that it waits.
  wait?: number | undefined;
}

/** Who holds the points and who waits for them, at one time. */
export interface RoomContents {
  // The real capacity of the machine in points; absent until it is read.
  computed?: number;
  // By the agents and commands that run; may be over the total.
  used: number;
  // Offered now, never over the limit.
  total: number;
  // The most the room may hold.
  limit: number;
  // Why the total is under the limit.
  lowered?: RoomLowered;
  agents: {
    id: number;
    name: string;
    session: string;
    now: number;
    start: number;
    why?: PointsCause;
    forHuman?: boolean;
  }[];
  // The agents without room, in the order they will start.
  waits: {
    id: number;
    name: string;
    session: string;
    points: number;
    reason?: string;
    // It would start, were the total at the limit.
    reduced?: boolean;
  }[];
  // The heavy commands and the checks, in the order they asked.
  commands: {
    key: string;
    owner: ProcessOwner;
    command: string;
    check?: Check;
    points: number;
    state: 'waiting' | 'running';
    // Milliseconds since the epoch.
    askedAt: number;
    startedAt?: number;
    reason?: string;
    reduced?: boolean;
  }[];
}

type Asking = Pick<Queued, 'key' | 'cost' | 'since' | 'boot' | 'paused' | 'command'>;

export type RoomJournal = Pick<
  Carnet['loadJournal'],
  | 'startWait'
  | 'noteWaits'
  | 'endWait'
  | 'loseWaits'
  | 'openWaits'
  | 'changePoints'
  | 'heatedTotal'
  | 'askCommand'
  | 'startCommand'
  | 'endCommand'
>;

export interface RoomOptions {
  env: NodeJS.ProcessEnv;
  machine: MachineMonitor;
  log: (line: string) => void;
  decider?: Decider;
  now?: () => number;
  calmMs?: number | undefined;
  survived?: SurvivedBy | undefined;
  chooser?: Chooser | undefined;
  journal?: (() => RoomJournal) | undefined;
  nameOf?: ((agent: number) => string | null) | undefined;
}

// What an orchestrator was asked about the queue, until its subject changes.
interface Standing {
  kind: 'start' | 'resume';
  open: boolean;
  offered: string[];
  order: string[];
  // Not picked: they wait until more room is free.
  left: Set<string>;
  // One picked has started.
  started: boolean;
  // The points free once what was picked has started: more than that is new room.
  free: number;
}

/**
 * Answers "may this start?" for all that the server starts and for the heavy commands, keeps who
 * waits, and the points each one holds.
 */
export class Room implements CommandRoom {
  private readonly queue: Queued[] = [];
  // By agent.
  private readonly points = new Map<number, AgentPoints>();
  // Those running.
  private readonly commands = new Map<string, Command>();
  private readonly said = new Set<string>();
  // By orchestrator.
  private readonly standing = new Map<number, Standing>();
  // Unset until the machine is read.
  private moving: MovingTotal | undefined;
  // What heat had left of the total under the last server; read once.
  private heated: { total: number | undefined } | undefined;
  // The limit passed when last decided.
  private close: string | undefined;
  private booting = 0;
  private pumping = false;
  private again = false;
  private stopped = false;
  // When a limit was last passed, or a paused agent started.
  private troubledAt = -Infinity;
  /** The agents that run, without those that take no room. */
  running: () => RunningAgent[] = () => [];
  /** The agents that run only to wait for the human. */
  idle: () => { id: number; name: string }[] = () => [];
  /** Told what the room holds each time it changes. */
  changed: (contents: RoomContents) => void = () => {};
  private told = '';
  private telling = false;

  constructor(private readonly options: RoomOptions) {}

  get size(): number {
    return this.queue.length;
  }

  /** A paused agent waits for calm counted from now. */
  troubled(): void {
    this.troubledAt = this.now();
  }

  /** The emergency level passed, if one is: nothing may then be forced. */
  braking(): string | undefined {
    const { env, machine, survived } = this.options;
    return limitPassed(machine, roomSettings(env, machine), 'brake', survived);
  }

  /** Whether this would start now, after all that waits had its turn. */
  fits(level: Level, agent?: number): boolean {
    this.pump();
    const now = this.now();
    const cost = () => this.startOf(agent, level).points;
    const candidate = { key: CANDIDATE, cost, since: now, boot: false };
    return this.decide([...this.queue, candidate]).start.includes(CANDIDATE);
  }

  /** Queued by age; `later` leaves the decision to the next pump. */
  request(ticket: Ticket, { later = false }: { later?: boolean } = {}): void {
    const { level, points, ...rest } = ticket;
    const agent = Number(rest.key);
    this.enqueue({ ...rest, cost: () => this.startOf(agent, level(), points).points });
    if (!later) this.pump();
  }

  // One whose own command waits or runs starts as it would go on: its command has the points.
  private startOf(agent: number | undefined, level: Level, paused?: number): AgentPoints {
    const now = this.now();
    const start = startPoints(level, now, paused);
    return agent !== undefined && this.commanding(agent) ? pointsOnCommand(start, now) : start;
  }

  private enqueue(entry: Queued): void {
    // Asked again, it still is the same wait.
    entry.wait = this.take(entry.key)?.wait;
    const index = this.queue.findIndex((other) => other.since > entry.since);
    this.queue.splice(index === -1 ? this.queue.length : index, 0, entry);
    this.touch();
  }

  private take(key: string): Queued | undefined {
    const index = this.queue.findIndex((entry) => entry.key === key);
    return index === -1 ? undefined : this.queue.splice(index, 1)[0];
  }

  drop(key: string, outcome: LoadWaitOutcome = 'dropped'): void {
    const entry = this.take(key);
    // The next server finds an agent's place again, and its wait with it.
    if (entry && !(this.stopped && !entry.command)) this.endWait(entry, outcome);
    this.touch();
  }

  /** Starts a command that waits, room or not: which one, or undefined when it does not wait. */
  force(key: string): Pick<Command, 'owner' | 'check'> | undefined {
    if (!this.queue.some((one) => one.key === key && one.command)) return undefined;
    const entry = this.take(key)!;
    this.endWait(entry, 'forced');
    this.run(entry);
    this.touch();
    return entry.command;
  }

  /** What the room holds now. */
  contents(): RoomContents {
    const { total, limit, reasons } = this.offered();
    const used = this.held();
    const reduced = (reason: string | undefined, points: number) =>
      reason !== undefined && total < limit && used + points <= limit ? { reduced: true } : {};
    const running = this.counted().map((one) => ({ ...one, state: 'running' as const }));
    const asking = this.queue.flatMap(({ command, now }) =>
      command ? [{ ...command, state: 'waiting' as const, reason: now }] : [],
    );
    const computed = this.computed();
    const forHuman = new Set(this.idle().map(({ id }) => id));
    return {
      ...(computed === undefined ? {} : { computed }),
      used,
      total,
      limit,
      ...(total < limit ? { lowered: reasons } : {}),
      agents: this.running().map((agent) => {
        const { points, start, why } = this.pointsOf(agent);
        const { id, name, session } = agent;
        const idle = forHuman.has(id) ? { forHuman: true } : {};
        return { id, name, session, now: points, start, ...(why ? { why } : {}), ...idle };
      }),
      waits: this.inOrder().map(({ key, owner, cost, now }) => {
        const id = Number(key);
        const points = Math.min(cost(), total);
        return {
          id,
          name: this.nameOf(id) ?? `agent ${id}`,
          session: owner.session,
          points,
          ...(now === undefined ? {} : { reason: now }),
          ...reduced(now, cost()),
        };
      }),
      commands: [...running, ...asking]
        .toSorted((a, b) => a.since - b.since)
        .map((one) => ({
          key: one.key,
          owner: one.owner,
          command: one.command,
          ...(one.check ? { check: one.check } : {}),
          points: one.points,
          state: one.state,
          askedAt: one.since,
          ...(one.startedAt === undefined ? {} : { startedAt: one.startedAt }),
          ...('reason' in one && one.reason !== undefined
            ? { reason: one.reason, ...reduced(one.reason, one.points) }
            : {}),
        })),
    };
  }

  // The agents that wait, paused ones first, those an orchestrator left behind last.
  private inOrder(): Queued[] {
    const agents = this.queue.filter(({ command }) => !command);
    const places = this.arranged(
      agents.map(({ key, cost, since, boot }) => ({ key, cost: cost(), since, boot })),
    ).map(({ key }) => key);
    const place = ({ key, paused }: Queued) => {
      const at = places.indexOf(key);
      return (paused ? 0 : agents.length) + (at === -1 ? agents.length : at);
    };
    return agents.toSorted((a, b) => place(a) - place(b));
  }

  // Told once for all that one event moves, and only when something did.
  private touch(): void {
    if (this.telling || this.stopped) return;
    this.telling = true;
    setImmediate(() => {
      this.telling = false;
      if (this.stopped) return;
      try {
        const contents = this.contents();
        const said = JSON.stringify(contents);
        if (said === this.told) return;
        this.told = said;
        this.changed(contents);
      } catch (error) {
        this.options.log(`room not told: ${(error as Error).message}`);
      }
    });
  }

  /** An agent starts, with the points of its level or those it held when it was paused. */
  begin(agent: number, level: Level, paused?: number): void {
    this.points.set(agent, this.startOf(agent, level, paused));
    this.touch();
  }

  /** An agent no longer runs: its points are free. */
  end(agent: number): void {
    this.points.delete(agent);
    this.touch();
  }

  /** The points a running agent holds. */
  heldBy(agent: number): number | undefined {
    return this.points.get(agent)?.points;
  }

  /** Whether a heavy command of this agent waits or runs. */
  commanding(agent: number): boolean {
    const waiting = this.queue.flatMap(({ command }) => command ?? []);
    return [...this.commands.values(), ...waiting].some(
      ({ owner, check }) => owner.agent === agent && !check,
    );
  }

  ask(ticket: HeavyTicket, on: Parameters<CommandRoom['ask']>[1]): void {
    this.enqueue({
      key: ticket.key,
      owner: ticket.owner,
      cost: () => ticket.points,
      since: ticket.since,
      boot: false,
      command: ticket,
      start: () => {
        this.commands.set(ticket.key, { ...ticket, startedAt: this.now() });
        on.start();
        return Promise.resolve();
      },
      held: (reason, sentence) => on.held(reason, sentence),
    });
    const agent = this.running().find(({ id }) => id === ticket.owner.agent);
    if (agent) this.setPoints(agent, pointsOnCommand(this.pointsOf(agent), this.now()));
    this.pump();
  }

  keep(ticket: HeavyTicket): void {
    this.commands.set(ticket.key, ticket);
    this.touch();
  }

  leave(key: string): void {
    this.drop(key);
    this.commands.delete(key);
    // Not from within: whoever leaves may have more to take back.
    setImmediate(() => this.pump());
  }

  /** For each agent or command kept waiting by the limit alone: whose it is, and since when. */
  shortOfPoints(): { session: string; since: number }[] {
    const { total, limit } = this.offered();
    if (total < limit || this.close !== undefined) return [];
    return this.queue
      .filter(({ now }) => now !== undefined && now !== ASKING && now !== NOT_CALM)
      .map(({ owner, since }) => ({ session: owner.session, since }));
  }

  /** The machine was read: the total and each agent's points follow it, and each wait is noted. */
  read(): void {
    if (this.stopped) return;
    try {
      let freed = this.followMachine();
      for (const agent of this.running()) freed = this.follow(agent) || freed;
      if (freed) this.pump();
    } catch (error) {
      this.options.log(`points not followed: ${(error as Error).message}`);
    }
    this.touch();
    const waits = this.queue.flatMap(({ wait, reason }) =>
      wait === undefined || reason === undefined ? [] : [{ id: wait, reason }],
    );
    if (waits.length > 0) this.note((journal) => journal.noteWaits(this.load(), waits));
  }

  // Whether the total went up.
  private followMachine(): boolean {
    const { env, machine, survived } = this.options;
    const reading = machine.reading();
    if (!reading) return false;
    const settings = roomSettings(env, machine);
    const was = this.offered(settings.points);
    this.setTotal(was, 'limit');
    const { processors, memory, others } = reading;
    const next = followTotal(was, {
      now: this.now(),
      limit: settings.points,
      size: { processors, memory: memory.total },
      others,
      hot: (['close', 'brake'] as const).filter((stage) =>
        hotSensor(machine, settings, stage, survived),
      ),
    });
    const fall = next.total < next.ceiling ? 'heat' : (next.short ?? UNMEASURED);
    this.setTotal(next, next.total > was.total ? 'calm' : fall);
    return next.total > was.total;
  }

  // The config may have changed since the last reading.
  private offered(limit = this.limit()): MovingTotal {
    if (this.moving) return withLimit(this.moving, limit);
    if (!this.heated) {
      this.heated = { total: undefined };
      this.note((journal) => (this.heated = { total: journal.heatedTotal() }));
    }
    return startTotal(limit, this.now(), this.heated.total);
  }

  private computed(): number | undefined {
    const { env, machine } = this.options;
    return machine.reading() ? roomSettings(env, machine).computed : undefined;
  }

  private limit(): number {
    const { env, machine } = this.options;
    return roomSettings(env, machine).points;
  }

  private setTotal(next: MovingTotal, cause: string): void {
    const from = this.moving?.total ?? next.total;
    this.moving = next;
    if (next.total === from) return;
    const reading = this.options.machine.reading() ?? null;
    this.note((journal) =>
      journal.changePoints({
        agent: null,
        from,
        to: next.total,
        cause,
        usage: reading?.others ?? null,
        reading,
      }),
    );
  }

  // Whether it gave some back.
  private follow(agent: RunningAgent): boolean {
    const { id, session, level } = agent;
    const held = this.pointsOf(agent);
    const usage = this.options.machine.useOf({ session, agent: id });
    const next = followPoints(held, {
      now: this.now(),
      level,
      usage,
      commanding: this.commanding(id),
    });
    this.setPoints(agent, next, usage);
    return next.points < held.points;
  }

  private pointsOf({ id, level }: RunningAgent): AgentPoints {
    if (!this.points.has(id)) this.begin(id, level);
    return this.points.get(id)!;
  }

  private setPoints(agent: RunningAgent, next: AgentPoints, usage?: Usage): void {
    const { id, name, session } = agent;
    const from = this.pointsOf(agent).points;
    this.points.set(id, next);
    if (next.points === from) return;
    this.note((journal) =>
      journal.changePoints({
        agent: { id, name, session },
        from,
        to: next.points,
        cause: next.why ?? UNMEASURED,
        usage: usage ?? null,
        reading: this.options.machine.reading() ?? null,
      }),
    );
  }

  /** The agents put back in the queue wait as before; what else waited under a dead server is lost. */
  recoverWaits(): void {
    this.note((journal) => {
      for (const { id, agent, command } of journal.openWaits()) {
        if (command !== null) continue;
        const entry = this.queue.find((one) => !one.command && one.key === String(agent));
        if (entry) entry.wait ??= id;
      }
      journal.loseWaits(this.queue.flatMap(({ wait }) => wait ?? []));
    });
  }

  private startWait(entry: Queued, reason: string): void {
    const { owner, command } = entry;
    const { session, agent = null } = owner;
    this.note((journal) => {
      entry.wait = journal.startWait(
        {
          session,
          agent,
          agentName: this.nameOf(agent),
          command: command?.row ?? null,
          points: entry.cost(),
        },
        reason,
        this.load(),
      );
    });
  }

  private endWait({ wait }: Queued, outcome: LoadWaitOutcome): void {
    if (wait === undefined) return;
    this.note((journal) => journal.endWait(wait, outcome, this.load()));
  }

  private nameOf(agent: number | null): string | null {
    return agent === null ? null : (this.options.nameOf?.(agent) ?? null);
  }

  // The journal only tells of the room: it never keeps anything from starting.
  private note(write: (journal: RoomJournal) => void): void {
    if (!this.options.journal) return;
    try {
      write(this.options.journal());
    } catch (error) {
      this.options.log(`load not noted: ${(error as Error).message}`);
    }
  }

  private load(): LoadState {
    const { total, limit } = this.offered();
    return {
      reading: this.options.machine.reading() ?? null,
      holders: [
        ...this.running().map((agent) => ({
          kind: 'agent' as const,
          id: agent.id,
          name: agent.name,
          points: this.pointsOf(agent).points,
        })),
        ...this.counted().map(({ row, command, points: held }) => ({
          kind: 'command' as const,
          id: row,
          name: command,
          points: held,
        })),
      ],
      total,
      ceiling: limit,
    };
  }

  // Without those of paused agents: each would wait for the other for good.
  private counted(): Command[] {
    const paused = new Set(this.queue.flatMap(({ key, paused: held }) => (held ? key : [])));
    return [...this.commands.values()].filter(
      ({ owner, check }) => check || !paused.has(String(owner.agent)),
    );
  }

  private held(): number {
    return [...this.running().map((agent) => this.pointsOf(agent)), ...this.counted()].reduce(
      (sum, { points }) => sum + points,
      0,
    );
  }

  pump(): void {
    if (this.pumping) {
      this.again = true;
      return;
    }
    this.pumping = true;
    try {
      do {
        this.again = false;
        this.turn();
      } while (this.again);
    } catch (error) {
      // Asked from timers too: a failure must not take the server down.
      this.options.log(`room not decided: ${(error as Error).message}`);
    } finally {
      this.pumping = false;
      this.touch();
    }
  }

  private turn(): void {
    if (this.stopped) return;
    if (this.queue.length === 0) return this.forget();
    const state = this.state(this.queue);
    this.close = state.close;
    // A limit passed ends what was asked: what follows it is asked anew.
    if (state.close) this.forget();
    this.prune(state.total - state.held);
    let choice = this.choose(state);
    if (choice.start.length === 0 && this.running().length === 0 && this.release()) {
      choice = this.choose(state);
    }
    const { start, held } = choice;
    const idle = held.size > 0 ? this.idle().map(({ name }) => name) : [];
    const waits = idle.length > 1 ? 'wait' : 'waits';
    const told: Queued[] = [];
    for (const ticket of this.queue.slice()) {
      let reason = held.get(ticket.key);
      if (reason === ROOM_FULL && idle.length > 0) {
        reason = `${reason}: ${idle.join(', ')} ${waits} for you`;
      }
      ticket.now = reason;
      if (reason === undefined || reason === ticket.reason) continue;
      ticket.reason = reason;
      if (ticket.wait === undefined) this.startWait(ticket, reason);
      told.push(ticket);
    }
    for (const key of start) {
      const ticket = this.take(key);
      if (!ticket) continue;
      this.endWait(ticket, 'started');
      for (const standing of this.standing.values()) {
        standing.started ||= standing.order.includes(key);
      }
      this.run(ticket);
    }
    this.tell(told);
  }

  private tell(tickets: readonly Queued[]): void {
    if (tickets.length === 0) return;
    const contents = this.contents();
    for (const { key, reason, command } of tickets) {
      const waiting = command
        ? contents.commands.find((one) => one.key === key)
        : contents.waits.find((one) => String(one.id) === key);
      const sentence = waitSentence(contents, {
        reason,
        command: !!command,
        reduced: waiting?.reduced,
      });
      this.queue.find((one) => one.key === key)?.held(reason!, sentence);
    }
  }

  private run(ticket: Queued): void {
    if (ticket.paused) this.troubled();
    if (ticket.boot) this.booting += 1;
    void ticket
      .start()
      .catch((error: Error) => this.options.log(`${ticket.key} not started: ${error.message}`))
      .finally(() => {
        if (ticket.boot) this.booting -= 1;
        this.pump();
      });
  }

  private decide(queue: readonly Asking[]) {
    const { decider = pointsDecider } = this.options;
    const state = this.state(queue);
    return decider({ ...state, waiting: this.arranged(state.waiting) });
  }

  // The plain rule, within what the orchestrators chose or are choosing.
  private choose(state: PointsState) {
    const { decider = pointsDecider } = this.options;
    const choices = decider({ ...state, waiting: this.arranged(state.waiting) });
    if (!state.close) this.offer(choices.start, state);
    let { start } = choices;
    for (const [lead, standing] of this.standing) {
      for (const key of standing.left) choices.held.set(key, LEFT);
      if (!standing.open) continue;
      const reserved = start.filter((key) => this.leadOf(key)?.id === lead);
      for (const key of reserved) choices.held.set(key, ASKING);
      start = start.filter((key) => !reserved.includes(key));
    }
    const taken = state.waiting
      .filter(({ key }) => start.includes(key))
      .reduce((sum, { cost }) => sum + cost, 0);
    const free = state.total - state.held;
    for (const standing of this.standing.values()) {
      if (!standing.open) standing.free = Math.min(standing.free, free - taken);
    }
    return { start, held: choices.held };
  }

  private leadOf(key: string): Lead | undefined {
    const agent = Number(key);
    return Number.isInteger(agent) ? this.options.chooser?.leadOf(agent) : undefined;
  }

  // Asks an orchestrator where the plain rule starts one of its agents over another.
  private offer(start: readonly string[], { total, held, waiting, now }: PointsState): void {
    const { chooser } = this.options;
    if (!chooser) return;
    const free = total - held;
    const byKey = new Map(waiting.map((one) => [one.key, one]));
    for (const first of start) {
      const lead = this.leadOf(first);
      if (!lead || this.standing.has(lead.id)) continue;
      const own = (key: string) => this.leadOf(key)?.id === lead.id;
      const resume = byKey.get(first)!.paused === true;
      let mine = waiting.filter((one) => !!one.paused === resume && own(one.key));
      const others = start
        .filter((key) => !own(key))
        .reduce((sum, key) => sum + byKey.get(key)!.cost, 0);
      const budget = free - others;
      if (!resume) {
        mine = mine.filter(({ cost }) => cost <= budget);
        if (mine.reduce((sum, { cost }) => sum + cost, 0) <= budget) continue;
      }
      if (mine.length < 2) continue;
      const kind = resume ? 'resume' : 'start';
      const offered = mine.map(({ key }) => key);
      const standing: Standing = {
        kind,
        open: true,
        offered,
        order: [],
        left: new Set(),
        started: false,
        free,
      };
      // An offer follows a reading: a size is known.
      const computed = this.computed() ?? total;
      const share = (points: number) => roomShare(points, computed);
      const asked = chooser.ask(lead, {
        kind,
        state: resume
          ? 'The computer is calm'
          : `${share(budget)}% of the machine is free for your job`,
        choices: mine.map(({ key, cost, since }) => ({
          key,
          cost,
          name: chooser.nameOf(Number(key)),
          detail: [
            `${share(cost)}% of the machine`,
            pointsWord(cost),
            `waiting ${Math.round((now - since) / 60_000)} min`,
          ]
            .filter(Boolean)
            .join(', '),
        })),
        ...(resume ? {} : { budget: { free: () => this.freeFor(offered), share } }),
        waits: (key) => this.queue.some((ticket) => ticket.key === key),
        settle: (picked) => {
          standing.open = false;
          if (picked) {
            standing.order = picked;
            if (!resume) standing.left = new Set(offered.filter((key) => !picked.includes(key)));
            standing.free -= mine
              .filter(({ key }) => picked.includes(key))
              .reduce((sum, { cost }) => sum + cost, 0);
          } else {
            // The plain rule takes what is free now.
            standing.free = Infinity;
          }
          setImmediate(() => this.pump());
        },
      });
      if (asked) this.standing.set(lead.id, standing);
    }
  }

  // What these may take now, the others that would start left their room.
  private freeFor(keys: readonly string[]): number {
    const state = this.state(this.queue);
    if (state.close) return 0;
    const { decider = pointsDecider } = this.options;
    const { start } = decider({ ...state, waiting: this.arranged(state.waiting) });
    return state.waiting
      .filter(({ key }) => start.includes(key) && !keys.includes(key))
      .reduce((room, { cost }) => room - cost, state.total - state.held);
  }

  // The order each orchestrator chose, within the places its own agents hold in the queue.
  private arranged(waiting: readonly PointsWaiting[]): PointsWaiting[] {
    const queue = [...waiting];
    for (const { order, left } of this.standing.values()) {
      const chosen = [...order, ...left];
      const places = queue.flatMap(({ key }, at) => (chosen.includes(key) ? [at] : []));
      const own = chosen.flatMap((key) => queue.find((one) => one.key === key) ?? []);
      places.forEach((at, index) => (queue[at] = own[index]!));
    }
    const left = new Set([...this.standing.values()].flatMap((one) => [...one.left]));
    return queue.filter(({ key }) => !left.has(key));
  }

  // Drops each choice that can no longer lead to a start.
  private prune(free: number): void {
    for (const [lead, standing] of this.standing) {
      if (this.stands(lead, standing, free)) continue;
      if (standing.open) this.options.chooser?.cancel(lead, standing.kind);
      this.standing.delete(lead);
    }
  }

  private stands(lead: number, standing: Standing, free: number): boolean {
    const { kind, open, offered, order, started } = standing;
    const queued = (key: string) => this.queue.find((ticket) => ticket.key === key);
    // Nobody of its kind is left, or its orchestrator no longer leads them.
    const own = offered.some((key) => {
      const ticket = queued(key);
      return !!ticket && !!ticket.paused === (kind === 'resume') && this.leadOf(key)?.id === lead;
    });
    if (!own) return false;
    if (open || kind === 'resume' || order.some(queued)) return true;
    // Those picked left the queue without starting.
    if (order.length > 0 && !started) return false;
    return free <= standing.free;
  }

  // The last guard: no choice holds anyone back while no agent runs.
  private release(): boolean {
    let released = false;
    for (const standing of this.standing.values()) {
      if (standing.open || standing.left.size === 0) continue;
      // Kept, so that it is not asked again.
      standing.order = [];
      standing.left.clear();
      standing.free = Infinity;
      released = true;
    }
    return released;
  }

  private forget(): void {
    for (const [lead, standing] of this.standing) {
      if (standing.open) this.options.chooser?.cancel(lead, standing.kind);
    }
    this.standing.clear();
  }

  private state(queue: readonly Asking[]): PointsState {
    const { env, machine, survived } = this.options;
    const settings = roomSettings(env, machine);
    this.noteSensorConfig(settings);
    const { total } = this.offered(settings.points);
    const waiting: PointsWaiting[] = queue.map(({ key, cost, since, boot, paused, command }) => ({
      key,
      // At most all of it, so that any agent can start alone.
      cost: command ? cost() : Math.min(cost(), total),
      since,
      boot,
      ...(paused ? { paused } : {}),
      ...(command ? { command: true } : {}),
    }));
    // The emergency is told sooner than a close limit: it must hold starts back too.
    const close =
      limitPassed(machine, settings, 'brake', survived) ?? limitPassed(machine, settings, 'close');
    if (close) this.troubled();
    return {
      total,
      held: this.held(),
      commands: this.counted().length,
      close,
      calm: this.now() - this.troubledAt >= (this.options.calmMs ?? CALM_MS),
      bootSlots: BOOT_SLOTS - this.booting,
      now: this.now(),
      waiting,
    };
  }

  private noteSensorConfig(settings: ReturnType<typeof roomSettings>): void {
    const sensors = this.options.machine.reading()?.sensors;
    if (!sensors) return;
    const named = {
      ignoredSensors: settings.ignoredSensors,
      sensors: Object.keys(settings.sensors),
    };
    for (const [key, names] of Object.entries(named)) {
      for (const name of names) {
        if (sensors.some((sensor) => sensor.id === name || sensor.name === name)) continue;
        this.sayOnce(`machine.${key}: no sensor is named ${name}`);
      }
    }
    for (const sensor of sensors) {
      const problem = sensorProblem(sensor, settings);
      if (problem) this.sayOnce(problem);
    }
  }

  private sayOnce(line: string): void {
    if (this.said.has(line)) return;
    this.said.add(line);
    this.options.log(line);
  }

  private now(): number {
    return this.options.now?.() ?? Date.now();
  }

  /**
   * Runs an `apply.check` as a heavy command, once there is room for it; at once when aborted, for
   * it to say so.
   */
  check<T>(
    asked: Pick<HeavyTicket, 'key' | 'owner' | 'command' | 'points'> & { check: Check },
    signal: AbortSignal,
    run: () => Promise<T>,
    held: (reason: string | undefined) => void,
  ): Promise<T> {
    const { key, owner, points } = asked;
    const { session, agent = null } = owner;
    const command: Command = { ...asked, since: this.now(), row: 0 };
    this.note((journal) => {
      const agentName = this.nameOf(agent);
      command.row = journal.askCommand({
        session,
        agent,
        agentName,
        command: asked.command,
        points,
      });
    });
    return new Promise<T>((resolve, reject) => {
      let waited = false;
      const start = async () => {
        signal.removeEventListener('abort', aborted);
        this.commands.set(key, { ...command, startedAt: this.now() });
        if (!signal.aborted) this.note((journal) => journal.startCommand(command.row));
        try {
          if (waited) held(undefined);
          resolve(await run());
        } catch (error) {
          reject(error as Error);
        } finally {
          this.commands.delete(key);
          this.note((journal) => journal.endCommand(command.row, { exitCode: null, usage: null }));
        }
      };
      const aborted = () => {
        this.drop(key);
        void start();
      };
      if (signal.aborted) return void start();
      signal.addEventListener('abort', aborted, { once: true });
      this.enqueue({
        key,
        owner,
        cost: () => points,
        since: command.since,
        boot: false,
        command,
        start,
        held: (reason) => {
          waited = true;
          held(reason);
        },
      });
      this.pump();
    });
  }

  stop(): void {
    this.stopped = true;
  }
}
