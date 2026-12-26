import { loadGlobalConfig, loadKinds, loadPresets } from '@rucher/config';
import { rucherPaths } from '@rucher/system';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import {
  createWorkspace,
  findOldWorkflows,
  listWorkspaces,
  takeOldWorkflowsWarning,
} from '../src/index.ts';
import { takeLeftRunsNotice } from '../src/removed-workflows.ts';
import { workspaceFilePath } from '../src/workspace/workspace.ts';
import { SESSION, testHome, withSession } from './helpers.ts';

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

test('a run under way is named once, its agents stay open and leave it, its row is not written', () => {
  const { carnet } = withSession();
  const create = (name: string, target?: string) =>
    carnet.agents.create(SESSION, {
      name,
      task: 't',
      kind: target ? 'review' : 'implement',
      mission: 'm',
      ...(target ? { target } : { isolated: `/wt/${name}` }),
    }).agent;
  const cart = create('cart');
  carnet.agents.finish(SESSION, 'cart', { reportPath: '/tmp/cart.md', hasQuestions: false });
  const check = create('cart-check', 'cart');
  const snapshot = JSON.stringify({
    steps: [{ kind: 'implement' }, { kind: 'review' }, { kind: 'implement' }],
  });
  const at = '2026-12-06T00:00:00.000Z';
  const run = Number(
    carnet.db
      .prepare(
        `INSERT INTO workflow_runs
           (session, name, snapshot, step_index, agent_id, status, started_at, updated_at)
         VALUES (?, 'feature', ?, 1, ?, 'looping', ?, ?)`,
      )
      .run(SESSION, snapshot, check.id, at, at).lastInsertRowid,
  );
  const join = carnet.db.prepare(
    'UPDATE agents SET workflow_run = ?, step_index = ?, blocked_on = ? WHERE id = ?',
  );
  join.run(run, 0, null, cart.id);
  join.run(run, 1, 'cart', check.id);
  const row = () => carnet.db.prepare('SELECT * FROM workflow_runs').get();
  const before = row();

  const notice = takeLeftRunsNotice(carnet, SESSION)!;
  expect(notice).toContain('cart, cart-check stay open; not started: implement');
  expect(takeLeftRunsNotice(carnet, SESSION)).toBeUndefined();
  expect(row()).toEqual(before);
  expect(carnet.agents.require(SESSION, 'cart-check')).toMatchObject({
    status: 'running',
    blockedOn: null,
  });
  expect(
    carnet.db.prepare('SELECT COUNT(*) AS total FROM agents WHERE workflow_run IS NOT NULL').get(),
  ).toEqual({ total: 0 });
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
