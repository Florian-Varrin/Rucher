import { readdir, readFile } from 'node:fs/promises';
import { availableParallelism, cpus, freemem, totalmem } from 'node:os';
import { join } from 'node:path';
import { runAsync } from './run.ts';

export interface SensorReading {
  // Stable while the machine stays up.
  id: string;
  name: string;
  // Both in °C; the critical point is the sensor's own, absent when it declares no usable one.
  temperature: number;
  critical?: number;
}

export interface CpuTimes {
  busy: number;
  total: number;
}

export interface MemoryReading {
  // Bytes.
  total: number;
  available: number;
}

export interface MachineRoots {
  procRoot: string;
  sysRoot: string;
  platform: NodeJS.Platform;
}

// Outside these ranges a driver reports a placeholder: -274, or 1 °C on a running machine.
const TEMPERATURE = { min: 5, max: 150 };
const CRITICAL = { min: 40, max: 150 };

async function text(path: string): Promise<string | undefined> {
  try {
    return (await readFile(path, 'utf8')).trim();
  } catch {
    return undefined;
  }
}

async function names(path: string, pattern: RegExp): Promise<string[]> {
  try {
    return (await readdir(path)).filter((name) => pattern.test(name)).sort();
  } catch {
    return [];
  }
}

async function degrees(path: string, range: typeof TEMPERATURE): Promise<number | undefined> {
  const raw = await text(path);
  if (!raw) return undefined;
  const value = Number(raw) / 1000;
  return value > range.min && value <= range.max ? value : undefined;
}

async function zoneSensor(folder: string, id: string): Promise<SensorReading | undefined> {
  const criticals: number[] = [];
  for (const file of await names(folder, /^trip_point_\d+_type$/)) {
    if ((await text(join(folder, file))) !== 'critical') continue;
    const value = await degrees(join(folder, file.replace(/type$/, 'temp')), CRITICAL);
    if (value !== undefined) criticals.push(value);
  }
  const temperature = await degrees(join(folder, 'temp'), TEMPERATURE);
  if (temperature === undefined) return undefined;
  const name = (await text(join(folder, 'type'))) ?? id;
  const critical = criticals.length > 0 ? { critical: Math.min(...criticals) } : {};
  return { id, name, temperature, ...critical };
}

async function chipSensors(folder: string, chip: string): Promise<SensorReading[]> {
  const name = (await text(join(folder, 'name'))) ?? chip;
  const sensors: SensorReading[] = [];
  for (const file of await names(folder, /^temp\d+_input$/)) {
    const prefix = file.slice(0, -'_input'.length);
    const temperature = await degrees(join(folder, file), TEMPERATURE);
    if (temperature === undefined) continue;
    const critical = await degrees(join(folder, `${prefix}_crit`), CRITICAL);
    const label = await text(join(folder, `${prefix}_label`));
    sensors.push({
      id: `${chip}/${prefix}`,
      name: label ? `${name} ${label}` : name,
      temperature,
      ...(critical === undefined ? {} : { critical }),
    });
  }
  return sensors;
}

/** Every sensor with a believable temperature, with its critical point when it declares one. */
export async function readSensors(sysRoot: string): Promise<SensorReading[]> {
  const thermal = join(sysRoot, 'class', 'thermal');
  const hwmon = join(sysRoot, 'class', 'hwmon');
  const zones = (
    await Promise.all(
      (await names(thermal, /^thermal_zone\d+$/)).map((id) => zoneSensor(join(thermal, id), id)),
    )
  ).filter((sensor) => sensor !== undefined);
  const chips = (
    await Promise.all(
      (await names(hwmon, /^hwmon\d+$/)).map((id) => chipSensors(join(hwmon, id), id)),
    )
  ).flat();
  // A thermal zone may show up again as a chip.
  const twice = (chip: SensorReading) =>
    zones.some(
      (zone) =>
        zone.name === chip.name && (chip.critical === undefined || zone.critical === chip.critical),
    );
  return [...zones, ...chips.filter((chip) => !twice(chip))];
}

/** Time spent by all processors since boot, to compare with an earlier read. */
export async function readCpuTimes({ procRoot }: MachineRoots): Promise<CpuTimes> {
  const line = /^cpu +(.*)$/m.exec((await text(join(procRoot, 'stat'))) ?? '')?.[1];
  if (line) {
    // user nice system idle iowait irq softirq steal; guest time is already in user.
    const ticks = line.split(/ +/).slice(0, 8).map(Number);
    const total = ticks.reduce((sum, value) => sum + value, 0);
    return { total, busy: total - (ticks[3] ?? 0) - (ticks[4] ?? 0) };
  }
  let busy = 0;
  let total = 0;
  for (const { times } of cpus()) {
    const used = times.user + times.nice + times.sys + times.irq;
    busy += used;
    total += used + times.idle;
  }
  return { busy, total };
}

// macOS counts as free only the pages nothing holds, far less than what a program can get.
export function availableFromVmStat(output: string): number | undefined {
  const size = Number(/page size of (\d+) bytes/.exec(output)?.[1]);
  const pages = ['free', 'inactive', 'speculative', 'purgeable'].map((kind) =>
    Number(new RegExp(`^Pages ${kind}: +(\\d+)`, 'm').exec(output)?.[1] ?? 0),
  );
  const sum = pages.reduce((total, value) => total + value, 0);
  return size && sum ? size * sum : undefined;
}

export async function readMemory({ procRoot, platform }: MachineRoots): Promise<MemoryReading> {
  const info = (await text(join(procRoot, 'meminfo'))) ?? '';
  const field = (name: string) => {
    const kilobytes = new RegExp(`^${name}: +(\\d+) kB$`, 'm').exec(info)?.[1];
    return kilobytes === undefined ? undefined : Number(kilobytes) * 1024;
  };
  const total = field('MemTotal');
  const available = field('MemAvailable');
  if (total !== undefined && available !== undefined) return { total, available };
  if (platform === 'darwin') {
    const result = await runAsync('vm_stat');
    const pages = availableFromVmStat(result.stdout.toString());
    if (pages !== undefined) return { total: totalmem(), available: pages };
  }
  return { total: totalmem(), available: freemem() };
}

export function processors(): number {
  return availableParallelism();
}

/** What the computer has: processor threads, and bytes of memory. */
export function machineSize(): { processors: number; memory: number } {
  return { processors: processors(), memory: totalmem() };
}
