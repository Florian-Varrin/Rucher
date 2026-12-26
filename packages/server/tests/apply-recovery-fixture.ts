import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect } from 'vite-plus/test';
import {
  files,
  type Fixture,
  git,
  indexBytes,
  makeFixture,
  mark,
  put,
  status,
} from '../../core/tests/apply-fixture.ts';
import { startServer } from '../src/index.ts';
import { fakeHarness } from './fake-harness.ts';
import { roomy } from './roomy.ts';

export const fixtures: Fixture[] = [];
export function disposeFixtures(): void {
  for (const made of fixtures.splice(0)) made.dispose();
}

// What `rucher server run` does at start, on the fixture's home.
export async function serverStart(f: Fixture): Promise<void> {
  const server = await startServer({
    env: f.env,
    version: '0.0.0-test',
    harness: () => fakeHarness(),
    history: () => Promise.resolve({ messages: [], start: 0, total: 0 }),
    socketPath: join(f.root, 'run', 'server.sock'),
    idleMinutes: 0,
    decider: roomy,
    log: { path: join(f.root, 'server.log'), write: () => undefined },
  });
  await server.stop();
}

const child = fileURLToPath(new URL('./apply-crash-child.ts', import.meta.url));

export function runKilled(f: Fixture, script: string, ...args: string[]): void {
  f.wrapGit(script);
  const run = spawnSync(
    process.execPath,
    ['--experimental-transform-types', '--conditions=development', child, ...args],
    { env: f.env, encoding: 'utf8' },
  );
  f.env.PATH = process.env.PATH;
  expect(run.signal).toBe('SIGKILL');
}

/** Applies in another process, which the wrapped git kills. */
export async function killedApply(script: string, check?: string) {
  const f = makeFixture();
  fixtures.push(f);
  const w = f.agent('one');
  mark(w, 'mod.txt', 3, 'A');
  mark(w, 'other.txt', 3, 'A');
  put(w, 'new', 'n\n');
  mark(f.repo, 'mod.txt', 30, 'USER');
  if (check) f.check(check);
  const before = { files: files(f.repo), index: indexBytes(f.repo), status: status(f.repo) };
  const [entry] = await f.queue('one');
  runKilled(f, script, String(entry!.id));
  const carnet = f.store.workspace('shop');
  expect(carnet.applies.locks()).toMatchObject([{ repo: f.repo, applyId: entry!.id }]);
  expect(carnet.applies.get(entry!.id)!.state).toBe('applying');
  return { f, before, carnet, id: entry!.id };
}

/** Two entries applied on top of the user's own staged and unstaged work. */
export async function stacked(repoNames?: string[]) {
  const f = makeFixture(repoNames);
  fixtures.push(f);
  const one = f.integrated('one');
  mark(one, 'mod.txt', 3, 'ONE');
  await f.apply('one');
  const two = f.integrated('two');
  put(two, 'new-two', '2\n');
  await f.apply('two');
  mark(f.repo, 'user.txt', 2, 'STAGED');
  git(f.repo, 'add', 'user.txt');
  mark(f.repo, 'user.txt', 30, 'UNSTAGED');
  const before = {
    head: git(f.repo, 'rev-parse', 'HEAD'),
    files: files(f.repo),
    index: indexBytes(f.repo),
    status: status(f.repo),
    staged: git(f.repo, 'diff', '--cached'),
  };
  return { f, before, worktrees: [one, two], carnet: f.store.workspace('shop') };
}

export const at = (pattern: string, then: string) =>
  `case " $* " in *"${pattern}"*) ${then};; esac`;
export const KILL = 'kill -9 $PPID; exit 1';
export const AFTER = `"$REAL" "$@"; ${KILL}`;
// The second time the command runs.
export const second = (then: string) =>
  `if [ -e "$HOME/seen" ]; then ${then}; else touch "$HOME/seen"; fi`;
