import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test } from 'vite-plus/test';
import {
  createMachineMonitor,
  endMarked,
  endProcesses,
  freezeProcesses,
  PROCESS_MARK,
  processAlive,
  processMatches,
  processStart,
  signalProcess,
  thawProcesses,
} from '../src/index.ts';

const linux = test.runIf(process.platform === 'linux');
const kills: (() => void)[] = [];

afterEach(() => {
  for (const kill of kills.splice(0)) kill();
});

async function program(script: string) {
  const child = spawn(process.execPath, ['-e', `${script}; console.log('up')`], {
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  kills.push(() => void child.kill('SIGKILL'));
  await new Promise((resolve) => child.stdout.once('data', resolve));
  return { pid: child.pid!, start: processStart(child.pid!)! };
}

const stateOf = (pid: number) => /\) (\w) /.exec(readFileSync(`/proc/${pid}/stat`, 'utf8'))![1];

linux('a process is stopped where it is, then runs again', async () => {
  const one = await program('setInterval(() => {}, 1000)');
  expect(freezeProcesses([one])).toEqual([one]);
  await expect.poll(() => stateOf(one.pid)).toBe('T');
  thawProcesses([one]);
  await expect.poll(() => stateOf(one.pid)).not.toBe('T');
});

linux('one that ignores the request to end is killed, stopped or not', async () => {
  const deaf = await program("process.on('SIGTERM', () => {}); setInterval(() => {}, 1000)");
  const held = await program('setInterval(() => {}, 1000)');
  freezeProcesses([held]);
  await endProcesses([deaf, held], 200);
  await expect.poll(() => processMatches(deaf.pid, deaf.start)).toBe(false);
  await expect.poll(() => processMatches(held.pid, held.start)).toBe(false);
});

linux(
  'neither this process nor those above it are signalled, nor a number used again',
  async () => {
    const self = { pid: process.pid, start: processStart(process.pid)! };
    const parent = { pid: process.ppid, start: processStart(process.ppid)! };
    expect(freezeProcesses([self, parent])).toEqual([]);
    const other = await program('setInterval(() => {}, 1000)');
    expect(freezeProcesses([{ pid: other.pid, start: `${other.start}0` }])).toEqual([]);
  },
);

// A marked shell in its own session and a program it started, which has no mark of its own.
async function unmarked(mark: string) {
  const shell = spawn('sh', ['-c', 'env -i sleep 30 >/dev/null & echo $!; read line'], {
    detached: true,
    env: { ...process.env, [PROCESS_MARK]: mark },
    stdio: ['pipe', 'pipe', 'ignore'],
  });
  kills.push(() => void shell.kill('SIGKILL'));
  const child = await new Promise<number>((resolve) =>
    shell.stdout.once('data', (data) => resolve(Number(String(data)))),
  );
  const start = processStart(child)!;
  kills.push(() => void signalProcess({ pid: child, start }, 'SIGKILL'));
  return { shell, child };
}

linux('a program with no mark is ended with the marked one that started it', async () => {
  const mark = randomUUID();
  const { child } = await unmarked(mark);
  await endMarked(mark);
  await expect.poll(() => processAlive(child)).toBe(false);
});

linux('one that lost its mark and its parent is counted, then ended, with its owner', async () => {
  const mark = randomUUID();
  const { shell, child } = await unmarked(mark);
  const monitor = createMachineMonitor({ sysRoot: mkdtempSync(join(tmpdir(), 'stop-')) });
  monitor.track({ session: 's1', agent: 3 }, mark, shell.pid!);
  await monitor.sample();
  const ended = new Promise((resolve) => shell.once('exit', resolve));
  shell.stdin.end();
  await ended;
  await monitor.sample();
  const [usage] = monitor.usage();
  expect(usage!.processes.map(({ pid }) => pid)).toEqual([child]);
  await endProcesses(usage!.processes);
  await expect.poll(() => processAlive(child)).toBe(false);
});
