import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test, vi } from 'vite-plus/test';
import { type Client } from '@rucher/protocol';
import { connectOrSpawn } from '@rucher/protocol/node';
import { type RunningServer, startServer } from '@rucher/server';
import { scriptedHarness } from '../dev/harness.ts';
import { seed, WORKSPACE } from '../dev/seed.ts';
import {
  draftParams,
  kindFields,
  kindFieldStart,
  kindForm,
  newDraft,
  workflowFields,
} from '../src/editors/draft.ts';
import { chainText } from '../src/editors/chain.ts';
import { createEditors } from '../src/editors/store.ts';

let server: RunningServer | undefined;
let client: Client | undefined;
const roots: string[] = [];
afterEach(async () => {
  const open = client;
  client = undefined;
  if (open) {
    await new Promise<void>((resolve) => {
      open.onClose(() => resolve());
      open.close();
    });
  }
  await server?.stop();
  server = undefined;
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

async function editorsOnServer() {
  const root = mkdtempSync(join(tmpdir(), 'rucher-gui-editors-'));
  roots.push(root);
  const env = { RUCHER_HOME: root, HOME: root, CLAUDE_CONFIG_DIR: join(root, 'claude') };
  seed(env, root);
  server = await startServer({
    env,
    version: '0.0.0-test',
    harness: () => scriptedHarness(),
    history: () => Promise.resolve({ messages: [], start: 0, total: 0 }),
    idleMinutes: 0,
  });
  client = await connectOrSpawn({ socketPath: server.socketPath, clientInfo: { name: 't' } });
  const editors = createEditors();
  editors.attach(client);
  await editors.show(WORKSPACE);
  return editors;
}

test('a kind form keeps only what its file sets, and writes it back the same', () => {
  const fields = {
    abbr: 'sr',
    access: 'read-only',
    produces: { declared: ['report', 'findings'] },
    then: ['inject'],
    deliver: { level: 'commit', target: 'task' },
  };
  const form = kindForm(fields);
  expect(form.mode).toBeUndefined();
  expect(kindFields(form)).toEqual(fields);
  expect(kindFields(kindForm({ produces: { declared: 'all' } }))).toEqual({
    produces: { declared: 'all' },
  });
  expect(kindFields({ then: ['  promote implement ', ''] })).toEqual({
    then: ['promote implement'],
  });
});

test('a workflow form writes partial steps, a run as harness/model', () => {
  const draft = newDraft('workflows', 'user', {
    name: 'secure',
    extends: 'feature',
    fields: { steps: [{}, { run: { harness: 'claude-code', model: 'opus' } }] },
    body: '',
  });
  expect(draft.isNew).toBe(false);
  draft.workflow.steps!.push({ kind: 'review', loop: { back: 'resume source', rounds: 2 } });
  expect(workflowFields(draft.workflow)).toEqual({
    steps: [
      {},
      { run: 'claude-code/opus' },
      { kind: 'review', loop: { back: 'resume source', rounds: 2 } },
    ],
  });
  expect(draftParams({ ...draft, extends: ' ' })).not.toHaveProperty('extends');
});

test('a built-in shows read-only, and personalize writes the masking version to edit', async () => {
  const editors = await editorsOnServer();
  const { state } = editors;
  expect(state.rows.map((row) => row.name)).toContain('review');
  await editors.select('review');
  expect(state.shown?.chain).toEqual([{ name: 'review', layer: 'built-in', path: null }]);
  expect(state.draft).toBeNull();

  await editors.customize('workspace');
  expect(state.error).toBeNull();
  expect(state.selected).toBe('review');
  expect(state.shown?.chain.map((link) => link.layer)).toEqual(['workspace', 'built-in']);
  expect(state.draft).toMatchObject({ layer: 'workspace', extends: 'review', isNew: false });
  expect(state.notice).toMatch(/^Wrote .*review\.md$/);

  state.draft!.kind.abbr = 'rx';
  await editors.save();
  expect(state.error).toBeNull();
  expect(state.rows.find((row) => row.name === 'review')).toMatchObject({
    layer: 'workspace',
    abbr: 'rx',
  });
  expect(readFileSync(state.shown!.path!, 'utf8')).toMatch(/abbr: rx/);
});

test('a draft that does not check shows its problems and is not written', async () => {
  const editors = await editorsOnServer();
  const { state } = editors;
  editors.create('user');
  Object.assign(state.draft!, { name: 'checker', body: 'Check the docs.' });
  Object.assign(state.draft!.kind, {
    abbr: 'ck',
    mode: 'fork',
    access: ['read-only'],
    produces: { declared: false, all: false, list: ['report'] },
    supervisor: ['plan'],
  });
  await editors.save();
  expect(state.problems?.map((problem) => problem.message)).toEqual([
    expect.stringMatching(/plan/),
  ]);
  expect(state.rows.some((row) => row.name === 'checker')).toBe(false);

  Object.assign(state.draft!.kind, { supervisor: ['read'], then: ['inject'] });
  editors.changed();
  expect(await editors.check()).toBe(true);
  await editors.save();
  expect(state.selected).toBe('checker');
  expect(state.shown?.path).toMatch(/kinds\/checker\.md$/);
  expect(existsSync(state.shown!.path!)).toBe(true);
});

test('an invalid kind opens for editing, and a raw file can be saved once it checks', async () => {
  const editors = await editorsOnServer();
  const { state } = editors;
  const folder = join(roots[0]!, 'config', 'kinds');
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, 'broken.md'), '---\nname: broken\nabbr: [\n---\nNope.\n');
  await editors.show(WORKSPACE);
  await editors.select('broken');
  expect(state.shown?.valid).toBe(false);
  expect(state.raw).toContain('abbr: [');
  expect(state.draft).toBeNull();
  state.raw = `---\nname: broken\nabbr: br\nmode: fork\naccess: read-only\nproduces: [report]\nsupervisor: [read]\nthen: [inject]\n---\nBroken no more.\n`;
  await editors.save();
  expect(state.error).toBeNull();
  expect(state.shown?.valid).toBe(true);
  expect(state.draft).toMatchObject({ name: 'broken', kind: { abbr: 'br' } });
});

test('a workflow copied under another name is every step set, in the layer chosen', async () => {
  const editors = await editorsOnServer();
  const { state } = editors;
  await editors.setCategory('workflows');
  await editors.select('feature');
  await editors.customize('user', 'my-feature');
  expect(state.error).toBeNull();
  expect(state.selected).toBe('my-feature');
  expect(state.draft).toMatchObject({ layer: 'user', extends: '' });
  expect(state.draft!.workflow.steps?.map((step) => step.kind)).toEqual([
    'plan',
    'implement',
    'review',
  ]);
  expect(state.kindNames).toContain('implement');
});

test('a workflow shows its chain on one line, and the gestures of its kinds', async () => {
  expect(
    chainText([
      { kind: 'research' },
      { kind: 'plan', via: 'promote' },
      { kind: 'review', then: 'inject' },
    ]),
  ).toBe('research → plan → review then inject');

  const editors = await editorsOnServer();
  const { state } = editors;
  await editors.setCategory('workflows');
  await editors.select('feature');
  expect(state.gestures.plan).toBe('question → plan');
  expect(Object.keys(state.gestures)).toEqual(
    expect.arrayContaining(['plan', 'implement', 'review']),
  );
});

test('the defaults and the resolved draft come from the server', async () => {
  const editors = await editorsOnServer();
  const { state } = editors;
  expect(state.defaults.kinds).toMatchObject({ mode: 'fork', target: 'none' });
  expect(kindFieldStart('access', {}, state.defaults.kinds!)).toEqual(state.defaults.kinds!.access);
  expect(kindFieldStart('abbr', { abbr: 'rv' }, state.defaults.kinds!)).toBe('rv');

  editors.create('user');
  Object.assign(state.draft!, { name: 'sec-review', extends: 'review', body: 'Review.' });
  Object.assign(state.draft!.kind, { abbr: 'sr' });
  editors.changed();
  await vi.waitFor(() => expect(state.resolved).toMatchObject({ name: 'sec-review', abbr: 'sr' }));
  expect(state.resolved).toMatchObject({ produces: ['findings'] });

  await editors.setCategory('workflows');
  expect(state.defaults.workflows).toEqual({ via: 'spawn', loop: { back: 'resume source' } });
  editors.create('user');
  Object.assign(state.draft!, { name: 'my-flow', extends: 'feature' });
  editors.changed();
  await vi.waitFor(() =>
    expect(
      (state.resolved as { steps: { kind: string }[] } | null)?.steps.map((s) => s.kind),
    ).toEqual(['plan', 'implement', 'review']),
  );
});
