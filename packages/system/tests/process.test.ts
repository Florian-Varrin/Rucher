import { spawnSync } from 'node:child_process';
import { expect, test } from 'vite-plus/test';
import { processAlive, processMatches, processStart } from '../src/index.ts';

function deadProcessId(): number {
  return spawnSync('true').pid;
}

test('a running process is alive with a stable start stamp, a finished one is neither', () => {
  const start = processStart(process.pid);
  expect(processAlive(process.pid)).toBe(true);
  expect(start).toEqual(expect.any(String));
  expect(processStart(process.pid)).toBe(start);
  expect(processMatches(process.pid, start!)).toBe(true);
  expect(processMatches(process.pid, `${start}-other`)).toBe(false);

  const dead = deadProcessId();
  expect(processAlive(dead)).toBe(false);
  expect(processStart(dead)).toBeNull();
});

test.runIf(process.platform === 'linux')(
  'a clock set while a process runs does not make it another process',
  () => {
    const [boot, ticks] = processStart(process.pid)!.split('+').map(Number) as [number, number];
    expect(processMatches(process.pid, `${boot - 1}+${ticks}`)).toBe(true);
    expect(processMatches(process.pid, `${boot + 60}+${ticks}`)).toBe(true);
    expect(processMatches(process.pid, `${boot - 61}+${ticks}`)).toBe(false);
    expect(processMatches(process.pid, `${boot}+${ticks + 1}`)).toBe(false);
  },
);
