import { toolPayload } from './guard-helpers.ts';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, test } from 'vite-plus/test';
import { RucherError } from '@rucher/protocol';
import { rucherPaths } from '@rucher/system';
import { claudeProjectFolder } from '../../harness-claude-code/src/index.ts';
import { decideAndClose } from '../src/actions/findings.ts';
import { create, promote } from '../src/actions/launch.ts';
import { createAgentWorktree, releaseAgentWorktree } from '../src/code/agent-worktree.ts';
import { mainLaunchVerdict, subagentVerdict } from '../src/hook/post-tool-use.ts';
import {
  Carnet,
  copyRefusal,
  dataHome,
  dataStatus,
  gitCleanup,
  MEMORY_DB,
  openDatabase,
  prepareAgentStart,
} from '../src/index.ts';
import {
  applyRefs,
  type Fixture,
  git,
  makeFixture,
  put,
  SESSION as APPLY_SESSION,
} from './apply-fixture.ts';
import { builtInDef, makeClock, SESSION, tempDirectory, workspaceAt } from './helpers.ts';

// A home of its own, beside made-up real data: HOME holds it, so no test reads the user's.
function home(kind: 'real' | 'copy' | 'test', extra: NodeJS.ProcessEnv = {}) {
  const user = tempDirectory('rucher-user-');
  const real = join(user, '.local', 'share', 'rucher');
  const folder = join(user, 'shop-try');
  const env: NodeJS.ProcessEnv =
    kind === 'real' ? { HOME: user, ...extra } : { HOME: user, RUCHER_HOME: folder, ...extra };
  mkdirSync(rucherPaths(env).data, { recursive: true });
  if (kind === 'copy') {
    writeFileSync(
      join(folder, 'copy.json'),
      JSON.stringify({ copiedAt: '2026-12-23T10:00:00.000Z' }),
    );
  }
  const run = join(rucherPaths(env).data, 'workspaces', 'shop');
  const repo = join(user, 'shop-api');
  mkdirSync(run, { recursive: true });
  mkdirSync(repo);
  const carnet = new Carnet(openDatabase(MEMORY_DB), workspaceAt(run, 'shop', [repo]), {
    now: makeClock(),
    env,
  });
  carnet.sessions.upsertFromHook({ session_id: SESSION, cwd: run, source: 'startup' });
  return { carnet, folder, real, run, repo };
}

function agent(carnet: Carnet, name: string, isolatedSpace?: string) {
  return carnet.agents.start(SESSION, { name, kind: 'implement', task: name, isolatedSpace });
}

test('the real folder has no notice and refuses nothing', () => {
  const { carnet, real } = home('real');
  const audit = agent(carnet, 'audit', join(real, 'elsewhere'));
  expect(dataStatus(carnet)).toEqual({ folder: '~/.local/share/rucher', real: true });
  expect(copyRefusal(carnet, audit)).toBeUndefined();
});

test('a temporary folder says it holds test data, and refuses nothing', () => {
  const { carnet, repo } = home('test');
  const audit = agent(carnet, 'audit', repo);
  expect(dataStatus(carnet)).toEqual({
    folder: '~/shop-try',
    real: false,
    notice: 'Test data · ~/shop-try',
  });
  expect(copyRefusal(carnet, audit)).toBeUndefined();
});

test('a copy says when it was made and how to refresh it', () => {
  const { carnet } = home('copy', { RUCHER_COPY_REFRESH: 'make refresh' });
  expect(dataStatus(carnet)).toEqual({
    folder: '~/shop-try',
    real: false,
    copiedAt: '2026-12-23T10:00:00.000Z',
    notice: 'Test data · ~/shop-try · copied on 23 Dec · refresh: make refresh',
  });
});

test('a copy without a marker is known by the real folders it records', () => {
  const { carnet, real } = home('test');
  agent(carnet, 'audit', join(real, 'workspaces', 'shop', 'worktrees', 'audit'));
  expect(dataHome(carnet).kind).toBe('copy');
  expect(dataStatus(carnet).notice).toBe('Test data · ~/shop-try · copy date unknown');
});

test('a copy without a marker is known when the real data is reached through a link', () => {
  const { carnet, real } = home('test');
  const stored = tempDirectory('rucher-stored-');
  rmSync(dirname(real), { recursive: true, force: true });
  mkdirSync(join(stored, 'rucher'), { recursive: true });
  mkdirSync(dirname(dirname(real)), { recursive: true });
  symlinkSync(stored, dirname(real));
  const audit = agent(carnet, 'audit', join(realpathSync(stored), 'rucher', 'worktrees', 'audit'));
  expect(dataHome(carnet).kind).toBe('copy');
  expect(copyRefusal(carnet, audit)).toContain('Outside this copy');
});

// What a gesture could have written of an agent and its review.
function written(carnet: Carnet) {
  return {
    agents: carnet.agents.list(SESSION, { includeClosed: true }),
    findings: carnet.findings.list(SESSION, 'cart-check'),
  };
}

function reviewed(made: ReturnType<typeof home>) {
  const { carnet, real } = made;
  agent(carnet, 'audit', join(real, 'worktrees', 'audit'));
  carnet.agents.update(SESSION, 'audit', { status: 'apply' });
  carnet.agents.start(SESSION, {
    name: 'cart-check',
    kind: 'review',
    task: 't',
    target: 'audit',
  });
  carnet.agents.finishWith(SESSION, 'cart-check', {
    reportPath: join(made.run, 'cart-check.md'),
    findings: [{ severity: 'blocking', text: 'wrong' }],
  });
}

const OUTSIDE = expect.objectContaining({ code: 'OUTSIDE_COPY' });

test('a copy writes nothing when a gesture would set an agent outside it to work', () => {
  const made = home('copy');
  const { carnet } = made;
  reviewed(made);
  const before = written(carnet);

  expect(() => decideAndClose(carnet, SESSION, 'cart-check', [{ n: 1, decision: 'sent' }])).toThrow(
    OUTSIDE,
  );
  for (const step of ['answered', 'sent_back'] as const) {
    expect(() => carnet.agents.step(SESSION, { name: 'audit', step, next: 'running' })).toThrow(
      step === 'answered' ? OUTSIDE : RucherError,
    );
  }
  expect(written(carnet)).toEqual(before);
});

test('a copy hands no worktree outside it to another agent', () => {
  const made = home('copy');
  const { carnet, real } = made;
  reviewed(made);
  carnet.findings.decide(SESSION, 'cart-check', [{ n: 1, decision: 'promoted' }]);
  const before = written(carnet);

  expect(() =>
    promote(carnet, SESSION, 'cart-check', { kind: 'implement', mission: 'Fix it.' }),
  ).toThrow(OUTSIDE);
  expect(() =>
    create(carnet, SESSION, {
      name: 'other',
      kind: 'implement',
      task: 't',
      isolated: join(real, 'worktrees', 'other'),
    }),
  ).toThrow(OUTSIDE);
  expect(written(carnet)).toEqual(before);
});

test('a copy refuses every agent with a folder outside it, links followed', () => {
  const { carnet, real, run, repo } = home('copy');
  const inside = agent(carnet, 'inside', join(run, 'worktrees', 'inside'));
  expect(copyRefusal(carnet, inside)).toBeUndefined();

  const outside = agent(carnet, 'outside', join(real, 'worktrees', 'outside'));
  mkdirSync(join(run, 'worktrees'));
  symlinkSync(repo, join(run, 'worktrees', 'linked'));
  const linked = agent(carnet, 'linked', join(run, 'worktrees', 'linked'));
  for (const each of [outside, linked]) {
    expect(copyRefusal(carnet, each)).toContain('Outside this copy: the worktree of');
    expect(() => prepareAgentStart(carnet, each, carnet.sessions.require(SESSION))).toThrow(
      expect.objectContaining({ code: 'OUTSIDE_COPY' }),
    );
    expect(() => carnet.agents.modify(SESSION, each.name, 'again')).toThrow(
      expect.objectContaining({ code: 'OUTSIDE_COPY' }),
    );
    expect(() => carnet.agents.answer(SESSION, each.name, [])).toThrow(
      expect.objectContaining({ code: 'OUTSIDE_COPY' }),
    );
    expect(() => carnet.agents.promote(SESSION, each.name, { kind: 'fixes' })).toThrow(
      expect.objectContaining({ code: 'OUTSIDE_COPY' }),
    );
  }
});

test('a copy refuses the writes and the launch of a terminal agent outside it', () => {
  const { carnet, real, run } = home('copy');
  const outside = agent(carnet, 'outside', join(real, 'worktrees', 'outside'));
  carnet.agents.pairSubagent(SESSION, 'sub-1', ['outside'], 'implement');
  const call = { session_id: SESSION, cwd: run };
  const write = subagentVerdict(
    carnet,
    toolPayload({
      ...call,
      agent_id: 'sub-1',
      tool_name: 'Edit',
      file_path: `${outside.isolatedSpace}/a`,
    }),
    [],
    ['outside'],
  );
  expect(write).toMatchObject({ allow: false, rule: 'outside-copy' });

  agent(carnet, 'waiting', join(real, 'worktrees', 'waiting'));
  const launch = mainLaunchVerdict(
    carnet,
    toolPayload({
      ...call,
      tool_name: 'Agent',
      subagent_type: 'rucher:implement',
      launched_names: ['waiting'],
    }),
  );
  expect(launch).toMatchObject({ allow: false, rule: 'outside-copy' });
});

test('a copy whose run directory is elsewhere makes and removes nothing there', () => {
  const { carnet: made, repo, folder } = home('copy');
  const run = tempDirectory('rucher-elsewhere-');
  const carnet = new Carnet(openDatabase(MEMORY_DB), workspaceAt(run, 'shop', [repo]), {
    now: makeClock(),
    env: made.env,
  });
  carnet.sessions.upsertFromHook({ session_id: SESSION, cwd: run, source: 'startup' });
  expect(folder).not.toBe(run);
  expect(() => createAgentWorktree(carnet, SESSION, { name: 'audit', kind: 'implement' })).toThrow(
    expect.objectContaining({ code: 'OUTSIDE_COPY' }),
  );
  expect(() =>
    carnet.agents.start(SESSION, {
      name: 'spike',
      kind: 'research',
      task: 'spike',
      sandbox: 'sandboxes/spike',
    }),
  ).toThrow(expect.objectContaining({ code: 'OUTSIDE_COPY' }));
  expect(existsSync(join(run, 'sandboxes'))).toBe(false);
});

test('a copy keeps the sandbox and the conversations of the real data', () => {
  const user = tempDirectory('rucher-claude-');
  const config = join(user, 'claude');
  const { carnet, real, run } = home('copy', { CLAUDE_CONFIG_DIR: config });
  const sandbox = join(real, 'sandboxes', 'spike');
  mkdirSync(sandbox, { recursive: true });
  writeFileSync(join(sandbox, 'note'), '');
  // A row as the copy holds it: its sandbox is the real one.
  const spike = carnet.agents.start(SESSION, { name: 'spike', kind: 'research', task: 'spike' });
  carnet.db.prepare('UPDATE agents SET sandbox = ? WHERE id = ?').run(sandbox, spike.id);
  const transcript = join(claudeProjectFolder(run, carnet.env), `${SESSION}.jsonl`);
  mkdirSync(dirname(transcript), { recursive: true });
  writeFileSync(transcript, '');

  expect(() => carnet.sessions.purgeTranscripts(SESSION)).toThrow(
    expect.objectContaining({ code: 'OUTSIDE_COPY' }),
  );
  expect(existsSync(transcript)).toBe(true);
  expect(carnet.agents.drop(SESSION, 'spike').sandboxRemoved).toBe(false);
  carnet.releaseClosedSandboxes(SESSION);
  expect(existsSync(join(sandbox, 'note'))).toBe(true);
});

describe('on real repos', () => {
  const fixtures: Fixture[] = [];
  afterEach(() => {
    for (const made of fixtures.splice(0)) made.dispose();
  });
  // The fixture's worktrees and checkouts lie outside its home.
  const fixture = () => {
    const made = makeFixture();
    fixtures.push(made);
    return made;
  };
  const asCopy = (made: Fixture) => {
    mkdirSync(made.env.RUCHER_HOME!, { recursive: true });
    writeFileSync(join(made.env.RUCHER_HOME!, 'copy.json'), '{}');
  };
  const refusal = expect.objectContaining({ code: 'OUTSIDE_COPY' });

  test('a copy queues and runs no apply outside it', async () => {
    const f = fixture();
    put(f.agent('one'), 'added.txt', 'one\n');
    put(f.agent('two'), 'other-added.txt', 'two\n');
    const [queued] = await f.queue('one');
    f.handIn('two');
    asCopy(f);
    await expect(f.engine.enqueue(APPLY_SESSION, ['two'])).rejects.toEqual(refusal);

    const done = await f.engine.run(queued!.id);

    expect(done).toMatchObject({ state: 'blocked' });
    expect(done!.blocked![0]!.lines.join()).toContain('Outside this copy');
    expect(existsSync(join(f.repo, 'added.txt'))).toBe(false);
  });

  test('a copy reverts nothing outside it and keeps what an apply left there', async () => {
    const f = fixture();
    put(f.agent('one'), 'added.txt', 'one\n');
    const entry = await f.apply('one');
    const refs = applyRefs(f.repo);
    asCopy(f);

    expect(await f.engine.revert(entry!.id)).toMatchObject({ done: false });
    await f.engine.release(entry!.id);

    expect(existsSync(join(f.repo, 'added.txt'))).toBe(true);
    expect(applyRefs(f.repo)).toEqual(refs);
  });

  test('a copy cleans no worktree or branch of the real data', () => {
    const f = fixture();
    const path = f.agent('one');
    git(f.repo, 'worktree', 'remove', path);
    git(f.repo, 'branch', 'rucher/s/unknown');
    const carnet = f.store.workspace('shop');
    carnet.agents.drop(APPLY_SESSION, 'one');
    const branches = () => git(f.repo, 'branch', '--list', 'rucher/*');
    const before = branches();
    asCopy(f);
    const lines: string[] = [];

    gitCleanup(carnet, (line) => lines.push(line), { force: true });

    expect(branches()).toBe(before);
    expect(lines).toEqual([
      expect.stringContaining('the worktree of one'),
      expect.stringContaining('the repo is'),
    ]);
    const closed = carnet.agents.get(APPLY_SESSION, 'one')!;
    const delivered = builtInDef('implement');
    delivered.deliver = { ...delivered.deliver!, target: 'main' };
    expect(
      releaseAgentWorktree(carnet, { ...closed, isolatedSpace: path, kindDef: delivered }),
    ).toBe('worktree kept: outside this copy');
  });

  test('a copy commits and unapplies nothing outside it, and undoes no commit there', async () => {
    const f = fixture();
    put(f.integrated('one'), 'added.txt', 'one\n');
    await f.apply('one');
    const refs = applyRefs(f.repo);
    const carnet = f.store.workspace('shop');
    const head = git(f.repo, 'rev-parse', 'HEAD');
    asCopy(f);

    await expect(f.engine.commit(APPLY_SESSION)).rejects.toEqual(refusal);
    await expect(f.engine.commit(APPLY_SESSION, { byHand: true })).rejects.toEqual(refusal);
    expect(await f.engine.unapply(APPLY_SESSION, 'one')).toMatchObject({ done: false });

    // The lock of a commit under way when the data was copied.
    carnet.applies.lock({ repos: [f.repo], operation: 'commit' });
    const ids = [carnet.applies.repo(f.repo).stack[0]!.id];
    const plan = { head: head.trim(), ref: 'refs/heads/main', tag: 'cut', stashes: [] };
    carnet.applies.markWriting(f.repo, { ...plan, phase: 'committing', ids });
    git(f.repo, 'commit', '-q', '--allow-empty', '-m', 'made');
    const reflog = join(f.repo, '.git/logs/refs/heads/main');
    writeFileSync(
      reflog,
      readFileSync(reflog, 'utf8').replace('commit: made', 'rucher-commit cut: made'),
    );
    const made = git(f.repo, 'rev-parse', 'HEAD');
    await f.engine.recover();

    expect(git(f.repo, 'rev-parse', 'HEAD')).toBe(made);
    expect(applyRefs(f.repo)).toEqual(refs);
    expect(carnet.applies.locks()).toHaveLength(1);
  });
});
