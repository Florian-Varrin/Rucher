import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, expect, test } from 'vite-plus/test';
import {
  availableFromVmStat,
  createMachineMonitor,
  parsePs,
  PROCESS_MARK,
  processMatches,
  readSensors,
} from '../src/index.ts';
import { treeUsage } from '../src/process-usage.ts';

const cleanups: (() => void)[] = [];
afterEach(() => cleanups.splice(0).forEach((cleanup) => cleanup()));

function folder(files: Record<string, string | number> = {}) {
  const root = mkdtempSync(join(tmpdir(), 'machine-'));
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  write(root, files);
  return root;
}

function write(root: string, files: Record<string, string | number>) {
  for (const [path, value] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), `${value}\n`);
  }
}

function zone(index: number, type: string, temp: number, trips: [string, number][] = []) {
  const base = `class/thermal/thermal_zone${index}`;
  return Object.fromEntries([
    [`${base}/type`, type],
    [`${base}/temp`, temp],
    ...trips.flatMap(([kind, value], trip) => [
      [`${base}/trip_point_${trip}_type`, kind],
      [`${base}/trip_point_${trip}_temp`, value],
    ]),
  ]) as Record<string, string | number>;
}

function chip(index: number, name: string, temps: Record<string, string | number>) {
  const base = `class/hwmon/hwmon${index}`;
  return Object.fromEntries(
    Object.entries({ name, ...temps }).map(([file, value]) => [`${base}/${file}`, value]),
  );
}

const COMPUTER = {
  ...zone(0, 'board', 79_000, [
    ['critical', 90_000],
    ['hot', 89_900],
  ]),
  ...zone(1, 'bare', 20_000),
  ...zone(2, 'sensor-a', 51_050, [
    ['critical', 70_050],
    ['passive', 55_050],
  ]),
  ...zone(3, 'sensor-b', 62_050, [['critical', 100_050]]),
  ...zone(7, 'sensor-c', 1050, [['critical', 70_050]]),
  ...zone(10, 'sensor-d', 51_000, [['passive', -274_000]]),
  ...chip(2, 'board', { temp1_input: 79_000 }),
  ...chip(4, 'disk', {
    temp1_input: 35_850,
    temp1_crit: 75_850,
    temp1_label: 'Composite',
    temp2_input: 35_850,
    temp2_max: 65_261_850,
  }),
  ...chip(9, 'embedded', { temp1_input: 60_000, temp4_input: 0 }),
};

test('reads every sensor with a believable reading, with the limit it declares', async () => {
  expect(await readSensors(folder(COMPUTER))).toEqual([
    { id: 'thermal_zone0', name: 'board', temperature: 79, critical: 90 },
    { id: 'thermal_zone1', name: 'bare', temperature: 20 },
    { id: 'thermal_zone10', name: 'sensor-d', temperature: 51 },
    { id: 'thermal_zone2', name: 'sensor-a', temperature: 51.05, critical: 70.05 },
    { id: 'thermal_zone3', name: 'sensor-b', temperature: 62.05, critical: 100.05 },
    { id: 'hwmon4/temp1', name: 'disk Composite', temperature: 35.85, critical: 75.85 },
    { id: 'hwmon4/temp2', name: 'disk', temperature: 35.85 },
    { id: 'hwmon9/temp1', name: 'embedded', temperature: 60 },
  ]);
});

test('leaves out false readings and limits', async () => {
  const sys = folder({
    ...zone(0, 'cold', 1000, [['critical', 80_000]]),
    ...zone(1, 'absurd limit', 40_000, [['critical', -274_000]]),
    ...zone(2, 'burnt', 200_000, [['critical', 100_000]]),
    ...chip(0, 'broken', { temp1_input: '', temp1_crit: 90_000, temp2_crit: 90_000 }),
  });
  expect(await readSensors(sys)).toEqual([
    { id: 'thermal_zone1', name: 'absurd limit', temperature: 40 },
  ]);
});

test('a sensor shown as a zone and as a chip is read once', async () => {
  const sys = folder({
    ...zone(0, 'board', 50_000, [['critical', 90_000]]),
    ...chip(0, 'board', { temp1_input: 50_000, temp1_crit: 90_000 }),
  });
  expect(await readSensors(sys)).toHaveLength(1);
});

function machine(sys: Record<string, string | number> = {}) {
  const sysRoot = folder(sys);
  const procRoot = folder({
    stat: 'cpu  100 0 0 900 0 0 0 0 0 0',
    meminfo: 'MemTotal: 1000 kB\nMemFree: 10 kB\nMemAvailable: 250 kB',
  });
  const clock = { at: 0 };
  const monitor = createMachineMonitor({ procRoot, sysRoot, now: () => clock.at });
  const sample = (at: number) => {
    clock.at = at;
    return monitor.sample();
  };
  return { monitor, sysRoot, procRoot, sample };
}

test('reads processor and memory, and works with no sensor', async () => {
  const { monitor, procRoot, sample } = machine();
  await sample(0);
  expect(monitor.reading()).toMatchObject({
    memory: { total: 1_024_000, available: 256_000 },
    sensors: [],
  });
  expect(monitor.reading()!.cpu).toBeUndefined();
  write(procRoot, { stat: 'cpu  190 0 0 900 10 0 0 0 0 0' });
  await sample(5000);
  expect(monitor.reading()!.cpu).toBe(0.9);
});

test('counts for how long a sensor stays at a level or more', async () => {
  const { monitor, sysRoot, sample } = machine(COMPUTER);
  const board = 'class/thermal/thermal_zone0';
  const heat = (temp: number) => write(sysRoot, { [`${board}/temp`]: temp });
  await sample(0);
  heat(83_000);
  for (const at of [5000, 10_000, 15_000]) await sample(at);
  expect(monitor.aboveFor('thermal_zone0', 82)).toBe(10_000);
  expect(monitor.aboveFor('thermal_zone0', 86)).toBe(0);
  expect(monitor.aboveFor('thermal_zone3', 92)).toBe(0);
  heat(79_000);
  await sample(20_000);
  expect(monitor.aboveFor('thermal_zone0', 82)).toBe(0);
});

test('a gap in the readings starts the count again', async () => {
  const { monitor, sample } = machine(COMPUTER);
  for (const at of [0, 5000, 600_000, 605_000]) await sample(at);
  expect(monitor.aboveFor('thermal_zone0', 70)).toBe(5000);
});

test('a sensor that disappears is gone from the next reading', async () => {
  const { monitor, sysRoot, sample } = machine(COMPUTER);
  await sample(0);
  await sample(5000);
  expect(monitor.aboveFor('hwmon4/temp1', 30)).toBe(5000);
  rmSync(join(sysRoot, 'class/hwmon/hwmon4'), { recursive: true });
  for (const at of [10_000, 15_000, 20_000]) await sample(at);
  expect(monitor.reading()!.sensors.map(({ id }) => id)).not.toContain('hwmon4/temp1');
  // Still within three intervals of its last reading.
  expect(monitor.aboveFor('hwmon4/temp1', 30)).toBe(5000);
  await sample(25_000);
  expect(monitor.aboveFor('hwmon4/temp1', 30)).toBe(0);
});

test('one missed reading of a sensor does not restart its count', async () => {
  const { monitor, sysRoot, sample } = machine(COMPUTER);
  const temp = join(sysRoot, 'class/thermal/thermal_zone0/temp');
  await sample(0);
  await sample(5000);
  rmSync(temp);
  await sample(10_000);
  writeFileSync(temp, '79000\n');
  await sample(15_000);
  expect(monitor.aboveFor('thermal_zone0', 70)).toBe(15_000);
});

test('a clock set back starts the count again, never below zero', async () => {
  const { monitor, sample } = machine(COMPUTER);
  for (const at of [3_600_000, 3_605_000, 3_610_000]) await sample(at);
  await sample(15_000);
  expect(monitor.aboveFor('thermal_zone0', 70)).toBe(0);
  await sample(20_000);
  expect(monitor.aboveFor('thermal_zone0', 70)).toBe(5000);
  expect(monitor.heldFor(() => true)).toBe(5000);
});

test('readings a moment apart keep the processor use', async () => {
  const { monitor, procRoot, sample } = machine();
  const busy = (ticks: number, idle: number) =>
    write(procRoot, {
      stat: `cpu  ${ticks} 0 0 ${idle} 0 0 0 0 0 0`,
      ...processFiles({ pid: 10, parent: 1, ticks: [ticks], mark: 'm' }),
    });
  monitor.track(owner, 'm', 10);
  busy(100, 900);
  await sample(0);
  busy(600, 900);
  await sample(5000);
  busy(600, 901);
  await sample(5004);
  expect(monitor.reading()!.cpu).toBe(1);
  expect(monitor.usage()[0]!.cpu).toBe(1);
  busy(850, 1150);
  await sample(10_000);
  expect(monitor.reading()!.cpu).toBe(0.5);
  expect(monitor.usage()[0]!.cpu).toBe(0.5);
});

test('a root gone before it was seen leaves its pid to others', async () => {
  const { monitor, procRoot, sample } = machine();
  write(procRoot, processFiles({ pid: 10, parent: 1, mark: 'old' }));
  monitor.track(owner, 'old', 10);
  await sample(0);
  // Resumed, and dead before the next reading.
  monitor.track(owner, 'new', 50);
  await sample(5000);
  write(procRoot, {
    ...processFiles({ pid: 50, parent: 1 }),
    ...processFiles({ pid: 51, parent: 50 }),
  });
  await sample(10_000);
  expect(monitor.usage()[0]!.processes.map(({ pid }) => pid)).toEqual([10]);
});

interface Fake {
  pid: number;
  parent: number;
  // utime, stime, cutime, cstime in ticks.
  ticks?: number[];
  start?: number;
  anonymous?: number;
  swapped?: number;
  mark?: string;
  name?: string;
}

function processFiles({ pid, parent, ticks = [], start = pid, name = 'x', ...rest }: Fake) {
  const times = [0, 1, 2, 3].map((index) => ticks[index] ?? 0).join(' ');
  return {
    [`${pid}/stat`]: `${pid} (${name}) S ${parent} 0 0 0 0 0 0 0 0 0 ${times} 20 0 1 0 ${start} 0`,
    [`${pid}/status`]: `Name:\t${name}\nRssAnon:\t    ${rest.anonymous ?? 1} kB\nVmSwap:\t ${rest.swapped ?? 0} kB`,
    [`${pid}/environ`]: rest.mark ? `A=1\0${PROCESS_MARK}=${rest.mark}\0` : 'A=1\0',
  };
}

const owner = { session: 's1', agent: 3 };

test('counts a tree whole, detached processes included, and each processor second once', async () => {
  const { monitor, procRoot, sample } = machine();
  write(procRoot, {
    ...processFiles({ pid: 1, parent: 0 }),
    ...processFiles({ pid: 10, parent: 1, ticks: [100], mark: 'm', name: 'a (b) c' }),
    ...processFiles({ pid: 11, parent: 10, ticks: [200], anonymous: 0, swapped: 1 }),
    // Left its tree: only the mark ties it to the agent.
    ...processFiles({ pid: 20, parent: 1, mark: 'm' }),
    ...processFiles({ pid: 21, parent: 20 }),
    ...processFiles({ pid: 30, parent: 1, mark: 'other' }),
  });
  monitor.track(owner, 'm', 10);
  await sample(0);
  expect(monitor.usage()).toMatchObject([{ owner, memory: 4096 }]);
  expect(monitor.usage()[0]!.cpu).toBeUndefined();
  expect(
    monitor
      .usage()[0]!
      .processes.map(({ pid }) => pid)
      .sort((a, b) => a - b),
  ).toEqual([10, 11, 20, 21]);

  // 11 ran 3 s more, ended, and 10 waited for it: its whole time is now 10's.
  rmSync(join(procRoot, '11'), { recursive: true });
  write(procRoot, processFiles({ pid: 10, parent: 1, ticks: [100, 0, 500], mark: 'm' }));
  await sample(5000);
  expect(monitor.usage()[0]!.cpu).toBeCloseTo(0.6);
});

test('keeps what a stopped agent left running, then forgets the owner', async () => {
  const { monitor, procRoot, sample } = machine();
  write(procRoot, {
    ...processFiles({ pid: 10, parent: 1, mark: 'm' }),
    ...processFiles({ pid: 11, parent: 10 }),
  });
  monitor.track(owner, 'm', 10);
  await sample(0);
  rmSync(join(procRoot, '10'), { recursive: true });
  write(procRoot, processFiles({ pid: 11, parent: 1 }));
  await sample(5000);
  expect(monitor.usage()[0]!.processes.map(({ pid }) => pid)).toEqual([11]);
  // The root's pid taken by another process is not the agent's.
  rmSync(join(procRoot, '11'), { recursive: true });
  write(procRoot, processFiles({ pid: 10, parent: 1, start: 999 }));
  await sample(10_000);
  expect(monitor.usage()).toEqual([]);
});

test('a child ending takes nothing off the use where times are its own only', () => {
  const state = { roots: new Map([['m', 10]]), seen: new Map() };
  const table = (lines: string[]) => parsePs(lines.join('\n'));
  const start = 'Thu Dec 24 13:36:12 2026';
  treeUsage(
    state,
    table([`10 1 1 0:00.00 ${start}`, `11 10 1 1:40.00 ${start}`, `12 10 1 0:00.00 ${start}`]),
    0,
  );
  const usage = treeUsage(
    state,
    table([`10 1 1 0:00.00 ${start}`, `12 10 1 0:05.00 ${start}`]),
    5000,
  );
  expect(usage!.cpu).toBe(1);
});

test('parses ps and vm_stat where there is no /proc', () => {
  const [row] = parsePs('  42     1  2048 1-02:03:04.50 Thu Dec 24 13:36:12 2026\n');
  expect(row).toMatchObject({
    pid: 42,
    parent: 1,
    time: 93_784.5,
    start: 'Thu Dec 24 13:36:12 2026',
  });
  expect(row!.memory()).toBe(2_097_152);
  const output = [
    'Mach Virtual Memory Statistics: (page size of 16384 bytes)',
    'Pages free:                               10.',
    'Pages active:                            500.',
    'Pages inactive:                           20.',
    'Pages purgeable:                           2.',
  ].join('\n');
  expect(availableFromVmStat(output)).toBe(32 * 16_384);
});

test.runIf(process.platform === 'linux')(
  'a real tree with a detached child is counted whole',
  async () => {
    const mark = 'machine-test';
    // The middle process ends at once, so the sleeper is no descendant of the root any more.
    const script = `
      const { spawn } = require('node:child_process');
      const sleep = 'setTimeout(() => {}, 30000)';
      const detach = "const c = require('node:child_process').spawn(process.execPath, ['-e', '" + sleep + "'], { detached: true, stdio: 'ignore' }); c.unref(); process.stdout.write(String(c.pid))";
      const child = spawn(process.execPath, ['-e', sleep]);
      const middle = spawn(process.execPath, ['-e', detach]);
      let detached = '';
      middle.stdout.on('data', (data) => (detached += data));
      middle.on('close', () => console.log(child.pid + ' ' + detached.trim()));
      process.on('SIGTERM', () => { child.kill(); process.exit(); });
      setTimeout(() => {}, 30000);
    `;
    const root = spawn(process.execPath, ['-e', script], {
      env: { ...process.env, [PROCESS_MARK]: mark },
      stdio: ['ignore', 'pipe', 'inherit'],
    });
    const pids = await new Promise<number[]>((resolve) => {
      root.stdout.once('data', (data) => resolve(String(data).trim().split(' ').map(Number)));
    });
    cleanups.push(() => {
      for (const pid of [...pids, root.pid!]) {
        try {
          process.kill(pid);
        } catch {
          // Already gone.
        }
      }
    });
    const monitor = createMachineMonitor({ sysRoot: folder() });
    monitor.track(owner, mark, root.pid!);
    await monitor.sample();
    const [usage] = monitor.usage();
    expect(usage!.processes.map(({ pid }) => pid).sort((a, b) => a - b)).toEqual(
      [root.pid!, ...pids].sort((a, b) => a - b),
    );
    expect(usage!.memory).toBeGreaterThan(0);
    for (const { pid, start } of usage!.processes) expect(processMatches(pid, start)).toBe(true);
  },
);

test('tells its listeners of each reading, processes included', async () => {
  const { monitor, procRoot, sample } = machine();
  write(procRoot, processFiles({ pid: 10, parent: 1, mark: 'm' }));
  monitor.track(owner, 'm', 10);
  const seen: number[] = [];
  const off = monitor.onReading(() => seen.push(monitor.usage().length));
  await sample(0);
  off();
  await sample(5000);
  expect(seen).toEqual([1]);
});
