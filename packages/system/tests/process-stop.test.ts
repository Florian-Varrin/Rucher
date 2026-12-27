import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { afterEach, expect, test } from 'vite-plus/test';
import {
  endProcesses,
  freezeProcesses,
  processMatches,
  processStart,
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
