import {
  type Carnet,
  followsOn,
  machineConfig,
  nearHeatFor,
  overOffered,
  RAISE_WAITED_MS,
  RAISE_WINDOW_MS,
  raiseTarget,
  readSize,
  roomSettings,
  type SpareWaitInput,
  spareLoad,
  STRAIN_AFTER_MS,
  STRAIN_BEFORE_MS,
  type SurvivedBy,
} from '@rucher/core';
import type { MachineMonitor } from '@rucher/system';
import type { Room } from './room.ts';

const WRITE_MS = 60_000;

// Its end in milliseconds since the epoch.
type Stretch = Omit<SpareWaitInput, 'at'> & { at: number };

export interface RaiseProposerOptions {
  env: NodeJS.ProcessEnv;
  machine: MachineMonitor;
  room: Pick<Room, 'shortOfPoints'>;
  carnet: () => Pick<Carnet, 'loadJournal' | 'raiseProposals'>;
  survived?: SurvivedBy | undefined;
  now?: () => number;
  log: (line: string) => void;
}

/**
 * Adds up the time agents and commands wait for points while the machine has plenty left, and
 * proposes a higher limit once it is long. It never writes the config.
 */
export class RaiseProposer {
  // Not known to be of no use yet: a pause may still follow.
  private pending: Stretch[] = [];
  // An earlier server may just have paused something.
  private strainedAt: number;
  private readAt: number | undefined;
  private writtenAt: number;

  constructor(private readonly options: RaiseProposerOptions) {
    this.strainedAt = this.now();
    this.writtenAt = this.now();
  }

  /** The machine had to pause or freeze something. */
  strained(): void {
    this.strainedAt = this.now();
    this.forgetSince(this.strainedAt - STRAIN_AFTER_MS);
  }

  /** The machine was read, and the room has followed it. */
  read(): void {
    try {
      this.follow();
    } catch (error) {
      this.options.log(`waits for points not followed: ${(error as Error).message}`);
    }
  }

  private follow(): void {
    const { env, machine, room, survived } = this.options;
    const now = this.now();
    const last = this.readAt;
    // The limit is not known before the machine is read, nor while no config has loaded.
    const known = readSize(machine) !== undefined && !machineConfig(env).unloaded;
    this.readAt = known ? now : undefined;
    if (!known) return;
    const settings = roomSettings(env, machine);
    const limit = this.options.carnet().raiseProposals.noteLimit(settings.points);
    if (limit.changed) this.pending = [];
    const near = nearHeatFor(machine, settings, survived);
    if (near !== undefined) this.forgetSince(now - near);
    const load = near === undefined ? spareLoad(machine) : undefined;
    const calm = last !== undefined && last - this.strainedAt >= STRAIN_BEFORE_MS;
    // Since the last reading, part of a wait may have been under the limit before.
    if (load && calm && !limit.changed && followsOn(last, now)) {
      for (const { session, since } of room.shortOfPoints()) {
        const waited = now - Math.max(last, since);
        if (waited <= 0) continue;
        this.pending.push({ at: now, session, points: settings.points, waited, ...load });
      }
    }
    if (now - this.writtenAt < WRITE_MS) return;
    this.writtenAt = now;
    const settled = now - Math.max(STRAIN_AFTER_MS, settings.close.seconds * 1000);
    this.propose(settings, this.write(settled), Date.parse(limit.at), now);
  }

  private forgetSince(time: number): void {
    this.pending = this.pending.filter(({ at }) => at <= time);
  }

  // Returns the sessions that waited.
  private write(until: number): string[] {
    const settled = this.pending.filter(({ at }) => at <= until);
    if (settled.length === 0) return [];
    const sums = new Map<string, Stretch>();
    for (const one of settled) {
      const key = `${one.points}/${one.session}`;
      const sum = sums.get(key);
      sums.set(key, {
        ...one,
        waited: one.waited + (sum?.waited ?? 0),
        cpu: Math.max(one.cpu, sum?.cpu ?? 0),
        memory: Math.min(one.memory, sum?.memory ?? 1),
      });
    }
    this.options
      .carnet()
      .loadJournal.addSpareWaits(
        [...sums.values()].map((sum) => ({ ...sum, at: new Date(sum.at).toISOString() })),
      );
    this.pending = this.pending.filter(({ at }) => at > until);
    return [...new Set(settled.map(({ session }) => session))];
  }

  private propose(
    { points, computed }: { points: number; computed: number },
    waiting: readonly string[],
    limitSince: number,
    now: number,
  ): void {
    const { loadJournal, raiseProposals } = this.options.carnet();
    const last = raiseProposals.last();
    if (last?.answer === null) {
      // About another limit than the present one, or over what may be offered.
      if (last.from !== points || overOffered(last, computed)) raiseProposals.drop(last.id);
      else if (waiting.some((session) => !last.sessions.includes(session))) {
        raiseProposals.askIn(last.id, [...new Set([...last.sessions, ...waiting])]);
      }
      return;
    }
    const answered = last ? Date.parse(last.answeredAt!) : -Infinity;
    if (last?.answer === 'refused' && now - answered < RAISE_WINDOW_MS) return;
    // What was waited before an answer was already asked about.
    const since = new Date(Math.max(now - RAISE_WINDOW_MS, answered, limitSince)).toISOString();
    const spare = loadJournal.spareWaits(since, points);
    if (!spare || spare.waited <= RAISE_WAITED_MS) return;
    const to = raiseTarget(points, computed);
    if (to === undefined) return;
    raiseProposals.add({ ...spare, from: points, to });
    this.options.log(`raising machine.points from ${points} to ${to} proposed`);
  }

  private now(): number {
    return this.options.now?.() ?? Date.now();
  }
}
