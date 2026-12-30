import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import {
  followedSensors,
  machineConfig,
  type MachineSettings,
  type SurvivedBy,
} from '@rucher/core';
import {
  MACHINE_INTERVAL_MS,
  type MachineReading,
  rucherPaths,
  type SensorReading,
} from '@rucher/system';
import { type Boot, rebootedSince } from './agent-stops.ts';

// From so many times past its declared emergency level with no shutdown, a sensor is trusted.
export const TRUSTED_TIMES = 3;
// Back past the level this soon, it is the same time.
const RECUR_MS = 3 * 60_000;
// Readings a moment apart show one value, not a value that lasts.
const MIN_HELD_MS = 1000;
// As the monitor: nothing is known of a longer gap.
const GAP_MS = 3 * MACHINE_INTERVAL_MS;

export interface SensorNote {
  // The critical point then declared: another one is another sensor, or other drivers.
  declared: number;
  // The declared emergency level passed.
  level: number;
  times: number;
  // The highest held for as long as the emergency takes to start.
  survived?: number;
  // The time under way, until the sensor stays below the level.
  pass?: { at: number; sustained?: number };
  // Kept by id, another sensor bearing the name: ids move at a reboot.
  shared?: boolean;
  // The sessions were told it holds them back.
  told?: boolean;
}

interface Saved extends Boot {
  sensors: Record<string, SensorNote>;
}

const degrees = (value: unknown) => value === undefined || Number.isFinite(value);

function sound(note: SensorNote): boolean {
  return (
    Number.isFinite(note.declared) &&
    Number.isFinite(note.level) &&
    Number.isInteger(note.times) &&
    degrees(note.survived) &&
    (note.pass === undefined || Number.isFinite(note.pass.at))
  );
}

export interface SensorNotesOptions {
  env: NodeJS.ProcessEnv;
  boot: Boot;
  log: (line: string) => void;
  recurMs?: number | undefined;
}

/**
 * How often each sensor passed its declared emergency level without the computer shutting down,
 * kept across restarts. Whatever cannot be read or written leaves the declared limit in force.
 */
export class SensorNotes {
  private readonly notes = new Map<string, SensorNote>();
  private readonly path: string;
  // The latest readings past the level, as far back as a value must last.
  private readonly runs = new Map<string, { at: number; temperature: number }[]>();
  private readonly shared = new Set<string>();
  private written = '';
  private unsaved = false;

  constructor(private readonly options: SensorNotesOptions) {
    this.path = join(rucherPaths(options.env).state, 'sensors.json');
    try {
      const saved = JSON.parse(readFileSync(this.path, 'utf8')) as Saved;
      const rebooted = rebootedSince(saved, options.boot);
      for (const [key, note] of Object.entries(saved.sensors)) {
        // The computer went down while this sensor was past its level.
        if (sound(note) && !(rebooted && (note.pass || note.shared))) this.notes.set(key, note);
      }
    } catch {
      return;
    }
    this.save();
  }

  readonly survived: SurvivedBy = (sensor, all) => {
    const note = this.of(sensor, all);
    if (!note || note.times < TRUSTED_TIMES || this.unsaved) return undefined;
    return machineConfig(this.options.env).unloaded ? undefined : note.survived;
  };

  /** What names a sensor: its name, unless another has borne it since the server started. */
  key(sensor: SensorReading, all: readonly SensorReading[]): string {
    if (all.some((other) => other.id !== sensor.id && other.name === sensor.name)) {
      this.shared.add(sensor.name);
    }
    return this.shared.has(sensor.name) ? sensor.id : sensor.name;
  }

  sharesName(sensor: SensorReading, all: readonly SensorReading[]): boolean {
    return this.key(sensor, all) !== sensor.name;
  }

  of(sensor: SensorReading, all: readonly SensorReading[]): SensorNote | undefined {
    const note = this.notes.get(this.key(sensor, all));
    return note && note.declared === sensor.critical ? note : undefined;
  }

  markTold(sensor: SensorReading, all: readonly SensorReading[]): void {
    const note = this.of(sensor, all);
    if (!note) return;
    note.told = true;
    this.save();
  }

  note({ at, sensors }: MachineReading, settings: MachineSettings): void {
    // Under a name now shared, nothing tells which sensor was noted.
    for (const sensor of sensors) {
      if (this.sharesName(sensor, sensors)) this.notes.delete(sensor.name);
    }
    for (const sensor of followedSensors(sensors, settings.ignoredSensors)) {
      const { critical, temperature } = sensor;
      if (critical === undefined) continue;
      const key = this.key(sensor, sensors);
      let note = this.notes.get(key);
      if (note && note.declared !== critical) {
        this.notes.delete(key);
        note = undefined;
      }
      const level = critical - settings.brake.margin;
      if (temperature >= level) {
        note ??= {
          declared: critical,
          level,
          times: 0,
          ...(key === sensor.name ? {} : { shared: true }),
        };
        this.notes.set(key, note);
        note.level = level;
        const pass = (note.pass ??= { at });
        const held = this.held(key, { at, temperature }, settings.brake.seconds * 1000);
        if (held !== undefined) pass.sustained = Math.max(pass.sustained ?? 0, held);
        pass.at = at;
        continue;
      }
      this.runs.delete(key);
      if (note?.pass && at - note.pass.at >= (this.options.recurMs ?? RECUR_MS)) {
        if (note.pass.sustained !== undefined) {
          note.times += 1;
          note.survived = Math.max(note.survived ?? 0, note.pass.sustained);
        }
        delete note.pass;
        if (note.times === 0) this.notes.delete(key);
      }
    }
    this.save();
  }

  // What the sensor has stayed at or over for `lasting` milliseconds, if it has.
  private held(
    key: string,
    reading: { at: number; temperature: number },
    lasting: number,
  ): number | undefined {
    const span = Math.max(lasting, MIN_HELD_MS);
    let run = this.runs.get(key) ?? [];
    const last = run.at(-1);
    if (last && (reading.at < last.at || reading.at - last.at > GAP_MS)) run = [];
    run.push(reading);
    while (run.length > 1 && reading.at - run[1]!.at >= span) run.shift();
    this.runs.set(key, run);
    if (reading.at - run[0]!.at < span) return undefined;
    return Math.min(...run.map(({ temperature }) => temperature));
  }

  // Written at once: the computer may lose power while a sensor is past its level.
  private save(): void {
    const saved: Saved = { ...this.options.boot, sensors: Object.fromEntries(this.notes) };
    const text = JSON.stringify(saved);
    if (text === this.written && !this.unsaved) return;
    try {
      mkdirSync(dirname(this.path), { recursive: true, mode: 0o700 });
      writeFileSync(`${this.path}.tmp`, text, { mode: 0o600, flush: true });
      renameSync(`${this.path}.tmp`, this.path);
      this.written = text;
      this.unsaved = false;
    } catch (error) {
      if (!this.unsaved) this.options.log(`sensors not noted: ${(error as Error).message}`);
      this.unsaved = true;
      this.discard();
    }
  }

  // An older file would keep trusting a sensor the computer may now shut down over.
  private discard(): void {
    try {
      rmSync(this.path, { force: true });
    } catch (error) {
      this.options.log(`sensors not discarded: ${(error as Error).message}`);
    }
  }
}
