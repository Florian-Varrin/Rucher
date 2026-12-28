import { RucherError } from '@rucher/protocol';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Carnet, MEMORY_DB, openDatabase } from '@rucher/core';
import { expect, test } from 'vite-plus/test';
import { logOnce } from '../src/commands/log.ts';
import {
  sessionsClean,
  sessionsDemote,
  sessionsOnce,
  sessionsPin,
  sessionsUnpin,
  sessionsArchive,
  sessionsPromote,
  sessionsRename,
} from '../src/commands/sessions.ts';
import { makeIo, tempDirectory, workspaceAt } from './helpers.ts';

const DAY = 86_400_000;

function shop() {
  const root = tempDirectory();
  const clock = { time: Date.parse('2026-11-01T10:00:00.000Z') };
  const workspace = workspaceAt(root, 'shop', [join(root, 'shop-api')]);
  const carnet = new Carnet(openDatabase(MEMORY_DB), workspace, {
    now: () => new Date(clock.time),
  });
  const session = (id: string, kind: 'active' | 'temp', name?: string) =>
    carnet.sessions.create({ id, kind, name, cwd: root });
  return { root, clock, carnet, session };
}

function codeOf(run: () => void): string | undefined {
  try {
    run();
  } catch (error) {
    return error instanceof RucherError ? error.code : String(error);
  }
  return undefined;
}

test('rename refuses a running session and a taken name, and survives the old harness title', () => {
  const { carnet, session } = shop();
  session('a1', 'active', 'shop-auth');
  session('b1', 'active', 'shop-cart');
  expect(codeOf(() => sessionsRename(carnet, 'shop-auth', 'shop-login', makeIo()))).toBe(
    'SESSION_RUNNING',
  );
  carnet.sessions.end('a1');
  expect(codeOf(() => sessionsRename(carnet, 'shop-auth', 'shop-cart', makeIo()))).toBe(
    'SESSION_NAME_TAKEN',
  );
  const io = makeIo();
  sessionsRename(carnet, 'shop-auth', 'shop-login', io);
  expect(io.output.join('')).toContain('renamed to shop-login');
  carnet.sessions.adoptTitle('a1', 'shop-auth');
  expect(carnet.sessions.require('a1').name).toBe('shop-login');
});

test('promote needs a name and an unpromoted session; demote keeps the name', () => {
  const { carnet, session } = shop();
  session('t1', 'temp');
  carnet.sessions.end('t1');
  expect(codeOf(() => sessionsPromote(carnet, 't1', undefined, makeIo()))).toBe(
    'SESSION_NAME_REQUIRED',
  );
  sessionsPromote(carnet, 't1', 'shop-try', makeIo());
  expect(carnet.sessions.require('t1')).toMatchObject({ kind: 'active', name: 'shop-try' });
  expect(codeOf(() => sessionsPromote(carnet, 'shop-try', undefined, makeIo()))).toBe(
    'SESSION_KIND_INVALID',
  );
  sessionsDemote(carnet, 'shop-try', makeIo());
  expect(carnet.sessions.require('t1')).toMatchObject({ kind: 'temp', name: 'shop-try' });
  expect(codeOf(() => sessionsDemote(carnet, 'shop-try', makeIo()))).toBe('SESSION_KIND_INVALID');
});

test('a pinned session is listed first, even past the archive age, until unpinned', () => {
  const { carnet, clock, session } = shop();
  session('a1', 'active', 'shop-auth');
  carnet.sessions.end('a1');
  clock.time += DAY;
  session('b1', 'active', 'shop-cart');
  const io = makeIo();
  sessionsPin(carnet, 'shop-auth', io);
  sessionsOnce(carnet, io);
  const [said, list = ''] = io.output;
  expect(said).toContain('pinned shop-auth');
  expect(list.split('\n')[0]).toContain('active, pinned');
  expect(list.split('\n')[0]).toContain('shop-auth');
  sessionsUnpin(carnet, 'shop-auth', io);
  expect(carnet.sessions.require('a1').pinnedAt).toBeNull();
});

test('clean leaves a session pinned after the aged ones were read', () => {
  const { carnet, clock, session } = shop();
  session('a1', 'temp', 'shop-try');
  carnet.sessions.end('a1');
  for (let day = 0; day < 20; day++) {
    clock.time += DAY;
    session(`d${day}`, 'active', `day-${day}`);
    carnet.turn.start(`d${day}`);
    carnet.turn.end(`d${day}`);
    carnet.sessions.end(`d${day}`);
  }
  const agedLive = carnet.sessions.agedLive;
  carnet.sessions.agedLive = () => {
    carnet.sessions.pin('a1');
    return agedLive();
  };
  const io = makeIo();
  sessionsClean(carnet, io);
  expect(io.output.join('')).toContain('skipped shop-try: pinned');
  expect(carnet.sessions.require('a1').archivedAt).toBeNull();
});

test('archive archives, and only --purge deletes the transcript', () => {
  const { root, carnet, session } = shop();
  const config = tempDirectory('claude-config-');
  const project = join(config, 'projects', root.replace(/[^a-zA-Z0-9]/g, '-'));
  mkdirSync(join(project, 'a1', 'subagents'), { recursive: true });
  writeFileSync(join(project, 'a1.jsonl'), '{}\n');
  session('a1', 'active', 'shop-auth');
  carnet.sessions.end('a1');
  const env = { CLAUDE_CONFIG_DIR: config };

  sessionsArchive(carnet, 'shop-auth', makeIo({ env }));
  expect(carnet.sessions.require('a1').archivedAt).not.toBeNull();
  expect(existsSync(join(project, 'a1.jsonl'))).toBe(true);

  const io = makeIo({ env });
  sessionsArchive(new Carnet(carnet.db, carnet.workspace, { env }), 'shop-auth', io, {
    purge: true,
  });
  expect(existsSync(join(project, 'a1.jsonl'))).toBe(false);
  expect(existsSync(join(project, 'a1'))).toBe(false);
  expect(io.output.join('')).toContain(`deleted ${join(project, 'a1.jsonl')}`);
});

test('archive --purge deletes the conversations of its own agents only', () => {
  const { root, carnet, session } = shop();
  const config = tempDirectory('claude-config-');
  const project = (cwd: string) => join(config, 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'));
  const conversation = (cwd: string, id: string): string => {
    mkdirSync(join(project(cwd), id), { recursive: true });
    writeFileSync(join(project(cwd), `${id}.jsonl`), '{}\n');
    return join(project(cwd), `${id}.jsonl`);
  };
  const removed = join(root, 'worktrees', 'removed');
  const sandbox = join(root, 'worktrees', 'sandbox');
  const owner = new Carnet(carnet.db, carnet.workspace, { env: { CLAUDE_CONFIG_DIR: config } });
  const agent = (owning: string, name: string, ref: string | null, place = {}) => {
    const { id } = owner.agents.start(owning, { name, task: 't', kind: 'plan' });
    owner.agents.setHarnessRef(id, ref);
    for (const [column, path] of Object.entries(place)) {
      owner.db.prepare(`UPDATE agents SET ${column} = ? WHERE id = ?`).run(path as string, id);
    }
  };
  session('a1', 'active', 'shop-auth');
  session('b1', 'active', 'shop-cart');
  agent('a1', 'cart', 'ref-worktree', { isolated_space: removed });
  agent('a1', 'trial', 'ref-sandbox', { sandbox });
  agent('a1', 'notes', 'ref-run');
  agent('a1', 'subagent', null);
  agent('a1', 'empty', '');
  agent('a1', 'dots', '..');
  agent('b1', 'other', 'ref-other');
  const own = [
    conversation(root, 'a1'),
    conversation(removed, 'ref-worktree'),
    conversation(sandbox, 'ref-sandbox'),
    conversation(root, 'ref-run'),
  ];
  const kept = [
    conversation(root, 'b1'),
    conversation(root, 'ref-other'),
    conversation(root, 'unknown'),
    conversation(removed, 'unknown'),
  ];
  owner.db.prepare("UPDATE agents SET status = 'closed'").run();
  owner.sessions.end('a1');

  const io = makeIo();
  sessionsArchive(owner, 'shop-auth', io, { purge: true });
  for (const file of own) {
    expect(existsSync(file)).toBe(false);
    expect(existsSync(file.replace(/\.jsonl$/, ''))).toBe(false);
    expect(io.output.join('')).toContain(`deleted ${file}\n`);
  }
  for (const file of kept) {
    expect(existsSync(file)).toBe(true);
    expect(existsSync(file.replace(/\.jsonl$/, ''))).toBe(true);
  }
});

test('on a copy, clean --purge keeps the conversations of the real data and goes on', () => {
  const home = tempDirectory('rucher-copy-');
  const config = tempDirectory('claude-config-');
  writeFileSync(join(home, 'copy.json'), '{}');
  const { root, carnet, session } = shop();
  const project = join(config, 'projects', root.replace(/[^a-zA-Z0-9]/g, '-'));
  mkdirSync(project, { recursive: true });
  const owner = new Carnet(carnet.db, carnet.workspace, {
    env: { RUCHER_HOME: home, CLAUDE_CONFIG_DIR: config },
  });
  for (const [id, name] of [
    ['a1', 'shop-auth'],
    ['b1', 'shop-cart'],
  ] as const) {
    writeFileSync(join(project, `${id}.jsonl`), '{}\n');
    session(id, 'active', name);
    carnet.sessions.end(id);
    sessionsArchive(owner, name, makeIo());
  }
  const io = makeIo();
  sessionsClean(owner, io, { purge: true });
  expect(io.output.join('').match(/^kept shop-\w+: Outside this copy/gm)).toHaveLength(2);
  expect(existsSync(join(project, 'a1.jsonl'))).toBe(true);
});

// Each call is one more active day of the workspace.
function passDays(carnet: Carnet, clock: { time: number }, holder: string, days: number): void {
  for (let day = 0; day < days; day++) {
    clock.time += DAY;
    carnet.events.log(holder, { type: 'session.resumed' });
  }
}

test('clean --purge also deletes the transcript of a session already archived', () => {
  const { root, carnet, session } = shop();
  const config = tempDirectory('claude-config-');
  const project = join(config, 'projects', root.replace(/[^a-zA-Z0-9]/g, '-'));
  mkdirSync(project, { recursive: true });
  writeFileSync(join(project, 'a1.jsonl'), '{}\n');
  session('a1', 'active', 'shop-auth');
  carnet.sessions.end('a1');
  const owner = new Carnet(carnet.db, carnet.workspace, { env: { CLAUDE_CONFIG_DIR: config } });
  sessionsArchive(owner, 'shop-auth', makeIo());
  expect(existsSync(join(project, 'a1.jsonl'))).toBe(true);
  sessionsClean(owner, makeIo(), { purge: true });
  expect(existsSync(join(project, 'a1.jsonl'))).toBe(false);
});

test('clean archives sessions that reached the archive age, dry run first', () => {
  const { clock, carnet, session } = shop();
  session('old', 'temp', 'shop-spike');
  carnet.sessions.end('old');
  session('kept', 'active', 'shop-auth');
  carnet.sessions.end('kept');
  passDays(carnet, clock, 'kept', 5);
  session('new', 'temp');
  carnet.sessions.end('new');
  passDays(carnet, clock, 'kept', 5);

  const dry = makeIo();
  sessionsClean(carnet, dry, { dryRun: true });
  expect(dry.output.join('')).toBe('would archive shop-spike\n');
  expect(carnet.sessions.require('old').archivedAt).toBeNull();

  sessionsClean(carnet, makeIo());
  expect(carnet.sessions.require('old').archivedAt).not.toBeNull();
  expect(carnet.sessions.require('new').archivedAt).toBeNull();
  expect(carnet.sessions.require('kept').archivedAt).toBeNull();
});

test('clean skips a session that is not idle and reports it', () => {
  const { clock, carnet, session } = shop();
  session('old', 'temp', 'shop-spike');
  session('kept', 'active', 'shop-auth');
  carnet.sessions.end('kept');
  passDays(carnet, clock, 'kept', 10);
  carnet.sessions.setStatus('old', 'running');
  carnet.turn.start('old');
  const io = makeIo();
  sessionsClean(carnet, io, { isAlive: () => true });
  expect(carnet.sessions.require('old').archivedAt).toBeNull();
  expect(io.output.join('')).not.toContain('archived shop-spike');
});

test('clean skips an aged session whose process still runs and reports it', () => {
  const { root, clock, carnet, session } = shop();
  carnet.sessions.upsertFromHook(
    { session_id: 'live', cwd: root, source: 'startup' },
    { processId: process.pid },
  );
  carnet.sessions.setStatus('live', 'running');
  session('kept', 'active', 'shop-auth');
  passDays(carnet, clock, 'kept', 10);
  const io = makeIo();
  sessionsClean(carnet, io, { isAlive: () => true });
  expect(carnet.sessions.require('live').archivedAt).toBeNull();
  expect(io.output.join('')).toContain(': its process still runs\n');
});

test('archive refuses a session that is not idle', () => {
  const { carnet, session } = shop();
  session('a1', 'active', 'shop-auth');
  carnet.sessions.setStatus('a1', 'running');
  carnet.turn.start('a1');
  expect(codeOf(() => sessionsArchive(carnet, 'shop-auth', makeIo()))).toBe('SESSION_NOT_IDLE');
});

test('clean resets running sessions whose harness process is gone', () => {
  const { carnet, session } = shop();
  session('alive', 'active', 'shop-auth');
  session('gone', 'active', 'shop-cart');
  carnet.sessions.upsertFromHook({ session_id: 'alive' }, { processId: 100 });
  carnet.sessions.upsertFromHook({ session_id: 'gone' }, { processId: 200 });
  const io = makeIo();
  sessionsClean(carnet, io, { isAlive: (processId) => processId === 100 });
  expect(carnet.sessions.require('alive').status).toBe('running');
  expect(carnet.sessions.require('gone').status).toBe('idle');
  expect(io.output.join('')).toContain('shop-cart was marked running but its process is gone');
});

test('log --agents leaves out session lifecycle events', () => {
  const { carnet, session } = shop();
  session('a1', 'active', 'shop-auth');
  carnet.events.log('a1', { type: 'session.started' });
  carnet.agents.start('a1', { name: 'banner', task: 't', kind: 'plan' });
  const all = makeIo();
  logOnce(carnet, all, { session: 'shop-auth', count: 20 });
  expect(all.output.join('')).toContain('session.started');
  const agents = makeIo();
  logOnce(carnet, agents, { session: 'shop-auth', count: 20, agents: true });
  expect(agents.output.join('')).not.toContain('session.');
  expect(agents.output.join('')).toContain('banner');
});
