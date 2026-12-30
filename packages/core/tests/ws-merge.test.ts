import { RucherError } from '@rucher/protocol';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import {
  createWorkspace,
  loadWorkspace,
  mergeWorkspaces,
  openWorkspaceCarnet,
  planWorkspaceMerge,
  workspaceExists,
} from '../src/index.ts';
import { claudeConfigFile, claudeProjectFolder } from '../../harness-claude-code/src/index.ts';
import { relocateFailed, UndoList } from '../src/workspace/undo.ts';
import { tempDirectory } from './helpers.ts';

const notAlive = () => false;
const FROM_SESSION = '11111111-1111-4111-8111-111111111111';
const INTO_SESSION = '22222222-2222-4222-8222-222222222222';

function homes(linked = false) {
  const root = tempDirectory('ws-merge-');
  if (linked) {
    mkdirSync(join(root, 'real'));
    symlinkSync(join(root, 'real'), join(root, 'rucher'));
  }
  const env: NodeJS.ProcessEnv = {
    RUCHER_HOME: join(root, 'rucher'),
    CLAUDE_CONFIG_DIR: join(root, 'claude'),
    HOME: join(root, 'home'),
  };
  mkdirSync(env.CLAUDE_CONFIG_DIR!, { recursive: true });
  return { root, env };
}

function populate(env: NodeJS.ProcessEnv, name: string, session: string, repos: string[]) {
  const workspace = createWorkspace(name, { env, repos });
  const carnet = openWorkspaceCarnet(workspace, { env });
  carnet.sessions.upsertFromHook({
    session_id: session,
    cwd: workspace.runDirectory,
    source: 'startup',
  });
  carnet.sessions.rename(session, `${name}-main`);
  const reports = join(workspace.runDirectory, 'reports');
  mkdirSync(reports, { recursive: true });
  carnet.agents.start(session, { name: 'cache', task: 't', kind: 'plan' });
  writeFileSync(join(reports, 'cache.md'), `# ${name} cache\n`);
  writeFileSync(join(reports, 'cache.plan.md'), `# ${name} plan\n`);
  writeFileSync(join(reports, 'cache.security-review.md'), `# ${name} security\n`);
  carnet.agents.finish(session, 'cache', {
    reportPath: join(reports, 'cache.md'),
    hasQuestions: false,
  });
  carnet.references.add(session, join(reports, 'cache.md'));
  carnet.agents.start(session, {
    name: 'spike',
    task: 't',
    kind: 'research',
    sandbox: 'sandboxes/spike',
  });
  writeFileSync(join(workspace.runDirectory, 'notes.txt'), `${name} notes\n`);
  const notes = join(workspace.runDirectory, 'notes');
  mkdirSync(notes, { recursive: true });
  writeFileSync(join(notes, `${name}-1.md`), `${name} working notes\n`);
  const project = claudeProjectFolder(workspace.runDirectory, env);
  mkdirSync(join(project, 'memory'), { recursive: true });
  writeFileSync(join(project, `${session}.jsonl`), '{}\n');
  writeFileSync(join(project, 'memory', 'shared.md'), `${name} memory\n`);
  writeFileSync(join(project, 'memory', 'MEMORY.md'), `- [Shared](shared.md) — ${name}\n`);
  writeFileSync(join(workspace.definition, 'AGENTS.md'), `${name} instructions\n`);
  carnet.close();
  return workspace;
}

function setup(linked = false) {
  const { root, env } = homes(linked);
  const api = join(root, 'shop-api');
  const web = join(root, 'shop-web');
  mkdirSync(api);
  mkdirSync(web);
  const shop = populate(env, 'shop', FROM_SESSION, [api, web]);
  const store = populate(env, 'store', INTO_SESSION, [api]);
  // shop still keeps its instructions under the legacy name.
  renameSync(join(shop.definition, 'AGENTS.md'), join(shop.definition, 'CLAUDE.md'));
  mkdirSync(join(shop.definition, 'repos'));
  writeFileSync(join(shop.definition, 'repos', 'shop-api.md'), 'shop api notes\n');
  writeFileSync(join(shop.definition, 'repos', 'shop-web.md'), 'shop web notes\n');
  mkdirSync(join(store.definition, 'repos'));
  writeFileSync(join(store.definition, 'repos', 'api.md'), 'store api notes\n');
  const intoFile = join(store.definition, 'workspace.json');
  const file = JSON.parse(readFileSync(intoFile, 'utf8'));
  file.repos[0].name = 'api';
  file.harnesses = { 'claude-code': { settings: { model: 'opus' } } };
  file.specs = ['/shop/specs', '/store/specs'];
  writeFileSync(intoFile, JSON.stringify(file));
  const fromFile = join(shop.definition, 'workspace.json');
  const from = JSON.parse(readFileSync(fromFile, 'utf8'));
  from.harnesses = { 'claude-code': { settings: { model: 'sonnet', env: { A: '1' } } } };
  from.specs = ['/shop/specs', '/shop/api-specs'];
  writeFileSync(fromFile, JSON.stringify(from));
  const carnet = openWorkspaceCarnet(loadWorkspace('shop', env), { env });
  writeFileSync(
    claudeConfigFile(env),
    JSON.stringify({ projects: { [shop.runDirectory]: { t: 1 }, [store.runDirectory]: { t: 2 } } }),
  );
  return { env, carnet, shop: loadWorkspace('shop', env), store: loadWorkspace('store', env) };
}

function rows(carnet: ReturnType<typeof setup>['carnet'], sql: string): Record<string, unknown>[] {
  return carnet.db.prepare(sql).all() as Record<string, unknown>[];
}

test('ws merge moves sessions, files and conversations into the kept workspace', () => {
  const { env, carnet, shop, store } = setup();
  const result = mergeWorkspaces(carnet.db, 'shop', 'store', { env, isAlive: notAlive });
  expect(workspaceExists('shop', env)).toBe(false);
  expect(existsSync(shop.runDirectory)).toBe(false);
  expect(rows(carnet, 'SELECT DISTINCT workspace FROM sessions')).toEqual([{ workspace: 'store' }]);
  const reports = join(store.runDirectory, 'reports');
  expect(readFileSync(join(reports, 'shop-cache.md'), 'utf8')).toBe('# shop cache\n');
  expect(readFileSync(join(reports, 'shop-cache.plan.md'), 'utf8')).toBe('# shop plan\n');
  expect(readFileSync(join(reports, 'shop-cache.security-review.md'), 'utf8')).toBe(
    '# shop security\n',
  );
  expect(readFileSync(join(reports, 'cache.md'), 'utf8')).toBe('# store cache\n');
  expect(
    rows(
      carnet,
      `SELECT report_path, sandbox FROM agents WHERE session = '${FROM_SESSION}' ORDER BY name`,
    ),
  ).toEqual([
    { report_path: join(reports, 'shop-cache.md'), sandbox: null },
    { report_path: null, sandbox: join(store.runDirectory, 'sandboxes', 'shop-spike') },
  ]);
  expect(existsSync(join(store.runDirectory, 'sandboxes', 'shop-spike'))).toBe(true);
  expect(readFileSync(join(store.runDirectory, 'notes', 'shop-1.md'), 'utf8')).toBe(
    'shop working notes\n',
  );
  expect(rows(carnet, `SELECT path FROM reference_docs WHERE session = '${FROM_SESSION}'`)).toEqual(
    [{ path: join(reports, 'shop-cache.md') }],
  );
  expect(readFileSync(join(store.runDirectory, 'merged-shop', 'notes.txt'), 'utf8')).toBe(
    'shop notes\n',
  );
  const project = claudeProjectFolder(store.runDirectory, env);
  expect(existsSync(join(project, `${FROM_SESSION}.jsonl`))).toBe(true);
  expect(readFileSync(join(project, 'memory', 'shop-shared.md'), 'utf8')).toBe('shop memory\n');
  const index = readFileSync(join(project, 'memory', 'MEMORY.md'), 'utf8');
  expect(index).toContain('- [Shared](shared.md) — store');
  expect(index).toContain('## Ex-workspace shop');
  expect(index).toContain('- [Shared](shop-shared.md) — shop');
  expect(existsSync(claudeProjectFolder(shop.runDirectory, env))).toBe(false);
  const definition = JSON.parse(readFileSync(join(store.definition, 'workspace.json'), 'utf8'));
  expect(definition.repos.map((repo: { name?: string }) => repo.name)).toEqual(['api', 'shop-web']);
  expect(definition.harnesses['claude-code'].settings).toEqual({ model: 'opus', env: { A: '1' } });
  expect(result.settingsConflicts).toEqual(['harnesses.claude-code.settings.model']);
  expect(definition.specs).toEqual(['/shop/specs', '/store/specs', '/shop/api-specs']);
  const instructions = readFileSync(join(store.definition, 'AGENTS.md'), 'utf8');
  expect(instructions).toBe('store instructions\n\n## Ex-workspace shop\n\nshop instructions\n');
  expect(result.instructionsPath).toBe(join(store.definition, 'AGENTS.md'));
  expect(readFileSync(join(store.definition, 'repos', 'api.md'), 'utf8')).toBe(
    'store api notes\n\n## Ex-workspace shop\n\nshop api notes\n',
  );
  expect(readFileSync(join(store.definition, 'repos', 'shop-web.md'), 'utf8')).toBe(
    '## Ex-workspace shop\n\nshop web notes\n',
  );
  expect(JSON.parse(readFileSync(claudeConfigFile(env), 'utf8')).projects).toEqual({
    [store.runDirectory]: { t: 2 },
  });
  expect(existsSync(join(result.backup, 'carnet.db'))).toBe(true);
  expect(existsSync(join(result.backup, 'definition', 'workspace.json'))).toBe(true);
});

test('a merge of two workspaces with a spec at the same place keeps one index', () => {
  const { env } = homes();
  const shop = populate(env, 'shop', FROM_SESSION, []);
  const store = populate(env, 'store', INTO_SESSION, []);
  const carnet = openWorkspaceCarnet(shop, { env });
  const insert = carnet.db.prepare("INSERT INTO spec_indexes VALUES (?, 'i.yaml', ?)");
  insert.run(join(shop.runDirectory, 'specs'), 'shop');
  insert.run(join(store.runDirectory, 'specs'), 'store');

  mergeWorkspaces(carnet.db, 'shop', 'store', { env, isAlive: notAlive });

  const rows = openWorkspaceCarnet(loadWorkspace('store', env), { env })
    .db.prepare('SELECT folder FROM spec_indexes')
    .all();
  expect(rows).toEqual([{ folder: join(store.runDirectory, 'specs') }]);
});

test('a merge follows a renamed report stored under its real path when the data directory is a symlink', () => {
  const { env, carnet, shop, store } = setup(true);
  const report = join(shop.runDirectory, 'reports', 'cache.md');
  carnet.db
    .prepare(`UPDATE reference_docs SET path = ? WHERE session = '${FROM_SESSION}'`)
    .run(realpathSync(report));
  mergeWorkspaces(carnet.db, 'shop', 'store', { env, isAlive: notAlive });
  expect(rows(carnet, `SELECT path FROM reference_docs WHERE session = '${FROM_SESSION}'`)).toEqual(
    [{ path: join(store.runDirectory, 'reports', 'shop-cache.md') }],
  );
});

test('the plan names every renamed file, and writes nothing', () => {
  const { env, carnet, shop } = setup();
  const plan = planWorkspaceMerge(carnet.db, 'shop', 'store', { env, isAlive: notAlive });
  expect(plan.reposAdded).toHaveLength(1);
  expect(plan.reposRenamed).toEqual([['shop-api', 'api']]);
  expect(plan.instructions).toBe('CLAUDE.md');
  expect(plan.repoInstructions.map((move) => move.to.split('/').pop())).toEqual([
    'api.md',
    'shop-web.md',
  ]);
  expect(plan.reports.map((move) => move.to.split('/').pop())).toEqual([
    'shop-cache.md',
    'shop-cache.plan.md',
    'shop-cache.security-review.md',
  ]);
  expect(workspaceExists('shop', env)).toBe(true);
  expect(existsSync(shop.runDirectory)).toBe(true);
});

test('a session name in both, a repo name at two paths or a running session stop the merge', () => {
  const code = (run: () => unknown) => {
    try {
      run();
    } catch (error) {
      return (error as RucherError).code;
    }
    return 'none';
  };
  const first = setup();
  first.carnet.db.prepare("UPDATE sessions SET name = 'same'").run();
  expect(
    code(() =>
      mergeWorkspaces(first.carnet.db, 'shop', 'store', { env: first.env, isAlive: notAlive }),
    ),
  ).toBe('SESSION_NAME_TAKEN');
  const second = setup();
  second.carnet.db.prepare("UPDATE sessions SET status = 'running', harness_pid = 7").run();
  expect(
    code(() =>
      mergeWorkspaces(second.carnet.db, 'shop', 'store', { env: second.env, isAlive: () => true }),
    ),
  ).toBe('WORKSPACE_BUSY');
  const third = homes();
  const one = join(third.root, 'one', 'api');
  const two = join(third.root, 'two', 'api');
  mkdirSync(one, { recursive: true });
  mkdirSync(two, { recursive: true });
  createWorkspace('a', { env: third.env, repos: [one] });
  createWorkspace('b', { env: third.env, repos: [two] });
  const carnet = openWorkspaceCarnet(null, { env: third.env });
  expect(
    code(() => mergeWorkspaces(carnet.db, 'a', 'b', { env: third.env, isAlive: notAlive })),
  ).toBe('REPO_NAME_TAKEN');
  expect(workspaceExists('a', third.env)).toBe(true);
});

test('a workspace merge replaces a run leaf whole and keeps a leaf the destination lacks', () => {
  const { root, env } = homes();
  const api = join(root, 'shop-api');
  const web = join(root, 'shop-web');
  mkdirSync(api);
  mkdirSync(web);
  const shop = createWorkspace('shop', { env, repos: [api] });
  const store = createWorkspace('store', { env, repos: [web] });
  const write = (definition: string, run: unknown, decide: unknown) => {
    const path = join(definition, 'workspace.json');
    const file = JSON.parse(readFileSync(path, 'utf8'));
    file.run = run;
    file.decide = decide;
    writeFileSync(path, JSON.stringify(file));
  };
  write(
    shop.definition,
    {
      default: { harness: 'grok-build', model: 'grok' },
      kinds: {
        review: { harness: 'grok-build', model: 'grok' },
        implement: { harness: 'grok-build', model: 'grok' },
      },
    },
    { model: 'cloudflare/clef-flash', fallback: 'none' },
  );
  write(
    store.definition,
    { default: { harness: 'claude-code' }, kinds: { review: 'claude-code/opus' } },
    { model: 'none' },
  );
  const carnet = openWorkspaceCarnet(null, { env });
  mergeWorkspaces(carnet.db, 'shop', 'store', { env, isAlive: notAlive });
  const definition = JSON.parse(readFileSync(join(store.definition, 'workspace.json'), 'utf8'));
  expect(definition.run).toEqual({
    default: { harness: 'claude-code' },
    kinds: {
      review: 'claude-code/opus',
      implement: { harness: 'grok-build', model: 'grok' },
    },
  });
  expect(definition.decide).toEqual({ model: 'none', fallback: 'none' });
});

test('a workspace merge replaces a run shorthand leaf whole', () => {
  const { root, env } = homes();
  mkdirSync(join(root, 'shop-api'));
  mkdirSync(join(root, 'shop-web'));
  const shop = createWorkspace('shop', { env, repos: [join(root, 'shop-api')] });
  const store = createWorkspace('store', { env, repos: [join(root, 'shop-web')] });
  const write = (definition: string, run: unknown) => {
    const path = join(definition, 'workspace.json');
    const file = JSON.parse(readFileSync(path, 'utf8'));
    file.run = run;
    writeFileSync(path, JSON.stringify(file));
  };
  write(shop.definition, { review: { harness: 'grok-build', model: 'grok' } });
  write(store.definition, { review: { harness: 'claude-code' } });
  const carnet = openWorkspaceCarnet(null, { env });
  mergeWorkspaces(carnet.db, 'shop', 'store', { env, isAlive: notAlive });
  const definition = JSON.parse(readFileSync(join(store.definition, 'workspace.json'), 'utf8'));
  expect(definition.run).toEqual({ kinds: { review: { harness: 'claude-code' } } });
});

test('a workspace merge keeps only the destination when shorthand and kinds name the same pair', () => {
  const { root, env } = homes();
  mkdirSync(join(root, 'shop-api'));
  mkdirSync(join(root, 'shop-web'));
  const shop = createWorkspace('shop', { env, repos: [join(root, 'shop-api')] });
  const store = createWorkspace('store', { env, repos: [join(root, 'shop-web')] });
  const write = (definition: string, run: unknown) => {
    const path = join(definition, 'workspace.json');
    const file = JSON.parse(readFileSync(path, 'utf8'));
    file.run = run;
    writeFileSync(path, JSON.stringify(file));
  };
  write(shop.definition, { kinds: { review: { harness: 'grok-build', model: 'grok' } } });
  write(store.definition, { review: { harness: 'claude-code' } });
  const carnet = openWorkspaceCarnet(null, { env });
  mergeWorkspaces(carnet.db, 'shop', 'store', { env, isAlive: notAlive });
  const definition = JSON.parse(readFileSync(join(store.definition, 'workspace.json'), 'utf8'));
  expect(definition.run).toEqual({ kinds: { review: { harness: 'claude-code' } } });
});

test('an undo step that fails lists the commands left to run and the backup', () => {
  const undo = new UndoList();
  undo.push({ command: 'mv b a', run: () => {} });
  undo.push({
    command: 'mv d c',
    run: () => {
      throw new Error('busy');
    },
  });
  undo.push({ command: 'mv f e', run: () => {} });
  let message = '';
  try {
    relocateFailed(new Error('disk full'), undo, '/backups/x');
  } catch (error) {
    expect((error as RucherError).code).toBe('WORKSPACE_RELOCATE_FAILED');
    message = (error as Error).message;
  }
  expect(message).toContain('disk full; undo stopped, run by hand:\nmv d c\nmv b a');
  expect(message).toContain('Database backup: /backups/x/carnet.db');
  expect(message).not.toContain('mv f e');
});
