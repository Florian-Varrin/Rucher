import { chmodSync, mkdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import { Carnet, createWorkspace, loadWorkspace, MEMORY_DB, openDatabase } from '../src/index.ts';
import { makeClock, SESSION, tempDirectory, testHome } from './helpers.ts';

const INDEX =
  "version: 1\nentries:\n  - path: a.md\n    id: overview\n    description: 'A'\n    type: feature\n";

function specFolder(root: string, name: string): string {
  const folder = join(root, name);
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, 'a.md'), '# A\n');
  writeFileSync(join(folder, 'rucher-index.yaml'), INDEX);
  return folder;
}

function setup() {
  const env = testHome();
  const root = tempDirectory();
  createWorkspace('shop', { env, repos: [] });
  const workspace = loadWorkspace('shop', env);
  const carnet = new Carnet(openDatabase(MEMORY_DB), workspace, { now: makeClock(), env });
  carnet.sessions.upsertFromHook({ session_id: SESSION, cwd: root, source: 'startup' });
  return { carnet, root, workspace, env };
}

const OTHER = '11111111-99c7-4c8f-8447-50ce30696e5a';

test('groups list this session, the workspace, other sessions and detached', () => {
  const { carnet, root } = setup();
  carnet.sessions.upsertFromHook({ session_id: OTHER, cwd: root, source: 'startup' });
  const here = specFolder(root, 'here');
  const shared = specFolder(root, 'shared');
  const other = specFolder(root, 'other');
  const gone = specFolder(root, 'gone');
  carnet.specs.add(SESSION, { path: here });
  carnet.specs.attachToWorkspace({ path: shared });
  carnet.specs.add(OTHER, { path: other });
  carnet.specs.add(SESSION, { path: gone });
  carnet.specs.remove(SESSION, { path: gone });

  const groups = carnet.specs.groups([SESSION, OTHER], SESSION);
  expect(groups.map((group) => group.id)).toEqual(['session', 'workspace', 'sessions', 'detached']);
  expect(groups[0]!.lines.map((line) => line.folder)).toEqual([here]);
  expect(groups[1]!.lines.map((line) => line.folder)).toEqual([shared]);
  expect(groups[2]!.lines.map((line) => line.folder)).toEqual([other]);
  expect(groups[3]!.lines).toMatchObject([{ folder: gone, was: expect.any(String) }]);
  expect(groups[0]!.lines[0]!.actions).toContain('detach');
  expect(groups[3]!.lines[0]!.actions).toEqual(['reattach', 'remove']);

  const without = carnet.specs.groups([SESSION, OTHER]);
  expect(without.map((group) => group.id)).toEqual(['workspace', 'sessions', 'detached']);
});

test('two folders with the same name take their parent', () => {
  const { carnet, root } = setup();
  mkdirSync(join(root, 'api'));
  mkdirSync(join(root, 'web'));
  const api = specFolder(join(root, 'api'), 'specs');
  const web = specFolder(join(root, 'web'), 'specs');
  carnet.specs.add(SESSION, { path: api });
  carnet.specs.add(SESSION, { path: web });
  const names = carnet.specs.groups([SESSION], SESSION)[0]!.lines.map((line) => line.name);
  expect(names.sort()).toEqual(['api/specs', 'web/specs']);
});

test('reattach falls back when the session is archived, the agent is closed, or none is open', () => {
  const { carnet, root } = setup();
  const folder = specFolder(root, 'specs');

  carnet.specs.add(SESSION, { path: folder });
  carnet.specs.remove(SESSION, { path: folder });
  carnet.sessions.drop(SESSION);
  expect(carnet.specs.reattach({ path: folder }).place).toEqual({ level: 'workspace' });

  const live = '22222222-99c7-4c8f-8447-50ce30696e5a';
  carnet.sessions.upsertFromHook({ session_id: live, cwd: root, source: 'startup' });
  carnet.agents.start(live, { name: 'cart', task: 'cart task', kind: 'implement' });
  carnet.specs.add(live, { path: folder, agent: 'cart' });
  carnet.specs.remove(live, { path: folder, agent: 'cart' });
  carnet.agents.close(live, 'cart', { type: 'dropped', note: 'x' });
  expect(carnet.specs.reattach({ path: folder }).place).toMatchObject({
    level: 'session',
    session: live,
  });

  carnet.specs.remove(live, { path: folder });
  carnet.sessions.drop(live);
  const passed = '33333333-99c7-4c8f-8447-50ce30696e5a';
  carnet.sessions.upsertFromHook({ session_id: passed, cwd: root, source: 'startup' });
  expect(carnet.specs.reattach({ path: folder, session: passed }).place).toMatchObject({
    level: 'session',
    session: passed,
  });

  carnet.specs.remove(passed, { path: folder });
  carnet.sessions.drop(passed);
  expect(carnet.specs.reattach({ path: folder }).place).toEqual({ level: 'workspace' });
});

test('forget hides a detached spec and restore brings it back', () => {
  const { carnet, root } = setup();
  const folder = specFolder(root, 'specs');
  carnet.specs.add(SESSION, { path: folder });
  carnet.specs.remove(SESSION, { path: folder });
  carnet.specs.forget({ path: folder });
  expect(
    carnet.specs.groups([SESSION], SESSION).find((group) => group.id === 'detached')!.lines,
  ).toEqual([]);
  carnet.specs.restore({ path: folder });
  expect(
    carnet.specs.groups([SESSION], SESSION).find((group) => group.id === 'detached')!.lines,
  ).toHaveLength(1);
});

test('an attached folder that is gone is said missing and can only be detached', () => {
  const { carnet, root } = setup();
  const folder = specFolder(root, 'specs');
  carnet.specs.add(SESSION, { path: folder });
  rmSync(folder, { recursive: true, force: true });
  const line = carnet.specs.groups([SESSION], SESSION).find((group) => group.id === 'session')!
    .lines[0]!;
  expect(line).toMatchObject({ missing: true, actions: ['detach'] });
});

test('a missing folder is named and cannot be reattached', () => {
  const { carnet, root } = setup();
  const folder = specFolder(root, 'specs');
  carnet.specs.add(SESSION, { path: folder });
  const stored = carnet.specs.folders(SESSION)[0]!.path;
  carnet.specs.remove(SESSION, { path: folder });
  rmSync(folder, { recursive: true, force: true });
  const line = carnet.specs.groups([SESSION], SESSION).find((group) => group.id === 'detached')!
    .lines[0]!;
  expect(line).toMatchObject({ missing: true, was: 'folder missing', actions: ['remove'] });
  expect(() => carnet.specs.reattach({ path: folder })).toThrow(/No spec folder/);
  expect(() =>
    carnet.specs.show([SESSION], { folder: stored, index: 'rucher-index.yaml', entry: 'overview' }),
  ).toThrow();
});

test('detach is refused when a running agent would lose the spec, unless confirmed', () => {
  const { carnet, root } = setup();
  const folder = specFolder(root, 'specs');
  carnet.specs.add(SESSION, { path: folder });
  carnet.agents.start(SESSION, {
    name: 'cart',
    task: 'cart task',
    kind: 'implement',
    brief: { refs: ['overview'] },
  });
  carnet.specs.piece(SESSION, 'overview', { agent: 'cart' });
  try {
    carnet.specs.refuseLoss(
      [SESSION],
      { path: folder, indexFile: 'rucher-index.yaml' },
      { level: 'session', session: SESSION },
      undefined,
    );
    throw new Error('expected refusal');
  } catch (error) {
    expect(error).toMatchObject({ code: 'SPEC_IN_USE', data: { agents: ['cart'] } });
  }
  expect(() =>
    carnet.specs.refuseLoss(
      [SESSION],
      { path: folder, indexFile: 'rucher-index.yaml' },
      { level: 'session', session: SESSION },
      undefined,
      true,
    ),
  ).not.toThrow();
});

test('a linked folder is the same spec for the refusal', () => {
  const { carnet, root } = setup();
  const folder = specFolder(root, 'specs');
  const link = join(root, 'linked');
  symlinkSync(folder, link);
  carnet.specs.add(SESSION, { path: link });
  carnet.agents.start(SESSION, {
    name: 'cart',
    task: 'cart task',
    kind: 'implement',
    brief: { refs: ['overview'] },
  });
  carnet.specs.piece(SESSION, 'overview', { agent: 'cart' });
  expect(() =>
    carnet.specs.refuseLoss(
      [SESSION],
      { path: link, indexFile: 'rucher-index.yaml' },
      { level: 'session', session: SESSION },
      undefined,
    ),
  ).toThrow(/cart/);
});

test('losing one of several attachments does not refuse', () => {
  const { carnet, root } = setup();
  const folder = specFolder(root, 'specs');
  carnet.specs.attachToWorkspace({ path: folder });
  carnet.specs.add(SESSION, { path: folder });
  carnet.agents.start(SESSION, {
    name: 'cart',
    task: 'cart task',
    kind: 'implement',
    brief: { refs: ['overview'] },
  });
  carnet.specs.piece(SESSION, 'overview', { agent: 'cart' });
  expect(() =>
    carnet.specs.refuseLoss(
      [SESSION],
      { path: folder, indexFile: 'rucher-index.yaml' },
      { level: 'workspace' },
      undefined,
    ),
  ).not.toThrow();

  carnet.agents.start(SESSION, { name: 'order', task: 'order task', kind: 'implement' });
  carnet.specs.add(SESSION, { path: folder, agent: 'order' });
  carnet.specs.piece(SESSION, 'overview', { agent: 'order' });
  expect(() =>
    carnet.specs.refuseLoss(
      [SESSION],
      { path: folder, indexFile: 'rucher-index.yaml' },
      { level: 'session', session: SESSION },
      undefined,
    ),
  ).not.toThrow();
});

test('summary counts without opening a spec file', () => {
  const { carnet, root } = setup();
  const folder = specFolder(root, 'specs');
  const shared = specFolder(root, 'shared');
  carnet.specs.add(SESSION, { path: folder });
  carnet.specs.attachToWorkspace({ path: shared });
  chmodSync(folder, 0);
  chmodSync(shared, 0);
  try {
    expect(carnet.specs.summary([SESSION], SESSION)).toEqual({
      attachedHere: 1,
      fromWorkspace: 1,
      detachedFromHere: 0,
    });
  } finally {
    chmodSync(folder, 0o755);
    chmodSync(shared, 0o755);
  }
});

const lines = (carnet: Carnet, id: string, sessions = [SESSION]) =>
  carnet.specs.groups(sessions, SESSION).find((group) => group.id === id)!.lines;

test('a linked or ~ spelling shows once and is not detached while attached', () => {
  const { carnet, root, env } = setup();
  env.HOME = root;
  const folder = specFolder(root, 'specs');
  const link = join(root, 'linked');
  symlinkSync(folder, link);

  carnet.specs.add(SESSION, { path: folder });
  carnet.specs.remove(SESSION, { path: folder });
  carnet.specs.attachToWorkspace({ path: '~/specs' });
  expect(carnet.specs.attachToWorkspace({ path: link }).added).toBe(false);
  expect(lines(carnet, 'workspace')).toHaveLength(1);
  expect(lines(carnet, 'detached')).toEqual([]);

  carnet.specs.add(SESSION, { path: link });
  carnet.specs.detachFromWorkspace({ path: link });
  expect(lines(carnet, 'detached')).toEqual([]);
  carnet.specs.remove(SESSION, { path: folder });
  expect(lines(carnet, 'detached')).toHaveLength(1);
});

test('two spellings of one detached folder are one line, removed and restored together', () => {
  const { carnet, root, env } = setup();
  env.HOME = root;
  carnet.sessions.upsertFromHook({ session_id: OTHER, cwd: root, source: 'startup' });
  const folder = specFolder(root, 'specs');
  carnet.specs.attachToWorkspace({ path: '~/specs' });
  carnet.specs.add(OTHER, { path: folder });
  carnet.specs.detachFromWorkspace({ path: folder });
  carnet.sessions.drop(OTHER);
  expect(lines(carnet, 'detached')).toHaveLength(1);
  carnet.specs.forget({ path: folder });
  expect(lines(carnet, 'detached')).toEqual([]);
  carnet.specs.restore({ path: '~/specs' });
  expect(lines(carnet, 'detached')).toHaveLength(1);
});

test('reattach to a place that already holds the folder drops its detached row', () => {
  const { carnet, root } = setup();
  const folder = specFolder(root, 'specs');
  carnet.specs.add(SESSION, { path: folder });
  carnet.specs.remove(SESSION, { path: folder });
  carnet.specs.attachToWorkspace({ path: folder });
  carnet.specs.add(SESSION, { path: folder });
  carnet.specs.remove(SESSION, { path: folder });
  carnet.sessions.drop(SESSION);
  carnet.specs.reattach({ path: folder });
  carnet.specs.detachFromWorkspace({ path: folder, record: false });
  expect(lines(carnet, 'detached', [])).toEqual([]);
});

test('one folder in two places keeps its short name', () => {
  const { carnet, root } = setup();
  const folder = specFolder(root, 'specs');
  carnet.specs.attachToWorkspace({ path: folder });
  carnet.specs.add(SESSION, { path: folder });
  const names = carnet.specs
    .groups([SESSION], SESSION)
    .flatMap((group) => group.lines.map((line) => line.name));
  expect(names).toEqual(['specs', 'specs']);
});

test('a merge into an archived session detaches the folders it leaves without a holder', () => {
  const { carnet, root } = setup();
  carnet.sessions.upsertFromHook({ session_id: OTHER, cwd: root, source: 'startup' });
  const folder = specFolder(root, 'specs');
  carnet.sessions.drop(OTHER);
  carnet.specs.add(SESSION, { path: folder });
  carnet.sessions.merge(SESSION, OTHER);
  expect(lines(carnet, 'detached', [])).toMatchObject([{ folder }]);
});

test('a folder on a session and an agent is lost only by who has no other attachment', () => {
  const { carnet, root } = setup();
  const folder = specFolder(root, 'specs');
  carnet.specs.add(SESSION, { path: folder });
  for (const name of ['cart', 'order']) {
    carnet.agents.start(SESSION, { name, task: `${name} task`, kind: 'implement' });
  }
  carnet.specs.add(SESSION, { path: folder, agent: 'order' });
  for (const agent of ['cart', 'order']) carnet.specs.piece(SESSION, 'overview', { agent });
  const refuse = (drop: Parameters<Carnet['specs']['refuseLoss']>[2]) => () =>
    carnet.specs.refuseLoss(
      [SESSION],
      { path: folder, indexFile: 'rucher-index.yaml' },
      drop,
      undefined,
    );
  expect(refuse({ level: 'agent', session: SESSION, agent: 'order' })).not.toThrow();
  expect(refuse({ level: 'session', session: SESSION })).toThrow(/spec: cart$/);
});

test('reattach never follows a session moved to another workspace', () => {
  const { carnet, root, env } = setup();
  createWorkspace('blog', { env, repos: [] });
  carnet.sessions.upsertFromHook({ session_id: OTHER, cwd: root, source: 'startup' });
  const folder = specFolder(root, 'specs');
  const own = specFolder(root, 'own');
  carnet.agents.start(OTHER, { name: 'cart', task: 'cart task', kind: 'implement' });
  carnet.specs.add(OTHER, { path: folder });
  carnet.specs.add(OTHER, { path: own, agent: 'cart' });
  carnet.specs.remove(OTHER, { path: folder });
  carnet.specs.remove(OTHER, { path: own, agent: 'cart' });
  carnet.sessions.move(OTHER, 'blog');
  expect(carnet.specs.reattach({ path: folder, session: SESSION }).place).toMatchObject({
    session: SESSION,
  });
  expect(carnet.specs.reattach({ path: own }).place).toEqual({ level: 'workspace' });
});

test('the folder of a closed agent is detached though an open one has its name', () => {
  const { carnet, root } = setup();
  const folder = specFolder(root, 'specs');
  carnet.agents.start(SESSION, { name: 'cart', task: 'cart task', kind: 'implement' });
  carnet.specs.add(SESSION, { path: folder, agent: 'cart' });
  carnet.agents.close(SESSION, 'cart', { type: 'dropped', note: 'x' });
  carnet.agents.start(SESSION, { name: 'cart', task: 'cart again', kind: 'implement' });
  carnet.specs.remove(SESSION, { path: folder, agent: 'cart' });
  expect(lines(carnet, 'session')).toEqual([]);
  expect(lines(carnet, 'detached')).toHaveLength(1);
});

test('a folder replaced by a link is still detached by its old path', () => {
  const { carnet, root } = setup();
  const folder = specFolder(root, 'specs');
  carnet.specs.add(SESSION, { path: folder });
  renameSync(folder, join(root, 'moved'));
  symlinkSync(join(root, 'moved'), folder);
  carnet.specs.remove(SESSION, { path: folder });
  expect(lines(carnet, 'session')).toEqual([]);
});

test('a folder the session holds is not offered to move there', () => {
  const { carnet, root } = setup();
  carnet.sessions.upsertFromHook({ session_id: OTHER, cwd: root, source: 'startup' });
  const folder = specFolder(root, 'specs');
  carnet.agents.start(SESSION, { name: 'cart', task: 'cart task', kind: 'implement' });
  carnet.specs.add(SESSION, { path: folder, agent: 'cart' });
  const actions = () =>
    carnet.specs
      .groups([SESSION, OTHER], SESSION)
      .flatMap((group) => group.lines)
      .map((line) => line.actions.includes('moveToSession'));
  expect(actions()).toEqual([true]);
  carnet.specs.add(OTHER, { path: folder });
  expect(actions()).toEqual([true, true]);
  carnet.specs.add(SESSION, { path: folder });
  expect(actions()).toEqual([false, false, false]);
});

test('an id read in a folder the agent keeps does not count for another', () => {
  const { carnet, root } = setup();
  const kept = specFolder(root, 'kept');
  const added = specFolder(root, 'added');
  carnet.specs.add(SESSION, { path: kept });
  carnet.agents.start(SESSION, {
    name: 'cart',
    task: 'cart task',
    kind: 'implement',
    brief: { refs: ['overview'] },
  });
  carnet.specs.piece(SESSION, 'overview', { agent: 'cart' });
  carnet.specs.add(SESSION, { path: added });
  expect(() =>
    carnet.specs.refuseLoss(
      [SESSION],
      { path: added, indexFile: 'rucher-index.yaml' },
      { level: 'session', session: SESSION },
      undefined,
    ),
  ).not.toThrow();
});
