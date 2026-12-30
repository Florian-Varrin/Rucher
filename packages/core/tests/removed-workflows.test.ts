import { loadGlobalConfig, loadKinds, loadPresets } from '@rucher/config';
import { backupsDirectory, databasePath, rucherPaths } from '@rucher/system';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, test } from 'vite-plus/test';
import {
  Carnet,
  createWorkspace,
  findOldWorkflows,
  handleSessionStart,
  listWorkspaces,
  migrate,
  schemaVersion,
  takeMainContext,
  takeOldWorkflowsWarning,
} from '../src/index.ts';
import { openCarnetFile } from '../src/carnet-file.ts';
import { workspaceFilePath } from '../src/workspace/workspace.ts';
import {
  builtInDef,
  SESSION,
  tempDirectory,
  testHome,
  testWorkspace,
  withSession,
} from './helpers.ts';

function userFile(env: NodeJS.ProcessEnv, folder: string, file: string, text: string): string {
  const directory = join(rucherPaths(env).config, folder);
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, file), text);
  return join(directory, file);
}

test('old workflow files and the config key are warned once per place and reader, untouched', () => {
  const env = testHome();
  expect(takeOldWorkflowsWarning(env, 'server', [])).toBeUndefined();
  const file = userFile(env, 'workflows', 'spike.md', 'not: [ valid');
  const config = join(rucherPaths(env).config, 'config.json');
  writeFileSync(config, '{"workflows":{}}');

  const warning = takeOldWorkflowsWarning(env, 'server', [])!;
  expect(warning).toContain(file);
  expect(warning).toContain(`the workflows key of ${config}`);
  expect(warning).toContain('preset');
  expect(takeOldWorkflowsWarning(env, 'server', [])).toBeUndefined();
  expect(takeOldWorkflowsWarning(env, 'session', [])).toBe(warning);
  expect(findOldWorkflows(env, [])).toHaveLength(2);
  expect(readFileSync(file, 'utf8')).toBe('not: [ valid');
  expect(existsSync(config)).toBe(true);
  expect(() => loadGlobalConfig(rucherPaths(env).config)).not.toThrow();
});

test('a workspace with the config key still loads', () => {
  const env = testHome();
  createWorkspace('shop', { env });
  const path = workspaceFilePath('shop', env);
  const kept = JSON.parse(readFileSync(path, 'utf8')) as object;
  writeFileSync(path, JSON.stringify({ ...kept, workflows: {} }));
  const [shop] = listWorkspaces(env);
  expect(shop).toMatchObject({ name: 'shop' });
  expect(shop!.configProblem).toBeUndefined();
  expect(findOldWorkflows(env, [shop!])).toHaveLength(1);
});

test('a warning that cannot be marked as told is still given, and given again', () => {
  const env = testHome();
  userFile(env, 'workflows', 'spike.md', '');
  writeFileSync(rucherPaths(env).state, 'not a folder');
  expect(takeOldWorkflowsWarning(env, 'server', [])).toContain('spike.md');
  expect(takeOldWorkflowsWarning(env, 'server', [])).toContain('spike.md');
});

test('a launch or a preset naming a workflow is refused with a sentence that says so', () => {
  const { carnet } = withSession();
  userFile(carnet.env, 'workflows', 'spike.md', '');
  for (const kind of ['spike', 'bugfix']) {
    expect(() => carnet.agents.create(SESSION, { name: 'a', task: 't', kind })).toThrow(
      `${kind} was a workflow. Rucher 0.8.0 removed workflows`,
    );
  }
  expect(() => carnet.agents.create(SESSION, { name: 'a', task: 't', kind: 'feature' })).toThrow(
    'feature was a workflow, it is now a preset: launch it with preset: feature',
  );
  userFile(carnet.env, 'presets', 'quick.md', '---\nkind: spike\n---\n');
  const config = rucherPaths(carnet.env).config;
  const presets = loadPresets(loadKinds(config, null), config, null);
  expect(presets.problems.map((problem) => problem.message).join('\n')).toContain(
    'spike was a workflow',
  );
});

// A terminal session left by the previous version, a run of it looping.
function previousVersion(mode: 'interactive' | 'server') {
  const env = testHome();
  const path = databasePath(env);
  mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  migrate(db, 57);
  const at = '2026-12-06T00:00:00.000Z';
  const interfaceId = mode === 'server' ? 'rucher' : 'claude-code';
  db.prepare(
    `INSERT INTO sessions (id, workspace, kind, status, interface, mode, created_at, last_active_at)
     VALUES (?, 'shop', 'temp', 'idle', ?, ?, ?, ?)`,
  ).run(SESSION, interfaceId, mode, at, at);
  const run = db
    .prepare(
      `INSERT INTO workflow_runs
         (session, name, snapshot, step_index, status, started_at, updated_at)
       VALUES (?, 'feature', ?, 1, 'looping', ?, ?)`,
    )
    .run(
      SESSION,
      JSON.stringify({ steps: [{ kind: 'implement' }, { kind: 'review' }, { kind: 'implement' }] }),
      at,
      at,
    ).lastInsertRowid;
  const insert = db.prepare(
    `INSERT INTO agents (session, name, task, status, kind, kind_def, target, blocked_on,
       workflow_run, started_at, updated_at)
     VALUES (?, ?, 't', 'running', 'implement', ?, ?, ?, ?, ?, ?)`,
  );
  const kind = JSON.stringify(builtInDef('implement'));
  insert.run(SESSION, 'cart', kind, null, null, run, at, at);
  insert.run(SESSION, 'cart-check', kind, 'cart', 'cart', run, at, at);
  db.close();
  const root = tempDirectory();
  const open = () =>
    new Carnet(openCarnetFile(path, env, true), testWorkspace(root, 'shop'), { env });
  return { env, path, root, open };
}

test('a terminal session is told once of a run under way, at its start after the update', () => {
  const { env, root, open } = previousVersion('interactive');
  const carnet = open();
  const start = (source: string) =>
    handleSessionStart(carnet, { session_id: SESSION, cwd: root, source }, env).additionalContext ??
    '';

  expect(start('resume')).toContain(
    'feature (run 1): cart, cart-check stay open; not started: implement',
  );
  expect(start('resume')).not.toContain('run 1');
  expect(carnet.agents.require(SESSION, 'cart-check')).toMatchObject({ blockedOn: null });
  const copies = readdirSync(backupsDirectory(env));
  expect(copies).toHaveLength(1);
  const copy = new DatabaseSync(join(backupsDirectory(env), copies[0]!, 'carnet.db'));
  expect(schemaVersion(copy)).toBe(57);
  copy.close();
  carnet.close();
});

test('a server main reads it with its next message, not from its hooks', () => {
  const { env, root, open } = previousVersion('server');
  const carnet = open();
  const started = handleSessionStart(
    carnet,
    { session_id: SESSION, cwd: root, source: 'resume' },
    env,
  );
  expect(started.additionalContext ?? '').not.toContain('run 1');
  expect(takeMainContext(carnet, SESSION, 'message')!.text).toContain(
    'feature (run 1): cart, cart-check stay open',
  );
  expect(takeMainContext(carnet, SESSION, 'message')).toBeUndefined();
  carnet.close();
});

test('a proposal saved with only a workflow run says why it cannot launch', () => {
  const { carnet } = withSession();
  const at = '2026-12-06T00:00:00.000Z';
  const id = Number(
    carnet.db
      .prepare(
        `INSERT INTO launch_proposals (session, status, request, fields, created_at, updated_at)
         VALUES (?, 'ready', '{"instruction":"Review it"}', ?, ?, ?)`,
      )
      .run(SESSION, '{"name":"check","task":"t","workflowRun":1}', at, at).lastInsertRowid,
  );
  const sentence = 'a step of a workflow run. Rucher 0.8.0 removed workflows';
  expect(carnet.launchProposals.require(SESSION, id).problem).toContain(sentence);
  expect(() => carnet.agents.create(SESSION, { proposal: id, name: 'check' })).toThrow(sentence);
});
