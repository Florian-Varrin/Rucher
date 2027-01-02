import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, expect, test } from 'vite-plus/test';
import {
  Carnet,
  createWorkspace,
  listWorkspaces,
  migrate,
  openWorkspaceCarnet,
  prepareServerNew,
} from '@rucher/core';
import { databasePath, rucherPaths } from '@rucher/system';
import { connectOrSpawn } from '@rucher/protocol/node';
import { startServer } from '../src/index.ts';
import { fakeHarness } from './fake-harness.ts';
import { roomy } from './roomy.ts';

const cleanups: (() => Promise<void> | void)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

// A server session left by the previous version, a run of it looping.
function updated() {
  const root = mkdtempSync(join(tmpdir(), 'rucher-removed-'));
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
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
  const path = databasePath(env);
  mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  migrate(db, 57);
  // Today's code reads them, and they only come with a later migration.
  const later = [
    ['sessions', 'pinned_at'],
    ['sessions', 'unpinned_at'],
    ['jobs', 'destination'],
  ];
  for (const [table, column] of later) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} TEXT`);
  const carnet = new Carnet(db, createWorkspace('shop', { repos: [repo], env }), { env });
  const session = prepareServerNew(carnet, {
    kind: 'active',
    name: 'cart',
    harness: 'claude-code',
    env,
  }).session.id;
  const handIn = (name: string, extra: object = {}) => {
    const path = join(root, `${name}.md`);
    writeFileSync(path, '## Done\n\n- x\n');
    carnet.agents.finishWith(session, name, { reportPath: path, ...extra });
  };
  const launch = { task: 't', cold: true, mission: 'm' } as const;
  const cart = carnet.agents.create(session, {
    ...launch,
    name: 'cart',
    kind: 'implement',
  }).agent;
  handIn('cart');
  const check = carnet.agents.create(session, {
    ...launch,
    name: 'cart-check',
    kind: 'review',
    target: 'cart',
  }).agent;
  handIn('cart-check', { findings: [{ severity: 'blocking', text: 'no index' }] });
  const at = '2026-12-06T00:00:00.000Z';
  const snapshot = JSON.stringify({
    steps: [{ kind: 'implement' }, { kind: 'review' }, { kind: 'implement' }],
  });
  const run = Number(
    carnet.db
      .prepare(
        `INSERT INTO workflow_runs
           (session, name, snapshot, step_index, agent_id, status, started_at, updated_at)
         VALUES (?, 'feature', ?, 1, ?, 'looping', ?, ?)`,
      )
      .run(session, snapshot, check.id, at, at).lastInsertRowid,
  );
  const attach = carnet.db.prepare(
    'UPDATE agents SET workflow_run = ?, step_index = ?, blocked_on = ? WHERE id = ?',
  );
  attach.run(run, 0, null, cart.id);
  carnet.db.prepare("UPDATE agents SET status = 'apply' WHERE id = ?").run(cart.id);
  attach.run(run, 1, 'cart', check.id);
  const workflows = join(rucherPaths(env).config, 'workflows');
  mkdirSync(workflows, { recursive: true });
  writeFileSync(join(workflows, 'spike.md'), '');
  for (const [table, column] of later) carnet.db.exec(`ALTER TABLE ${table} DROP COLUMN ${column}`);
  carnet.close();
  return { root, env, session };
}

async function boot({ root, env }: { root: string; env: NodeJS.ProcessEnv }) {
  const harness = fakeHarness();
  const server = await startServer({
    env,
    version: '0.0.0-test',
    harness: () => harness,
    history: () => Promise.resolve({ messages: [], start: 0, total: 0 }),
    socketPath: join(root, 'run', 'server.sock'),
    pollMs: 20,
    idleMinutes: 0,
    decider: roomy,
    closeTimeoutMs: 1_000,
    log: { path: join(root, 'server.log'), write: () => undefined },
  });
  const client = await connectOrSpawn({
    socketPath: server.socketPath,
    clientInfo: { name: 'test' },
  });
  const stop = async () => {
    client.close();
    await server.stop();
  };
  return { harness, client, stop };
}

test('a server session is told once of a run under way and of old files, nothing started', async () => {
  const before = updated();
  const { env, session } = before;
  const first = await boot(before);
  cleanups.unshift(first.stop);
  const carnet = openWorkspaceCarnet(listWorkspaces(env)[0]!, { env });
  cleanups.unshift(() => carnet.close());
  const told = () =>
    carnet.mainContext
      .pending(session)
      .filter((line) => line.kind === 'workflows.removed')
      .map((line) => JSON.stringify(line.data));

  const runs = expect.stringContaining('"agents":["cart","cart-check"],"next":["implement"]');
  expect(told()).toEqual([runs]);
  expect(first.harness.runners).toEqual([]);
  expect(carnet.agents.require(session, 'cart-check')).toMatchObject({
    status: 'review',
    blockedOn: null,
  });
  expect(carnet.status.agent(carnet.agents.require(session, 'cart'))).toMatchObject({
    status: 'apply',
    awaiting: 'cart-check',
  });

  await first.client.request('session.resume', { session });
  expect(told()).toEqual([runs, expect.stringContaining('spike.md')]);
  expect(first.harness.runners.flatMap((runner) => runner.sent)).toEqual([]);

  await first.client.request('chat.send', { session, target: { to: 'main' }, text: 'hello' });
  await expect.poll(() => told()).toEqual([]);
  const read = first.harness.runners.flatMap((runner) => runner.sent);
  expect(JSON.stringify(read)).toContain('spike.md');
  expect(JSON.stringify(read)).toContain('cart, cart-check stay open; not started: implement');

  await first.client.request('session.close', { session });
  await first.client.request('session.resume', { session });
  expect(told()).toEqual([]);
});
