import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, expect, test } from 'vite-plus/test';
import { createWorkspace, globalConfigPath, openCarnetStore } from '@rucher/core';
import type { ModelInfo } from '@rucher/protocol';
import { connectOrSpawn } from '@rucher/protocol/node';
import { rucherPaths } from '@rucher/system';
import { startServer } from '../src/index.ts';
import { fakeHarness } from './fake-harness.ts';
import { roomy, toggled } from './roomy.ts';
import { until } from './until.ts';

const cleanups: (() => Promise<void> | void)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const MODELS = [
  { id: 'opus', resolved: 'claude-opus-5-6' },
  { id: 'sonnet', resolved: 'claude-sonnet-5-6' },
  { id: 'haiku', resolved: 'claude-haiku-5-5' },
];

async function boot({ spoken = true, models = MODELS as ModelInfo[], decider = roomy } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'rucher-presets-'));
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
  git('commit', '-q', '--allow-empty', '-m', 'first');
  createWorkspace('shop', { repos: [repo], env });
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  const harness = fakeHarness();
  harness.models = () => Promise.resolve(models);
  const serve = async () => {
    const server = await startServer({
      env,
      version: '0.0.0-test',
      harness: () => harness,
      history: () => Promise.resolve({ messages: [], start: 0, total: 0 }),
      socketPath: join(root, 'run', 'server.sock'),
      pollMs: 20,
      presetPollMs: 20,
      idleMinutes: 0,
      decider,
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
    cleanups.push(stop);
    return { client, stop };
  };
  const { client, stop } = await serve();
  const { session } = await client.request('session.create', {
    workspace: 'shop',
    name: 'cart',
    kind: 'active',
  });
  const main = harness.runners[0]!;
  if (spoken) {
    // A main that has spoken can be forked, on the model it reported.
    await client.request('chat.send', {
      session: session.id,
      target: { to: 'main' },
      text: 'hello',
    });
    main.report({ type: 'run', model: 'claude-sonnet-5-6' });
    await until(async () => {
      const { sessions } = await client.request('session.list', { workspace: 'shop' });
      return sessions.some((row) => row.model === 'claude-sonnet-5-6');
    });
  }
  const file = (path: string, text: string) => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
    return path;
  };
  const preset = (name: string, text: string) =>
    file(join(rucherPaths(env).config, 'presets', `${name}.md`), text);
  const brief = (agent: string) => {
    const store = openCarnetStore({ env });
    try {
      return store.workspace('shop').brief(session.id, agent);
    } finally {
      store.close();
    }
  };
  const runnerOf = (agent: number) =>
    harness.runners.findLast((runner) => runner.opts.agent?.id === agent);
  return { env, root, harness, client, stop, serve, session, main, preset, file, brief, runnerOf };
}

const MISSION = 'Add CSV export to the orders page';

test('a preset and a mission start the agent, and the main gets one line and no turn', async () => {
  const { client, session, main, brief, runnerOf, file, env } = await boot();
  file(join(env.CLAUDE_CONFIG_DIR!, 'skills', 'feature', 'SKILL.md'), '---\nname: feature\n---\n');
  const turns = main.sent.length;
  const created = await client.request('agent.create', {
    session: session.id,
    preset: 'feature',
    mission: MISSION,
  });

  expect(created.agent).toMatchObject({ kind: 'plan', name: 'add-csv-export' });
  expect(created.mode).toBe('fork');
  expect(created.preset).toEqual({
    name: 'feature',
    sources: {
      mode: 'preset feature (built-in)',
      harness: "the session's",
      model: "the session's",
      effort: null,
    },
  });
  const agent = brief(created.agent.name);
  expect(agent.mission).toBe(MISSION);
  expect(agent.preset?.name).toBe('feature');
  expect(main.sent).toHaveLength(turns);
  await until(() => !!runnerOf(created.agent.id)?.sent.length);

  await client.request('chat.send', { session: session.id, target: { to: 'main' }, text: 'next' });
  const told = main.sent.at(-1)!.text + JSON.stringify(main.sent.at(-1));
  expect(told.match(/agent add-csv-export launched/g)?.length).toBeGreaterThan(0);
  expect(told).toContain('preset feature');
});

test('a fork on another model is refused, and cold is the way out', async () => {
  const { client, session, preset } = await boot();
  preset('feature', '---\nextends: feature\nrun: { model: opus, effort: medium }\n---\n');
  const launch = { session: session.id, preset: 'feature', mission: MISSION };

  await expect(client.request('agent.create', launch)).rejects.toThrow(
    /Preset feature asks claude-code\/opus .*feature\.md, run\.model\).*mode: cold/,
  );
  const created = await client.request('agent.create', { ...launch, mode: 'cold' });
  expect(created).toMatchObject({ mode: 'cold', model: 'opus', effort: 'medium' });
  expect(created.preset?.sources).toEqual({
    mode: 'launch',
    harness: 'run.default (default)',
    model: 'preset feature (user)',
    effort: 'preset feature (user)',
  });
});

test('an alias and the id it stands for fork alike', async () => {
  const { client, session, preset } = await boot();
  preset('feature', '---\nextends: feature\nrun: { model: sonnet }\n---\n');
  const created = await client.request('agent.create', {
    session: session.id,
    preset: 'feature',
    mission: MISSION,
  });
  expect(created.mode).toBe('fork');
});

test('what is said at launch wins over the preset, which wins over the config', async () => {
  const { client, session, preset, file, env } = await boot();
  file(
    globalConfigPath(rucherPaths(env).config),
    JSON.stringify({ run: { kinds: { implement: { model: 'haiku', effort: 'low' } } } }),
  );
  preset('build', '---\nkind: implement\nmode: cold\nrun: { model: opus }\n---\n');
  preset('plain', '---\nkind: implement\nmode: cold\n---\n');
  preset('forked', '---\nkind: implement\n---\n');
  const launch = { session: session.id, mission: MISSION };

  const plain = await client.request('agent.create', { ...launch, preset: 'plain' });
  expect(plain).toMatchObject({ model: 'haiku', effort: 'low' });
  expect(plain.preset?.sources.model).toContain('run.kinds.implement');
  expect(plain.preset?.sources.mode).toBe('preset plain (user)');
  const forked = await client.request('agent.create', { ...launch, preset: 'forked' });
  expect(forked.preset?.sources.mode).toBe('kind implement');

  const built = await client.request('agent.create', { ...launch, preset: 'build' });
  expect(built).toMatchObject({ model: 'opus' });
  expect(built.preset?.sources.model).toBe('preset build (user)');

  const said = await client.request('agent.create', {
    ...launch,
    preset: 'build',
    model: 'sonnet',
    effort: 'high',
  });
  expect(said).toMatchObject({ model: 'sonnet', effort: 'high' });
  expect(said.preset?.sources).toMatchObject({ model: 'launch', effort: 'launch' });
});

test('a wrong preset is refused with its file and key', async () => {
  const { client, session, preset } = await boot();
  const path = preset('feature', '---\nextends: feature\nrun: { effort: huge }\n---\n');
  await expect(
    client.request('agent.create', { session: session.id, preset: 'feature', mission: MISSION }),
  ).rejects.toThrow(new RegExp(`${path}.*run\\.effort`));
  await expect(
    client.request('agent.create', { session: session.id, preset: 'nope', mission: MISSION }),
  ).rejects.toThrow('No preset named nope');
});

test('the snapshot outlives the file, a restart and a promotion', async () => {
  const { client, stop, serve, session, preset, brief, runnerOf } = await boot();
  const path = preset('study', '---\nkind: research\nmode: cold\n---\nAnswer in three lines.\n');
  const created = await client.request('agent.create', {
    session: session.id,
    preset: 'study',
    mission: MISSION,
  });
  const agent = created.agent.name;
  await until(() => !!runnerOf(created.agent.id)?.sent.length);
  expect(runnerOf(created.agent.id)!.sent[0]!.text).toContain(
    '## Way of working (preset study)\n\nAnswer in three lines.',
  );

  writeFileSync(path, '---\nkind: research\n---\nSomething else.\n');
  expect(brief(agent).preset?.text).toBe('Answer in three lines.');
  rmSync(path);
  await client.request('agent.promote', { session: session.id, agent, kind: 'plan' });
  expect(brief(agent)).toMatchObject({ kind: 'plan', preset: { text: 'Answer in three lines.' } });

  await stop();
  const again = await serve();
  await again.client.request('session.resume', { session: session.id });
  const context = await again.client.request('agent.context', { session: session.id, agent });
  expect(context.preset).toMatchObject({
    name: 'study',
    kind: 'research',
    mode: 'cold',
    text: 'Answer in three lines.',
    sources: { mode: 'preset study (user)' },
  });
});

test('the main proposes a preset, and the launch proposal carries it', async () => {
  const { client, session, preset } = await boot();
  preset('study', '---\nkind: research\nmode: cold\n---\nAnswer in three lines.\n');
  await client.request('chat.send', {
    session: session.id,
    target: { to: 'main' },
    text: `call launch_propose ${JSON.stringify({ name: 'expiry', task: 'Carts', preset: 'study', mission: MISSION })}`,
  });
  const proposals = async () => {
    const snapshot = await client.request('state.snapshot', {});
    const sessions = snapshot.workspaces.flatMap((workspace) => workspace.sessions);
    return sessions.find((row) => row.id === session.id)?.proposals ?? [];
  };
  await until(async () => (await proposals()).length > 0);
  const [proposal] = await proposals();
  expect(proposal).toMatchObject({ status: 'ready', fields: { preset: 'study' } });

  const suggested = await client.request('launch.suggest', {
    session: session.id,
    preset: 'study',
    task: MISSION,
  });
  expect(suggested).toMatchObject({ kind: 'research', mode: 'cold', problems: [] });
  expect(suggested.sources?.mode).toBe('preset study (user)');

  const created = await client.request('agent.create', {
    session: session.id,
    proposal: proposal!.id,
  });
  expect(created).toMatchObject({ mode: 'cold', preset: { name: 'study' } });
});

test('presets are listed with their problems, and a change of files is told', async () => {
  const { client, preset } = await boot();
  const changes: unknown[] = [];
  client.on('presets.changed', (payload) => changes.push(payload));
  const before = await client.request('presets.list', { workspace: 'shop' });
  expect(before.presets.map((row) => row.name)).toEqual(['feature']);

  preset('broken', '---\nmode: maybe\n---\n');
  await until(() => changes.length > 0);
  expect(changes[0]).toEqual({ workspace: 'shop' });
  const after = await client.request('presets.list', { workspace: 'shop' });
  expect(after.presets).toMatchObject([
    { name: 'broken', valid: false },
    { name: 'feature', valid: true, kind: 'plan' },
  ]);
  expect(after.problems).toMatchObject([{ name: 'broken' }]);
});

test('an alias the model list cannot resolve is told apart from another model', async () => {
  for (const [models, why] of [
    [[] as ModelInfo[], 'was not read'],
    [[{ id: 'sonnet' }], 'does not say what sonnet stands for'],
  ] as const) {
    const { client, session, preset } = await boot({ models: [...models] });
    preset('study', '---\nkind: research\nrun: { model: sonnet }\n---\n');
    await expect(
      client.request('agent.create', { session: session.id, preset: 'study', mission: MISSION }),
    ).rejects.toThrow(
      new RegExp(`model list ${why}, so sonnet cannot be compared with claude-sonnet-5-6`),
    );
    for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  }
});

test('a session that cannot fork says so only where the launch would have forked', async () => {
  const { client, session, preset } = await boot({ spoken: false });
  preset('check', '---\nkind: review\n---\n');
  preset('study', '---\nkind: research\n---\n');
  const launch = { session: session.id, mission: MISSION };

  const cold = await client.request('agent.create', {
    ...launch,
    preset: 'check',
    target: 'main',
  });
  expect(cold.preset?.sources.mode).toBe('kind review');
  const forking = await client.request('agent.create', { ...launch, preset: 'study' });
  expect(forking.preset?.sources.mode).toMatch(/^no fork: /);

  const suggest = { session: session.id, preset: 'study', task: MISSION };
  const said = await client.request('launch.suggest', { ...suggest, mode: 'cold' });
  expect(said.sources?.mode).toBe('launch');
  const turned = await client.request('launch.suggest', suggest);
  expect(turned.sources?.mode).toMatch(/^no fork: /);
});

test('the harness source names the entry that holds a harness', async () => {
  const { client, session, preset, file, env } = await boot();
  file(
    globalConfigPath(rucherPaths(env).config),
    JSON.stringify({ run: { kinds: { implement: { model: 'haiku' } } } }),
  );
  preset('build', '---\nkind: implement\nmode: cold\n---\n');
  const created = await client.request('agent.create', {
    session: session.id,
    preset: 'build',
    mission: MISSION,
  });
  expect(created.preset?.sources.harness).toBe('run.default (default)');
  expect(created.preset?.sources.model).toContain('run.kinds.implement');
});

test('an effort the model does not take is not credited to the preset', async () => {
  const models = MODELS.map((model) => ({ ...model, efforts: ['low' as const] }));
  const { client, session, preset, harness } = await boot({ models });
  harness.capabilities.effort = () => ['low'];
  preset('study', '---\nkind: research\nmode: cold\nrun: { model: haiku, effort: high }\n---\n');
  const created = await client.request('agent.create', {
    session: session.id,
    preset: 'study',
    mission: MISSION,
  });
  expect(created.effort).toBeNull();
  expect(created.preset?.sources.effort).toBeNull();
  const context = await client.request('agent.context', {
    session: session.id,
    agent: created.agent.name,
  });
  expect(context.preset?.sources.effort).toBeNull();
});

test('a preset proposal edited in the launch window launches with its preset', async () => {
  const { client, session, preset } = await boot();
  preset('study', '---\nkind: research\nmode: cold\n---\nAnswer in three lines.\n');
  await client.request('chat.send', {
    session: session.id,
    target: { to: 'main' },
    text: `call launch_propose ${JSON.stringify({ name: 'expiry', task: 'Carts', preset: 'study', mission: MISSION })}`,
  });
  const proposals = async () => {
    const snapshot = await client.request('state.snapshot', {});
    const sessions = snapshot.workspaces.flatMap((workspace) => workspace.sessions);
    return sessions.find((row) => row.id === session.id)?.proposals ?? [];
  };
  await until(async () => (await proposals()).length > 0);
  const [proposal] = await proposals();
  // What the window sends: no kind and no mode, both being the preset's.
  const created = await client.request('agent.create', {
    session: session.id,
    proposal: proposal!.id,
    preset: 'study',
    name: 'expiry',
    task: 'Carts',
    model: 'opus',
    mission: MISSION,
  });
  expect(created).toMatchObject({ mode: 'cold', model: 'opus', preset: { name: 'study' } });
  expect(created.preset?.sources).toMatchObject({ mode: 'preset study (user)', model: 'launch' });
});

test('a typed launch is kept whole as the human’s message, before what it started', async () => {
  const room = toggled();
  const { client, session, stop, serve } = await boot({ decider: room.decider });
  room.full = true;
  const mission = [MISSION, '', '  - one column per field', 'x'.repeat(5_000)].join('\n');
  const message = `/feature ${mission}`;
  const { agent } = await client.request('agent.create', {
    session: session.id,
    preset: 'feature',
    mission,
    typed: mission,
    message,
  });
  const read = async (from: typeof client) => {
    const page = await from.request('chat.history', { session: session.id });
    const line = page.actions!.at(-1)!;
    const ids = page.messages.map((entry) => entry.id);
    return { line, job: page.jobs![0]!, ids };
  };

  await until(async () => (await read(client)).job !== undefined);
  const before = await read(client);
  expect(before.line).toMatchObject({ text: 'You started', message, by: 'user' });
  expect(before.line.at <= before.job.at).toBe(true);
  expect(before.ids.indexOf(before.line.id)).toBeLessThan(before.ids.indexOf(before.job.id));
  const { agents } = await client.request('agent.list', { session: session.id });
  expect(agents.find(({ name }) => name === agent.name)!.note).toContain('waiting for room');

  await stop();
  const again = await serve();
  expect((await read(again.client)).line).toEqual(before.line);
});

test('the preset editor customizes, follows an untouched text, and settles a changed original', async () => {
  const { client, preset } = await boot();
  preset('study', '---\nkind: research\nmode: cold\n---\nFirst text.\n');
  const customized = await client.request('presets.customize', {
    workspace: 'shop',
    name: 'study',
    layer: 'workspace',
  });
  expect(customized).toMatchObject({ name: 'study', layer: 'workspace', created: true });
  const shown = await client.request('presets.show', { workspace: 'shop', name: 'study' });
  expect(shown.file).toEqual({ extends: 'study', fields: {}, body: '' });
  expect(shown.sources).toMatchObject({ kind: 'study', text: 'study' });
  expect(shown.choices.starts).toEqual([
    { value: 'fork', label: 'Fork' },
    { value: 'cold', label: 'Cold' },
  ]);

  preset('study', '---\nkind: research\nmode: cold\n---\nSecond text.\n');
  const followed = await client.request('presets.show', { workspace: 'shop', name: 'study' });
  expect(followed.preset?.text).toBe('Second text.');
  expect(followed.originalChanged).toBe(false);

  await client.request('presets.save', {
    workspace: 'shop',
    layer: 'workspace',
    name: 'study',
    extends: 'study',
    fields: {},
    body: 'Mine.',
  });
  preset('study', '---\nkind: research\nmode: cold\n---\nThird text.\n');
  const flagged = await client.request('presets.show', { workspace: 'shop', name: 'study' });
  expect(flagged.originalChanged).toBe(true);
  expect(flagged.differences).toEqual({ before: 'Second text.', after: 'Third text.' });

  const kept = await client.request('presets.original', {
    workspace: 'shop',
    name: 'study',
    choice: 'keep',
  });
  expect(kept.preset?.text).toBe('Mine.');
  expect(kept.originalChanged).toBe(false);

  preset('study', '---\nkind: research\nmode: cold\n---\nFourth text.\n');
  const taken = await client.request('presets.original', {
    workspace: 'shop',
    name: 'study',
    choice: 'take',
  });
  expect(taken.preset?.text).toBe('Fourth text.');
  expect(taken.file?.body).toBe('');
});

test('a fork preset on another model is flagged, and a preset can be renamed or deleted', async () => {
  const { client } = await boot();
  await client.request('presets.save', {
    workspace: 'shop',
    layer: 'workspace',
    name: 'study',
    fields: { kind: 'research', mode: 'fork', run: { model: 'opus' } },
    body: '',
  });
  const shown = await client.request('presets.show', { workspace: 'shop', name: 'study' });
  expect(shown.warnings.join('\n')).toMatch(/fork keeps the session's harness and model/);
  const unsaved = await client.request('presets.check', {
    workspace: 'shop',
    draft: {
      layer: 'workspace',
      name: 'draft',
      fields: { kind: 'research', mode: 'fork', run: { model: 'opus' } },
      body: '',
    },
  });
  expect(unsaved.warnings.join('\n')).toMatch(/fork keeps the session's harness and model/);
  const checked = await client.request('presets.check', {
    workspace: 'shop',
    draft: {
      layer: 'workspace',
      name: 'study',
      fields: { kind: 'research', mode: 'cold' },
      body: 'Read.',
    },
  });
  expect(checked.preview).toContain('kind: research');
  expect(checked.problems).toEqual([]);
  expect(checked.warnings.join('\n')).not.toMatch(/fork keeps the session's harness and model/);

  const renamed = await client.request('presets.rename', {
    workspace: 'shop',
    name: 'study',
    to: 'notes',
    layer: 'workspace',
  });
  expect(renamed.name).toBe('notes');
  expect(
    await client.request('presets.delete', { workspace: 'shop', name: 'notes' }),
  ).toMatchObject({
    name: 'notes',
    layer: 'workspace',
  });
});

test('a type and a preset change is undone over the protocol, unless a file changed since', async () => {
  const { client } = await boot();
  for (const workspace of [undefined, 'shop']) {
    const page = workspace ? { workspace } : {};
    const layer = workspace ? ('workspace' as const) : ('user' as const);
    for (const [family, name] of [
      ['kinds', 'review'],
      ['presets', 'feature'],
    ] as const) {
      const show = () => client.request(`${family}.show`, { ...page, name });
      const built = await show();
      const customized = await client.request(`${family}.customize`, { ...page, name, layer });
      const own = await show();
      const removed = await client.request(`${family}.delete`, { ...page, name });
      await expect(
        client.request(`${family}.undo`, { ...page, token: customized.undo! }),
      ).rejects.toThrow(/changed since: nothing was undone/);
      await client.request(`${family}.undo`, { ...page, token: removed.undo! });
      expect(await show()).toEqual(own);
      const again = await client.request(`${family}.delete`, { ...page, name });
      writeFileSync(customized.path, 'by hand');
      await expect(
        client.request(`${family}.undo`, { ...page, token: again.undo! }),
      ).rejects.toThrow(/changed since/);
      expect(readFileSync(customized.path, 'utf8')).toBe('by hand');
      rmSync(customized.path);
      expect((await show()).path).toBe(built.path);
    }
  }
});

test('two typed launches keep a message each, and a refused one adds none', async () => {
  const { client, session } = await boot();
  const launch = (preset: string, message: string) =>
    client.request('agent.create', { session: session.id, preset, mission: MISSION, message });
  await launch('feature', '/feature one');
  await launch('feature', '/feature two');
  await expect(launch('nothing', '/nothing three')).rejects.toThrow('nothing');

  const { actions } = await client.request('chat.history', { session: session.id });
  expect(actions!.map(({ text, message }) => [text, message])).toEqual([
    ['You started', '/feature one'],
    ['You started', '/feature two'],
    ['You could not start', undefined],
  ]);
  expect(actions!.at(-1)?.agents).toEqual([{ name: 'nothing', known: false }]);
});

test('a refused preset launch names the preset before the agent has a name', async () => {
  const { client, session, preset, file, env } = await boot();
  file(
    globalConfigPath(rucherPaths(env).config),
    JSON.stringify({ harness: { 'claude-code': { enabled: false } } }),
  );
  preset('look', '---\nkind: research\nmode: cold\n---\n');
  await expect(
    client.request('agent.create', { session: session.id, preset: 'look', mission: MISSION }),
  ).rejects.toThrow(/off in Harnesses/);
  const { actions } = await client.request('chat.history', { session: session.id });
  expect(actions!.at(-1)).toMatchObject({
    text: 'You could not start',
    failed: true,
    agents: [{ name: 'look', known: false }],
    reason: expect.stringContaining('off in Harnesses'),
  });
});

test('a preset with its own text under a built-in name is said at launch, shown and checked', async () => {
  const { client, session, preset } = await boot();
  const launch = { session: session.id, preset: 'feature', mission: MISSION };
  preset('feature', '---\nextends: feature\nrun: { effort: low }\n---\n');
  const keys = await client.request('agent.create', launch);
  expect(keys.warnings).toBeUndefined();

  preset('feature', '---\nextends: feature\n---\nMine.\n');
  const created = await client.request('agent.create', launch);
  expect(created.warnings).toEqual([
    expect.stringMatching(/^Preset feature, text: replaces the built-in text/),
  ]);
  const told = [expect.stringContaining('replaces the built-in text')];
  const at = { workspace: 'shop', name: 'feature' };
  expect((await client.request('presets.show', at)).warnings).toEqual(told);
  expect((await client.request('presets.check', { workspace: 'shop' })).warnings).toEqual(told);
});
