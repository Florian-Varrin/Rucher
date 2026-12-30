import { RucherError } from '@rucher/protocol';
import { backupsDirectory } from '@rucher/system';
import {
  existsSync,
  mkdirSync,
  realpathSync,
  readdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import {
  createWorkspace,
  loadWorkspace,
  openWorkspaceCarnet,
  type RenameResult,
  renameWorkspace,
  workspaceExists,
} from '../src/index.ts';
import { claudeConfigFile, claudeProjectFolder } from '../../harness-claude-code/src/index.ts';
import { SESSION, tempDirectory } from './helpers.ts';

const notAlive = () => false;

function shop() {
  const root = tempDirectory('ws-rename-');
  const env: NodeJS.ProcessEnv = {
    RUCHER_HOME: join(root, 'rucher'),
    CLAUDE_CONFIG_DIR: join(root, 'claude'),
    HOME: join(root, 'home'),
  };
  const api = join(root, 'shop-api');
  mkdirSync(api);
  const workspace = createWorkspace('shop', { env, repos: [api] });
  const carnet = openWorkspaceCarnet(workspace, { env });
  carnet.sessions.upsertFromHook({
    session_id: SESSION,
    cwd: workspace.runDirectory,
    source: 'startup',
  });
  carnet.agents.start(SESSION, {
    name: 'spike',
    task: 't',
    kind: 'research',
    sandbox: 'sandboxes/spike',
  });
  const report = join(workspace.runDirectory, 'reports', 'spike.md');
  mkdirSync(join(workspace.runDirectory, 'reports'), { recursive: true });
  writeFileSync(report, '# spike\n');
  carnet.agents.finish(SESSION, 'spike', { reportPath: report, hasQuestions: false });
  carnet.references.add(SESSION, report);
  const project = claudeProjectFolder(workspace.runDirectory, env);
  mkdirSync(join(project, 'memory'), { recursive: true });
  writeFileSync(join(project, `${SESSION}.jsonl`), '{}\n');
  mkdirSync(env.CLAUDE_CONFIG_DIR!, { recursive: true });
  writeFileSync(
    claudeConfigFile(env),
    JSON.stringify({ theme: 'dark', projects: { [workspace.runDirectory]: { trusted: true } } }),
  );
  return { env, root, workspace, carnet };
}

function column(carnet: ReturnType<typeof shop>['carnet'], sql: string): unknown[] {
  return (carnet.db.prepare(sql).all() as Record<string, unknown>[]).map(
    (row) => Object.values(row)[0],
  );
}

test('ws rename moves the definition, run directory, Claude Code project folder, rows and paths', () => {
  const { env, workspace, carnet } = shop();
  mkdirSync(join(workspace.definition, 'repos'), { recursive: true });
  writeFileSync(join(workspace.definition, 'repos', 'api.md'), 'mine\n');
  const result = renameWorkspace(carnet.db, 'shop', 'store', {
    env,
    isAlive: notAlive,
  }) as RenameResult;
  const store = loadWorkspace('store', env);
  expect(workspaceExists('shop', env)).toBe(false);
  expect(existsSync(workspace.runDirectory)).toBe(false);
  expect(existsSync(join(store.runDirectory, 'sandboxes', 'spike'))).toBe(true);
  expect(JSON.parse(readFileSync(join(store.definition, 'workspace.json'), 'utf8')).name).toBe(
    'store',
  );
  expect(existsSync(join(claudeProjectFolder(store.runDirectory, env), `${SESSION}.jsonl`))).toBe(
    true,
  );
  expect(existsSync(claudeProjectFolder(workspace.runDirectory, env))).toBe(false);
  expect(column(carnet, 'SELECT workspace FROM sessions')).toEqual(['store']);
  expect(column(carnet, 'SELECT cwd FROM sessions')).toEqual([store.runDirectory]);
  expect(column(carnet, 'SELECT report_path FROM agents')).toEqual([
    join(store.runDirectory, 'reports', 'spike.md'),
  ]);
  expect(column(carnet, 'SELECT sandbox FROM agents')).toEqual([
    join(store.runDirectory, 'sandboxes', 'spike'),
  ]);
  expect(column(carnet, 'SELECT path FROM reference_docs')).toEqual([
    join(store.runDirectory, 'reports', 'spike.md'),
  ]);
  const config = JSON.parse(readFileSync(claudeConfigFile(env), 'utf8'));
  expect(config).toEqual({ theme: 'dark', projects: { [store.runDirectory]: { trusted: true } } });
  expect(result.trustMoved).toBe(true);
  expect(existsSync(join(result.backup, 'carnet.db'))).toBe(true);
  expect(result.backup.startsWith(backupsDirectory(env))).toBe(true);
  expect(existsSync(join(store.runDirectory, '.claude', 'settings.json'))).toBe(true);
  expect(readFileSync(join(store.definition, 'repos', 'api.md'), 'utf8')).toBe('mine\n');
});

test('a rename rewrites a reference when the data directory is a symlink', () => {
  const root = tempDirectory('ws-link-');
  const realHome = join(root, 'real');
  const linkHome = join(root, 'link');
  mkdirSync(realHome);
  symlinkSync(realHome, linkHome);
  const claudeConfig = join(root, 'claude');
  const home = join(root, 'home');
  const env: NodeJS.ProcessEnv = {
    RUCHER_HOME: linkHome,
    CLAUDE_CONFIG_DIR: claudeConfig,
    HOME: home,
  };
  mkdirSync(claudeConfig);
  mkdirSync(home);
  const api = join(root, 'shop-api');
  mkdirSync(api);
  const workspace = createWorkspace('shop', { env, repos: [api] });
  const carnet = openWorkspaceCarnet(workspace, { env });
  carnet.sessions.upsertFromHook({
    session_id: SESSION,
    cwd: workspace.runDirectory,
    source: 'startup',
  });
  const report = join(workspace.runDirectory, 'reports', 'spike.md');
  mkdirSync(join(workspace.runDirectory, 'reports'), { recursive: true });
  writeFileSync(report, '# spike\n');
  carnet.references.add(SESSION, realpathSync(report));
  expect(column(carnet, 'SELECT path FROM reference_docs')).toEqual([report]);
  carnet.db.prepare('UPDATE reference_docs SET path = ?').run(realpathSync(report));
  renameWorkspace(carnet.db, 'shop', 'store', { env, isAlive: notAlive });
  const store = loadWorkspace('store', env);
  expect(column(carnet, 'SELECT path FROM reference_docs')).toEqual([
    join(store.runDirectory, 'reports', 'spike.md'),
  ]);
  expect(existsSync(join(store.runDirectory, 'reports', 'spike.md'))).toBe(true);
});

test('a rename keeps what was read of a spec when the data directory is a symlink', () => {
  const root = tempDirectory('ws-rename-spec-');
  const realHome = join(root, 'real');
  const linkHome = join(root, 'link');
  mkdirSync(realHome);
  symlinkSync(realHome, linkHome);
  const env: NodeJS.ProcessEnv = {
    RUCHER_HOME: linkHome,
    CLAUDE_CONFIG_DIR: join(root, 'claude'),
    HOME: join(root, 'home'),
  };
  const workspace = createWorkspace('shop', { env });
  const before = openWorkspaceCarnet(workspace, { env });
  before.sessions.upsertFromHook({ session_id: SESSION, cwd: root, source: 'startup' });
  const folder = join(workspace.runDirectory, 'specs');
  mkdirSync(folder, { recursive: true });
  writeFileSync(
    join(folder, 'rucher-index.yaml'),
    "version: 1\nrevision: 1\nentries:\n  - { path: a.md, description: 'A', type: feature }\n",
  );
  writeFileSync(join(folder, 'a.md'), '# A\n');
  before.specs.add(SESSION, { path: folder });
  before.specs.piece(SESSION, 'a');

  renameWorkspace(before.db, 'shop', 'store', { env, isAlive: notAlive });
  const carnet = openWorkspaceCarnet(loadWorkspace('store', env), { env });

  expect(carnet.specs.stale(SESSION)).toEqual([]);
  expect(carnet.specs.changes(SESSION, { revision: '1' })[0]!.entries).toEqual([]);
});

test('a rename replaces the spec index a dropped workspace left in the way', () => {
  const { env, workspace, carnet } = shop();
  const target = join(dirname(workspace.runDirectory), 'store');
  const insert = carnet.db.prepare("INSERT INTO spec_indexes VALUES (?, 'i.yaml', ?)");
  insert.run(join(workspace.runDirectory, 'specs'), 'moved');
  insert.run(join(target, 'specs'), 'left');

  renameWorkspace(carnet.db, 'shop', 'store', { env, isAlive: notAlive });

  const rows = openWorkspaceCarnet(loadWorkspace('store', env), { env })
    .db.prepare('SELECT folder, content FROM spec_indexes')
    .all();
  expect(rows).toEqual([{ folder: join(target, 'specs'), content: 'moved' }]);
});

test('a dry run writes nothing and still runs while a session runs', () => {
  const { env, workspace, carnet } = shop();
  carnet.db.prepare("UPDATE sessions SET status = 'running', harness_pid = 4242").run();
  const plan = renameWorkspace(carnet.db, 'shop', 'store', {
    env,
    dryRun: true,
    isAlive: () => true,
  });
  expect(plan.running.map((row) => row.harnessPid)).toEqual([4242]);
  expect(plan.rows).toEqual({ sessions: 1 });
  expect(workspaceExists('shop', env)).toBe(true);
  expect(existsSync(workspace.runDirectory)).toBe(true);
  expect(existsSync(backupsDirectory(env))).toBe(false);
});

test('a running session, a bad name or a taken name stop the rename before any change', () => {
  const { env, carnet } = shop();
  const code = (run: () => unknown) => {
    try {
      run();
    } catch (error) {
      return (error as RucherError).code;
    }
    return 'none';
  };
  carnet.db.prepare("UPDATE sessions SET status = 'running', harness_pid = 4242").run();
  expect(
    code(() => renameWorkspace(carnet.db, 'shop', 'store', { env, isAlive: () => true })),
  ).toBe('WORKSPACE_BUSY');
  expect(code(() => renameWorkspace(carnet.db, 'shop', 'Store', { env, isAlive: notAlive }))).toBe(
    'WORKSPACE_NAME_INVALID',
  );
  carnet.db
    .prepare(
      `INSERT INTO sessions (id, workspace, kind, archived_at, created_at, last_active_at)
       VALUES ('kept', 'store', 'temp', '2026-11-30', '2026-11-30', '2026-11-30')`,
    )
    .run();
  expect(code(() => renameWorkspace(carnet.db, 'shop', 'store', { env, isAlive: notAlive }))).toBe(
    'WORKSPACE_EXISTS',
  );
  createWorkspace('web', { env });
  expect(code(() => renameWorkspace(carnet.db, 'shop', 'web', { env, isAlive: notAlive }))).toBe(
    'WORKSPACE_EXISTS',
  );
  expect(workspaceExists('shop', env)).toBe(true);
  expect(existsSync(backupsDirectory(env))).toBe(false);
});

test('a workspace whose name prefixes another leaves the other untouched', () => {
  const { env, carnet } = shop();
  const web = createWorkspace('shop-web', { env });
  carnet.db
    .prepare(
      "INSERT INTO sessions (id, workspace, kind, status, cwd, created_at, last_active_at) VALUES ('w', 'shop-web', 'temp', 'idle', ?, 'x', 'x')",
    )
    .run(web.runDirectory);
  mkdirSync(claudeProjectFolder(web.runDirectory, env), { recursive: true });
  renameWorkspace(carnet.db, 'shop', 'store', { env, isAlive: notAlive });
  expect(column(carnet, "SELECT cwd FROM sessions WHERE id = 'w'")).toEqual([web.runDirectory]);
  expect(existsSync(claudeProjectFolder(web.runDirectory, env))).toBe(true);
  expect(workspaceExists('shop-web', env)).toBe(true);
});

test('a failure after the folders moved puts them back and leaves the database unchanged', () => {
  const { env, workspace, carnet } = shop();
  const store = join(env.RUCHER_HOME!, 'data', 'workspaces', 'store');
  mkdirSync(claudeProjectFolder(store, env), { recursive: true });
  expect(() => renameWorkspace(carnet.db, 'shop', 'store', { env, isAlive: notAlive })).toThrow(
    /project folder/,
  );
  expect(workspaceExists('shop', env)).toBe(true);
  expect(existsSync(workspace.runDirectory)).toBe(true);
  expect(existsSync(claudeProjectFolder(workspace.runDirectory, env))).toBe(true);
  expect(column(carnet, 'SELECT workspace FROM sessions')).toEqual(['shop']);
  expect(readdirSync(join(env.RUCHER_HOME!, 'config', 'workspaces'))).toEqual(['shop']);
});
