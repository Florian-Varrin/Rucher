import { reportPath } from '@rucher/system';
import { execFileSync } from 'node:child_process';
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import {
  type Carnet,
  createWorkspace,
  guardServerCall,
  openWorkspaceCarnet,
  prepareServerNew,
  registerHarness,
} from '../src/index.ts';
import { grokBuildDialect } from '../../harness-grok-build/src/dialect.ts';
import { tempDirectory } from './helpers.ts';

registerHarness(grokBuildDialect);

const HARNESSES = ['claude-code', 'grok-build'];

function serverSession(harness = 'claude-code'): {
  carnet: Carnet;
  session: string;
  repo: string;
  env: NodeJS.ProcessEnv;
} {
  const root = tempDirectory('permission-rules-');
  const env: NodeJS.ProcessEnv = {
    RUCHER_HOME: join(root, 'rucher'),
    CLAUDE_CONFIG_DIR: join(root, 'claude'),
  };
  const repo = join(root, 'shop-api');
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
  const workspace = createWorkspace('shop', { env, repos: [repo] });
  const carnet = openWorkspaceCarnet(workspace, { env });
  const start = prepareServerNew(carnet, {
    kind: 'active',
    name: 'cart',
    harness,
    env,
  });
  return { carnet, session: start.session.id, repo, env };
}

test('a deny is journaled as a rule, an allow is not; git publishing is denied fenced or not', () => {
  const { carnet, session, repo } = serverSession();
  const { agent } = carnet.agents.create(session, { name: 'look', task: 't', kind: 'research' });
  const call = (tool: string, input: unknown, fenced: boolean) =>
    guardServerCall(carnet, {
      session,
      agent: agent.id,
      tool,
      input,
      cwd: repo,
      access: 'read-only',
      fenced,
    });
  const report = reportPath(carnet.workspace!, 'look', agent.id);
  expect(call('Write', { file_path: report }, true)).toBeUndefined();
  expect(carnet.decisions.list(session)).toEqual([]);
  const file = join(repo, 'cart.ts');
  const verdict = call('Write', { file_path: file }, true);
  expect(verdict?.decision).toBe('deny');
  expect(verdict?.reason).toContain('read-only');
  expect(carnet.decisions.list(session)).toEqual([
    expect.objectContaining({
      agentId: agent.id,
      usage: 'permission',
      level: 1,
      actor: 'rule',
      action: 'deny',
      answer: { decision: 'deny', rule: 'write-read-only', reason: verdict?.reason },
    }),
  ]);
  for (const fenced of [true, false]) {
    expect(call('Bash', { command: 'git commit -m x' }, fenced)?.decision).toBe('deny');
  }
});

test('shell redirects are checked only for an unfenced agent', () => {
  const { carnet, session, repo } = serverSession();
  const { agent } = carnet.agents.create(session, {
    name: 'expiry',
    task: 't',
    kind: 'implement',
    cold: true,
    mission: 'm',
  });
  const redirect = (fenced: boolean) =>
    guardServerCall(carnet, {
      session,
      agent: agent.id,
      tool: 'Bash',
      input: { command: 'echo x > /etc/rucher-x' },
      cwd: agent.isolatedSpace!,
      access: 'isolated',
      fenced,
    });
  expect(redirect(true)).toBeUndefined();
  expect(redirect(false)?.decision).toBe('deny');
  expect(repo).toBeTruthy();
});

test("the main is never asked or fenced, but cannot write in an open agent's zone", () => {
  const { carnet, session, repo } = serverSession();
  const guard = (tool: string, input: unknown, agent?: number) =>
    guardServerCall(carnet, {
      session,
      agent,
      tool,
      input,
      cwd: repo,
      access: agent === undefined ? 'main' : 'isolated',
      fenced: true,
    });
  expect(guard('Write', { file_path: '/etc/rucher-x' })).toBeUndefined();
  expect(guard('Bash', { command: 'git commit -m x' })).toBeUndefined();
  const { agent } = carnet.agents.create(session, {
    name: 'expiry',
    task: 't',
    kind: 'implement',
    cold: true,
    mission: 'm',
  });
  const other = carnet.agents.create(session, {
    name: 'other',
    task: 't',
    kind: 'implement',
    cold: true,
    mission: 'm',
  }).agent;
  const inZone = join(agent.isolatedSpace!, 'cart.ts');
  expect(guard('Write', { file_path: inZone })).toMatchObject({
    decision: 'deny',
    reason: expect.stringContaining('expiry'),
  });
  expect(guard('Write', { file_path: inZone }, agent.id)).toBeUndefined();
  expect(guard('Write', { file_path: inZone }, other.id)?.decision).toBe('deny');
  expect(guard('Write', { file_path: join(repo, 'README.md') })).toBeUndefined();
});

test("a closed agent's zone is writable again, a symlink into an open one is denied", () => {
  const { carnet, session, repo } = serverSession();
  const { agent } = carnet.agents.create(session, {
    name: 'expiry',
    task: 't',
    kind: 'implement',
    cold: true,
    mission: 'm',
  });
  const guard = (file: string) =>
    guardServerCall(carnet, {
      session,
      tool: 'Write',
      input: { file_path: file },
      cwd: repo,
      access: 'main',
      fenced: true,
    });
  const link = join(dirname(agent.isolatedSpace!), 'link-to-expiry');
  symlinkSync(agent.isolatedSpace!, link);
  const inside = join(agent.isolatedSpace!, 'cart.ts');
  expect(guard(inside)?.decision).toBe('deny');
  expect(guard(join(link, 'cart.ts'))?.decision).toBe('deny');
  carnet.agents.drop(session, 'expiry');
  expect(guard(inside)).toBeUndefined();
});

function sessions(harness: string) {
  const first = serverSession(harness);
  const { carnet, repo, env } = first;
  const open = (at: Carnet, name: string) =>
    prepareServerNew(at, { kind: 'active', name, harness, env }).session.id;
  const beside = open(carnet, 'pay');
  const away = openWorkspaceCarnet(createWorkspace('blog', { env, repos: [repo] }), { env });
  const elsewhere = open(away, 'post');
  const implement = (session: string, name: string, isolatedSpace: string) =>
    carnet.agents.start(session, { name, task: 't', kind: 'implement', isolatedSpace, harness });
  const guard = (file: string, agent?: number) =>
    guardServerCall(carnet, {
      session: first.session,
      agent,
      tool: 'Write',
      input: { file_path: file },
      cwd: repo,
      access: agent === undefined ? 'main' : 'isolated',
      fenced: true,
    });
  return { ...first, beside, away, elsewhere, implement, guard };
}

const denied = (text: string) => ({ decision: 'deny', reason: expect.stringContaining(text) });

test.each(HARNESSES)(
  'the zone of an open agent of any other session is refused, in any workspace (%s)',
  (harness) => {
    const { carnet, session, beside, away, elsewhere, guard } = sessions(harness);
    const { agent: near } = carnet.agents.create(beside, {
      name: 'expiry',
      task: 't',
      kind: 'implement',
      cold: true,
      mission: 'm',
    });
    const { agent: far } = away.agents.create(elsewhere, {
      name: 'look',
      task: 't',
      kind: 'research',
    });
    const own = carnet.agents.create(session, { name: 'own', task: 't', kind: 'research' }).agent;
    const inZone = join(near.isolatedSpace!, 'cart.ts');
    const report = reportPath(away.workspace!, 'look', far.id);
    for (const caller of [undefined, own.id]) {
      expect(guard(inZone, caller)).toMatchObject(denied('agent expiry of session pay'));
      expect(guard(report, caller)).toMatchObject(denied('agent look of session post'));
    }
    carnet.agents.drop(beside, 'expiry');
    away.agents.drop(elsewhere, 'look');
    expect(guard(inZone)).toBeUndefined();
    expect(guard(report)).toBeUndefined();
  },
);

test.each(HARNESSES)(
  'a worktree shared with another session stays writable to its agent (%s)',
  (harness) => {
    const { session, beside, repo, implement, guard } = sessions(harness);
    const space = join(dirname(repo), 'shared');
    mkdirSync(space);
    const x = implement(session, 'x', space);
    implement(beside, 'y', space);
    const file = join(space, 'cart.ts');
    expect(guard(file, x.id)).toBeUndefined();
    expect(guard(file)).toMatchObject(denied('agent '));
    implement(session, 'z', space);
    expect(guard(file, x.id)).toMatchObject(denied('agent z: write there through that agent'));
  },
);

test.each(HARNESSES)('a whole repo held by another session stays writable (%s)', (harness) => {
  const { session, beside, repo, implement, guard } = sessions(harness);
  const file = join(repo, 'cart.ts');
  implement(beside, 'whole', repo);
  expect(guard(file)).toBeUndefined();
  implement(beside, 'above', dirname(repo));
  expect(guard(file)).toBeUndefined();
  implement(session, 'mine', repo);
  expect(guard(file)).toMatchObject(denied('agent mine'));
});

test.each(HARNESSES)('a report recorded at another path is refused (%s)', (harness) => {
  const { carnet, session, beside, guard } = sessions(harness);
  const own = carnet.agents.create(session, { name: 'own', task: 't', kind: 'research' }).agent;
  carnet.agents.create(beside, { name: 'ginto', task: 't', kind: 'research' });
  const recorded = join(carnet.workspace!.runDirectory, 'reports', 'ginto.md');
  expect(guard(recorded)).toBeUndefined();
  carnet.agents.update(beside, 'ginto', { status: 'running', reportPath: recorded });
  expect(guard(recorded)).toMatchObject(denied('agent ginto of session pay'));
  expect(guard(recorded, own.id)).toMatchObject(denied('agent ginto'));
});

test('a denied command stays denied under rucher run, and a heavy one is refused only once they reserve', () => {
  const { carnet, session, repo } = serverSession();
  const { agent } = carnet.agents.create(session, { name: 'look', task: 't', kind: 'research' });
  const config = join(carnet.env.RUCHER_HOME!, 'config');
  mkdirSync(config, { recursive: true });
  writeFileSync(join(config, 'config.json'), JSON.stringify({ heavy: [{ command: 'pnpm test' }] }));
  const reason = (command: string, options: { agent?: number; reserves?: boolean } = {}) =>
    guardServerCall(carnet, {
      session,
      agent: agent.id,
      tool: 'Bash',
      input: { command },
      cwd: repo,
      access: 'read-only',
      fenced: true,
      ...options,
    })?.reason;
  const denied = reason('git push');
  expect(denied).toBeTruthy();
  expect(reason('rucher run -- git push')).toBe(denied);
  expect(reason('true && rucher run -- git push')).toBe(denied);
  expect(reason('npx rucher run -- git push')).toContain('cannot be read');
  for (const hidden of ['! git push', '(git push)', '{ git push; }', 'cd /x; git commit']) {
    expect(reason(`rucher run -- ${hidden}`), hidden).toContain('cannot be read');
  }
  expect(reason('pnpm test')).toBeUndefined();
  expect(reason('pnpm test', { reserves: true })).toContain('rucher run -- pnpm test');
  expect(reason('rucher run -- pnpm test', { reserves: true })).toBeUndefined();
  // A session's own conversation too.
  const main = { agent: undefined, reserves: true } as { reserves: boolean };
  expect(reason('pnpm test', main)).toContain('rucher run -- pnpm test');
  expect(reason('rucher run rm x', main)).toContain('cannot be read');
});
