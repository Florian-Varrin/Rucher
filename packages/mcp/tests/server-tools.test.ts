import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import {
  type AgentEffect,
  type AgentRuntime,
  type CallerIdentity,
  createWorkspace,
  openWorkspaceCarnet,
  prepareServerNew,
  SERVER_INSTRUCTIONS,
} from '@rucher/core';
import { createHttpHandler } from '../src/index.ts';
import { tempDirectory } from '../../core/tests/helpers.ts';

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

function repo(root: string, name: string): string {
  const path = join(root, name);
  mkdirSync(path, { recursive: true });
  git(path, 'init', '-q', '-b', 'develop');
  writeFileSync(join(path, 'README.md'), `${name}\n`);
  git(path, 'add', '.');
  git(path, 'commit', '-q', '-m', 'first');
  return path;
}

// A server session of a workspace with two repos, its main and one agent served over HTTP, and a
// runtime that records what the tools ask of it.
function served(options: { failing?: string } = {}) {
  const root = tempDirectory('server-tools-');
  const env: NodeJS.ProcessEnv = {
    RUCHER_HOME: join(root, 'rucher'),
    CLAUDE_CONFIG_DIR: join(root, 'claude'),
  };
  const workspace = createWorkspace('shop', {
    env,
    repos: [repo(root, 'shop-api'), repo(root, 'shop-web')],
  });
  const carnet = openWorkspaceCarnet(workspace, { env });
  const session = prepareServerNew(carnet, {
    kind: 'active',
    name: 'cart',
    harness: 'claude-code',
    env,
  }).session.id;
  const bound = carnet.agents.create(session, { name: 'bound', task: 't', kind: 'research' });
  const effects: AgentEffect[] = [];
  const record = (effect: AgentEffect) => {
    effects.push(effect);
    return options.failing ? Promise.reject(new Error(options.failing)) : Promise.resolve();
  };
  const runtime: AgentRuntime = {
    launch: (agent) => record({ type: 'launch', agent }),
    wake: (agent, message) => record({ type: 'wake', agent, message }),
    restart: (agent, message) => record({ type: 'restart', agent, message }),
    close: (agent) => record({ type: 'close', agent }),
    interrupt: () => Promise.resolve(),
    compact: () => Promise.resolve(),
    passOn: () => Promise.resolve(),
    blocked: () => Promise.resolve(),
    enqueueMain: () => undefined,
    held: () => Promise.resolve(),
  };
  const tokens = new Map<string, CallerIdentity>([
    ['main-token', { session, agent: null }],
    ['agent-token', { session, agent: bound.agent.id }],
  ]);
  const handler = createHttpHandler({
    carnetOf: () => carnet,
    identify: (token) => tokens.get(token),
    runtime,
  });
  const fetch = (input: string | URL | Request, init?: RequestInit) =>
    handler.fetch(new Request(input, init));
  return { carnet, root, session, effects, fetch };
}

async function connect(fetch: typeof globalThis.fetch, token: string) {
  const transport = new StreamableHTTPClientTransport(new URL('http://127.0.0.1/mcp'), {
    fetch,
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
  });
  const client = new Client({ name: 'test', version: '0.0.0' });
  await client.connect(transport);
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const result = await client.callTool({ name, arguments: args });
    return (result.content as { text?: string }[]).map((part) => part.text ?? '').join('');
  };
  return { client, call };
}

test('a server main gets the server tools and instructions, and no launch call to make', async () => {
  const { carnet, session, effects, fetch } = served();
  const { client, call } = await connect(fetch, 'main-token');
  expect(client.getInstructions()).toBe(SERVER_INSTRUCTIONS);
  const names = (await client.listTools()).tools.map((tool) => tool.name);
  for (const name of [
    'agent_create',
    'agent_modify',
    'agent_report',
    'agent_promote',
    'agent_inject',
    'agent_step',
  ]) {
    expect(names).toContain(name);
  }
  expect(names).not.toContain('agent_start');

  const cold = await call('agent_create', {
    name: 'expiry',
    task: 'Find where carts expire',
    kind: 'research',
    cold: true,
    mission: 'Find where carts expire.',
  });
  expect(cold).toContain('The server starts it cold, with its brief');
  expect(cold).not.toContain('Launch:');
  const fork = await call('agent_create', { name: 'ttl', task: 't', kind: 'plan', fork: true });
  expect(fork).toContain('The server forks it when your turn ends');
  const expiry = carnet.agents.require(session, 'expiry').id;
  const ttl = carnet.agents.require(session, 'ttl').id;
  expect(effects).toEqual([
    { type: 'launch', agent: expiry },
    { type: 'launch', agent: ttl },
  ]);
  await client.close();
});

test('agent_create makes the sandbox it is asked for', async () => {
  const { carnet, session, fetch } = served();
  const { client, call } = await connect(fetch, 'main-token');
  const args = { name: 'spike', task: 't', kind: 'research', fork: true, sandbox: true };
  const created = await call('agent_create', args);
  const sandbox = carnet.agents.require(session, 'spike').sandbox!;
  expect(sandbox).toMatch(/sandboxes[\\/]spike$/);
  expect(created).toContain(`Sandbox: ${sandbox}`);
  await client.close();
});

test('agent_create makes a worktree in the repo it names', async () => {
  const { carnet, session, fetch } = served();
  const { client, call } = await connect(fetch, 'main-token');
  expect(await call('agent_create', { name: 'cache', task: 't', kind: 'implement' })).toMatch(
    /^ISOLATION_REQUIRED: .*2 repos \(shop-api, shop-web\): name the repo/,
  );
  const created = await call('agent_create', {
    name: 'cache',
    task: 't',
    kind: 'implement',
    repo: 'shop-web',
  });
  const worktree = carnet.agents.require(session, 'cache').isolatedSpace!;
  expect(created).toContain(`Works in: ${worktree}`);
  expect(git(worktree, 'show', 'HEAD:README.md')).toBe('shop-web');
  await client.close();
});

test('the gestures of a server main hand their effects to the runtime', async () => {
  const { carnet, root, session, effects, fetch } = served();
  const { client, call } = await connect(fetch, 'main-token');
  await call('agent_create', { name: 'expiry', task: 't', kind: 'research', fork: true });
  const expiry = carnet.agents.require(session, 'expiry');
  const report = join(root, 'expiry.md');
  writeFileSync(report, '# expiry\n\n## For the main\n\nCarts never expire.\n');
  carnet.agents.finishWith(session, 'expiry', { reportPath: report });
  carnet.agents.turnEnded(expiry.id);
  effects.length = 0;

  const next = await call('agent_report', { name: 'expiry' });
  expect(next).toContain('`agent_modify` with the human');
  expect(next).not.toContain('SendMessage');

  expect(await call('agent_modify', { name: 'expiry', text: 'Look at the cron too' })).toBe(
    '⏳ expiry back to work with the changes',
  );
  carnet.agents.finishWith(session, 'expiry', { reportPath: report });
  carnet.agents.turnEnded(expiry.id);
  const promoted = await call('agent_promote', { name: 'expiry', kind: 'plan' });
  const kept = carnet.agents.require(session, 'expiry').reportPath!;
  expect(promoted).toContain('The server tells it it is now a plan agent');
  carnet.agents.finishWith(session, 'expiry', { reportPath: report });
  carnet.agents.turnEnded(expiry.id);
  expect(await call('agent_step', { name: 'expiry', step: 'dropped', note: 'done' })).toContain(
    'expiry dropped, closed',
  );
  expect(effects).toEqual([
    { type: 'wake', agent: expiry.id, message: 'Look at the cron too' },
    {
      type: 'wake',
      agent: expiry.id,
      message: [
        'You are now a plan agent: read your contract with `agent_brief`.',
        `Your report: ${kept}`,
        `Your earlier report is kept in ${kept.replace(/md$/, 'research.md')}`,
      ].join('\n'),
    },
    { type: 'close', agent: expiry.id },
  ]);
  await client.close();
});

test('a triage that sends findings back wakes the target, and agent_drop closes', async () => {
  const { carnet, root, session, effects, fetch } = served();
  const { client, call } = await connect(fetch, 'main-token');
  await call('agent_create', { name: 'cache', task: 't', kind: 'implement', repo: 'shop-api' });
  const report = join(root, 'report.md');
  writeFileSync(report, '# report\n');
  carnet.agents.finishWith(session, 'cache', { reportPath: report });
  carnet.agents.turnEnded(carnet.agents.require(session, 'cache').id);
  await call('agent_create', {
    name: 'cache-check',
    task: 't',
    kind: 'review',
    target: 'cache',
    fork: true,
  });
  carnet.agents.finishWith(session, 'cache-check', {
    reportPath: report,
    findings: [{ severity: 'blocking', location: 'cache.ts:3', text: 'no ttl', fix: 'add one' }],
  });
  carnet.agents.turnEnded(carnet.agents.require(session, 'cache-check').id);
  effects.length = 0;
  const decided = await call('review_decide', {
    name: 'cache-check',
    decisions: [{ n: 1, decision: 'sent' }],
  });
  expect(decided).toContain('sent to cache:');
  const cache = carnet.agents.require(session, 'cache').id;
  expect(effects).toEqual([
    { type: 'wake', agent: cache, message: expect.stringContaining('no ttl') },
    { type: 'close', agent: carnet.agents.get(session, 'cache-check')!.id },
  ]);
  effects.length = 0;
  await call('agent_drop', { name: 'cache', reason: 'abandoned' });
  expect(effects).toEqual([{ type: 'close', agent: cache }]);
  await client.close();
});

test('launch_prepare readies the proposal the human asked for and never launches', async () => {
  const { carnet, session, effects, fetch } = served();
  const { client, call } = await connect(fetch, 'main-token');
  expect((await client.listTools()).tools.map((tool) => tool.name)).toContain('launch_prepare');
  carnet.launchProposals.request(session, {
    instruction: 'Find where carts expire',
    kind: 'research',
  });
  const fields = { proposal: 1, name: 'expiry', task: 'Find where carts expire', kind: 'research' };
  expect(await call('launch_prepare', { ...fields, mode: 'cold' })).toMatch(/mission/);
  expect(carnet.launchProposals.require(session, 1).status).toBe('requested');
  const text = await call('launch_prepare', { ...fields, mode: 'cold', mission: 'Find it.' });
  expect(text).toBe('Launch proposal 1 is ready for the supervisor. Do not launch it.');
  expect(carnet.launchProposals.require(session, 1)).toMatchObject({
    status: 'ready',
    fields: { name: 'expiry', mode: 'cold', mission: 'Find it.' },
  });
  expect(carnet.agents.get(session, 'expiry')).toBeUndefined();
  expect(effects).toEqual([]);
  await client.close();
});

test('launch_propose readies a launch the human did not ask for and never launches', async () => {
  const { carnet, session, effects, fetch } = served();
  const { client, call } = await connect(fetch, 'main-token');
  const listed = (await client.listTools()).tools.find((tool) => tool.name === 'launch_propose');
  expect(listed?.inputSchema.properties?.kind).toMatchObject({
    description: expect.stringContaining('Required unless preset'),
  });
  const fields = { name: 'expiry', task: 'Find where carts expire', kind: 'research' };
  expect(await call('launch_propose', { ...fields, mode: 'cold' })).toMatch(/mission/);
  expect(carnet.launchProposals.open(session)).toEqual([]);
  expect(await call('launch_propose', { ...fields, mode: 'cold', mission: 'Find it.' })).toBe(
    'Launch proposal 1 is ready for the supervisor. Do not launch it.',
  );
  expect(carnet.launchProposals.require(session, 1).status).toBe('ready');
  expect(carnet.agents.get(session, 'expiry')).toBeUndefined();
  expect(effects).toEqual([]);
  await client.close();
});

test("an agent token gets AGENT_BOUND on the main's agent tools", async () => {
  const { fetch } = served();
  const { client, call } = await connect(fetch, 'agent-token');
  const calls: [string, Record<string, unknown>][] = [
    ['agent_create', { name: 'x', task: 't', kind: 'research' }],
    ['launch_prepare', { proposal: 1, name: 'x', task: 't', kind: 'research', mode: 'fork' }],
    ['launch_propose', { name: 'x', task: 't', kind: 'research', mode: 'fork' }],
    ['agent_modify', { name: 'bound', text: 't' }],
    ['agent_report', { name: 'bound' }],
    ['agent_promote', { name: 'bound', kind: 'plan' }],
    ['agent_inject', { name: 'bound' }],
    ['agent_step', { name: 'bound', step: 'dropped' }],
  ];
  for (const [name, args] of calls) expect(await call(name, args), name).toMatch(/^AGENT_BOUND:/);
  await client.close();
});

test("a runtime failure after the write is told in the tool's text, not as an error", async () => {
  const { carnet, root, session, fetch } = served({ failing: 'claude not found' });
  try {
    const { client } = await connect(fetch, 'main-token');
    const result = await client.callTool({
      name: 'agent_create',
      arguments: { name: 'expiry', task: 't', kind: 'research', cold: true, mission: 'Look.' },
    });
    expect(result.isError).toBeFalsy();
    expect((result.content as { text: string }[])[0]?.text).toContain(
      'Saved, but the server could not run the agent: claude not found.',
    );
    expect(carnet.agents.get(session, 'expiry')?.status).toBe('running');
    await client.close();
  } finally {
    carnet.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('a server main still passing worktree is refused and nothing is made', async () => {
  const { carnet, session, effects, fetch } = served();
  const { client, call } = await connect(fetch, 'main-token');
  const args = { name: 'cache', task: 't', kind: 'implement', repo: 'shop-web', worktree: false };
  for (const tool of ['agent_create', 'agent_promote']) {
    expect(await call(tool, args)).toBe('INVALID_INPUT: worktree is now isolated');
  }
  expect(carnet.agents.get(session, 'cache')).toBeUndefined();
  expect(effects).toEqual([]);
  await client.close();
});
