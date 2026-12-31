import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import {
  CALM_MS,
  type Costing,
  globalConfigPath,
  hotSensor,
  limitPassed,
  limitReading,
  passedLimit,
  type PassedLimit,
  pausedCause,
  stuckSensorText,
  pauseOrder,
  roomSettings,
  followedSensors,
  machineConfig,
  sensorLinesText,
  sensorSeenText,
  sensorOverride,
  sensorProblem,
  SENSOR_CEILING,
  SUGGESTED_HEADROOM,
  suggestedLimits,
} from '@rucher/core';
import type { MachineState } from '@rucher/protocol';
import {
  freezeProcesses,
  type MachineMonitor,
  type OwnerUsage,
  type ProcessRef,
  rucherPaths,
  type SensorReading,
  thawProcesses,
} from '@rucher/system';
import type { Chooser, Lead } from './chooser.ts';
import type { Room } from './room.ts';
import { type SensorNotes, TRUSTED_TIMES } from './sensor-notes.ts';

// How long frozen processes wait for the danger to pass.
const FREEZE_MS = 30_000;
// Past this much emergency, pausing has changed nothing.
const STUCK_MS = 3 * 60_000;
// An emergency back this soon is the same one.
const RECUR_MS = 3 * 60_000;
// How long less must last before it is told: a value moving across a limit tells nothing.
const HOLD_MS = 30_000;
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
  // Never paused nor frozen.
  exempt?(agent: number): boolean;
}

export interface PauserTimes {
  freezeMs?: number | undefined;
  stuckMs?: number | undefined;
  recurMs?: number | undefined;
  holdMs?: number | undefined;
  // How long with no limit passed before an order of pauses is forgotten.
  calmMs?: number | undefined;
}

export interface PauserOptions extends PauserTimes {
  chooser?: Chooser | undefined;
  env: NodeJS.ProcessEnv;
  machine: MachineMonitor;
  room: Room;
  notes: SensorNotes;
  agents: PausableAgents;
  // Tells the sessions of these agents that a sensor holds them back; false when none was.
  stuck: (agents: number[], sensor: string, config: string, advice?: string) => boolean;
  // What the machine does while a limit is close; absent once calm.
  changed: (machine: MachineState | undefined) => void;
  // An agent is paused, or processes are frozen or let go.
  strained?: (() => void) | undefined;
  log: (line: string) => void;
}

// A limit passed: what is short, and what a paused agent is told.
interface Limit {
  by: 'cpu' | 'memory';
  cause: string;
}

function limitOf(passed: PassedLimit | undefined): Limit | undefined {
  return passed && { by: passed.limit === 'memory' ? 'memory' : 'cpu', cause: pausedCause(passed) };
}

const FROZEN = 'agents frozen';
const COMMANDS_FROZEN = 'heavy commands frozen';

// What there is to say of one sensor, with its line when one can be given.
interface Said {
  sensor: SensorReading;
  seen: string;
  // What it is noted by; absent when there is only the advice to ignore it.
  key?: string | undefined;
  entry?: { key: string; close: number; brake: number } | undefined;
}

// What was told of the machine, its value aside.
interface Reported {
  // Calm, a close limit, an emergency.
  severity: 0 | 1 | 2;
  subject?: string | undefined;
  agents?: string | undefined;
  warning?: string | undefined;
}

const CALM: Reported = { severity: 0 };

function sameKind(one: Reported, other: Reported): boolean {
  return (
    one.severity === other.severity &&
    one.subject === other.subject &&
    one.agents === other.agents &&
    one.warning === other.warning
  );
}

// The mark of a heavy command no agent can be paused for: a session's or an orchestrator's.
type FrozenKey = number | string;

interface Frozen {
  processes: ProcessRef[];
  // What the agent cost before it was stopped; absent for a command alone.
  cost?: Costing | undefined;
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
 * by one, and in an emergency it first freezes them all. A heavy command goes with its agent; that
 * of a session or an orchestrator is only frozen. Their conversations are never touched.
 */
export class Pauser {
  private readonly frozen = new Map<FrozenKey, Frozen>();
  private frozenAt: number | undefined;
  // The freeze under way holds heavy commands without an agent, and no agent.
  private commandsOnly = false;
  // A pause near a limit: one at a time. It never holds the brake back.
  private busy = false;
  // The orchestrator asked which of its agents to pause.
  private asked: number | undefined;
  // The order each gave, for as long as the same limit comes and goes.
  private readonly orders = new Map<number, number[]>();
  private passedAt = -Infinity;
  private pausedAt = -Infinity;
  // Set while the pauses that follow a freeze run.
  private escalation: { current?: number; released?: boolean; again?: boolean } | undefined;
  private releasedAt = -Infinity;
  // What is known of the emergency, until it has stayed away.
  private brakeSince: number | undefined;
  private brakeAt = -Infinity;
  private lastBrake: Limit = { by: 'cpu', cause: '' };
  private lastPassed: PassedLimit | undefined;
  private pausedInEmergency = false;
  // The sensor said to hold the agents, until the emergency is forgotten.
  private stuckSensor: string | undefined;
  private readonly advised = new Set<string>();
  private configProblem: string | undefined;
  // What of the machine was last told, and since when something else has been seen.
  private reported: Reported = CALM;
  private differsSince: number | undefined;
  private reading = '';
  private state: MachineState | undefined;
  // Started by hand: left alone until a limit is told over.
  private readonly spared = new Set<number>();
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
    const { env, machine, room, notes } = this.options;
    const settings = roomSettings(env, machine);
    const reading = machine.reading();
    if (reading) notes.note(reading, settings);
    const braking = passedLimit(machine, settings, 'brake', notes.survived);
    const passed = braking ?? passedLimit(machine, settings, 'close');
    if (passed) room.troubled();
    if (passed) this.passedAt = Date.now();
    else if (Date.now() - this.passedAt >= (this.options.calmMs ?? CALM_MS)) this.orders.clear();
    const brake = limitOf(braking);
    this.noteBrake(brake);
    this.act(brake, limitOf(passed), settings.close.seconds);
    if (brake) this.tellSensor(settings);
    this.report(braking, passed, this.warnings(settings));
  }

  /** Lets an agent's processes run again, before anything is asked of them. */
  release(agent: number): void {
    const held = this.frozen.get(agent);
    if (!held) return;
    this.frozen.delete(agent);
    thawProcesses(held.processes);
    this.keep();
  }

  /** Whether an agent's processes are held where they are. */
  holds(agent: number): boolean {
    return this.frozen.has(agent);
  }

  spare(agent: number): void {
    this.spared.add(agent);
  }

  /** Why an emergency is on: past the brake now, or agents still held by what it started. */
  emergency(): string | undefined {
    return this.options.room.braking() ?? (this.holding() ? 'agents are still held' : undefined);
  }

  private holding(): boolean {
    return this.frozen.size > 0 || this.escalation !== undefined;
  }

  /** What the machine does while a limit is close, with its latest value. */
  shown(): MachineState | undefined {
    return this.state;
  }

  stop(): void {
    this.stopped = true;
    this.thaw();
    this.nextReading?.();
  }

  private act(brake: Limit | undefined, close: Limit | undefined, seconds: number): void {
    if (brake && this.asked !== undefined) this.drop();
    if (this.escalation) return this.watchEscalation(this.escalation, brake !== undefined);
    if (this.frozenAt !== undefined) {
      // Started since, or missed by the freeze.
      if (brake) {
        this.commandsOnly &&= !this.worthPausing(brake.by);
        this.freeze();
      }
      if (Date.now() - this.frozenAt < (this.options.freezeMs ?? FREEZE_MS)) return;
      // One that came back after a release is not ended by waiting: the costliest is paused.
      if (brake || this.repeated) this.escalate(this.lastBrake);
      else this.thaw();
    } else if (brake) {
      // Freezing only those that are not worth pausing would go on for ever.
      // Nothing can be paused for the commands left: they run on by turns.
      this.commandsOnly = this.spent && !this.worthPausing(brake.by);
      this.freeze();
    } else if (close && !this.busy && Date.now() - this.pausedAt >= seconds * 1000) {
      // The last pause had the time a limit takes to tell whether it was enough.
      this.pauseNext(close);
    }
  }

  private worthPausing(by: Limit['by']): boolean {
    return pauseOrder(this.costs(), by, { emergency: true }).length > 0;
  }

  // The plain rule says whose turn it is; its orchestrator, which of its own.
  private pauseNext({ by, cause }: Limit): void {
    const costs = this.costs().filter(({ agent }) => !this.spared.has(agent));
    const order = pauseOrder(costs, by);
    const [first] = order;
    if (first === undefined) return;
    const { chooser } = this.options;
    const lead = chooser?.leadOf(first);
    if (!chooser || !lead) return this.pauseNear(first, cause);
    const mine = order.filter((agent) => chooser.leadOf(agent)?.id === lead.id);
    const given = this.orders.get(lead.id);
    if (!given && mine.length > 1 && this.askOrder(lead, mine, costs, cause)) return;
    this.pauseNear(given?.find((agent) => mine.includes(agent)) ?? first, cause);
  }

  private askOrder(lead: Lead, mine: number[], costs: Costing[], cause: string): boolean {
    const chooser = this.options.chooser!;
    const asked = chooser.ask(lead, {
      kind: 'pause',
      state: `A limit is close (${cause})`,
      choices: mine.map((agent) => {
        const { cpu, memory, startedAt } = costs.find((one) => one.agent === agent)!;
        const minutes = Math.round((Date.now() - startedAt) / 60_000);
        return {
          key: String(agent),
          name: chooser.nameOf(agent),
          detail: `${cpu.toFixed(1)} processors, ${Math.round(memory / 1024 ** 2)} MB, started ${minutes} min ago`,
        };
      }),
      settle: (picked) => {
        this.asked = undefined;
        this.busy = false;
        this.orders.set(lead.id, picked?.map(Number) ?? []);
        if (!this.stopped) this.resolvePause();
      },
    });
    if (!asked) return false;
    this.asked = lead.id;
    this.busy = true;
    return true;
  }

  // Once answered, only if the limit is still passed.
  private resolvePause(): void {
    const { env, machine, notes } = this.options;
    const settings = roomSettings(env, machine);
    if (passedLimit(machine, settings, 'brake', notes.survived)) return;
    const close = limitOf(passedLimit(machine, settings, 'close'));
    if (close && !this.escalation && this.frozenAt === undefined) this.pauseNext(close);
  }

  private drop(): void {
    this.options.chooser?.cancel(this.asked!, 'pause');
    // The episode was asked about: the plain rule until it is over.
    this.orders.set(this.asked!, []);
    this.asked = undefined;
    this.busy = false;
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

  private escalate(limit: Limit): void {
    const escalation = {};
    this.escalation = escalation;
    void this.pauseFrozen(escalation, limit)
      .catch((error: Error) => this.options.log(`agents not paused: ${error.message}`))
      .finally(() => {
        this.thaw();
        this.pausedAt = Date.now();
        this.escalation = undefined;
      });
  }

  private async pause(agent: number, cause: string, emergency: boolean): Promise<void> {
    this.concerned.add(agent);
    this.pausedInEmergency ||= emergency;
    this.release(agent);
    this.options.strained?.();
    await this.options.agents.pause(agent, cause, emergency);
    this.options.strained?.();
  }

  // Costliest first, the others still frozen, until the emergency is over.
  private async pauseFrozen(
    escalation: NonNullable<Pauser['escalation']>,
    { by, cause }: Limit,
  ): Promise<void> {
    const done = new Set<number>();
    while (!this.stopped) {
      const costs = [...this.frozen.values()].flatMap(({ cost }) => cost ?? []);
      const agent = pauseOrder(costs, by, { emergency: true }).find((one) => !done.has(one));
      if (agent === undefined) return;
      done.add(agent);
      escalation.current = agent;
      await this.pause(agent, cause, true);
      delete escalation.current;
      if (!(await this.stillBraking(by))) return;
    }
  }

  // Asked of readings taken once the pause has ended what it ran.
  private async stillBraking(short: 'cpu' | 'memory'): Promise<boolean> {
    const { env, machine, notes } = this.options;
    const braking = () =>
      limitPassed(machine, roomSettings(env, machine), 'brake', notes.survived) !== undefined;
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

  // What each agent runs, its heavy commands included.
  private agentUses(): { agent: number; uses: OwnerUsage[] }[] {
    const { machine, agents } = this.options;
    const uses = new Map<number, OwnerUsage[]>();
    for (const use of [...machine.usage(), ...machine.commands()]) {
      const { agent } = use.owner;
      if (agent === undefined || agents.exempt?.(agent)) continue;
      uses.set(agent, [...(uses.get(agent) ?? []), use]);
    }
    return [...uses].map(([agent, of]) => ({ agent, uses: of }));
  }

  private costs(): Costing[] {
    const { agents, room } = this.options;
    return this.agentUses().map(({ agent, uses }) => ({
      agent,
      cpu: uses.reduce((sum, { cpu = 0 }) => sum + cpu, 0),
      memory: uses.reduce((sum, { memory }) => sum + memory, 0),
      startedAt: agents.runStart(agent) ?? 0,
      idle: !agents.inTurn(agent) && !room.commanding(agent),
      handedIn: agents.handedIn(agent),
    }));
  }

  private freeze(): void {
    const { machine, agents: known } = this.options;
    if (!this.commandsOnly) {
      const costs = new Map(this.costs().map((cost) => [cost.agent, cost]));
      for (const { agent, uses } of this.agentUses()) {
        if (agent === this.escalation?.current) continue;
        const processes = uses.flatMap((use) => use.processes);
        if (this.hold(agent, processes, costs.get(agent))) this.concerned.add(agent);
      }
    }
    for (const { mark, owner, processes } of machine.commands()) {
      if (owner.agent === undefined || known.exempt?.(owner.agent)) this.hold(mark, processes);
    }
    if (this.frozen.size === 0) return;
    this.options.strained?.();
    if (this.frozenAt === undefined) {
      this.frozenAt = Date.now();
      this.repeated ||= this.frozenAt - this.releasedAt < (this.options.recurMs ?? RECUR_MS);
      const held = [...this.frozen.keys()].filter((key) => typeof key === 'number').length;
      const commands = this.frozen.size - held;
      const also = commands > 0 ? `, ${commands} heavy commands without one` : '';
      this.options.log(`emergency brake: ${held} agents frozen${also}`);
    }
    this.keep();
  }

  private hold(key: FrozenKey, processes: readonly ProcessRef[], cost?: Costing): boolean {
    const stopped = freezeProcesses(processes);
    if (stopped.length === 0) return false;
    this.frozen.set(key, { processes: stopped, cost: this.frozen.get(key)?.cost ?? cost });
    return true;
  }

  private thaw(): void {
    if (this.frozen.size > 0) {
      this.releasedAt = Date.now();
      this.spent = true;
      this.options.strained?.();
    }
    for (const { processes } of this.frozen.values()) thawProcesses(processes);
    this.frozen.clear();
    this.frozenAt = undefined;
    this.commandsOnly = false;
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

  private noteBrake(brake: Limit | undefined): void {
    const now = Date.now();
    if (brake) {
      this.lastBrake = brake;
      this.brakeSince ??= now;
      this.brakeAt = now;
    } else if (now - this.brakeAt >= (this.options.recurMs ?? RECUR_MS)) {
      this.brakeSince = undefined;
      this.repeated = false;
      this.spent = false;
      this.pausedInEmergency = false;
      this.stuckSensor = undefined;
      this.concerned.clear();
    }
  }

  private configPath(): string {
    return globalConfigPath(rucherPaths(this.options.env).config);
  }

  // Absent with nothing to say, or when the config already gives the sensor its limits.
  private suggestion(sensor: SensorReading, settings: ReturnType<typeof roomSettings>) {
    const { notes, machine } = this.options;
    const all = machine.reading()?.sensors ?? [];
    const note = notes.of(sensor, all);
    const stuck = sensor.id === this.stuckSensor;
    if (!note || sensorOverride(sensor, settings.sensors)) return undefined;
    if (!stuck && note.times < TRUSTED_TIMES) return undefined;
    const reached = stuck ? [note.survived, note.pass?.sustained] : [note.survived];
    const survived = Math.max(...reached.filter((value) => value !== undefined));
    if (!Number.isFinite(survived)) return undefined;
    const shared = notes.sharesName(sensor, all);
    const limits = shared ? undefined : suggestedLimits(note.level, survived, settings);
    if (stuck && !limits && !shared) return undefined;
    const seen = sensorSeenText({
      sensor: sensor.name,
      level: note.level,
      survived,
      ...(stuck ? {} : { times: note.times }),
      shared,
      suggested: limits !== undefined,
      ceiling: SENSOR_CEILING,
    });
    return {
      key: notes.key(sensor, all),
      seen,
      entry: limits && { key: sensor.name, ...limits },
    };
  }

  // What the global config already holds around a sensor's line.
  private configHolds(): 'sensors' | 'machine' | 'neither' {
    try {
      const { machine } = JSON.parse(readFileSync(this.configPath(), 'utf8')) as {
        machine?: { sensors?: unknown };
      };
      if (!machine) return 'neither';
      return machine.sensors ? 'sensors' : 'machine';
    } catch {
      return 'neither';
    }
  }

  // Every suggestion in one, so that pasting it cannot lose another.
  private advice(settings: ReturnType<typeof roomSettings>) {
    const { env, machine } = this.options;
    const { problem, unloaded } = machineConfig(env);
    // The defaults know nothing of the overrides the config may hold.
    const followed = unloaded
      ? []
      : followedSensors(machine.reading()?.sensors ?? [], settings.ignoredSensors);
    const config = this.configPath();
    const said = followed.flatMap((sensor): Said[] => {
      const suggestion = this.suggestion(sensor, settings);
      if (suggestion) return [{ sensor, ...suggestion }];
      if (sensor.id !== this.stuckSensor) return [];
      return [
        { sensor, seen: stuckSensorText(sensor.name, config), key: undefined, entry: undefined },
      ];
    });
    const entries = said.flatMap(({ entry }) => entry ?? []);
    const lines = said.map(({ seen }) => seen);
    // A broken config is fixed before anything is added to it.
    if (entries.length > 0 && !problem) {
      lines.push(
        sensorLinesText({
          entries,
          holds: this.configHolds(),
          config,
          headroom: SUGGESTED_HEADROOM,
          ceiling: SENSOR_CEILING,
        }),
      );
    }
    return { said, text: lines.join(' ') };
  }

  private configWarning(): string | undefined {
    const { problem, unloaded } = machineConfig(this.options.env);
    const meanwhile = unloaded
      ? 'the default machine settings are in force and no learned limit applies'
      : 'the machine settings that last loaded stay in force';
    const text = problem && `${problem}. Until this is fixed, ${meanwhile}.`;
    if (text && text !== this.configProblem) this.options.log(text);
    this.configProblem = text;
    return text;
  }

  // What stays to be dealt with, calm or not.
  private warnings(settings: ReturnType<typeof roomSettings>): string | undefined {
    const sensors = this.options.machine.reading()?.sensors ?? [];
    const { said, text } = this.advice(settings);
    const fresh = said.filter(({ key }) => key !== undefined && !this.advised.has(key));
    if (fresh.length > 0) this.options.log(text);
    for (const { key } of fresh) this.advised.add(key!);
    const problems = followedSensors(sensors, settings.ignoredSensors).flatMap(
      (sensor) => sensorProblem(sensor, settings) ?? [],
    );
    const lines = [this.configWarning(), ...problems, text].filter(Boolean);
    return lines.length > 0 ? lines.join(' ') : undefined;
  }

  // Said once per sensor: one that reads high would hold the agents for ever.
  private tellSensor(settings: ReturnType<typeof roomSettings>): void {
    const lasting = Date.now() - this.brakeSince! >= (this.options.stuckMs ?? STUCK_MS);
    if (!lasting && !this.repeated) return;
    const { machine, notes } = this.options;
    const sensor = hotSensor(machine, settings, 'brake', notes.survived);
    if (sensor === undefined) return;
    const agents = new Set([...this.concerned, ...this.options.agents.waiting()]);
    if (agents.size > 0) this.stuckSensor = sensor.id;
    const all = machine.reading()?.sensors ?? [];
    if (this.told.has(sensor.name) || notes.of(sensor, all)?.told) return;
    const { said, text } = this.advice(settings);
    const advice = said.some((one) => one.sensor.id === sensor.id && one.key !== undefined)
      ? text
      : undefined;
    const config = this.configPath();
    if (!this.options.stuck([...agents], sensor.name, config, advice)) return;
    this.told.add(sensor.name);
    notes.markTold(sensor, all);
    this.options.log(
      advice ??
        `${sensor.name} stays at the emergency level: if it reads high, add it to machine.ignoredSensors in ${config}`,
    );
  }

  // Told when what it says changes in kind, never for a new value alone.
  private report(
    braking: PassedLimit | undefined,
    passed: PassedLimit | undefined,
    warning: string | undefined,
  ): void {
    let frozen: string | undefined;
    if (this.frozen.size > 0) {
      const any = [...this.frozen.keys()].some((key) => typeof key === 'number');
      frozen = any ? FROZEN : COMMANDS_FROZEN;
    }
    const emergency = this.emergency() !== undefined;
    if (passed) this.lastPassed = passed;
    const limit = passed ?? (emergency ? this.lastPassed : undefined);
    let next: Reported = warning ? { ...CALM, warning } : CALM;
    let reading = '';
    if (limit) {
      let agents: string | undefined;
      if (frozen) agents = frozen;
      else if (emergency && this.pausedInEmergency) agents = 'agents paused';
      const subject = limit.limit === 'sensor' ? limit.name : limit.limit;
      next = { severity: emergency ? 2 : 1, subject, agents, warning };
      reading = limitReading(limit);
    }
    const told = this.reported;
    if (this.settled(next)) return this.tell(next, reading);
    const latest = next.subject === told.subject ? reading : this.reading;
    // Said alone: the rest of what fell still has to last.
    const thawed = told.agents === FROZEN || told.agents === COMMANDS_FROZEN;
    if (thawed && !frozen) return this.tell({ ...told, agents: undefined }, latest);
    this.reading = latest;
    this.state = stateOf(told, latest);
  }

  private tell(told: Reported, reading: string): void {
    this.reported = told;
    this.reading = reading;
    this.differsSince = undefined;
    this.state = stateOf(told, reading);
    if (told.severity === 0) this.spared.clear();
    this.options.changed(this.state);
  }

  // What adds is told at once; what falls or goes only once it lasts.
  private settled(next: Reported): boolean {
    const told = this.reported;
    if (sameKind(next, told)) {
      this.differsSince = undefined;
      return false;
    }
    if (next.severity > told.severity) return true;
    const added =
      (next.agents !== undefined && next.agents !== told.agents) ||
      (next.warning !== undefined && next.warning !== told.warning);
    if (next.severity === told.severity && added) return true;
    this.differsSince ??= Date.now();
    return Date.now() - this.differsSince >= (this.options.holdMs ?? HOLD_MS);
  }
}

function stateOf({ severity, agents, warning }: Reported, reading: string) {
  if (severity === 0 && !warning) return undefined;
  const text = [agents, reading].filter(Boolean).join(' · ');
  return { text, ...(warning ? { warning } : {}) };
}
