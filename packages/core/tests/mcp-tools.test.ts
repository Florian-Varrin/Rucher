import { globalConfigPath } from '@rucher/config';
import { rucherPaths } from '@rucher/system';
import { RucherError } from '@rucher/protocol';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import { beforeAll, expect, test } from 'vite-plus/test';
import { type Carnet, openCarnet } from '../src/index.ts';
import { INSTRUCTIONS, toolsFor } from '../src/index.ts';
import { createCarnetServer } from '../../mcp/src/index.ts';
import { makeCarnet, SESSION, tempDirectory, testHome } from './helpers.ts';

let carnet: Carnet;
let made: ReturnType<typeof makeCarnet>;
let client: Client;

async function call(name: string, args: Record<string, unknown> = {}) {
  const result = await client.callTool({ name, arguments: args });
  const text = (result.content as { type: string; text?: string }[])
    .map((content) => content.text ?? '')
    .join('\n');
  return { text, isError: result.isError === true, structured: result.structuredContent };
}

beforeAll(async () => {
  made = makeCarnet();
  carnet = made.carnet;
  const server = createCarnetServer({
    carnet,
    env: { CLAUDE_CODE_SESSION_ID: SESSION },
    cwd: made.root,
    ppid: 1,
  });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  client = new Client({ name: 'test', version: '0.0.0' });
  await client.connect(clientTransport);
});

test("instructions fit Claude Code's limit and tools are listed", async () => {
  expect(INSTRUCTIONS.length).toBeLessThan(4096);
  const { tools } = await client.listTools();
  expect(tools.map((tool) => tool.name).sort()).toEqual(
    toolsFor('interactive')
      .map((tool) => tool.name)
      .sort(),
  );
  const start = tools.find((tool) => tool.name === 'agent_start');
  expect(start?.inputSchema).toMatchObject({ type: 'object', required: ['name', 'task'] });
});

test('log_event takes no type the server alone writes', async () => {
  for (const type of ['plan_sent', 'plan_refused']) {
    expect((await call('log_event', { type })).isError).toBe(true);
  }
});

test('main and fork lifecycle through the protocol', async () => {
  const started = await call('agent_start', {
    name: 'banner',
    task: 'Add banner',
    kind: 'plan',
  });
  const id = carnet.agents.require(SESSION, 'banner').id;
  const destination = join(made.root, 'reports', `banner-${id}.md`);
  expect(started.text).toBe(
    `⏳ banner started in workspace ${carnet.workspace?.name}\nJob 1: Banner\nagent_done copies the report to ${destination}\nRun: claude-code\nFrom harness: the session's\nLaunch: Agent, subagent_type fork, description banner, prompt starting "You are agent \`banner\`.", then the task, "Your contract and brief: \`agent_brief\` with your name.", the report path <scratchpad>/banner.md`,
  );
  expect(started.structured).toBeUndefined();
  expect(existsSync(dirname(destination))).toBe(true);
  expect(
    (await call('agent_update', { name: 'banner', status: 'running', note: 'halfway' })).text,
  ).toBe('⏳ [pl] banner — halfway');
  expect(
    (
      await call('agent_done', {
        name: 'banner',
        report_path: '/tmp/banner.md',
        has_questions: true,
      })
    ).text,
  ).toBe('❓ banner needs answers');
  expect((await call('table_set', { text: 'Step 1 — applying' })).text).toBe(
    '💬 Step 1 — applying',
  );
  expect(
    (await call('log_event', { type: 'committed', agent: 'banner', commit: 'abc123' })).text,
  ).toBe('logged committed banner abc123');

  await call('agent_update', {
    name: 'banner',
    status: 'answer',
    report_path: '/repo/forks/banner.md',
  });
  const list = await call('agent_list');
  expect(list.text).toBe(
    '❓ banner plan [answer] → validate (report: /repo/forks/banner.md) (job 1)',
  );

  expect((await call('agent_drop', { name: 'banner', reason: 'merged' })).text).toBe(
    'banner closed',
  );
  expect((await call('agent_list')).text).toBe('no open agents');
  expect((await call('table_clear')).text).toBe('Main line cleared');

  expect(carnet.events.read(SESSION).map((event) => event.type)).toEqual([
    'started',
    'finished',
    'committed',
    'dropped',
  ]);
  expect(carnet.sessions.get(SESSION)?.kind).toBe('temp');
});

test('queue_reorder reports the waiting order', async () => {
  await call('agent_start', { name: 'a', task: 't', kind: 'plan' });
  await call('agent_start', { name: 'b', task: 't', kind: 'plan' });
  await call('agent_done', { name: 'a', report_path: 'a.md', has_questions: false });
  await call('agent_done', { name: 'b', report_path: 'b.md', has_questions: true });
  expect((await call('queue_reorder', { names: ['a'] })).text).toBe('Waiting order: a, b');
});

test('carnet errors come back as tool errors, validation errors too', async () => {
  const dup = await call('agent_start', { name: 'a', task: 'again', kind: 'plan' });
  expect(dup.isError).toBe(true);
  expect(dup.text).toContain('AGENT_EXISTS');
  const kindless = await call('agent_start', { name: 'k', task: 't' });
  expect(kindless.isError).toBe(true);
  expect(kindless.text).toContain('kind is required: a registered kind');
  const unknown = await call('agent_start', { name: 'u', task: 't', kind: 'poem' });
  expect(unknown.text).toContain(
    'No kind named poem: research, plan, implement, review, verify, free',
  );
  const planWithWorktree = await call('agent_start', {
    name: 'p',
    task: 't',
    kind: 'plan',
    isolated: '/wt/p',
  });
  expect(planWithWorktree.text).toContain('INVALID_KIND');
  const bad = await call('table_set', { text: 'x', status: 'closed' });
  expect(bad.isError).toBe(true);
  expect(bad.text).toContain('Input validation error');
  const invalid = await call('agent_update', { name: 'a', status: 'closed' });
  expect(invalid.isError).toBe(true);
  expect(invalid.text).toContain('Input validation error');
});

test('an explicit session lets the reads look at another session by full id or id prefix', async () => {
  const otherId = '9cd374b8-9225-4ad8-8407-f38398966ed3';
  carnet.sessions.ensure(otherId, made.root);
  carnet.agents.start(otherId, { name: 'x', task: 't', kind: 'plan' });
  const byId = await call('agent_list', { session: otherId });
  expect(byId.isError).toBe(false);
  expect(byId.text).toContain('x');
  const byPrefix = await call('agent_list', { session: '9cd374b8' });
  expect(byPrefix.isError).toBe(false);
  const typo = await call('agent_list', { session: 'nope-session' });
  expect(typo.isError).toBe(true);
  expect(typo.text).toContain('SESSION_NOT_FOUND');
});

test('a lazy carnet that has no workspace answers NO_WORKSPACE instead of failing to start', async () => {
  const server = createCarnetServer({
    carnet: () => {
      throw new RucherError('NO_WORKSPACE', 'no workspace here');
    },
    env: {},
    ppid: 1,
  });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const lazyClient = new Client({ name: 'lazy', version: '0.0.0' });
  await lazyClient.connect(clientTransport);
  const result = await lazyClient.callTool({ name: 'agent_list', arguments: {} });
  expect(result.isError).toBe(true);
  expect(JSON.stringify(result.content)).toContain('NO_WORKSPACE');
});

test('agent_done copies the report to the workspace destination', async () => {
  await call('agent_start', { name: 'copied', task: 't', kind: 'plan' });
  const source = join(made.root, 'copied-scratch.md');
  writeFileSync(source, '# copied report');
  await call('agent_done', { name: 'copied', report_path: source, has_questions: false });
  const id = carnet.agents.require(SESSION, 'copied').id;
  const destination = join(made.root, 'reports', `copied-${id}.md`);
  expect(readFileSync(destination, 'utf8')).toBe('# copied report');
  expect(carnet.agents.get(SESSION, 'copied')?.reportPath).toBe(destination);
});

test('agent_start records the kind, refused when omitted, and a review target', async () => {
  await call('agent_start', { name: 'look', task: 't', kind: 'research' });
  await call('agent_start', { name: 'plain', task: 't', kind: 'plan' });
  await call('agent_start', { name: 'built', task: 't', kind: 'implement', isolated: false });
  carnet.agents.update(SESSION, 'built', { status: 'apply' });
  await call('agent_start', {
    name: 'audit',
    task: 't',
    kind: 'review',
    mission: 'Check it',
    target: 'built',
  });
  expect(carnet.agents.get(SESSION, 'look')?.kind).toBe('research');
  expect(carnet.agents.get(SESSION, 'plain')?.kind).toBe('plan');
  expect(carnet.agents.get(SESSION, 'audit')?.target).toBe('built');
  expect(
    (
      await call('agent_start', {
        name: 'r3',
        task: 't',
        kind: 'review',
        mission: 'Check it',
        target: 'look',
      })
    ).text,
  ).toContain('INVALID_TARGET');
  expect((await call('agent_start', { name: 'odd', task: 't', kind: 'other' })).isError).toBe(true);
  expect(
    (await call('agent_start', { name: 'r2', task: 't', kind: 'review', mission: 'Check it' }))
      .isError,
  ).toBe(true);
});

test('agent_start gives a cold agent its model from the config, a fork none, and refuses what cannot run', async () => {
  // The line before the launch, which always comes last: why the agent runs on what it does.
  const lastLine = async (args: Record<string, unknown>) =>
    (await call('agent_start', { task: 't', ...args })).text.split('\n').at(-2);
  expect(
    await lastLine({ name: 'web-docs', kind: 'research', cold: true, mission: 'Check it' }),
  ).toBe('From harness: run.default (default)');
  expect(await lastLine({ name: 'web-look', kind: 'research' })).toBe(
    "From harness: the session's",
  );
  const path = globalConfigPath(rucherPaths(carnet.env).config);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify({ run: { review: 'claude-code/opus' } }));
  carnet.agents.start(SESSION, { name: 'made', task: 't', kind: 'implement' });
  carnet.agents.update(SESSION, 'made', { status: 'apply' });
  expect(
    await lastLine({ name: 'made-check', kind: 'review', mission: 'Check it', target: 'made' }),
  ).toBe('From harness: run.kinds.review (global · key) · model: run.kinds.review (global · key)');
  expect(
    await lastLine({
      name: 'web-api',
      kind: 'research',
      cold: true,
      mission: 'Check it',
      model: 'haiku',
    }),
  ).toBe('From harness: run.default (default) · model: launch');
  const fork = await call('agent_start', { name: 'tuned', task: 't', kind: 'plan', model: 'opus' });
  expect(fork.text).toContain("A fork keeps the session's harness and model");
  expect(carnet.agents.get(SESSION, 'tuned')).toBeUndefined();
  writeFileSync(path, JSON.stringify({ run: { review: 'grok-build/grok-4.7' } }));
  const other = await call('agent_start', {
    name: 'made-rv',
    task: 't',
    kind: 'review',
    target: 'made',
  });
  expect(other.isError).toBe(true);
  expect(other.text).toContain('HARNESS_UNAVAILABLE');
  writeFileSync(path, '{ broken');
  expect((await call('agent_start', { name: 'still', task: 't', kind: 'plan' })).isError).toBe(
    false,
  );
  writeFileSync(path, '{}');
});

test('agent_start picks in run.allowed, refuses a pick outside it and no pick', async () => {
  const path = globalConfigPath(rucherPaths(carnet.env).config);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify({ run: { allowed: ['claude-code/sonnet'] } }));
  try {
    const picked = await call('agent_start', {
      name: 'allowed-look',
      task: 't',
      kind: 'review',
      target: 'main',
      mission: 'Check it',
      model: 'sonnet',
    });
    expect(picked.isError).toBe(false);
    expect(picked.text).toContain('model: the session');
    const outside = await call('agent_start', {
      name: 'outside-look',
      task: 't',
      kind: 'review',
      target: 'main',
      mission: 'Check it',
      model: 'opus',
    });
    expect(outside.isError).toBe(true);
    expect(outside.text).toContain('not in run.allowed');
    const none = await call('agent_start', {
      name: 'none-look',
      task: 't',
      kind: 'review',
      target: 'main',
      mission: 'Check it',
    });
    expect(none.isError).toBe(true);
    expect(none.text).toContain('Pick a run from run.allowed');
    writeFileSync(path, JSON.stringify({ run: { allowed: [] } }));
    const empty = await call('agent_start', {
      name: 'empty-look',
      task: 't',
      kind: 'review',
      target: 'main',
      mission: 'Check it',
    });
    expect(empty.isError).toBe(false);
    const split = await call('agent_start', {
      name: 'split-look',
      task: 't',
      kind: 'review',
      target: 'main',
      mission: 'Check it',
      model: 'claude-code/sonnet',
    });
    expect(split.isError).toBe(false);
    expect(carnet.agents.get(SESSION, 'split-look')).toMatchObject({
      harness: 'claude-code',
      model: 'sonnet',
    });
    writeFileSync(path, JSON.stringify({ run: { allowed: ['claude-code/sonnet'] } }));
    const said = await call('agent_start', {
      name: 'said-look',
      task: 't',
      kind: 'review',
      target: 'main',
      mission: 'Check it',
      model: 'opus',
      person: true,
    });
    expect(said.isError).toBe(false);
    expect(said.text).toContain('model: launch');
    const listed = await call('agent_start', {
      name: 'listed-look',
      task: 't',
      kind: 'review',
      target: 'main',
      mission: 'Check it',
      model: 'claude-code/sonnet',
    });
    expect(listed.isError).toBe(false);
  } finally {
    writeFileSync(path, '{}');
  }
});

test('an ignored workspace config refuses cold agents only', async () => {
  const workspace = carnet.workspace!;
  workspace.configProblem = 'workspace.json: atonomy: unknown key';
  try {
    const cold = await call('agent_start', {
      name: 'cfg-cold',
      task: 't',
      kind: 'research',
      cold: true,
      mission: 'Check it',
    });
    expect(cold.isError).toBe(true);
    expect(cold.text).toContain('CONFIG_INVALID');
    expect(cold.text).toContain('atonomy');
    expect(carnet.agents.get(SESSION, 'cfg-cold')).toBeUndefined();
    const fork = await call('agent_start', { name: 'cfg-fork', task: 't', kind: 'plan' });
    expect(fork.isError).toBe(false);
  } finally {
    workspace.configProblem = undefined;
  }
});

test('agent_start launches plan and implement as forks unless told cold, and checks the choice', async () => {
  await call('agent_start', { name: 'quick', task: 't', kind: 'implement', isolated: false });
  expect(carnet.agents.get(SESSION, 'quick')?.context).toBe('fork');
  expect(
    (
      await call('agent_start', {
        name: 'brief-less',
        task: 't',
        kind: 'implement',
        isolated: false,
        cold: true,
      })
    ).text,
  ).toContain('MISSION_REQUIRED');
  const cold = await call('agent_start', {
    name: 'checkout',
    task: 't',
    kind: 'implement',
    isolated: false,
    cold: true,
    mission: 'Implement the plan',
  });
  expect(cold.isError).toBeFalsy();
  expect(carnet.agents.get(SESSION, 'checkout')?.context).toBe('cold');
  expect(
    (await call('agent_start', { name: 'both', task: 't', kind: 'plan', cold: true, fork: true }))
      .text,
  ).toContain('INVALID_KIND');
  const forked = await call('agent_start', {
    name: 'forked-check',
    task: 't',
    kind: 'review',
    target: 'main',
    fork: true,
  });
  expect(forked.isError).toBeFalsy();
  expect(carnet.agents.get(SESSION, 'forked-check')?.context).toBe('fork');
});

test('table_set sets text and status only, the turn stays with the hooks', async () => {
  carnet.turn.start(SESSION);
  await call('table_set', { text: 'shop fix', status: 'test' });
  expect(carnet.table.get(SESSION)).toMatchObject({ text: 'shop fix', status: 'test' });
  expect(carnet.turn.get(SESSION)).toBe('working');
  await call('table_clear');
});

test('agent_step walks a fork from answers to commit in one call per step', async () => {
  await call('agent_start', { name: 'cart', task: 't', kind: 'implement', isolated: false });
  await call('agent_done', { name: 'cart', report_path: 'cart.md', has_questions: true });
  expect((await call('agent_step', { name: 'cart', step: 'answered', note: 'yes' })).text).toBe(
    'logged answered · 📥 cart apply',
  );
  expect((await call('agent_step', { name: 'cart', step: 'applying' })).text).toBe(
    '⚙️ cart applying',
  );
  expect(carnet.table.get(SESSION)).toMatchObject({ text: 'cart applying', status: null });
  await call('agent_step', { name: 'cart', step: 'applied' });
  expect(carnet.agents.get(SESSION, 'cart')?.status).toBe('test');
  expect(carnet.table.get(SESSION)).toBeUndefined();
  await call('agent_step', { name: 'cart', step: 'tested' });
  expect(carnet.agents.get(SESSION, 'cart')?.status).toBe('test');
  expect(carnet.table.get(SESSION)).toBeUndefined();
  expect((await call('agent_step', { name: 'cart', step: 'committed' })).text).toContain(
    'COMMIT_REQUIRED',
  );
  expect(
    (await call('agent_step', { name: 'cart', step: 'committed', commit: 'abc123' })).text,
  ).toBe('✅ cart committed abc123, closed');
  expect(carnet.agents.get(SESSION, 'cart')?.status).toBe('closed');
  expect(carnet.table.get(SESSION)).toBeUndefined();
  const types = carnet.events
    .read(SESSION, 200, true)
    .filter((event) => event.agent === 'cart')
    .map((event) => event.type);
  expect(types).toEqual([
    'started',
    'finished',
    'answered',
    'applied',
    'tested',
    'committed',
    'dropped',
  ]);
});

test('agent_step next overrides the status, dropped closes with the reason', async () => {
  await call('agent_start', { name: 'promo', task: 't', kind: 'plan' });
  await call('agent_done', { name: 'promo', report_path: 'promo.md', has_questions: true });
  await call('table_set', { text: 'promo: report, questions', status: 'answer' });
  await call('agent_step', { name: 'promo', step: 'answered', next: 'running' });
  expect(carnet.agents.get(SESSION, 'promo')?.status).toBe('running');
  expect(carnet.table.get(SESSION)).toBeUndefined();
  expect(
    (await call('agent_step', { name: 'promo', step: 'dropped', note: 'not needed' })).text,
  ).toBe('promo dropped, closed');
  expect(carnet.events.read(SESSION, 1)[0]).toMatchObject({ type: 'dropped', note: 'not needed' });
  expect((await call('agent_step', { name: 'ghost', step: 'tested' })).text).toContain(
    'AGENT_NOT_FOUND',
  );
});

test('a session needs a workspace, and agent_start without one has no report destination', () => {
  const env = testHome();
  const free = openCarnet({ env, cwd: tempDirectory('free-') });
  expect(() => free.sessions.ensure(SESSION)).toThrowError(
    expect.objectContaining({ code: 'NO_WORKSPACE' }),
  );
  free.db
    .prepare(
      "INSERT INTO sessions (id, workspace, created_at, last_active_at) VALUES (?, 'gone', 'x', 'x')",
    )
    .run(SESSION);
  const start = toolsFor('interactive').find((tool) => tool.name === 'agent_start');
  const result = start?.run(free, SESSION, {
    name: 'banner',
    task: 'Add banner',
    kind: 'plan',
  }) as {
    text: string;
  };
  expect(result.text).toContain('banner started outside any workspace');
  expect(free.agents.get(SESSION, 'banner')?.status).toBe('running');
  free.close();
});

test('agent_start and agent_list show a sandbox, agent_drop says it is removed', async () => {
  const started = await call('agent_start', {
    name: 'sandboxed',
    task: 't',
    kind: 'research',
    sandbox: 'sandboxes/sandboxed',
  });
  const path = join(made.root, 'sandboxes', 'sandboxed');
  expect(started.text).toContain(`Sandbox: ${path}`);
  expect((await call('agent_list')).text).toContain(`(sandbox: ${path})`);
  expect((await call('agent_drop', { name: 'sandboxed' })).text).toBe(
    'sandboxed closed, sandbox removed',
  );
  expect(existsSync(path)).toBe(false);
});

test('agent_start stores a mission and doc attachments that ref_list and agent_brief give back', async () => {
  const folder = tempDirectory();
  const spec = join(folder, 'spec.md');
  writeFileSync(spec, '# Shard spec\n');
  const started = await call('agent_start', {
    name: 'shard',
    task: 'shard the cache',
    kind: 'research',
    cold: true,
    mission: 'Compare two sharding options.',
    attachments: [{ type: 'doc', path: spec }],
  });
  expect(started.text).toContain('Brief: 1 attachments, the agent reads it with agent_brief');
  expect((await call('ref_list', {})).text).toBe('No reference documents');
  expect((await call('ref_list', { name: 'shard' })).text).toContain(`Shard spec · ${spec} · 13 B`);
  const brief = (await call('agent_brief', { name: 'shard' })).text;
  expect(brief).toContain('Compare two sharding options.');
  expect(brief).toContain(`## Documents to read\n\n- Shard spec: ${spec} · 13 B`);
  expect(
    (
      await call('agent_start', {
        name: 'other',
        task: 't',
        kind: 'plan',
        attachments: [{ type: 'doc', path: join(folder, 'none.md') }],
      })
    ).text,
  ).toContain('INVALID_REFERENCE');
});

test('a load is taken as a word or a number, the former level key too', async () => {
  const start = (name: string, fields: Record<string, unknown>) =>
    call('agent_start', { name, task: 't', kind: 'research', ...fields });
  await start('word', { load: 'very heavy' });
  await start('number', { load: 3 });
  await start('former', { level: 3 });
  expect(
    ['word', 'number', 'former'].map((name) => carnet.agents.get(SESSION, name)!.level),
  ).toEqual([4, 3, 3]);
  expect((await start('wrong', { level: 5 })).text).toContain('a load is light');
  expect((await start('both', { load: 'light', level: 3 })).text).toContain('give only load');
});
