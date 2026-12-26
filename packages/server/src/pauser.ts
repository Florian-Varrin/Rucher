import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import {
  type Costing,
  globalConfigPath,
  hotSensor,
  limitPassed,
  LOW_MEMORY,
  pauseOrder,
  roomSettings,
} from '@rucher/core';
import {
  freezeProcesses,
  type MachineMonitor,
  type ProcessRef,
  rucherPaths,
  thawProcesses,
} from '@rucher/system';
import type { Room } from './room.ts';

// How long frozen processes wait for the danger to pass.
const FREEZE_MS = 30_000;
// Past this much emergency, pausing has changed nothing.
const STUCK_MS = 3 * 60_000;
// An emergency back this soon is the same one.
const RECUR_MS = 3 * 60_000;
// How many readings the temperature has to fall after a pause.
const COOLING_READINGS = 3;

export interface PausableAgents {
  inTurn(agent: number): boolean;
  // Absent without a runner.
  runStart(agent: number): number | undefined;
  handedIn(agent: number): boolean;
  // Those waiting for room.
  waiting(): number[];
  pause(agent: number, cause: string, emergency: boolean): Promise<void>;
}

export interface PauserTimes {
  freezeMs?: number | undefined;
  stuckMs?: number | undefined;
  recurMs?: number | undefined;
}

export interface PauserOptions extends PauserTimes {
  env: NodeJS.ProcessEnv;
  machine: MachineMonitor;
  room: Room;
  agents: PausableAgents;
  // Tells the sessions of these agents that a sensor holds them back; false when none was.
  stuck: (agents: number[], sensor: string, config: string) => boolean;
  log: (line: string) => void;
}

interface Frozen {
  processes: ProcessRef[];
  // What it cost before it was stopped.
  cost: Costing;
}

function frozenPath(env: NodeJS.ProcessEnv): string {
  return join(rucherPaths(env).state, 'frozen.json');
}

/** A server that died while it held processes frozen left them so. */
function thawLeft(env: NodeJS.ProcessEnv): void {
  try {
    thawProcesses(JSON.parse(readFileSync(frozenPath(env), 'utf8')) as ProcessRef[]);
  } catch {
    // Nothing was left.
  }
  rmSync(frozenPath(env), { force: true });
}

/**
 * Keeps the agents from taking the machine to its shutdown point: near a limit it pauses them one
 * by one, and in an emergency it first freezes them all. Sessions are never touched.
 */
export class Pauser {
  private readonly frozen = new Map<number, Frozen>();
  private frozenAt: number | undefined;
  // A pause near a limit: one at a time. It never holds the brake back.
  private busy = false;
  private pausedAt = -Infinity;
  // Set while the pauses that follow a freeze run.
  private escalation: { current?: number; released?: boolean; again?: boolean } | undefined;
  private releasedAt = -Infinity;
  // What is known of the emergency, until it has stayed away.
  private brakeSince: number | undefined;
  private brakeAt = -Infinity;
  private lastBrake = '';
  // It came back after a release: a freeze alone does not end it.
  private repeated = false;
  // A freeze ended: only an agent worth pausing is frozen again.
  private spent = false;
  private readonly concerned = new Set<number>();
  private readonly told = new Set<string>();
  private nextReading: (() => void) | undefined;
  private stopped = false;

  constructor(private readonly options: PauserOptions) {
    thawLeft(options.env);
  }

  read(): void {
    if (this.stopped) return;
    this.nextReading?.();
    const { env, machine, room } = this.options;
    const settings = roomSettings(env, machine);
    const brake = limitPassed(machine, settings.brake, settings.ignoredSensors);
    const close = brake ?? limitPassed(machine, settings.close, settings.ignoredSensors);
    if (close) room.troubled();
    this.noteBrake(brake);
    this.act(brake, close, settings.close.seconds);
    if (brake) this.tellSensor(settings);
  }

  /** Lets an agent's processes run again, before anything is asked of them. */
  release(agent: number): void {
    const held = this.frozen.get(agent);
    if (!held) return;
    this.frozen.delete(agent);
    thawProcesses(held.processes);
    this.keep();
  }

  stop(): void {
    this.stopped = true;
    this.thaw();
    this.nextReading?.();
  }

  private act(brake: string | undefined, close: string | undefined, seconds: number): void {
    if (this.escalation) return this.watchEscalation(this.escalation, brake !== undefined);
    if (this.frozenAt !== undefined) {
      // Started since, or missed by the freeze.
      if (brake) this.freeze();
      if (Date.now() - this.frozenAt < (this.options.freezeMs ?? FREEZE_MS)) return;
      // One that came back after a release is not ended by waiting: the costliest is paused.
      if (brake || this.repeated) this.escalate(this.lastBrake);
      else this.thaw();
    } else if (brake) {
      // Freezing only those that are not worth pausing would go on for ever.
      if (!this.spent || pauseOrder(this.costs(), basis(brake), { emergency: true }).length > 0) {
        this.freeze();
      }
    } else if (close && !this.busy && Date.now() - this.pausedAt >= seconds * 1000) {
      // The last pause had the time a limit takes to tell whether it was enough.
      const [first] = pauseOrder(this.costs(), basis(close));
      if (first !== undefined) this.pauseNear(first, close);
    }
  }

  // The others run again once the emergency is over; were it back, they stay frozen.
  private watchEscalation(escalation: NonNullable<Pauser['escalation']>, braking: boolean): void {
    if (!braking && !escalation.again) {
      escalation.released = true;
      this.thaw();
    } else if (braking && escalation.released) {
      escalation.released = false;
      escalation.again = true;
      this.freeze();
    }
  }

  private pauseNear(agent: number, cause: string): void {
    this.busy = true;
    void this.pause(agent, cause, false)
      .catch((error: Error) => this.options.log(`agent ${agent} not paused: ${error.message}`))
      .finally(() => {
        this.pausedAt = Date.now();
        this.busy = false;
      });
  }

  private escalate(cause: string): void {
    const escalation = {};
    this.escalation = escalation;
    void this.pauseFrozen(escalation, cause)
      .catch((error: Error) => this.options.log(`agents not paused: ${error.message}`))
      .finally(() => {
        this.thaw();
        this.pausedAt = Date.now();
        this.escalation = undefined;
      });
  }

  private async pause(agent: number, cause: string, emergency: boolean): Promise<void> {
    this.concerned.add(agent);
    this.release(agent);
    await this.options.agents.pause(agent, cause, emergency);
  }

  // Costliest first, the others still frozen, until the emergency is over.
  private async pauseFrozen(
    escalation: NonNullable<Pauser['escalation']>,
    cause: string,
  ): Promise<void> {
    const done = new Set<number>();
    while (!this.stopped) {
      const costs = [...this.frozen.values()].map(({ cost }) => cost);
      const agent = pauseOrder(costs, basis(cause), { emergency: true }).find(
        (one) => !done.has(one),
      );
      if (agent === undefined) return;
      done.add(agent);
      escalation.current = agent;
      await this.pause(agent, cause, true);
      delete escalation.current;
      if (!(await this.stillBraking(basis(cause)))) return;
    }
  }

  // Asked of readings taken once the pause has ended what it ran.
  private async stillBraking(short: 'cpu' | 'memory'): Promise<boolean> {
    const { env, machine } = this.options;
    const braking = () => {
      const { brake, ignoredSensors } = roomSettings(env, machine);
      return limitPassed(machine, brake, ignoredSensors) !== undefined;
    };
    // One may have been under way.
    await machine.sample();
    await machine.sample();
    let left = short === 'memory' ? 0 : COOLING_READINGS;
    while (braking() && left-- > 0 && !this.stopped) {
      await new Promise<void>((resolve) => (this.nextReading = resolve));
      this.nextReading = undefined;
    }
    return braking();
  }

  private costs(): Costing[] {
    const costs = new Map<number, Costing>();
    for (const { owner, cpu = 0, memory } of this.options.machine.usage()) {
      const { agent } = owner;
      if (agent === undefined) continue;
      costs.set(agent, {
        agent,
        cpu,
        memory,
        startedAt: this.options.agents.runStart(agent) ?? 0,
        idle: !this.options.agents.inTurn(agent),
        handedIn: this.options.agents.handedIn(agent),
      });
    }
    return [...costs.values()];
  }

  private freeze(): void {
    const costs = new Map(this.costs().map((cost) => [cost.agent, cost]));
    for (const { owner, processes } of this.options.machine.usage()) {
      const { agent } = owner;
      if (agent === undefined || agent === this.escalation?.current) continue;
      const stopped = freezeProcesses(processes);
      if (stopped.length === 0) continue;
      const held = this.frozen.get(agent);
      this.frozen.set(agent, { processes: stopped, cost: held?.cost ?? costs.get(agent)! });
      this.concerned.add(agent);
    }
    if (this.frozen.size === 0) return;
    if (this.frozenAt === undefined) {
      this.frozenAt = Date.now();
      this.repeated ||= this.frozenAt - this.releasedAt < (this.options.recurMs ?? RECUR_MS);
      this.options.log(`emergency brake: ${this.frozen.size} agents frozen`);
    }
    this.keep();
  }

  private thaw(): void {
    if (this.frozen.size > 0) {
      this.releasedAt = Date.now();
      this.spent = true;
    }
    for (const { processes } of this.frozen.values()) thawProcesses(processes);
    this.frozen.clear();
    this.frozenAt = undefined;
    this.keep();
  }

  private keep(): void {
    const path = frozenPath(this.options.env);
    const processes = [...this.frozen.values()].flatMap((held) => held.processes);
    try {
      if (processes.length === 0) rmSync(path, { force: true });
      else {
        mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
        writeFileSync(path, JSON.stringify(processes), { mode: 0o600 });
      }
    } catch (error) {
      this.options.log(`frozen processes not noted: ${(error as Error).message}`);
    }
  }

  private noteBrake(brake: string | undefined): void {
    const now = Date.now();
    if (brake) {
      this.lastBrake = brake;
      this.brakeSince ??= now;
      this.brakeAt = now;
    } else if (now - this.brakeAt >= (this.options.recurMs ?? RECUR_MS)) {
      this.brakeSince = undefined;
      this.repeated = false;
      this.spent = false;
      this.concerned.clear();
    }
  }

  // Said once per sensor: one that reads high would hold the agents for ever.
  private tellSensor(settings: ReturnType<typeof roomSettings>): void {
    const lasting = Date.now() - this.brakeSince! >= (this.options.stuckMs ?? STUCK_MS);
    if (!lasting && !this.repeated) return;
    const sensor = hotSensor(this.options.machine, settings.brake, settings.ignoredSensors);
    if (sensor === undefined || this.told.has(sensor)) return;
    const agents = new Set([...this.concerned, ...this.options.agents.waiting()]);
    const config = globalConfigPath(rucherPaths(this.options.env).config);
    if (!this.options.stuck([...agents], sensor, config)) return;
    this.told.add(sensor);
    this.options.log(
      `${sensor} stays at the emergency level: if it reads high, add it to machine.ignoredSensors in ${config}`,
    );
  }
}

function basis(cause: string): 'cpu' | 'memory' {
  return cause === LOW_MEMORY ? 'memory' : 'cpu';
}
