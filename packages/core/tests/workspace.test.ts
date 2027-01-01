import { usableWorkspaceConfig } from '@rucher/config';
import { type RucherError } from '@rucher/protocol';
import { databasePath, rucherPaths, serverSocketPath } from '@rucher/system';
import { existsSync, mkdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import {
  addWorkspaceRepo,
  createWorkspace,
  dropWorkspace,
  listWorkspaces,
  loadWorkspace,
  openCarnet,
  openWorkspaceCarnet,
  removeWorkspaceRepo,
  repoNameFor,
  repoPathFor,
  resolveWorkspace,
  sessionWorkspaceName,
} from '../src/index.ts';
import { writeWorkspaceSpecs } from '../src/workspace/workspace.ts';
import { tempDirectory, testHome } from './helpers.ts';

function setup() {
  const api = tempDirectory('repo-api-');
  const web = tempDirectory('repo-web-');
  mkdirSync(join(api, 'src', 'deep'), { recursive: true });
  return { api, web, env: testHome() };
}

function codeOf(fn: () => unknown): string | undefined {
  try {
    fn();
    return undefined;
  } catch (error) {
    return (error as RucherError).code;
  }
}

test('RUCHER_HOME holds every location, XDG variables otherwise', () => {
  expect(rucherPaths({ RUCHER_HOME: '/r' })).toEqual({
    config: '/r/config',
    data: '/r/data',
    state: '/r/state',
    run: '/r/run',
  });
  expect(rucherPaths({ HOME: '/home/shop' })).toEqual({
    config: '/home/shop/.config/rucher',
    data: '/home/shop/.local/share/rucher',
    state: '/home/shop/.local/state/rucher',
    run: '/home/shop/.local/state/rucher/run',
  });
  const xdg = rucherPaths({
    HOME: '/home/shop',
    XDG_CONFIG_HOME: '/x/config',
    XDG_DATA_HOME: 'relative/data',
    XDG_RUNTIME_DIR: '/run/user/1000',
  });
  expect(xdg.config).toBe('/x/config/rucher');
  expect(xdg.data).toBe('/home/shop/.local/share/rucher');
  expect(xdg.run).toBe('/run/user/1000/rucher');
  expect(databasePath({ RUCHER_HOME: '/r' })).toBe('/r/data/carnet.db');
});

test('serverSocketPath sits in the run directory, a named pipe on Windows', () => {
  expect(serverSocketPath({ XDG_RUNTIME_DIR: '/run/user/1000' }, 'linux')).toBe(
    '/run/user/1000/rucher/server.sock',
  );
  expect(serverSocketPath({ RUCHER_HOME: '/r' }, 'darwin')).toBe('/r/run/server.sock');
  expect(serverSocketPath({ USERNAME: 'shop' }, 'win32')).toBe('\\\\.\\pipe\\rucher-server-shop');
});

test('createWorkspace writes the definition and the run directory, the file system is the registry', () => {
  const { api, env } = setup();
  const workspace = createWorkspace('shop', { env, repos: [api] });
  const home = env.RUCHER_HOME as string;
  expect(workspace.definition).toBe(join(home, 'config', 'workspaces', 'shop'));
  expect(workspace.runDirectory).toBe(join(home, 'data', 'workspaces', 'shop'));
  expect(existsSync(workspace.runDirectory)).toBe(true);
  expect(readFileSync(join(workspace.definition, 'AGENTS.md'), 'utf8')).toBe('');
  expect(JSON.parse(readFileSync(join(workspace.definition, 'workspace.json'), 'utf8'))).toEqual({
    name: 'shop',
    repos: [{ path: api, name: workspace.repos[0]?.name }],
    harnesses: {},
  });
  expect(listWorkspaces(env).map((listed) => listed.name)).toEqual(['shop']);
  expect(codeOf(() => createWorkspace('shop', { env }))).toBe('WORKSPACE_EXISTS');
  expect(codeOf(() => createWorkspace('Shop', { env }))).toBe('WORKSPACE_NAME_INVALID');
  expect(codeOf(() => createWorkspace('cart', { env, repos: ['/nope'] }))).toBe('REPO_NOT_FOUND');
  expect(codeOf(() => loadWorkspace('cart', env))).toBe('WORKSPACE_NOT_FOUND');
});

test('loadWorkspace expands ~ and names repos after their folder unless workspace.json names them', () => {
  const { env } = setup();
  const home = tempDirectory('user-');
  mkdirSync(join(home, 'code', 'shop-api'), { recursive: true });
  const workspace = createWorkspace('shop', { env });
  writeFileSync(
    join(workspace.definition, 'workspace.json'),
    JSON.stringify({
      name: 'shop',
      repos: [{ path: '~/code/shop-api' }, { path: '~/code/shop-web', name: 'web' }],
    }),
  );
  const loaded = loadWorkspace('shop', { ...env, HOME: home });
  expect(loaded.repos).toEqual([
    { path: join(home, 'code', 'shop-api'), name: 'shop-api' },
    { path: join(home, 'code', 'shop-web'), name: 'web' },
  ]);
  expect(loaded.runDirectory).toBe(join(env.RUCHER_HOME as string, 'data', 'workspaces', 'shop'));
});

test('addWorkspaceRepo and removeWorkspaceRepo keep the other fields of workspace.json', () => {
  const { api, web, env } = setup();
  const workspace = createWorkspace('shop', { env, repos: [api] });
  const file = join(workspace.definition, 'workspace.json');
  const settings = { 'claude-code': { settings: { model: 'opus' } } };
  writeFileSync(
    file,
    JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), harnesses: settings }),
  );
  expect(addWorkspaceRepo('shop', web, env).repos.map((repo) => repo.path)).toEqual([api, web]);
  expect(addWorkspaceRepo('shop', web, env).repos).toHaveLength(2);
  expect(removeWorkspaceRepo('shop', api, env).repos.map((repo) => repo.path)).toEqual([web]);
  expect(loadWorkspace('shop', env).harnesses).toEqual(settings);
  expect(codeOf(() => removeWorkspaceRepo('shop', api, env))).toBe('REPO_NOT_FOUND');
});

test('adding or removing a repo leaves a workspace with an unknown profile alone', () => {
  const { api, web, env } = setup();
  const workspace = createWorkspace('shop', { env, repos: [api] });
  const file = join(workspace.definition, 'workspace.json');
  const live = `${JSON.stringify(
    {
      ...JSON.parse(readFileSync(file, 'utf8')),
      autonomy: 'nope',
      repos: [
        { path: web, name: 'web' },
        { path: api, name: 'api' },
      ],
    },
    null,
    2,
  )}\n`;
  writeFileSync(file, live);
  expect(loadWorkspace('shop', env).configHeld).toBe(true);
  expect(codeOf(() => addWorkspaceRepo('shop', web, env))).toBe('CONFIG_INVALID');
  expect(readFileSync(file, 'utf8')).toBe(live);
  expect(codeOf(() => removeWorkspaceRepo('shop', api, env))).toBe('CONFIG_INVALID');
  expect(readFileSync(file, 'utf8')).toBe(live);
});

test('attaching or detaching a spec folder leaves a workspace with an unknown profile alone', () => {
  const { env } = setup();
  const workspace = createWorkspace('shop', { env });
  const file = join(workspace.definition, 'workspace.json');
  writeFileSync(
    file,
    `${JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), specs: ['/s1', '/s2'] }, null, 2)}\n`,
  );
  loadWorkspace('shop', env);
  const live = `${JSON.stringify(
    { ...JSON.parse(readFileSync(file, 'utf8')), autonomy: 'nope', specs: ['/s1', '/s2', '/s3'] },
    null,
    2,
  )}\n`;
  writeFileSync(file, live);
  const carnet = openWorkspaceCarnet(loadWorkspace('shop', env), { env });
  try {
    expect(codeOf(() => carnet.specs.attachToWorkspace({ path: '/s4' }))).toBe('CONFIG_INVALID');
    expect(readFileSync(file, 'utf8')).toBe(live);
    expect(codeOf(() => carnet.specs.detachFromWorkspace({ path: '/s1' }))).toBe('CONFIG_INVALID');
    expect(readFileSync(file, 'utf8')).toBe(live);
  } finally {
    carnet.close();
  }
});

test('adding or removing a repo leaves a broken workspace.json alone', () => {
  const { api, web, env } = setup();
  const workspace = createWorkspace('shop', { env, repos: [api] });
  const file = join(workspace.definition, 'workspace.json');
  const broken = `${JSON.stringify(
    { ...JSON.parse(readFileSync(file, 'utf8')), branches: { prefix: 'hand/' } },
    null,
    2,
  ).replace(/\n}\s*$/, ',\n}\n')}`;
  writeFileSync(file, broken);
  expect(codeOf(() => addWorkspaceRepo('shop', web, env))).toBe('CONFIG_INVALID');
  expect(readFileSync(file, 'utf8')).toBe(broken);
  expect(codeOf(() => removeWorkspaceRepo('shop', api, env))).toBe('CONFIG_INVALID');
  expect(readFileSync(file, 'utf8')).toBe(broken);
});

test('writeWorkspaceSpecs refuses a broken workspace.json', () => {
  const { env } = setup();
  const workspace = createWorkspace('shop', { env });
  const file = join(workspace.definition, 'workspace.json');
  writeFileSync(
    file,
    `${JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), specs: ['/hand'] }, null, 2)}\n`,
  );
  loadWorkspace('shop', env);
  const trailing = readFileSync(file, 'utf8').replace(/\n}\s*$/, ',\n}\n');
  writeFileSync(file, trailing);
  expect(codeOf(() => writeWorkspaceSpecs(workspace.definition, ['/new']))).toBe('CONFIG_INVALID');
  expect(readFileSync(file, 'utf8')).toBe(trailing);
  const open = '{ "apply": { "check": "x" }, "specs": ["/hand"]';
  writeFileSync(file, open);
  expect(codeOf(() => writeWorkspaceSpecs(workspace.definition, []))).toBe('CONFIG_INVALID');
  expect(readFileSync(file, 'utf8')).toBe(open);
});

test('a repaired profile is read again without touching workspace.json', () => {
  const { env } = setup();
  const workspace = createWorkspace('shop', { env });
  const file = join(workspace.definition, 'workspace.json');
  writeFileSync(
    file,
    JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), autonomy: 'mine' }),
  );
  expect(loadWorkspace('shop', env).configProblem).toContain('no profile named mine');
  mkdirSync(join(workspace.definition, 'profiles'), { recursive: true });
  writeFileSync(join(workspace.definition, 'profiles', 'mine.md'), '---\nname: mine\n---\n');
  const repaired = loadWorkspace('shop', env);
  expect(repaired.configProblem).toBeUndefined();
  expect(repaired.config.get('autonomy.profile')).toBe('mine');
});

test('a repaired global profile does not keep a healthy workspace broken', () => {
  const { env } = setup();
  createWorkspace('shop', { env });
  const global = join(rucherPaths(env).config, 'config.json');
  mkdirSync(rucherPaths(env).config, { recursive: true });
  writeFileSync(global, JSON.stringify({ autonomy: 'nope' }));
  expect(loadWorkspace('shop', env).configProblem).toBeUndefined();
  writeFileSync(global, JSON.stringify({ autonomy: 'off' }));
  expect(loadWorkspace('shop', env).configProblem).toBeUndefined();
});

test('a repos entry without a path keeps the last valid copy', () => {
  const { env } = setup();
  const workspace = createWorkspace('shop', { env });
  const file = join(workspace.definition, 'workspace.json');
  writeFileSync(
    file,
    JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), repos: [{ pth: 'x' }] }),
  );
  const loaded = loadWorkspace('shop', env);
  expect(loaded.configHeld).toBe(true);
  expect(loaded.repos).toEqual(workspace.repos);
});

test('workspace.json carries config keys, validated when the workspace loads', () => {
  const { env } = setup();
  const workspace = createWorkspace('shop', { env });
  const file = join(workspace.definition, 'workspace.json');
  const current = JSON.parse(readFileSync(file, 'utf8'));
  writeFileSync(file, JSON.stringify({ ...current, run: { review: 'claude-code/opus' } }));
  expect(loadWorkspace('shop', env).config.get('run.kinds.review')).toEqual({
    harness: 'claude-code',
    model: 'opus',
  });
  writeFileSync(file, JSON.stringify({ ...current, atonomy: 'auto' }));
  const unknownKey = loadWorkspace('shop', env);
  expect(unknownKey.configHeld).toBe(true);
  expect(unknownKey.configProblem).toContain('atonomy');
  expect(usableWorkspaceConfig(unknownKey)?.get('run.kinds.review')).toEqual({
    harness: 'claude-code',
    model: 'opus',
  });
  writeFileSync(file, JSON.stringify({ ...current, waves: { launch: 'later' } }));
  const invalid = loadWorkspace('shop', env);
  expect(invalid.repos).toEqual(workspace.repos);
  expect(invalid.configHeld).toBe(true);
  expect(invalid.configProblem).toContain(`${file}: waves.launch`);
  expect(usableWorkspaceConfig(invalid)?.get('run.kinds.review')).toEqual({
    harness: 'claude-code',
    model: 'opus',
  });
});

test('an unreadable or misconfigured workspace never hides the others', () => {
  const { env } = setup();
  const shop = createWorkspace('shop', { env });
  const blog = createWorkspace('blog', { env });
  const blogFile = join(blog.definition, 'workspace.json');
  writeFileSync(blogFile, '{ not json');
  const misconfigured = createWorkspace('mail', { env });
  const mailFile = join(misconfigured.definition, 'workspace.json');
  writeFileSync(
    mailFile,
    JSON.stringify({ ...JSON.parse(readFileSync(mailFile, 'utf8')), atonomy: 'auto' }),
  );
  expect(listWorkspaces(env).map((workspace) => workspace.name)).toEqual(['blog', 'mail', 'shop']);
  expect(loadWorkspace('blog', env).configProblem).toContain('invalid JSON');
  expect(resolveWorkspace({ cwd: join(shop.runDirectory, 'reports'), env }).workspace?.name).toBe(
    'shop',
  );
});

test('a session whose workspace file is unreadable resolves to no workspace instead of failing', () => {
  const { env } = setup();
  const shop = createWorkspace('shop', { env });
  const carnet = openCarnet({ workspace: 'shop', env });
  try {
    carnet.sessions.create({ id: 'session-1', kind: 'temp', cwd: shop.runDirectory });
    const file = join(shop.definition, 'workspace.json');
    const valid = readFileSync(file, 'utf8');
    for (const broken of ['{ "repos": [', JSON.stringify({ ...JSON.parse(valid), repos: 'api' })]) {
      writeFileSync(file, broken);
      expect(resolveWorkspace({ db: carnet.db, sessionId: 'session-1', env }).workspace?.name).toBe(
        'shop',
      );
    }
  } finally {
    carnet.close();
  }
});

test('a named workspace whose file is unreadable resolves to null only when tolerant', () => {
  const { env } = setup();
  const shop = createWorkspace('shop', { env });
  writeFileSync(join(shop.definition, 'workspace.json'), '{ "repos": [');
  expect(resolveWorkspace({ workspace: 'shop', env, tolerant: true }).workspace?.name).toBe('shop');
  expect(
    resolveWorkspace({ env: { ...env, RUCHER_WS: 'shop' }, tolerant: true }).workspace?.name,
  ).toBe('shop');
  expect(resolveWorkspace({ workspace: 'shop', env }).workspace?.name).toBe('shop');
});

test('dropWorkspace removes the definition, and the run directory with purge', () => {
  const { env } = setup();
  const kept = createWorkspace('shop', { env });
  dropWorkspace('shop', { env });
  expect(existsSync(kept.definition)).toBe(false);
  expect(existsSync(kept.runDirectory)).toBe(true);
  const purged = createWorkspace('cart', { env });
  dropWorkspace('cart', { env, purge: true });
  expect(existsSync(purged.runDirectory)).toBe(false);
  expect(listWorkspaces(env)).toEqual([]);
});

test('repoNameFor and repoPathFor match the repo containing a path', () => {
  const { api, env } = setup();
  const workspace = createWorkspace('shop', { env, repos: [api] });
  const name = workspace.repos[0]?.name as string;
  expect(repoNameFor(workspace, join(api, 'src'))).toBe(name);
  expect(repoNameFor(workspace, tempDirectory())).toBeNull();
  expect(repoNameFor(null, api)).toBeNull();
  expect(repoPathFor(workspace, join(api, 'src', 'deep'))).toBe(join(name, 'src', 'deep'));
  expect(repoPathFor(workspace, api)).toBe(name);
});

test('resolution: option, then RUCHER_WS, then run directory, never a repo', () => {
  const { api, web, env } = setup();
  const shop = createWorkspace('shop', { env, repos: [api] });
  createWorkspace('cart', { env, repos: [web] });
  expect(resolveWorkspace({ cwd: api, env, workspace: 'cart' })).toMatchObject({
    origin: 'option',
    workspace: { name: 'cart' },
  });
  expect(resolveWorkspace({ cwd: api, env: { ...env, RUCHER_WS: 'cart' } })).toMatchObject({
    origin: 'env',
    workspace: { name: 'cart' },
  });
  mkdirSync(join(shop.runDirectory, 'reports'), { recursive: true });
  expect(resolveWorkspace({ cwd: join(shop.runDirectory, 'reports'), env })).toMatchObject({
    origin: 'run-directory',
    workspace: { name: 'shop' },
  });
  expect(resolveWorkspace({ cwd: join(api, 'src', 'deep'), env })).toEqual({
    workspace: null,
    origin: 'none',
  });
  expect(resolveWorkspace({ cwd: tempDirectory(), env })).toEqual({
    workspace: null,
    origin: 'none',
  });
  expect(codeOf(() => resolveWorkspace({ cwd: api, env, workspace: 'nope' }))).toBe(
    'WORKSPACE_NOT_FOUND',
  );
});

test('a known session id gives its workspace before anything else', () => {
  const { api, web, env } = setup();
  createWorkspace('shop', { env, repos: [api] });
  createWorkspace('cart', { env, repos: [web] });
  const carnet = openCarnet({ workspace: 'cart', env });
  carnet.sessions.create({ id: 'session-in-cart', kind: 'temp', cwd: api });
  expect(sessionWorkspaceName(carnet.db, 'session-in-cart')).toBe('cart');
  expect(
    resolveWorkspace({
      db: carnet.db,
      sessionId: 'session-in-cart',
      cwd: api,
      env,
      workspace: 'shop',
    }),
  ).toMatchObject({ origin: 'session', workspace: { name: 'cart' } });
  expect(() =>
    openWorkspaceCarnet(null, { env }).sessions.create({ id: 'loose', kind: 'temp', cwd: api }),
  ).toThrowError(expect.objectContaining({ code: 'NO_WORKSPACE' }));
  expect(
    resolveWorkspace({ db: carnet.db, sessionId: 'unknown', cwd: api, env, workspace: 'shop' })
      .workspace?.name,
  ).toBe('shop');
  carnet.close();
});

test('openCarnet opens the one database whatever the workspace', () => {
  const { api, env } = setup();
  createWorkspace('shop', { env, repos: [api] });
  const carnet = openCarnet({ workspace: 'shop', env });
  expect(carnet.workspace?.name).toBe('shop');
  carnet.close();
  expect(existsSync(databasePath(env))).toBe(true);
  const outside = openCarnet({ cwd: api, env });
  expect(outside.workspace).toBeNull();
  outside.close();
});

test('a 0.5 workspace.json moves its hosts or backends key to harnesses once, notes included', () => {
  const { api, env } = setup();
  const created = createWorkspace('older', { env, repos: [api] });
  const file = join(created.definition, 'workspace.json');
  const settings = { settings: { model: 'opus' } };
  const { harnesses: _harnesses, ...rest } = JSON.parse(readFileSync(file, 'utf8'));
  writeFileSync(
    file,
    JSON.stringify({ ...rest, backends: { claude: settings }, branches: { prefix: 'wip/' } }),
  );
  mkdirSync(join(created.definition, 'backends'));
  writeFileSync(join(created.definition, 'backends', 'claude.md'), '# Claude notes\n');
  mkdirSync(join(created.runDirectory, 'backends'), { recursive: true });
  writeFileSync(join(created.runDirectory, 'backends', 'claude.md'), '# copy\n');

  const workspace = loadWorkspace('older', env);
  expect(workspace.harnesses).toEqual({ 'claude-code': settings });
  expect(workspace.configProblem).toBeUndefined();
  expect(workspace.config.get('branches.prefix')).toBe('wip/');
  const written = JSON.parse(readFileSync(file, 'utf8'));
  expect(Object.keys(written)).not.toContain('backends');
  expect(written.harnesses).toEqual({ 'claude-code': settings });
  expect(readFileSync(join(created.definition, 'harnesses', 'claude-code.md'), 'utf8')).toBe(
    '# Claude notes\n',
  );
  expect(existsSync(join(created.definition, 'backends'))).toBe(false);
  expect(existsSync(join(created.runDirectory, 'backends'))).toBe(false);
});

test('hosts and backends both merge into harnesses, hosts then harnesses winning', () => {
  const { api, env } = setup();
  const created = createWorkspace('both', { env, repos: [api] });
  const file = join(created.definition, 'workspace.json');
  const { harnesses: _harnesses, ...rest } = JSON.parse(readFileSync(file, 'utf8'));
  const model = (name: string) => ({ settings: { model: name } });
  writeFileSync(
    file,
    JSON.stringify({
      ...rest,
      backends: { claude: model('haiku'), cursor: model('sonnet') },
      hosts: { claude: model('opus') },
      harnesses: { 'grok-build': model('fable') },
    }),
  );
  expect(loadWorkspace('both', env).harnesses).toEqual({
    'claude-code': model('opus'),
    'grok-build': model('fable'),
  });
});

test('backends notes left behind by an earlier load still move once the json is rewritten', () => {
  const { api, env } = setup();
  const created = createWorkspace('notes', { env, repos: [api] });
  mkdirSync(join(created.definition, 'backends'));
  writeFileSync(join(created.definition, 'backends', 'claude.md'), '# Claude notes\n');
  // A new process: the definition cache is empty.
  const file = join(created.definition, 'workspace.json');
  utimesSync(file, new Date('2030-01-01'), new Date('2030-01-01'));
  loadWorkspace('notes', env);
  expect(readFileSync(join(created.definition, 'harnesses', 'claude-code.md'), 'utf8')).toBe(
    '# Claude notes\n',
  );
  expect(existsSync(join(created.definition, 'backends'))).toBe(false);
});
