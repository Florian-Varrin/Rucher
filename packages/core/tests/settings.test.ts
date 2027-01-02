import { globalConfigPath, lastValidWorkspacePath } from '@rucher/config';
import { rucherPaths } from '@rucher/system';
import {
  chmodSync,
  mkdirSync,
  readFileSync,
  symlinkSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import {
  branchPrefix,
  createWorkspace,
  globalConfig,
  loadWorkspace,
  settingsList,
  settingsReset,
  settingsSet,
  settingsUndo,
  type EditorCatalogue,
} from '../src/index.ts';
import { testHome } from './helpers.ts';

function setup() {
  const env = testHome();
  const workspace = createWorkspace('shop', { env });
  const global = globalConfigPath(rucherPaths(env).config);
  mkdirSync(dirname(global), { recursive: true });
  writeFileSync(
    global,
    `${JSON.stringify({ run: { effort: 'high' }, apply: { check: 'pnpm lint' } }, null, 2)}\n`,
  );
  loadWorkspace('shop', env);
  return {
    env,
    workspace,
    global,
    file: join(workspace.definition, 'workspace.json'),
    read: (path: string) => readFileSync(path, 'utf8'),
  };
}

test('a write changes only its key and keeps the rest of the file', () => {
  const { env, file, read } = setup();
  const before = JSON.parse(read(file)) as Record<string, unknown>;
  const result = settingsSet(env, {
    workspace: 'shop',
    key: 'apply.check',
    value: 'pnpm typecheck',
  });
  expect(result.setting.value).toBe('pnpm typecheck');
  expect(result.message).toBe('Saved to workspace.json.');
  const after = JSON.parse(read(file)) as Record<string, unknown>;
  expect(after.apply).toEqual({ check: 'pnpm typecheck' });
  expect(after.name).toBe(before.name);
  expect(after.repos).toEqual(before.repos);
});

test('reset removes the key', () => {
  const { env, file, read } = setup();
  settingsSet(env, { workspace: 'shop', key: 'apply.check', value: 'pnpm typecheck' });
  const result = settingsReset(env, { workspace: 'shop', key: 'apply.check' });
  expect(result.message).toBe('Using the inherited value.');
  expect(JSON.parse(read(file))).not.toHaveProperty('apply');
});

test('undo puts the previous value back unless the file changed since', () => {
  const { env, file, read } = setup();
  const written = settingsSet(env, { workspace: 'shop', key: 'branches.prefix', value: 'shop/' });
  const undone = settingsUndo(env, { workspace: 'shop', token: written.undo! });
  expect(undone.message).toBe('Undone.');
  expect(JSON.parse(read(file))).not.toHaveProperty('branches');
  const again = settingsSet(env, { workspace: 'shop', key: 'branches.prefix', value: 'shop/' });
  writeFileSync(file, `${read(file).trimEnd()} \n`);
  expect(() => settingsUndo(env, { workspace: 'shop', token: again.undo! })).toThrow(
    'The file changed since',
  );
});

test('a refused value is refused with its reason', () => {
  const { env } = setup();
  expect(() =>
    settingsSet(env, { workspace: 'shop', key: 'autonomy.gestures.push', value: 'auto' }),
  ).toThrow('auto needs deliver target task or own');
});

test('a workspace change leaves the global file alone', () => {
  const { env, global, read } = setup();
  const before = read(global);
  settingsSet(env, { workspace: 'shop', key: 'apply.check', value: 'pnpm typecheck' });
  expect(read(global)).toBe(before);
  const page = settingsList(env, { workspace: 'shop' });
  expect(page.settings.find((row) => row.key === 'apply.check')?.source.level).toBe('workspace');
});

test('a trailing comma in workspace.json keeps the last valid file before and after a restart', () => {
  const { env, file, workspace } = setup();
  settingsSet(env, { workspace: 'shop', key: 'apply.check', value: 'pnpm typecheck' });
  const valid = readFileSync(file, 'utf8');
  writeFileSync(file, valid.replace(/\n}\s*$/, ',\n}\n'));
  const broken = settingsList(env, { workspace: 'shop' });
  expect(broken.writable).toBe(false);
  expect(broken.file.broken?.line).toBeGreaterThan(0);
  expect(broken.file.broken?.message).toContain('invalid JSON');
  expect(loadWorkspace('shop', env).config.get('apply.check')).toBe('pnpm typecheck');
  expect(() => settingsSet(env, { workspace: 'shop', key: 'apply.check', value: 'x' })).toThrow();
  expect(readFileSync(lastValidWorkspacePath(rucherPaths(env).state, 'shop'), 'utf8')).toContain(
    'pnpm typecheck',
  );
  const later = new Date(Date.now() + 2000);
  utimesSync(file, later, later);
  expect(loadWorkspace('shop', env).config.get('apply.check')).toBe('pnpm typecheck');
  expect(loadWorkspace('shop', env).repos).toEqual(workspace.repos);
});

test('undo refuses a token from another page', () => {
  const { env, file, read } = setup();
  createWorkspace('blog', { env });
  const written = settingsSet(env, { workspace: 'shop', key: 'branches.prefix', value: 'shop/' });
  const before = read(file);
  expect(() => settingsUndo(env, { workspace: 'blog', token: written.undo! })).toThrow(
    'Nothing to undo',
  );
  expect(read(file)).toBe(before);
});

test('an emptied number is refused', () => {
  const { env } = setup();
  expect(() => settingsSet(env, { key: 'server.idleMinutes', value: '' })).toThrow('a number');
  expect(() =>
    settingsSet(env, { workspace: 'shop', key: 'autonomy.budget.reviewRounds', value: null }),
  ).toThrow('a number');
});

test('deliver level and target are written together', () => {
  const { env, file, global, read } = setup();
  writeFileSync(
    global,
    `${JSON.stringify({ deliver: { level: 'commit', target: 'task' } }, null, 2)}\n`,
  );
  settingsSet(env, { workspace: 'shop', key: 'deliver.target', value: 'own' });
  expect(JSON.parse(read(file)).deliver).toEqual({ level: 'commit', target: 'own' });
  settingsReset(env, { workspace: 'shop', key: 'deliver.level' });
  expect(JSON.parse(read(file))).not.toHaveProperty('deliver');
  settingsSet(env, { workspace: 'shop', key: 'deliver.level', value: 'commit' });
  settingsSet(env, { workspace: 'shop', key: 'deliver.target', value: 'own' });
  settingsReset(env, { workspace: 'shop', key: 'deliver.target' });
  expect(JSON.parse(read(file))).not.toHaveProperty('deliver');
});

test('a deliver level is written alone unless another target than main is inherited', () => {
  const { env, file, global, read } = setup();
  settingsSet(env, { workspace: 'shop', key: 'deliver.level', value: 'isolated' });
  expect(JSON.parse(read(file)).deliver).toEqual({ level: 'isolated' });
  settingsReset(env, { workspace: 'shop', key: 'deliver.level' });
  writeFileSync(global, JSON.stringify({ deliver: { level: 'commit', target: 'task' } }));
  settingsSet(env, { workspace: 'shop', key: 'deliver.level', value: 'isolated' });
  expect(JSON.parse(read(file)).deliver).toEqual({ level: 'isolated', target: 'task' });
});

test('an age writes only the steps that changed, and the others stay inherited', () => {
  const { env, file, global, read } = setup();
  const age = (past: number, dormant: number, archived: number) =>
    writeFileSync(
      global,
      JSON.stringify({ sessions: { age: { named: { past, dormant, archived } } } }),
    );
  age(3, 10, 60);
  const key = 'sessions.age.named';
  const written = settingsSet(env, {
    workspace: 'shop',
    key,
    value: { past: '3', dormant: '12', archived: '60' },
  });
  expect(JSON.parse(read(file)).sessions.age.named).toEqual({ dormant: 12 });
  expect(written.setting).toMatchObject({ changed: true, sourceText: 'Set here.' });
  age(3, 10, 90);
  const row = settingsList(env, { workspace: 'shop' }).settings.find((one) => one.key === key);
  expect(row?.value).toEqual({ past: 3, dormant: 12, archived: 90 });
  settingsReset(env, { workspace: 'shop', key });
  expect(JSON.parse(read(file))).not.toHaveProperty('sessions');
});

test('deliver writes keep kinds, and undo restores them', () => {
  const { env, global, read } = setup();
  writeFileSync(
    global,
    `${JSON.stringify(
      {
        deliver: {
          level: 'commit',
          target: 'task',
          kinds: { implement: { level: 'commit', target: 'own' } },
        },
      },
      null,
      2,
    )}\n`,
  );
  settingsSet(env, { key: 'deliver.level', value: 'apply' });
  expect(JSON.parse(read(global)).deliver).toEqual({
    level: 'apply',
    target: 'task',
    kinds: { implement: { level: 'commit', target: 'own' } },
  });
  const reset = settingsReset(env, { key: 'deliver.level' });
  expect(JSON.parse(read(global)).deliver).toEqual({
    kinds: { implement: { level: 'commit', target: 'own' } },
  });
  settingsUndo(env, { token: reset.undo! });
  expect(JSON.parse(read(global)).deliver.kinds).toEqual({
    implement: { level: 'commit', target: 'own' },
  });
});

test('a kind deliver writes only that kind', () => {
  const { env, global, read } = setup();
  settingsSet(env, { key: 'deliver.kinds.implement.level', value: 'commit' });
  expect(JSON.parse(read(global)).deliver).toEqual({
    kinds: { implement: { level: 'commit' } },
  });
  settingsSet(env, { key: 'deliver.kinds.implement.target', value: 'own' });
  expect(JSON.parse(read(global)).deliver.kinds.implement).toEqual({
    level: 'commit',
    target: 'own',
  });
  settingsReset(env, { key: 'deliver.kinds.implement.level' });
  settingsReset(env, { key: 'deliver.kinds.implement.target' });
  expect(JSON.parse(read(global))).not.toHaveProperty('deliver');
});

test('a kind deliver target keeps the level shown for a type with a base', () => {
  const { env, global, read } = setup();
  const kinds = join(rucherPaths(env).config, 'kinds');
  mkdirSync(kinds, { recursive: true });
  writeFileSync(
    join(kinds, 'audit.md'),
    '---\nname: audit\nextends: implement\nabbr: au\n---\nAudit.\n',
  );
  settingsSet(env, { key: 'deliver.kinds.implement.level', value: 'commit' });
  const page = settingsList(env, {});
  expect(page.settings.find((row) => row.key === 'deliver.kinds.audit.level')?.value).toBe(
    'commit',
  );
  settingsSet(env, { key: 'deliver.kinds.audit.target', value: 'task' });
  expect(JSON.parse(read(global)).deliver.kinds.audit).toEqual({
    level: 'commit',
    target: 'task',
  });
});

test('a kind deliver written as a level string still takes a target', () => {
  const { env, global, read } = setup();
  writeFileSync(
    global,
    `${JSON.stringify({ deliver: { kinds: { implement: 'commit' } } }, null, 2)}\n`,
  );
  settingsSet(env, { key: 'deliver.kinds.implement.target', value: 'own' });
  expect(JSON.parse(read(global)).deliver.kinds.implement).toEqual({
    level: 'commit',
    target: 'own',
  });
});

test('settings rows name the Agents item they belong to', () => {
  const { env } = setup();
  const page = settingsList(env, {});
  expect(page.settings.find((row) => row.key === 'run.default')?.item).toBe('default');
  expect(page.settings.find((row) => row.key === 'run.effort')?.item).toBe('default');
  expect(page.settings.find((row) => row.key === 'run.allowed')?.item).toBe('default');
  expect(page.settings.find((row) => row.key === 'run.kinds.review')?.item).toBe('review');
  expect(page.settings.find((row) => row.key === 'deliver.kinds.review.level')?.item).toBe(
    'review',
  );
});

const catalogues: Partial<Record<string, EditorCatalogue>> = {
  'claude-code': {
    models: [{ id: 'opus', default: true, efforts: ['low', 'high'] }],
  },
  'grok-build': {
    models: [{ id: 'grok-4.7', default: true, efforts: ['low'] }],
  },
};

test('run rows and run.allowed list each catalogue model', () => {
  const { env } = setup();
  const page = settingsList(env, { catalogues });
  const run = page.settings.find((row) => row.key === 'run.default');
  expect(run?.choices?.harnesses.find((harness) => harness.id === 'claude-code')?.models).toEqual([
    { id: 'opus', label: 'opus', default: true, efforts: ['low', 'high'] },
  ]);
  expect(run?.choices?.harnesses.find((harness) => harness.id === 'grok-build')?.models).toEqual([
    { id: 'grok-4.7', label: 'grok-4.7', default: true, efforts: ['low'] },
  ]);
  expect(page.settings.find((row) => row.key === 'run.allowed')?.values).toEqual([
    { value: { harness: 'claude-code', model: 'opus' }, label: 'claude-code/opus' },
    { value: { harness: 'grok-build', model: 'grok-4.7' }, label: 'grok-build/grok-4.7' },
  ]);
});

test('run.allowed marks a harness that is off and refuses adding it', () => {
  const { env, global, read } = setup();
  writeFileSync(
    global,
    `${JSON.stringify(
      {
        harness: { 'grok-build': { enabled: false } },
        run: { allowed: [{ harness: 'grok-build', model: 'grok-4.7' }] },
      },
      null,
      2,
    )}\n`,
  );
  const page = settingsList(env, { catalogues });
  const allowed = page.settings.find((row) => row.key === 'run.allowed');
  expect(
    allowed?.values?.find(
      (choice) =>
        (choice.value as { harness: string; model?: string }).harness === 'grok-build' &&
        (choice.value as { model?: string }).model === 'grok-4.7',
    )?.label,
  ).toBe('grok-build/grok-4.7 (off)');
  expect(
    allowed?.values?.find(
      (choice) => (choice.value as { harness: string; model?: string }).model === 'opus',
    )?.label,
  ).toBe('claude-code/opus');
  settingsSet(env, { key: 'run.allowed', value: [{ harness: 'claude-code', model: 'opus' }] });
  expect(JSON.parse(read(global)).run.allowed).toEqual([{ harness: 'claude-code', model: 'opus' }]);
  expect(() =>
    settingsSet(env, {
      key: 'run.allowed',
      value: [
        { harness: 'claude-code', model: 'opus' },
        { harness: 'grok-build', model: 'grok-4.7' },
      ],
    }),
  ).toThrow('grok-build is off in Harnesses.');
  writeFileSync(
    global,
    `${JSON.stringify(
      {
        harness: { 'grok-build': { enabled: false } },
        run: { allowed: [{ harness: 'grok-build', model: 'grok-4.7' }] },
      },
      null,
      2,
    )}\n`,
  );
  settingsSet(env, {
    key: 'run.allowed',
    value: [
      { harness: 'grok-build', model: 'grok-4.7' },
      { harness: 'claude-code', model: 'opus' },
    ],
  });
  expect(JSON.parse(read(global)).run.allowed).toEqual([
    { harness: 'grok-build', model: 'grok-4.7' },
    { harness: 'claude-code', model: 'opus' },
  ]);
});

test('settings.set returns run choices from the catalogues', () => {
  const { env } = setup();
  const written = settingsSet(env, {
    key: 'run.default',
    value: { harness: 'claude-code', model: 'opus' },
    catalogues,
  });
  expect(
    written.setting.choices?.harnesses.find((harness) => harness.id === 'claude-code')?.models,
  ).toEqual([{ id: 'opus', label: 'opus', default: true, efforts: ['low', 'high'] }]);
  const allowed = settingsSet(env, {
    key: 'run.allowed',
    value: [{ harness: 'claude-code', model: 'opus' }],
    catalogues,
  });
  expect(allowed.setting.values).toEqual([
    { value: { harness: 'claude-code', model: 'opus' }, label: 'claude-code/opus' },
    { value: { harness: 'grok-build', model: 'grok-4.7' }, label: 'grok-build/grok-4.7' },
  ]);
});

test('a run row refuses a harness that is off unless it already uses it', () => {
  const { env, global, read } = setup();
  writeFileSync(
    global,
    `${JSON.stringify({ harness: { 'grok-build': { enabled: false } } }, null, 2)}\n`,
  );
  expect(() =>
    settingsSet(env, {
      key: 'run.default',
      value: { harness: 'grok-build', model: 'grok-4.7' },
    }),
  ).toThrow('grok-build is off in Harnesses.');
  writeFileSync(
    global,
    `${JSON.stringify(
      {
        harness: { 'grok-build': { enabled: false } },
        run: { default: { harness: 'grok-build', model: 'grok-4.7' } },
      },
      null,
      2,
    )}\n`,
  );
  settingsSet(env, {
    key: 'run.default',
    value: { harness: 'grok-build', model: 'grok-4.7', effort: 'low' },
  });
  expect(JSON.parse(read(global)).run.default).toEqual({
    harness: 'grok-build',
    model: 'grok-4.7',
    effort: 'low',
  });
});

test('a set run or allowed entry the catalogue does not know stays shown', () => {
  const { env, global } = setup();
  writeFileSync(
    global,
    `${JSON.stringify(
      {
        harness: { 'grok-build': { enabled: false } },
        run: {
          default: { harness: 'claude-code', model: 'gone', effort: 'high' },
          allowed: [{ harness: 'grok-build' }, { harness: 'claude-code', model: 'gone' }],
        },
      },
      null,
      2,
    )}\n`,
  );
  const page = settingsList(env, { catalogues });
  const run = page.settings.find((row) => row.key === 'run.default');
  expect(
    run?.choices?.harnesses
      .find((harness) => harness.id === 'claude-code')
      ?.models.map((model) => model.id),
  ).toEqual(['opus', 'gone']);
  expect(page.settings.find((row) => row.key === 'run.allowed')?.values).toEqual([
    { value: { harness: 'claude-code', model: 'opus' }, label: 'claude-code/opus' },
    { value: { harness: 'grok-build', model: 'grok-4.7' }, label: 'grok-build/grok-4.7 (off)' },
    { value: { harness: 'grok-build' }, label: 'grok-build (off)' },
    { value: { harness: 'claude-code', model: 'gone' }, label: 'claude-code/gone' },
  ]);
});

test('an unknown global profile still gives the last valid branches.prefix', () => {
  const { env, global } = setup();
  writeFileSync(global, `${JSON.stringify({ branches: { prefix: 'mine/' } }, null, 2)}\n`);
  globalConfig(env);
  writeFileSync(
    global,
    `${JSON.stringify({ autonomy: 'nope', branches: { prefix: 'mine/' } }, null, 2)}\n`,
  );
  expect(branchPrefix(env, null)).toBe('mine/');
});

test('settingsList reports a broken file with no last valid copy', () => {
  const env = testHome();
  const global = globalConfigPath(rucherPaths(env).config);
  mkdirSync(dirname(global), { recursive: true });
  writeFileSync(global, '{');
  const page = settingsList(env, {});
  expect(page.writable).toBe(false);
  expect(page.file.broken?.line).toBeGreaterThan(0);
  const shop = createWorkspace('shop', { env });
  const file = join(shop.definition, 'workspace.json');
  unlinkSync(lastValidWorkspacePath(rucherPaths(env).state, 'shop'));
  writeFileSync(
    file,
    JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), atonomy: 'auto' }),
  );
  const workspace = settingsList(env, { workspace: 'shop' });
  expect(workspace.writable).toBe(false);
  expect(workspace.file.broken?.message).toContain('atonomy');
});

test('a dangling config.json link is not replaced', () => {
  const { env, global } = setup();
  unlinkSync(global);
  symlinkSync(join(dirname(global), 'missing.json'), global);
  expect(() => settingsSet(env, { key: 'apply.check', value: 'x' })).toThrow('no target');
});

test('a valid config still loads when the last valid copy cannot be written', () => {
  const { env, global } = setup();
  const state = rucherPaths(env).state;
  chmodSync(state, 0o500);
  try {
    expect(globalConfig(env).get('apply.check')).toBe('pnpm lint');
  } finally {
    chmodSync(state, 0o700);
  }
  expect(readFileSync(global, 'utf8')).toContain('pnpm lint');
});

test('compact above is a number of tokens', () => {
  const env = testHome();
  settingsSet(env, { key: 'context.compactAbove', value: '150k' });
  const row = settingsList(env, {}).settings.find((item) => item.key === 'context.compactAbove');
  expect(row).toMatchObject({ value: 150_000, unit: 'tokens', placeholder: '200k' });
});

test('compact above refuses an old percent and 0', () => {
  const env = testHome();
  for (const value of ['1', '80', '100']) {
    expect(() => settingsSet(env, { key: 'context.compactAbove', value })).toThrow('old percent');
  }
  expect(() => settingsSet(env, { key: 'context.compactAbove', value: '0' })).toThrow(
    'compact before each new work',
  );
  settingsSet(env, { key: 'context.compactAbove', value: '101' });
});

const GIBIBYTE = 1024 ** 3;
const LARGE = { processors: 22, memory: 61 * GIBIBYTE, sensors: [] };
const SMALL = { processors: 8, memory: 15.5 * GIBIBYTE, sensors: [] };

function roomRow(points?: number | string, machine = LARGE) {
  const { env, global } = setup();
  if (points !== undefined) writeFileSync(global, JSON.stringify({ machine: { points } }));
  return settingsList(env, { machine }).settings.find((row) => row.key === 'machine.points')!;
}

test.each([
  {
    machine: LARGE,
    size: '22 threads and 61 GiB',
    most: '22 threads and 44 GiB',
    least: '4 threads and 8 GiB',
  },
  {
    machine: SMALL,
    size: '8 threads and 16 GiB',
    most: '8 threads and 16 GiB',
    least: '4 threads and 8 GiB',
  },
])('an automatic room on $size says how it is worked out', ({ machine, size, most, least }) => {
  const row = roomRow(undefined, machine);
  expect(row.label).toBe('Maximum room');
  expect(row.reset).toBeNull();
  expect(row.room).toMatchObject({
    custom: false,
    automatic: `Worked out from ${size}`,
    current: {
      percent: 100,
      text: `Up to about ${most}, on a machine with ${size}`,
      note: null,
    },
    position: 100,
  });
  expect(row.room!.choices.map((choice) => choice.percent)).toEqual([
    20, 30, 40, 50, 60, 70, 80, 90, 100,
  ]);
  expect(row.room!.choices[0]!.text).toBe(`Up to about ${least}, on a machine with ${size}`);
});

const OVER = 'This goes over the real capacity of the machine.';
const FROM_FILE = 'Set in your config file.';

test.each([
  ['70%', 70, 70, '14 threads and 28 GiB', null],
  ['75%', 75, 80, '16 threads and 32 GiB', FROM_FILE],
  ['10%', 10, 20, '4 threads and 8 GiB', FROM_FILE],
  ['125%', 125, 100, '26 threads and 52 GiB', `${FROM_FILE} ${OVER}`],
  [6, 55, 60, '12 threads and 24 GiB', FROM_FILE],
  [20, 182, 100, '40 threads and 80 GiB', `${FROM_FILE} ${OVER}`],
])('a room written %s shows as %i %%', (points, percent, position, worth, note) => {
  expect(roomRow(points).room).toMatchObject({
    custom: true,
    current: {
      percent,
      text: `Up to about ${worth}, on a machine with 22 threads and 61 GiB`,
      note,
    },
    position,
  });
});

test('the room is written as a percentage, and Automatic removes it', () => {
  const { env, global, read } = setup();
  const points = () =>
    (JSON.parse(read(global)) as { machine?: { points?: unknown } }).machine?.points;
  settingsSet(env, { key: 'machine.points', value: '70%', machine: LARGE });
  expect(points()).toBe('70%');
  const reset = settingsReset(env, { key: 'machine.points', machine: LARGE });
  expect(points()).toBeUndefined();
  expect(reset.setting.room?.custom).toBe(false);
  settingsUndo(env, { token: reset.undo!, machine: LARGE });
  expect(points()).toBe('70%');
  expect(() => settingsSet(env, { key: 'machine.points', value: '130%', machine: LARGE })).toThrow(
    'percentage',
  );
  expect(points()).toBe('70%');
});

test('a heavy command set by hand is offered as it is, and another edit leaves it', () => {
  const { env, global, read } = setup();
  writeFileSync(
    global,
    JSON.stringify({
      heavy: [{ command: 'pnpm test', points: 6 }, { command: 'pnpm build' }],
    }),
  );
  const row = () => settingsList(env, {}).settings.find((one) => one.key === 'heavy')!;
  const load = row().columns![1]!;
  expect(load).toMatchObject({ label: 'Load', control: 'list' });
  expect(load.values).toEqual([
    { value: 1, label: 'light' },
    { value: 2, label: 'medium' },
    { value: 4, label: 'heavy' },
    { value: 8, label: 'very heavy' },
    { value: '', label: 'heavy, by default', kept: true },
    { value: 6, label: 'set by hand', kept: true },
  ]);
  settingsSet(env, {
    key: 'heavy',
    value: [
      { command: 'pnpm test', points: 6 },
      { command: 'pnpm build', points: 8 },
      { command: 'pnpm lint', points: '' },
    ],
  });
  expect((JSON.parse(read(global)) as { heavy: unknown }).heavy).toEqual([
    { command: 'pnpm test', points: 6 },
    { command: 'pnpm build', points: 8 },
    { command: 'pnpm lint' },
  ]);
});
