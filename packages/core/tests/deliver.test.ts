import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { rucherPaths } from '@rucher/system';
import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import { beforeEach, expect, test } from 'vite-plus/test';
import { kindDefOf } from '@rucher/protocol';
import { globalConfigPath, NEXT_ACTIONS, parseConfig } from '@rucher/config';
import { type Carnet, pullRequestText } from '../src/index.ts';
import { mainCheckoutBranch } from '../src/code/git-branches.ts';
import { createCarnetServer } from '../../mcp/src/index.ts';
import { deliverOf as deliverOfAgent } from '@rucher/carnet';
import { builtInDef, makeCarnet, SESSION } from './helpers.ts';

let carnet: Carnet;
let root: string;
let client: Client;

async function call(name: string, args: Record<string, unknown> = {}) {
  const result = await client.callTool({ name, arguments: args });
  const text = (result.content as { type: string; text?: string }[])
    .map((content) => content.text ?? '')
    .join('\n');
  return { text, isError: result.isError === true };
}

beforeEach(async () => {
  const made = makeCarnet();
  carnet = made.carnet;
  root = made.root;
  const server = createCarnetServer({
    carnet,
    env: { CLAUDE_CODE_SESSION_ID: SESSION },
    cwd: root,
    ppid: 1,
  });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  client = new Client({ name: 'test', version: '0.0.0' });
  await client.connect(clientTransport);
});

function report(name: string, body: string): string {
  const path = join(root, `${name}-scratch.md`);
  writeFileSync(path, body);
  return path;
}

const deliverOf = (name: string) => kindDefOf(carnet.agents.require(SESSION, name)).deliver;
const actionOf = (name: string) => carnet.status.agent(carnet.agents.require(SESSION, name)).action;
const nextOf = async (name: string) =>
  (await call('agent_report', { name })).text.split('\n\nNext:\n')[1];
const action = (name: string, part: string) => NEXT_ACTIONS[name]?.[part] ?? `missing ${name}`;

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], {
    cwd,
    encoding: 'utf8',
  });
}

// The workspace repo on main, with a worktree on an agent branch under the default prefix.
function repoWithWorktree(branch: string): string {
  const repo = join(root, 'api');
  git(repo, 'init', '-q', '-b', 'main');
  writeFileSync(join(repo, 'a.txt'), 'a\n');
  git(repo, 'add', 'a.txt');
  git(repo, 'commit', '-q', '-m', 'init');
  const worktree = join(root, 'worktrees', 'fix');
  git(repo, 'worktree', 'add', '-q', '-b', branch, worktree);
  return worktree;
}

test('deliver resolves from the kind, then the config, then the launch, only with a worktree', async () => {
  await call('agent_start', { name: 'one', task: 't', kind: 'implement', isolated: '/wt/one' });
  expect(deliverOf('one')).toEqual({ level: 'apply', target: 'main' });
  await call('agent_start', { name: 'two', task: 't', kind: 'implement', isolated: false });
  expect(deliverOf('two')).toBeUndefined();
  expect(
    (
      await call('agent_start', {
        name: 'three',
        task: 't',
        kind: 'implement',
        isolated: false,
        deliver: 'commit',
      })
    ).text,
  ).toContain('DELIVER_UNAVAILABLE');
  expect((await call('agent_start', { name: 'look', task: 't', kind: 'research' })).isError).toBe(
    false,
  );
  expect(deliverOf('look')).toBeUndefined();

  carnet.workspace!.config!.set('deliver.kinds.implement', { level: 'isolated', target: 'main' });
  await call('agent_start', { name: 'four', task: 't', kind: 'implement', isolated: '/wt/four' });
  expect(deliverOf('four')).toEqual({ level: 'isolated', target: 'main' });
  const started = await call('agent_start', {
    name: 'five',
    task: 't',
    kind: 'implement',
    isolated: '/wt/five',
    deliver: 'pr own',
  });
  expect(started.text).toContain('Deliver: pr on own');
  expect(deliverOf('five')).toEqual({ level: 'pr', target: 'own' });
});

test('a broken config file never stops a worktree fork: the kind deliver holds', async () => {
  const path = globalConfigPath(rucherPaths(carnet.env).config);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, '{"atonomy": "auto"}');
  const started = await call('agent_start', {
    name: 'fix',
    task: 't',
    kind: 'implement',
    isolated: '/wt/fix',
    deliver: 'commit',
  });
  expect(started.isError).toBe(false);
  expect(deliverOf('fix')).toEqual({ level: 'commit', target: 'main' });
  await call('agent_start', { name: 'other', task: 't', kind: 'implement', isolated: '/wt/o' });
  expect(deliverOf('other')).toEqual({ level: 'apply', target: 'main' });
});

test('a broken config file with no last valid copy refuses a cold agent', async () => {
  const path = globalConfigPath(rucherPaths(carnet.env).config);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, '{"atonomy": "auto"}');
  const cold = await call('agent_start', {
    name: 'look',
    task: 't',
    kind: 'research',
    cold: true,
    mission: 'Check it',
  });
  expect(cold.isError).toBe(true);
  expect(cold.text).toContain('CONFIG_INVALID');
  expect(carnet.agents.get(SESSION, 'look')).toBeUndefined();
});

test('a broken config file never stops a promotion', async () => {
  await call('agent_start', { name: 'cache', task: 't', kind: 'plan' });
  await call('agent_done', { name: 'cache', report_path: report('cache', '## Plan\n\n1. a') });
  const path = globalConfigPath(rucherPaths(carnet.env).config);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, '{"atonomy": "auto"}');
  const promoted = await call('agent_promote', {
    name: 'cache',
    kind: 'implement',
    isolated: '/wt/cache',
  });
  expect(promoted.isError).toBe(false);
  expect(carnet.agents.get(SESSION, 'cache')?.kind).toBe('implement');
});

test('a promotion that starts a new agent keeps its run when the config cannot be read', async () => {
  await call('agent_start', {
    name: 'look',
    task: 't',
    kind: 'research',
    cold: true,
    mission: 'Check it',
    model: 'haiku',
  });
  await call('agent_done', { name: 'look', report_path: report('look', 'found') });
  const path = globalConfigPath(rucherPaths(carnet.env).config);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, '{"atonomy": "auto"}');
  const promoted = await call('agent_promote', {
    name: 'look',
    kind: 'plan',
    new_name: 'notes',
    mission: 'Plan it',
  });
  expect(promoted.isError).toBe(false);
  expect(carnet.agents.get(SESSION, 'notes')).toMatchObject({
    harness: 'claude-code',
    model: 'haiku',
  });
});

test('target task is refused without the server, bot profile included', async () => {
  for (const [key, value] of parseConfig({ autonomy: 'bot' }, 'test')) {
    carnet.workspace!.config!.set(key, value);
  }
  const refused = await call('agent_start', {
    name: 'fix',
    task: 't',
    kind: 'implement',
    isolated: '/wt/fix',
  });
  expect(refused.text).toContain('DELIVER_UNAVAILABLE');
  expect(refused.text).toContain('target task');
  const kept = await call('agent_start', {
    name: 'fix',
    task: 't',
    kind: 'implement',
    isolated: '/wt/fix',
    deliver: 'commit',
  });
  expect(kept.isError).toBe(false);
});

test('a promotion resolves deliver again for the new kind', async () => {
  await call('agent_start', { name: 'cache', task: 't', kind: 'plan' });
  await call('agent_done', { name: 'cache', report_path: report('cache', '## Plan\n\n1. a') });
  const promoted = await call('agent_promote', {
    name: 'cache',
    kind: 'implement',
    isolated: '/wt/cache',
    deliver: 'commit own',
  });
  expect(promoted.text).toContain('Deliver: commit on own');
  expect(deliverOf('cache')).toEqual({ level: 'commit', target: 'own' });
});

test('deliver worktree leaves apply out: the agent waits under keep and closes with its branch', async () => {
  await call('agent_start', {
    name: 'fix',
    task: 't',
    kind: 'implement',
    isolated: '/wt/fix',
    deliver: 'isolated',
  });
  expect(
    (await call('agent_done', { name: 'fix', report_path: report('fix', '## Done\n\nx') })).text,
  ).toBe('👀 fix ready for review');
  expect(actionOf('fix')).toBe('keep');
  const next = await nextOf('fix');
  expect(next).toContain(action('deliver', 'keep'));
  expect(next).not.toContain(action('apply', 'option'));
  expect(next).toContain(
    action('spawn', 'option').replaceAll('{{kind}}', 'review').replace(':**', ' (Recommended):**'),
  );
  expect((await call('agent_step', { name: 'fix', step: 'applying' })).text).toContain(
    'DELIVER_INVALID',
  );
});

test('deliver commit on main offers the commit right after the checks', async () => {
  await call('agent_start', {
    name: 'fix',
    task: 't',
    kind: 'implement',
    isolated: '/wt/fix',
    deliver: 'commit',
  });
  await call('agent_done', { name: 'fix', report_path: report('fix', '## Done\n\nx') });
  const next = await nextOf('fix');
  expect(next).toContain(action('apply', 'steps'));
  expect(next!.indexOf('**Commit now (Recommended):**')).toBeGreaterThan(
    next!.indexOf(action('apply', 'steps')),
  );
});

test('deliver pr on own: commit, push and PR, each a step, then the agent closes', async () => {
  const worktree = repoWithWorktree('rucher/s/fix-ab12');
  writeFileSync(join(worktree, 'a.txt'), 'b\n');
  await call('agent_start', {
    name: 'fix',
    task: 't',
    kind: 'implement',
    isolated: worktree,
    deliver: 'pr own',
  });
  await call('agent_done', {
    name: 'fix',
    report_path: report('fix', '## Done\n\nx\n\n## Commit message\n\nFix the cache'),
  });
  expect(actionOf('fix')).toBe('commit');
  const toCommit = await nextOf('fix');
  expect(toCommit).toContain("own branch 'rucher/s/fix-ab12'");
  expect(toCommit).toContain(`git -C '${worktree}' add -A`);
  expect(toCommit).toContain("rucher report 'fix' --commit-message | git -C");
  expect(toCommit).not.toContain(action('apply', 'option'));
  expect((await call('agent_step', { name: 'fix', step: 'pushed' })).text).toContain(
    'DELIVER_INVALID',
  );

  expect((await call('agent_step', { name: 'fix', step: 'committed', commit: 'abc' })).text).toBe(
    '✅ fix committed abc · 📥 next: push and open its PR',
  );
  expect(actionOf('fix')).toBe('pr');
  const toPush = await nextOf('fix');
  expect(toPush).toContain(`git -C '${worktree}' push -u origin 'rucher/s/fix-ab12'`);
  expect(toPush).toContain("--base 'main' --head 'rucher/s/fix-ab12'");

  await call('agent_step', { name: 'fix', step: 'pushed' });
  expect(await nextOf('fix')).toContain("The branch 'rucher/s/fix-ab12' of 'fix' is pushed");
  expect((await call('agent_step', { name: 'fix', step: 'pr' })).text).toContain('LINK_REQUIRED');
  expect(
    (await call('agent_step', { name: 'fix', step: 'pr', link: 'https://example.test/pr/1' })).text,
  ).toBe('✅ fix PR https://example.test/pr/1, closed');
  const events = carnet.events.read(SESSION).map((event) => [event.type, event.link]);
  expect(events).toContainEqual(['pr', 'https://example.test/pr/1']);
  expect(carnet.agents.isolated().find((agent) => agent.name === 'fix')).toMatchObject({
    own: true,
    committed: true,
    pr: true,
  });
});

test('a branch outside the prefix is never committed nor pushed', async () => {
  const worktree = repoWithWorktree('feature/fix');
  writeFileSync(join(worktree, 'a.txt'), 'b\n');
  await call('agent_start', {
    name: 'fix',
    task: 't',
    kind: 'implement',
    isolated: worktree,
    deliver: 'pr own',
  });
  await call('agent_done', { name: 'fix', report_path: report('fix', '## Done\n\nx') });
  const toCommit = await nextOf('fix');
  expect(toCommit).toContain(
    'Do not commit or push: its branch feature/fix is outside rucher/, where Rucher keeps its branches.',
  );
  expect(toCommit).not.toContain('git commit');
  expect(toCommit).not.toContain('commit -F');
  expect(toCommit).not.toContain(action('deliver', 'option'));
  await call('agent_step', { name: 'fix', step: 'committed', commit: 'abc' });
  expect(await nextOf('fix')).toBe(
    'Do not push: its branch feature/fix is outside rucher/, where Rucher keeps its branches. Tell the human.',
  );
});

test('the PR base is the branch the worktree was cut from, recorded at launch', async () => {
  const worktree = repoWithWorktree('rucher/s/fix-ab12');
  await call('agent_start', {
    name: 'fix',
    task: 't',
    kind: 'implement',
    isolated: worktree,
    deliver: 'pr own',
  });
  expect(deliverOf('fix')).toEqual({ level: 'pr', target: 'own', base: 'main' });
  git(join(root, 'api'), 'checkout', '-q', '-b', 'other');
  await call('agent_done', { name: 'fix', report_path: report('fix', '## Done\n\nx') });
  await call('agent_step', { name: 'fix', step: 'committed', commit: 'abc' });
  expect(await nextOf('fix')).toContain("--base 'main'");
});

test('a detached main checkout gives no base and no push', async () => {
  expect(
    mainCheckoutBranch(
      'worktree /repo\nHEAD abc\ndetached\n\nworktree /wt/fix\nHEAD def\nbranch refs/heads/rucher/s/fix-ab12\n',
    ),
  ).toBeUndefined();
  expect(
    mainCheckoutBranch(
      'worktree /repo\nHEAD abc\nbranch refs/heads/main\n\nworktree /wt\nHEAD d\n',
    ),
  ).toBe('main');
  const worktree = repoWithWorktree('rucher/s/fix-ab12');
  git(join(root, 'api'), 'checkout', '-q', '--detach');
  await call('agent_start', {
    name: 'fix',
    task: 't',
    kind: 'implement',
    isolated: worktree,
    deliver: 'pr own',
  });
  expect(deliverOf('fix')).toEqual({ level: 'pr', target: 'own' });
  await call('agent_done', { name: 'fix', report_path: report('fix', '## Done\n\nx') });
  await call('agent_step', { name: 'fix', step: 'committed', commit: 'abc' });
  expect(await nextOf('fix')).toBe(
    'Do not push: the main checkout is on no branch, so the PR has no base. Tell the human.',
  );
});

test('deliver commit on own closes the agent at its commit', async () => {
  await call('agent_start', {
    name: 'fix',
    task: 't',
    kind: 'implement',
    isolated: '/wt/fix',
    deliver: 'commit own',
  });
  await call('agent_done', { name: 'fix', report_path: report('fix', '## Done\n\nx') });
  expect((await call('agent_step', { name: 'fix', step: 'committed', commit: 'abc' })).text).toBe(
    '✅ fix committed abc, closed',
  );
});

test('a PR title and body come from the report, without a token spent', () => {
  const markdown =
    '# fix\n\n## Done\n\n- cache.ts\n\n## Deviations\n\nnone\n\n## To test\n\n`pnpm test`\n\n## Risks\n\nlow\n\n## Commit message\n\n`Fix the cache key`\n\n## Learnings\n\nnone';
  expect(pullRequestText(markdown)).toEqual({
    title: 'Fix the cache key',
    body: '## Done\n\n- cache.ts\n\n## To test\n\n`pnpm test`\n\n## Risks\n\nlow',
  });
});

test('a snapshot taken before deliver reads as apply on main, and only with a worktree', () => {
  const kindDef = { ...builtInDef('implement'), deliver: undefined };
  expect(deliverOfAgent({ name: 'old', kindDef, isolatedSpace: '/wt/old' })).toEqual({
    level: 'apply',
    target: 'main',
  });
  expect(deliverOfAgent({ name: 'old', kindDef, isolatedSpace: null })).toBeUndefined();
});
