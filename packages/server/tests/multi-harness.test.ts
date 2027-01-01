import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client as McpClient, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { afterEach, expect, test } from 'vite-plus/test';
import { harnessDialect, registerConversationFiles, registerHarness } from '@rucher/core';
import { grokBuildHarness } from '@rucher/harness-grok-build';
import { connectOrSpawn } from '@rucher/protocol/node';
import { rucherPaths } from '@rucher/system';
import { bootHost } from './bare-host.ts';
import { catalogue } from '../../harness-grok-build/tests/catalogue.ts';
import { fakeHarness } from './fake-harness.ts';

const cleanups: (() => Promise<void> | void)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

// It is driven with Claude Code's tool names.
registerHarness({ ...harnessDialect(), id: 'grok-build' });

function otherHarness() {
  const other = fakeHarness();
  return Object.assign(other, {
    id: 'grok-build' as const,
    capabilities: { ...other.capabilities, fork: false, effort: () => ['low' as const] },
    models: () => Promise.resolve([{ id: 'grok-4.7', default: true }]),
    history: (ref: string) =>
      Promise.resolve({
        messages: [{ id: 'g1', role: 'user' as const, text: `grok ${ref}`, context: [] }],
        start: 0,
        total: 1,
      }),
    reason: undefined as string | undefined,
    hangs: false,
    unusable(this: { reason: string | undefined }): Promise<string | undefined> {
      return Promise.resolve(this.reason);
    },
  });
}

async function boot(configure: (other: ReturnType<typeof otherHarness>) => void, run?: object) {
  const other = otherHarness();
  configure(other);
  const global = { waves: { launch: 'auto' }, ...(run ? { run } : {}) };
  const host = await bootHost(global, {
    otherHarnesses: () => [other],
    harnessReadTimeoutMs: 200,
  });
  cleanups.push(() => host.stop());
  const connect = async () => {
    const connected = await connectOrSpawn({
      socketPath: host.socketPath,
      clientInfo: { name: 'test' },
    });
    cleanups.unshift(() => connected.close());
    return connected;
  };
  const client = await connect();
  const { session } = await client.request('session.create', {
    workspace: 'shop',
    name: 'cart',
    kind: 'active',
  });
  const grok = async () =>
    (await client.request('server.status', {})).harnesses.find(({ id }) => id === 'grok-build')!;
  if (!other.hangs) await expect.poll(async () => (await grok()).models).toBeDefined();
  const create = (name: string, extra: object = {}) =>
    client.request('agent.create', {
      session: session.id,
      name,
      task: `Look at ${name}`,
      kind: 'research',
      mode: 'cold',
      mission: 'Look',
      harness: 'grok-build',
      ...extra,
    });
  const listed = async (name: string) =>
    (await client.request('agent.list', { session: session.id })).agents.find(
      (agent) => agent.name === name,
    )!;
  return { host, client, connect, session, other, main: host.harness, grok, create, listed };
}

test('an agent of another harness is launched, read, stopped and resumed on it', async () => {
  const s = await boot(() => {});
  expect(await s.grok()).toMatchObject({
    models: [{ id: 'grok-4.7', default: true, efforts: ['low'] }],
    capabilities: { fork: false },
  });
  const created = await s.create('look', { model: 'grok-4.7', effort: 'low' });
  expect(created).toMatchObject({ harness: 'grok-build', model: 'grok-4.7', effort: 'low' });
  await expect.poll(() => s.other.runners.length).toBe(1);
  expect(s.other.runners[0]!.opts).toMatchObject({ model: 'grok-4.7', effort: 'low' });
  expect(s.main.runners).toHaveLength(1);

  await expect
    .poll(async () => {
      const page = await s.client.request('chat.history', {
        session: s.session.id,
        agent: 'look',
      });
      return page.messages[0]?.text;
    })
    .toBe(`grok ${s.other.runners[0]!.id}`);

  await s.client.request('chat.interrupt', {
    session: s.session.id,
    target: { to: 'agent', name: 'look' },
  });
  s.client.close();
  await s.host.restart();
  expect(s.other.runners[0]!.closed).toBe(true);
  const again = await s.connect();
  await again.request('session.resume', { session: s.session.id });
  await again.request('agent.resume', { session: s.session.id, agents: ['look'] });
  await expect.poll(() => s.other.runners.length).toBe(2);
  expect(s.other.runners[1]!.resumed).toBe(s.other.runners[0]!.id);
  expect(s.main.runners.filter((runner) => runner.opts.agent)).toHaveLength(0);
});

test('the Harnesses page lists on or off, sign-in and Out of tokens', async () => {
  const s = await boot(() => {});
  const page = await s.client.request('settings.list', {});
  const keys = page.settings.filter((row) => row.category === 'harnesses').map((row) => row.key);
  expect(keys).toEqual(
    expect.arrayContaining([
      'harness.claude-code.enabled',
      'harness.grok-build.enabled',
      'harness.grok-build.login',
      'harness.opencode.enabled',
      'tokens.nearHours',
      'tokens.equivalents',
    ]),
  );
  expect(page.settings.find((row) => row.key === 'harness.opencode.enabled')).toMatchObject({
    locked: 'Coming later',
    value: false,
  });
  expect(page.settings.find((row) => row.key === 'harness.grok-build.login')?.value).toMatchObject({
    harness: 'grok-build',
  });
});

test('a harness that is off is offered nowhere and a launch on it does not start', async () => {
  const s = await boot(() => {});
  await s.client.request('settings.set', { key: 'harness.grok-build.enabled', value: false });
  const page = await s.client.request('settings.list', {});
  expect(page.settings.find((row) => row.key === 'harness.grok-build.enabled')?.value).toBe(false);
  const suggested = await s.client.request('launch.suggest', {
    session: s.session.id,
    kind: 'research',
    mode: 'cold',
    mission: 'Look',
    harness: 'grok-build',
  });
  expect(suggested.harnesses?.find((one) => one.id === 'grok-build')?.unavailable).toMatch(
    /off in Harnesses/,
  );
  await expect(s.create('look')).rejects.toThrow(/off in Harnesses/);
  expect(s.other.runners).toHaveLength(0);
});

test('turning a harness off is told to open views', async () => {
  const s = await boot(() => {});
  await s.client.request('state.subscribe', {});
  const told: (string | undefined)[] = [];
  s.client.on('harnesses.changed', ({ harnesses }) =>
    told.push(harnesses.find(({ id }) => id === 'grok-build')?.unusable),
  );
  await s.client.request('settings.set', { key: 'harness.grok-build.enabled', value: false });
  await expect.poll(() => told.at(-1)).toMatch(/off in Harnesses/);
  expect((await s.grok()).unusable).toMatch(/off in Harnesses/);
});

test('a hand edit that turns a harness off is told to open views', async () => {
  const s = await boot(() => {});
  await s.client.request('state.subscribe', {});
  const told: (string | undefined)[] = [];
  s.client.on('harnesses.changed', ({ harnesses }) =>
    told.push(harnesses.find(({ id }) => id === 'grok-build')?.unusable),
  );
  writeFileSync(
    join(rucherPaths(s.host.env).config, 'config.json'),
    JSON.stringify({ waves: { launch: 'auto' }, harness: { 'grok-build': { enabled: false } } }),
  );
  await expect.poll(() => told.at(-1)).toMatch(/off in Harnesses/);
});

test('ANTHROPIC_API_KEY is named, never its value, when it replaces the Claude subscription', async () => {
  const s = await boot(() => {});
  s.host.env.ANTHROPIC_API_KEY = 'secret-value-not-for-the-page';
  s.client.close();
  await s.host.restart();
  const client = await s.connect();
  const page = await client.request('settings.list', {});
  const row = page.settings.find((one) => one.key === 'harness.claude-code.billing');
  expect(row?.value).toEqual({
    id: 'anthropic',
    variable: 'ANTHROPIC_API_KEY',
    found: true,
  });
  expect(JSON.stringify(page)).not.toContain('secret-value-not-for-the-page');
});

test('a harness that cannot be used says why and takes no launch', async () => {
  const s = await boot((other) => {
    other.reason = 'not connected';
  });
  await expect.poll(async () => (await s.grok()).unusable).toBe('not connected');
  await expect(s.create('look')).rejects.toThrow('grok-build cannot run research: not connected');
  expect(s.other.runners).toHaveLength(0);
});

test('a harness that never answers holds no launch of another', async () => {
  const s = await boot((other) => {
    other.hangs = true;
    other.models = () => new Promise(() => undefined);
  });
  const created = await s.create('look', { harness: 'claude-code' });
  expect(created).toMatchObject({ harness: 'claude-code' });
  await expect.poll(() => s.main.runners.length).toBe(2);
});

test('refusals close together read an unusable harness once more', async () => {
  let reads = 0;
  const s = await boot((other) => {
    other.reason = 'not connected';
    other.unusable = () => {
      reads++;
      return Promise.resolve(other.reason);
    };
  });
  const before = reads;
  await expect(s.create('look')).rejects.toThrow('not connected');
  await expect(s.create('again')).rejects.toThrow('not connected');
  // One per launch asked, and one for the refusals.
  expect(reads - before).toBe(3);
});

test('a message to all with an image names the agent that cannot take it', async () => {
  const s = await boot(() => {});
  s.main.capabilities.images = true;
  s.other.capabilities.images = false;
  s.other.holdAgents = true;
  await s.create('look');
  await expect.poll(() => s.other.runners[0]?.sent.length).toBe(1);
  await expect(
    s.client.request('chat.send', {
      session: s.session.id,
      target: { to: 'all' },
      text: 'see',
      images: [{ mediaType: 'image/png', data: 'aGk=' }],
    }),
  ).rejects.toThrow('look runs on grok-build, which does not take images');
});

test('what a read changes is told to clients', async () => {
  const s = await boot(() => {});
  await s.client.request('state.subscribe', {});
  const told: (string | undefined)[] = [];
  s.client.on('harnesses.changed', ({ harnesses }) =>
    told.push(harnesses.find(({ id }) => id === 'grok-build')?.unusable),
  );
  s.other.reason = 'not connected';
  await expect(s.create('look', { harness: 'claude-code' })).resolves.toBeDefined();
  await expect.poll(() => told.at(-1)).toBe('not connected');
});

test('a refused effort or model is shown and never replaced', async () => {
  const s = await boot((other) => {
    other.startError = new Error('Cannot use this model: grok-9');
  });
  await expect(s.create('high', { model: 'grok-4.7', effort: 'high' })).rejects.toThrow(
    'grok-4.7 does not take effort high: it takes only low',
  );
  await s.create('look', { model: 'grok-9' });
  await expect
    .poll(async () => (await s.listed('look')).note)
    .toContain('did not start: Cannot use this model');
  expect(s.other.runners).toHaveLength(0);
  expect(s.main.runners).toHaveLength(1);
});

test('an untaken effort from the config shows before the launch and is set aside', async () => {
  const s = await boot(() => {}, {
    kinds: { research: { harness: 'grok-build', effort: 'high' } },
  });
  const suggestion = await s.client.request('launch.suggest', {
    session: s.session.id,
    kind: 'research',
    mode: 'cold',
  });
  expect(suggestion).toMatchObject({ harness: 'grok-build', effort: null, problems: [] });
  expect(suggestion.notes?.join()).toContain('grok-4.7 does not take effort high');
  const created = await s.create('look', { harness: undefined });
  expect(created).toMatchObject({ harness: 'grok-build', effort: null });
});

test('a plan step runs on the harness and model it names, warned of an untaken effort', async () => {
  const s = await boot(() => {});
  const plan = [
    '## Understanding',
    '',
    'u',
    '',
    '## Plan',
    '',
    '```yaml',
    'steps:',
    '  - { id: s1, title: alpha, kind: research, run: { harness: grok-build, model: grok-4.7, effort: high }, brief: { goal: g, why: w, done: d } }',
    '```',
    '',
  ].join('\n');
  await s.create('ttl', { kind: 'plan', harness: 'claude-code' });
  await expect.poll(() => s.main.runners.length).toBe(2);
  const report = s.host.write('ttl', plan);
  await s.client.request('chat.send', {
    session: s.session.id,
    target: { to: 'agent', name: 'ttl' },
    text: `call agent_done ${JSON.stringify({ name: 'ttl', report_path: report })}`,
  });
  const item = async () =>
    (await s.client.request('pending.list', { session: s.session.id })).items.find(
      (entry) => entry.agent === 'ttl',
    );
  await expect.poll(item).toBeDefined();
  const shown = await s.client.request('plan.show', { session: s.session.id, agent: 'ttl' });
  expect(shown.warnings?.map((warning) => warning.message).join()).toContain(
    'grok-4.7 does not take effort high',
  );
  await s.client.request('pending.reply', {
    session: s.session.id,
    item: (await item())!.id,
    option: 'approve:1',
  });
  await expect.poll(() => s.other.runners.length, { timeout: 10_000 }).toBe(1);
  expect(s.other.runners[0]!.opts.model).toBe('grok-4.7');
  expect(s.other.runners[0]!.opts.effort).toBeUndefined();
});

test('a step set aside for an unusable harness starts once restarted and usable', async () => {
  const s = await boot(() => {});
  const plan = [
    '## Understanding',
    '',
    'u',
    '',
    '## Plan',
    '',
    '```yaml',
    'steps:',
    '  - { id: s0, title: first, kind: research, brief: { goal: g, why: w, done: d } }',
    '  - { id: s1, title: alpha, kind: research, deps: [s0], run: { harness: grok-build, model: grok-4.7 }, brief: { goal: g, why: w, done: d } }',
    '```',
    '',
  ].join('\n');
  await s.create('ttl', { kind: 'plan', harness: 'claude-code' });
  await expect.poll(() => s.main.runners.length).toBe(2);
  const report = s.host.write('ttl', plan);
  await s.client.request('chat.send', {
    session: s.session.id,
    target: { to: 'agent', name: 'ttl' },
    text: `call agent_done ${JSON.stringify({ name: 'ttl', report_path: report })}`,
  });
  const item = async () =>
    (await s.client.request('pending.list', { session: s.session.id })).items.find(
      (entry) => entry.agent === 'ttl',
    );
  await expect.poll(item).toBeDefined();
  const reply = async (entry: string, option: string) =>
    s.client.request('pending.reply', { session: s.session.id, item: entry, option });
  await reply((await item())!.id, 'approve:1');
  await expect.poll(async () => (await s.listed('first'))?.status).toBe('running');
  // Gone between the approval and the start, and read by another launch.
  s.other.reason = 'not connected';
  await s.create('look', { harness: 'claude-code' });
  const { job } = await s.listed('ttl');
  const step = (id: string, action: 'start' | 'skip') =>
    s.client.request('job.step', { session: s.session.id, job: job!, step: id, action });
  await s.client.request('agent.close', { session: s.session.id, agent: 'first' });
  await step('s0', 'skip');
  const why = async () =>
    JSON.stringify(
      (await s.client.request('plan.show', { session: s.session.id, agent: 'ttl' })).steps?.[1]
        ?.live,
    );
  await expect.poll(why).toContain('not connected');
  expect(s.other.runners).toHaveLength(0);
  s.other.reason = undefined;
  await step('s1', 'start');
  await expect.poll(() => s.other.runners.length, { timeout: 10_000 }).toBe(1);
});

test('a launch and a step are offered each harness with why it cannot be taken', async () => {
  const s = await boot((other) => {
    other.reason = 'not connected';
  });
  await expect.poll(async () => (await s.grok()).unusable).toBe('not connected');
  const suggest = (extra: object) =>
    s.client.request('launch.suggest', {
      session: s.session.id,
      kind: 'research',
      mode: 'cold',
      ...extra,
    });
  expect((await suggest({})).harnesses).toEqual([
    { id: 'claude-code' },
    { id: 'grok-build', unavailable: 'not connected' },
  ]);
  s.other.reason = undefined;
  await expect.poll(async () => (await suggest({})).harnesses?.[1]).toEqual({ id: 'grok-build' });
  const picked = await suggest({ harness: 'grok-build' });
  expect(picked.models.map(({ id }) => id)).toEqual(['grok-4.7']);
  expect(picked.modelEfforts).toEqual(['low']);
  const forked = await suggest({ mode: 'fork' });
  expect(forked.harnesses?.[1]?.unavailable).toBe(
    "a fork keeps the session's claude-code: set the mode to cold",
  );
  // Sent for the other harness.
  const switched = await suggest({ harness: 'claude-code', model: 'grok-4.7' });
  expect(switched.unheld).toContain('model');
  const gone = await suggest({ harness: 'grok-build', model: 'grok-4.7', effort: 'high' });
  expect(gone.unheld).toEqual(['effort']);

  await s.create('ttl', { kind: 'plan', harness: 'claude-code' });
  await expect.poll(() => s.main.runners.length).toBe(2);
  const report = s.host.write(
    'ttl',
    [
      '## Understanding',
      '',
      'u',
      '',
      '## Plan',
      '',
      '```yaml',
      'steps:',
      '  - { id: s1, title: alpha, kind: research, run: { harness: grok-build }, brief: { goal: g, why: w, done: d } }',
      '```',
      '',
    ].join('\n'),
  );
  await s.client.request('chat.send', {
    session: s.session.id,
    target: { to: 'agent', name: 'ttl' },
    text: `call agent_done ${JSON.stringify({ name: 'ttl', report_path: report })}`,
  });
  const choices = async (field: string) =>
    (
      await s.client.request('plan.stepChoices', {
        session: s.session.id,
        agent: 'ttl',
        step: 's1',
      })
    ).fields.find((one) => one.field === field)!.choices;
  await expect.poll(() => choices('model').then((list) => list.length)).toBe(2);
  expect((await choices('effort')).map(({ value }) => value)).toEqual([null, 'low']);
  const set = async (field: 'harness' | 'model', value: string) => {
    const { version } = await s.client.request('plan.show', {
      session: s.session.id,
      agent: 'ttl',
    });
    await s.client.request('plan.setStep', {
      session: s.session.id,
      agent: 'ttl',
      base: version,
      step: 's1',
      field,
      value,
    });
    return (await s.client.request('plan.show', { session: s.session.id, agent: 'ttl' })).content;
  };
  expect(await set('model', 'grok-4.7')).toContain('model: grok-4.7');
  expect(await set('harness', 'grok-build')).toContain('model: grok-4.7');
  expect(await set('harness', 'claude-code')).toContain('run: { harness: claude-code }');
  s.other.reason = 'not connected';
  await expect
    .poll(async () => (await choices('harness')).find((one) => one.value === 'grok-build'))
    .toMatchObject({ unavailable: 'not connected' });
});

test('a configured harness that cannot be used stays the default, with its models', async () => {
  const s = await boot(
    (other) => {
      other.reason = 'not connected';
    },
    { kinds: { research: { harness: 'grok-build' } } },
  );
  await expect.poll(async () => (await s.grok()).unusable).toBe('not connected');
  const suggestion = await s.client.request('launch.suggest', {
    session: s.session.id,
    kind: 'research',
    mode: 'cold',
  });
  expect(suggestion).toMatchObject({ harness: 'grok-build', modelEfforts: ['low'] });
  expect(suggestion.models.map(({ id }) => id)).toEqual(['grok-4.7']);
  expect(suggestion.problems[0]).toContain('not connected');
});

test('a fork step that names no harness is told why the other is greyed, its own reason first', async () => {
  const s = await boot(() => {});
  // A session with no conversation has nothing to fork.
  await s.client.request('chat.send', {
    session: s.session.id,
    target: { to: 'main' },
    text: 'hello',
  });
  await s.create('ttl', { kind: 'plan', harness: 'claude-code' });
  await expect.poll(() => s.main.runners.length).toBe(2);
  const report = s.host.write(
    'ttl',
    [
      '## Understanding',
      '',
      'u',
      '',
      '## Plan',
      '',
      '```yaml',
      'steps:',
      '  - { id: s1, title: alpha, kind: research, mode: fork, brief: { goal: g, why: w, done: d } }',
      '```',
      '',
    ].join('\n'),
  );
  await s.client.request('chat.send', {
    session: s.session.id,
    target: { to: 'agent', name: 'ttl' },
    text: `call agent_done ${JSON.stringify({ name: 'ttl', report_path: report })}`,
  });
  const refusal = async () =>
    (
      await s.client.request('plan.stepChoices', {
        session: s.session.id,
        agent: 'ttl',
        step: 's1',
      })
    ).fields[0]!.choices.find((one) => one.value === 'grok-build')?.unavailable;
  await expect.poll(refusal).toContain('set the mode to cold');
  s.other.reason = 'not connected';
  await expect.poll(refusal).toBe('not connected');
});

test('a round back compact uses no focus when the harness takes none', async () => {
  const s = await boot((other) => {
    other.givesSessionState = false;
    other.capabilities.compactFocus = false;
  });
  const created = await s.create('look', { kind: 'implement', mission: 'Build.' });
  await expect.poll(() => s.other.runners[0]?.sent.length).toBe(1);
  const first = s.other.runners[0]!;
  const report = (name: string) => {
    const path = join(s.host.root, `${name}.md`);
    writeFileSync(path, '## Done\n\n- x\n');
    return path;
  };
  await s.client.request('chat.send', {
    session: s.session.id,
    target: { to: 'agent', name: 'look' },
    text: `call agent_done ${JSON.stringify({ name: 'look', report_path: report('look'), produced: ['changes'] })}`,
  });
  await expect.poll(async () => (await s.listed('look')).status).not.toBe('running');
  await s.client.request('agent.create', {
    session: s.session.id,
    name: 'look-check',
    task: 'Review look',
    kind: 'review',
    target: 'look',
    mode: 'cold',
    mission: 'Review.',
    harness: 'grok-build',
  });
  await expect
    .poll(
      () => s.other.runners.find((runner) => runner.opts.agent && runner !== first)?.sent.length,
    )
    .toBe(1);
  const review = s.other.runners.find(
    (runner) => runner.opts.agent?.id !== created.agent.id && runner.opts.agent,
  )!;
  await s.client.request('chat.send', {
    session: s.session.id,
    target: { to: 'agent', name: 'look-check' },
    text: `call agent_done ${JSON.stringify({
      name: 'look-check',
      report_path: report('look-check'),
      findings: [{ severity: 'blocking', text: 'never expires' }],
    })}`,
  });
  await expect.poll(async () => (await s.listed('look-check')).status).not.toBe('running');
  s.other.live = {
    turnTokens: 0,
    context: { tokens: 250_000, compactAt: 367_000, window: 400_000, autoCompact: true },
  };
  await s.client.request('findings.decide', {
    session: s.session.id,
    agent: 'look-check',
    decisions: [{ n: 1, decision: 'sent' }],
  });
  const woken = s.other.runners.findLast((runner) => runner.opts.agent?.id === created.agent.id)!;
  await expect
    .poll(() => woken.sent.some((input) => input.text.includes('never expires')))
    .toBe(true);
  expect(woken.sent[0]?.text).toBe('/compact');
  expect(review.compactions).toBe(0);
  woken.report({ type: 'compacted', id: 'c1', trigger: 'manual' });
  const restated = () =>
    woken.sent.filter((input) => input.text.includes('Your context was just compacted'));
  for (const text of ['one', 'two']) {
    await s.client.request('chat.send', {
      session: s.session.id,
      target: { to: 'agent', name: 'look' },
      text,
    });
  }
  await expect.poll(() => woken.sent.some((input) => input.text.endsWith('two'))).toBe(true);
  expect(restated()).toHaveLength(1);
  expect(restated()[0]?.text).toContain('Build.');
});

test('a harness without an interface is compacted after a restart, by the size its files give', async () => {
  const s = await boot((other) => {
    other.givesSessionState = false;
  });
  let holder = '';
  registerConversationFiles('grok-build', {
    transcriptFiles: ({ id }) => [join(s.host.root, `${id}.jsonl`)],
    lastContext: (path) => (path.endsWith(`${holder}.jsonl`) ? 250_000 : undefined),
  });
  const { session } = await s.client.request('session.create', {
    workspace: 'shop',
    name: 'checkout',
    kind: 'active',
    harness: 'grok-build',
  });
  const report = join(s.host.root, 'report.md');
  writeFileSync(report, '## Done\n\n- x\n');
  const runners = (agent: number) =>
    s.other.runners.filter((runner) => runner.opts.agent?.id === agent);
  const handedIn = async (name: string, extra: object, more: object = {}) => {
    const { agent } = await s.client.request('agent.create', {
      session: session.id,
      name,
      task: name,
      kind: 'implement',
      mode: 'cold',
      mission: 'Build.',
      ...extra,
    });
    await expect.poll(() => runners(agent.id)[0]?.sent.length).toBe(1);
    await s.client.request('chat.send', {
      session: session.id,
      target: { to: 'agent', name },
      text: `call agent_done ${JSON.stringify({ name, report_path: report, ...more })}`,
    });
    await expect.poll(() => runners(agent.id)[0]!.closed).toBe(true);
    return agent.id;
  };
  const look = await handedIn('look', {}, { produced: ['changes'] });
  holder = runners(look)[0]!.id;
  await handedIn(
    'look-check',
    { kind: 'review', target: 'look' },
    { findings: [{ severity: 'blocking', text: 'never expires' }] },
  );
  s.client.close();
  await s.host.restart();
  const again = await s.connect();
  await again.request('session.resume', { session: session.id });
  await again.request('findings.decide', {
    session: session.id,
    agent: 'look-check',
    decisions: [{ n: 1, decision: 'sent' }],
  });
  await expect
    .poll(() =>
      runners(look)
        .at(-1)!
        .sent.some((input) => input.text.includes('never expires')),
    )
    .toBe(true);
  expect(runners(look)).toHaveLength(2);
  expect(runners(look)[1]!.compactions).toBe(1);
});

test.each([
  {
    name: 'asks a harness that leaves it to the server',
    serverCompacts: true,
    handsIn: false,
    asked: 1,
  },
  { name: 'leaves a harness that compacts by itself', serverCompacts: false, asked: 0 },
  { name: 'spares an agent that handed in', serverCompacts: true, handsIn: true, asked: 0 },
  { name: 'spares such an agent, self-compacting', serverCompacts: false, handsIn: true, asked: 0 },
])('past compactAt, the server $name', async ({ serverCompacts, handsIn, asked }) => {
  const s = await boot((other) => Object.assign(other, { serverCompacts }));
  await s.create('look');
  await expect.poll(() => s.other.runners[0]?.sent.length).toBe(1);
  const runner = s.other.runners[0]!;
  runner.gauge = { tokens: 200_000, compactAt: 150_000, autoCompact: true };
  const done = { name: 'look', report_path: join(tmpdir(), 'look.md'), produced: ['report'] };
  await s.client.request('chat.send', {
    session: s.session.id,
    target: { to: 'agent', name: 'look' },
    text: handsIn ? `call agent_done ${JSON.stringify(done)}` : 'go on',
  });
  // The turn has ended once its usage is in.
  await expect.poll(async () => (await s.listed('look')).contextTokens).toBe(200_000);
  if (handsIn) await expect.poll(async () => (await s.listed('look')).status).not.toBe('running');
  await expect.poll(() => runner.compactions).toBe(asked);
});

test.each([
  { name: 'is not started when the harness refuses its first turn', refused: true },
  { name: 'keeps its conversation when its first turn fails otherwise', refused: false },
])('an agent $name', async ({ refused }) => {
  const s = await boot(() => {});
  const start = s.other.start.bind(s.other);
  let failing = true;
  s.other.start = (opts) => {
    const runner = start(opts) as (typeof s.other.runners)[number];
    if (failing) {
      runner.send = (input) => {
        runner.sent.push(input);
        // A line the harness writes itself is no work of the agent.
        runner.report({
          type: 'message',
          messageId: 'note',
          role: 'assistant',
          text: 'Not sent',
          synthetic: true,
        });
        runner.report({ type: 'error', message: 'not in your plan' });
        runner.report({ type: 'turn-end', reason: 'failed', ...(refused ? { refused } : {}) });
        return Promise.resolve();
      };
    }
    return runner;
  };
  await s.create('look');
  const first = () => s.other.runners[0]!;
  if (refused) {
    await expect
      .poll(async () => (await s.listed('look')).note)
      .toBe('did not start: not in your plan');
    expect(first().closed).toBe(true);
  } else {
    await expect.poll(() => first()?.sent.length).toBe(1);
    expect(first().closed).toBe(false);
  }

  failing = false;
  await s.client.request('agent.modify', { session: s.session.id, agent: 'look', text: 'Retry' });
  if (refused) {
    await expect.poll(() => s.other.runners[1]?.sent.length).toBe(2);
    expect(s.other.runners[1]!.resumed).toBeUndefined();
    expect(s.other.runners[1]!.sent[1]!.text).toBe('Retry');
  } else {
    await expect.poll(() => first().sent.length).toBe(2);
    expect(s.other.runners).toHaveLength(1);
  }
});

test('an agent that handed in leaves running though its Grok worker never ends', async () => {
  const home = mkdtempSync(join(tmpdir(), 'grok-stuck-'));
  const script = join(home, 'script.json');
  const log = join(home, 'sdk.jsonl');
  const steps = [{ type: 'turn-ended' }, { type: '$hang' }];
  writeFileSync(script, JSON.stringify({ models: catalogue, runs: [{ steps }] }));
  writeFileSync(log, '');
  const host = await bootHost(
    { waves: { launch: 'auto' } },
    {
      otherHarnesses: () => [
        grokBuildHarness({
          env: { PATH: process.env.PATH, FAKE_GROK: script, FAKE_GROK_LOG: log },
          directory: join(home, 'grok-build'),
          sdk: fileURLToPath(
            new URL('../../harness-grok-build/tests/fake-sdk.ts', import.meta.url),
          ),
          hooks: { preToolUse: () => undefined },
          waits: { settleMs: 1500 },
        }),
      ],
    },
  );
  cleanups.push(() => host.stop());
  const client = await connectOrSpawn({
    socketPath: host.socketPath,
    clientInfo: { name: 'test' },
  });
  cleanups.unshift(() => client.close());
  const { session } = await client.request('session.create', {
    workspace: 'shop',
    name: 'cart',
    kind: 'active',
  });
  await client.request('agent.create', {
    session: session.id,
    name: 'look',
    task: 'Look',
    kind: 'research',
    mode: 'cold',
    mission: 'Look',
    harness: 'grok-build',
  });
  const calls = () =>
    readFileSync(log, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line) as { call: string; given?: any });
  const made = (call: string) => calls().filter((one) => one.call === call);
  const status = async () =>
    (await client.request('agent.list', { session: session.id })).agents[0]!.status;
  await expect.poll(() => made('send').length, { timeout: 5000 }).toBe(1);

  const { url, headers } = made('create')[0]!.given.mcpServers.rucher;
  const mcp = new McpClient({ name: 'fake-agent', version: '0.0.0' });
  await mcp.connect(new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers } }));
  const handed = await mcp.callTool({
    name: 'agent_done',
    arguments: { name: 'look', report_path: host.write('look', '# Found') },
  });
  expect(handed.isError).not.toBe(true);
  await mcp.close();
  expect(await status()).toBe('running');
  await expect.poll(status, { timeout: 8000 }).not.toBe('running');
  expect(['blocked', 'closed']).not.toContain(await status());
  await new Promise((resolve) => setTimeout(resolve, 500));
  expect(made('send')).toHaveLength(1);
  expect(made('resume')).toHaveLength(0);
}, 20_000);

test('signing in to Grok Build offers its models without a restart, and leaks no key', async () => {
  const home = mkdtempSync(join(tmpdir(), 'grok-login-'));
  const script = join(home, 'script.json');
  const log = join(home, 'sdk.jsonl');
  writeFileSync(script, JSON.stringify({ models: catalogue, status: 'logged-out', login: 'hang' }));
  writeFileSync(log, '');
  const seen: unknown[] = [];
  const host = await bootHost(
    {},
    {
      otherHarnesses: () => [
        grokBuildHarness({
          env: {
            PATH: process.env.PATH,
            FAKE_GROK: script,
            FAKE_GROK_LOG: log,
          },
          directory: join(home, 'grok-build'),
          sdk: fileURLToPath(
            new URL('../../harness-grok-build/tests/fake-sdk.ts', import.meta.url),
          ),
          hooks: { preToolUse: () => undefined },
        }),
      ],
    },
  );
  cleanups.push(() => host.stop());
  const client = await connectOrSpawn({
    socketPath: host.socketPath,
    clientInfo: { name: 'test' },
  });
  cleanups.unshift(() => client.close());
  client.on('harness.login', (status) => seen.push(status));
  const before = await client.request('harness.loginStatus', { harness: 'grok-build' });
  seen.push(before);
  expect(before).toMatchObject({
    harness: 'grok-build',
    state: 'out',
    installed: true,
    status: 'Not signed in',
    action: { id: 'login', label: 'Sign in' },
  });
  expect(before.version).toMatch(/^1\./);
  const claude = await client.request('harness.loginStatus', { harness: 'claude-code' });
  seen.push(claude);
  expect(claude).toMatchObject({ harness: 'claude-code', installed: false, version: null });
  const started = await client.request('harness.login', { harness: 'grok-build' });
  seen.push(started);
  expect(started).toMatchObject({ state: 'wait', status: 'Waiting for the browser' });
  writeFileSync(`${script}.done`, '');
  await expect
    .poll(
      async () => (await client.request('harness.loginStatus', { harness: 'grok-build' })).state,
    )
    .toBe('in');
  await expect
    .poll(async () => {
      const grok = (await client.request('server.status', {})).harnesses.find(
        ({ id }) => id === 'grok-build',
      );
      return grok?.models?.some((model) => model.id === 'grok-4.7');
    })
    .toBe(true);
  const text = `${JSON.stringify(seen)}\n${readFileSync(log, 'utf8')}`;
  expect(text).not.toContain('crsr_');
  expect(text).not.toContain('grok_');
  expect(text).not.toContain('someone@example.com');
});

test('a first sign-in read past its time limit is told once it ends', async () => {
  let answer: (info: object) => void = () => {};
  const info = new Promise<object>((resolve) => (answer = resolve));
  const s = await boot((other) => {
    Object.assign(other, {
      binary: { name: 'grok', path: '/grok', version: '1.0.0', source: 'sdk', minimum: null },
      loginStatus: () => info,
    });
  });
  const told: unknown[] = [];
  s.client.on('harness.login', (status) => told.push(status));
  const login = async () =>
    (await s.client.request('settings.list', {})).settings.find(
      (row) => row.key === 'harness.grok-build.login',
    )?.value;
  expect(await login()).toMatchObject({ action: null });
  answer({ state: 'out', variable: null, error: null });
  await expect
    .poll(() => told)
    .toContainEqual(expect.objectContaining({ harness: 'grok-build', state: 'out' }));
  expect(await login()).toMatchObject({ action: { id: 'login', label: 'Sign in' } });
});

test('why a sign-in failed stays after the page reads the status again', async () => {
  const failed = { state: 'out', variable: null, error: 'Sign-in failed' };
  const s = await boot((other) => {
    Object.assign(other, {
      binary: { name: 'grok', path: '/grok', version: '1.0.0', source: 'sdk', minimum: null },
      loginStatus: () => Promise.resolve({ ...failed, error: null }),
      login: () => Promise.resolve(failed),
    });
  });
  const login = async () =>
    (await s.client.request('settings.list', {})).settings.find(
      (row) => row.key === 'harness.grok-build.login',
    )?.value;
  expect(await login()).toMatchObject({ error: null });
  await s.client.request('harness.login', { harness: 'grok-build' });
  await login();
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect(await login()).toMatchObject({ state: 'out', error: 'Sign-in failed' });
});

test('an agent that handed in leaves running though its Grok worker never ends', async () => {
  const home = mkdtempSync(join(tmpdir(), 'grok-stuck-'));
  const script = join(home, 'script.json');
  const log = join(home, 'sdk.jsonl');
  const steps = [{ type: 'turn-ended' }, { type: '$hang' }];
  writeFileSync(script, JSON.stringify({ models: catalogue, runs: [{ steps }] }));
  writeFileSync(log, '');
  const host = await bootHost(
    { waves: { launch: 'auto' } },
    {
      otherHarnesses: () => [
        grokBuildHarness({
          env: { PATH: process.env.PATH, FAKE_GROK: script, FAKE_GROK_LOG: log },
          directory: join(home, 'grok-build'),
          sdk: fileURLToPath(
            new URL('../../harness-grok-build/tests/fake-sdk.ts', import.meta.url),
          ),
          hooks: { preToolUse: () => undefined },
          waits: { settleMs: 1500 },
        }),
      ],
    },
  );
  cleanups.push(() => host.stop());
  const client = await connectOrSpawn({
    socketPath: host.socketPath,
    clientInfo: { name: 'test' },
  });
  cleanups.unshift(() => client.close());
  const { session } = await client.request('session.create', {
    workspace: 'shop',
    name: 'cart',
    kind: 'active',
  });
  await client.request('agent.create', {
    session: session.id,
    name: 'look',
    task: 'Look',
    kind: 'research',
    mode: 'cold',
    mission: 'Look',
    harness: 'grok-build',
  });
  const calls = () =>
    readFileSync(log, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line) as { call: string; given?: any });
  const made = (call: string) => calls().filter((one) => one.call === call);
  const status = async () =>
    (await client.request('agent.list', { session: session.id })).agents[0]!.status;
  await expect.poll(() => made('send').length, { timeout: 5000 }).toBe(1);

  const { url, headers } = made('create')[0]!.given.mcpServers.rucher;
  const mcp = new McpClient({ name: 'fake-agent', version: '0.0.0' });
  await mcp.connect(new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers } }));
  const handed = await mcp.callTool({
    name: 'agent_done',
    arguments: { name: 'look', report_path: host.write('look', '# Found') },
  });
  expect(handed.isError).not.toBe(true);
  await mcp.close();
  expect(await status()).toBe('running');
  await expect.poll(status, { timeout: 8000 }).not.toBe('running');
  expect(['blocked', 'closed']).not.toContain(await status());
  await new Promise((resolve) => setTimeout(resolve, 500));
  expect(made('send')).toHaveLength(1);
  expect(made('resume')).toHaveLength(0);
}, 20_000);

test('settings.list shows Grok Build signed in when the login event says so', async () => {
  const home = mkdtempSync(join(tmpdir(), 'grok-login-'));
  const script = join(home, 'script.json');
  const log = join(home, 'sdk.jsonl');
  writeFileSync(script, JSON.stringify({ models: catalogue, status: 'logged-out', login: 'hang' }));
  writeFileSync(log, '');
  const host = await bootHost(
    {},
    {
      otherHarnesses: () => [
        grokBuildHarness({
          env: {
            PATH: process.env.PATH,
            FAKE_GROK: script,
            FAKE_GROK_LOG: log,
          },
          directory: join(home, 'grok-build'),
          sdk: fileURLToPath(
            new URL('../../harness-grok-build/tests/fake-sdk.ts', import.meta.url),
          ),
          hooks: { preToolUse: () => undefined },
        }),
      ],
    },
  );
  cleanups.push(() => host.stop());
  const client = await connectOrSpawn({
    socketPath: host.socketPath,
    clientInfo: { name: 'test' },
  });
  cleanups.unshift(() => client.close());
  await client.request('settings.list', {});
  let listed: Promise<Awaited<ReturnType<typeof client.request<'settings.list'>>>> | undefined;
  client.on('harness.login', (status) => {
    if (status.harness === 'grok-build' && status.state === 'in') {
      listed = client.request('settings.list', {});
    }
  });
  await client.request('harness.login', { harness: 'grok-build' });
  writeFileSync(`${script}.done`, '');
  await expect.poll(() => listed).toBeDefined();
  const page = await listed!;
  expect(page.settings.find((row) => row.key === 'harness.grok-build.login')?.value).toMatchObject({
    harness: 'grok-build',
    state: 'in',
  });
});
