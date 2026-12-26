import {
  CALM_MS,
  type Decider,
  limitPassed,
  plainDecider,
  ROOM_FULL,
  roomSettings,
  sensorProblem,
  type SurvivedBy,
  type Waiting,
} from '@rucher/core';
import { type Level, levelCost } from '@rucher/protocol';
import type { MachineMonitor } from '@rucher/system';

// How many processes resume at once.
const BOOT_SLOTS = 2;
// A build or a test suite.
export const CHECK_LEVEL: Level = 3;
const CANDIDATE = 'candidate';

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
}

/** Answers "may this start?" for all that the server starts, and keeps who waits. */
export class Room {
  private readonly queue: (Ticket & { reason?: string })[] = [];
  private readonly checks = new Set<string>();
  private readonly said = new Set<string>();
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
    if (this.stopped || this.queue.length === 0) return;
    const { start, held } = this.decide(this.queue);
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
    const { env, machine, survived, decider = plainDecider } = this.options;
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
    return decider({
      free: settings.points - taken,
      close,
      calm: this.now() - this.troubledAt >= (this.options.calmMs ?? CALM_MS),
      bootSlots: BOOT_SLOTS - this.booting,
      now: this.now(),
      waiting,
    });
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
