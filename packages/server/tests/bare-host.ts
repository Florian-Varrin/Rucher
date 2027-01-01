import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createWorkspace } from '@rucher/core';
import type { Harness } from '@rucher/protocol';
import { rucherPaths } from '@rucher/system';
import { seedDatabase } from '../../core/tests/migrated-database.ts';
import { type MainChannel, startServer } from '../src/index.ts';
import { fakeHarness } from './fake-harness.ts';
import { roomy } from './roomy.ts';

// What exists before a client connects: a workspace, a kind of the user's, and a server on a fake
// harness.
export async function bootHost(
  global?: object,
  options: Partial<
    Pick<
      Parameters<typeof startServer>[0],
      | 'wakeDelayMs'
      | 'closeTimeoutMs'
      | 'decider'
      | 'machine'
      | 'pause'
      | 'resumeCut'
      | 'otherHarnesses'
      | 'harnessReadTimeoutMs'
    >
  > & { main?: Partial<Harness>; before?: (env: NodeJS.ProcessEnv) => void } = {},
) {
  const root = mkdtempSync(join(tmpdir(), 'rucher-bare-'));
  const env: NodeJS.ProcessEnv = {
    RUCHER_HOME: root,
    HOME: root,
    CLAUDE_CONFIG_DIR: join(root, 'claude'),
  };
  const repo = join(root, 'repos', 'shop-api');
  mkdirSync(repo, { recursive: true });
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], {
      cwd: repo,
      stdio: 'ignore',
    });
  git('init', '-q', '-b', 'develop');
  writeFileSync(join(repo, 'README.md'), 'shop\n');
  git('add', '.');
  git('commit', '-q', '-m', 'first');
  createWorkspace('shop', { repos: [repo], env });
  seedDatabase(env);
  const kinds = join(rucherPaths(env).config, 'kinds');
  mkdirSync(kinds, { recursive: true });
  if (global) {
    writeFileSync(join(rucherPaths(env).config, 'config.json'), JSON.stringify(global));
  }
  writeFileSync(
    join(kinds, 'verify.md'),
    '---\nextends: research\nabbr: vf\nmode: fork\naccess: read-only\ntarget: required\nproduces: [report]\nsupervisor: [read]\nthen: [inject, resume source, none]\n---\n\nVerify the work of your target.\n',
  );
  const { main, before, ...serverOptions } = options;
  before?.(env);
  const harness = Object.assign(fakeHarness(), main);
  let channel: MainChannel | undefined;
  const start = () =>
    startServer({
      env,
      version: '0.0.0-test',
      harness: (_store, main) => {
        channel = main;
        return harness;
      },
      history: () => Promise.resolve({ messages: [], start: 0, total: 0 }),
      socketPath: join(root, 'run', 'server.sock'),
      pollMs: 20,
      idleMinutes: 0,
      decider: roomy,
      closeTimeoutMs: 1_000,
      ...serverOptions,
      log: { path: join(root, 'server.log'), write: () => undefined },
    });
  let server = await start();
  return {
    harness,
    channel: channel!,
    env,
    root,
    socketPath: server.socketPath,
    // A file an agent hands in.
    write(name: string, text: string): string {
      const path = join(root, `${name}-${Math.random().toString(36).slice(2)}.md`);
      writeFileSync(path, text);
      return path;
    },
    // The same machine, its server stopped and started again.
    async restart(between?: () => void): Promise<void> {
      await server.stop();
      between?.();
      server = await start();
    },
    async stop(): Promise<void> {
      await server.stop();
      rmSync(root, { recursive: true, force: true });
    },
  };
}
