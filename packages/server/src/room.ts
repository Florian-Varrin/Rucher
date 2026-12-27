import {
  CALM_MS,
  type Decider,
  limitPassed,
  plainDecider,
  ROOM_FULL,
  roomSettings,
  type RoomState,
  sensorProblem,
  type SurvivedBy,
  type Waiting,
} from '@rucher/core';
import { type Level, levelCost } from '@rucher/protocol';
import type { MachineMonitor } from '@rucher/system';
import type { Chooser, Lead } from './chooser.ts';

// How many processes resume at once.
const BOOT_SLOTS = 2;
// A build or a test suite.
export const CHECK_LEVEL: Level = 3;
const CANDIDATE = 'candidate';
const ASKING = 'the orchestrator is choosing';
const LEFT = 'the orchestrator chose others first';

export interface Ticket {
  key: string;
  level: () => Level;
  // Milliseconds since the epoch.
  since: number;
  boot: boolean;
  // Lists what it starts before it first waits; resolves once started.
  start: () => Promise<void>;
  // It has no room: told again only when why changes.
  held: (reason: string) => void;
  paused?: boolean;
}

export interface RoomOptions {
  env: NodeJS.ProcessEnv;
  machine: MachineMonitor;
  log: (line: string) => void;
  decider?: Decider;
  now?: () => number;
  calmMs?: number | undefined;
  survived?: SurvivedBy | undefined;
  chooser?: Chooser | undefined;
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

/** Answers "may this start?" for all that the server starts, and keeps who waits. */
export class Room {
  private readonly queue: (Ticket & { reason?: string })[] = [];
  private readonly checks = new Set<string>();
  private readonly said = new Set<string>();
  // By orchestrator.
  private readonly standing = new Map<number, Standing>();
  private booting = 0;
  private pumping = false;
  private again = false;
  private stopped = false;
  // When a limit was last passed, or a paused agent started.
  private troubledAt = -Infinity;
  /** The level of each agent that runs. */
  running: () => Level[] = () => [];
  /** The agents that run only to wait for the human. */
  idle: () => string[] = () => [];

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
  fits(level: Level): boolean {
    this.pump();
    const now = this.now();
    const candidate = { key: CANDIDATE, level: () => level, since: now, boot: false };
    return this.decide([...this.queue, candidate]).start.includes(CANDIDATE);
  }

  /** Queued by age; `later` leaves the decision to the next pump. */
  request(ticket: Ticket, { later = false }: { later?: boolean } = {}): void {
    this.drop(ticket.key);
    const index = this.queue.findIndex((other) => other.since > ticket.since);
    this.queue.splice(index === -1 ? this.queue.length : index, 0, ticket);
    if (!later) this.pump();
  }

  drop(key: string): void {
    const index = this.queue.findIndex((ticket) => ticket.key === key);
    if (index !== -1) this.queue.splice(index, 1);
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
    }
  }

  private turn(): void {
    if (this.stopped) return;
    if (this.queue.length === 0) return this.forget();
    const state = this.state(this.queue);
    // A limit passed ends what was asked: what follows it is asked anew.
    if (state.close) this.forget();
    this.prune(state.free);
    let choice = this.choose(state);
    if (choice.start.length === 0 && this.running().length === 0 && this.release()) {
      choice = this.choose(state);
    }
    const { start, held } = choice;
    const idle = held.size > 0 ? this.idle() : [];
    const waits = idle.length > 1 ? 'wait' : 'waits';
    for (const ticket of this.queue.slice()) {
      let reason = held.get(ticket.key);
      if (reason === ROOM_FULL && idle.length > 0) {
        reason = `${reason}: ${idle.join(', ')} ${waits} for you`;
      }
      if (reason === undefined || reason === ticket.reason) continue;
      ticket.reason = reason;
      ticket.held(reason);
    }
    for (const key of start) {
      const index = this.queue.findIndex((ticket) => ticket.key === key);
      if (index === -1) continue;
      const [ticket] = this.queue.splice(index, 1);
      for (const standing of this.standing.values()) {
        standing.started ||= standing.order.includes(key);
      }
      this.run(ticket!);
    }
  }

  private run(ticket: Ticket): void {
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

  private decide(queue: readonly Omit<Ticket, 'start' | 'held'>[]) {
    const { decider = plainDecider } = this.options;
    const state = this.state(queue);
    return decider({ ...state, waiting: this.arranged(state.waiting) });
  }

  // The plain rule, within what the orchestrators chose or are choosing.
  private choose(state: RoomState) {
    const { decider = plainDecider } = this.options;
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
    for (const standing of this.standing.values()) {
      if (!standing.open) standing.free = Math.min(standing.free, state.free - taken);
    }
    return { start, held: choices.held };
  }

  private leadOf(key: string): Lead | undefined {
    const agent = Number(key);
    return Number.isInteger(agent) ? this.options.chooser?.leadOf(agent) : undefined;
  }

  // Asks an orchestrator where the plain rule starts one of its agents over another.
  private offer(start: readonly string[], { free, waiting, now }: RoomState): void {
    const { chooser } = this.options;
    if (!chooser) return;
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
      const asked = chooser.ask(lead, {
        kind,
        state: resume ? 'The computer is calm' : `${budget} points are free for your job`,
        choices: mine.map(({ key, cost, since }) => ({
          key,
          cost,
          name: chooser.nameOf(Number(key)),
          detail: `${cost} points, waiting ${Math.round((now - since) / 60_000)} min`,
        })),
        ...(resume ? {} : { budget: () => this.freeFor(offered) }),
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
    const { decider = plainDecider } = this.options;
    const { start } = decider({ ...state, waiting: this.arranged(state.waiting) });
    return state.waiting
      .filter(({ key }) => start.includes(key) && !keys.includes(key))
      .reduce((room, { cost }) => room - cost, state.free);
  }

  // The order each orchestrator chose, within the places its own agents hold in the queue.
  private arranged(waiting: readonly Waiting[]): Waiting[] {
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

  private state(queue: readonly Omit<Ticket, 'start' | 'held'>[]): RoomState {
    const { env, machine, survived } = this.options;
    const settings = roomSettings(env, machine);
    this.noteSensorConfig(settings);
    const taken = [...this.running(), ...[...this.checks].map(() => CHECK_LEVEL)].reduce<number>(
      (sum, level) => sum + levelCost(level, settings.points),
      0,
    );
    const waiting: Waiting[] = queue.map(({ key, level, since, boot, paused }) => ({
      key,
      cost: levelCost(level(), settings.points),
      since,
      boot,
      ...(paused ? { paused } : {}),
    }));
    // The emergency is told sooner than a close limit: it must hold starts back too.
    const close =
      limitPassed(machine, settings, 'brake', survived) ?? limitPassed(machine, settings, 'close');
    if (close) this.troubled();
    return {
      free: settings.points - taken,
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

  /** Runs a check once there is room for it; at once when aborted, for it to say so. */
  check<T>(
    key: string,
    signal: AbortSignal,
    run: () => Promise<T>,
    held: (reason: string | undefined) => void,
  ): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      let waited = false;
      const start = async () => {
        signal.removeEventListener('abort', aborted);
        this.checks.add(key);
        try {
          if (waited) held(undefined);
          resolve(await run());
        } catch (error) {
          reject(error as Error);
        } finally {
          this.checks.delete(key);
        }
      };
      const aborted = () => {
        this.drop(key);
        void start();
      };
      if (signal.aborted) return void start();
      signal.addEventListener('abort', aborted, { once: true });
      this.request({
        key,
        level: () => CHECK_LEVEL,
        since: this.now(),
        boot: false,
        start,
        held: (reason) => {
          waited = true;
          held(reason);
        },
      });
    });
  }

  stop(): void {
    this.stopped = true;
  }
}
