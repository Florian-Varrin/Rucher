import {
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import {
  Carnet,
  createWorkspace,
  loadWorkspace,
  MEMORY_DB,
  openDatabase,
  type Workspace,
} from '../src/index.ts';
import { writeWorkspaceSpecs } from '../src/workspace/workspace.ts';
import { makeClock, SESSION, tempDirectory, testHome, testWorkspace } from './helpers.ts';

const OVERVIEW = `# Overview

## 9.1 Cart
Cart text.

## 9.2 Order
Order text.
`;

interface Entry {
  path: string;
  id?: string;
  description?: string;
  sections?: string[];
}

function index(entries: Entry[], revision?: number): string {
  const lines = ['version: 1', ...(revision === undefined ? [] : [`revision: ${revision}`])];
  lines.push('entries:');
  for (const { path, id, description = path, sections } of entries) {
    lines.push(`  - path: ${path}`, `    description: '${description}'`, '    type: feature');
    if (id) lines.push(`    id: ${id}`);
    if (sections) {
      lines.push('    sections:');
      for (const title of sections) {
        lines.push(`      - { title: '${title}', description: 'About ${title}' }`);
      }
    }
  }
  return `${lines.join('\n')}\n`;
}

function write(folder: string, files: Record<string, string>): string {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(folder, path)), { recursive: true });
    writeFileSync(join(folder, path), text);
  }
  return folder;
}

const ENTRIES: Entry[] = [
  { path: 'overview.md', id: 'overview', sections: ['9.1', '9.2'] },
  { path: 'features/checkout.md' },
];

function shopSpec(revision?: number): string {
  return write(tempDirectory('spec-'), {
    'rucher-index.yaml': index(ENTRIES, revision),
    'overview.md': OVERVIEW,
    'features/checkout.md': '# Checkout\nPay.\n',
  });
}

function setup(specs?: (root: string) => unknown) {
  const root = tempDirectory();
  const workspace: Workspace = { ...testWorkspace(root), specs: specs?.(root) };
  const carnet = new Carnet(openDatabase(MEMORY_DB), workspace, {
    now: makeClock(),
    env: testHome(),
  });
  carnet.sessions.upsertFromHook({ session_id: SESSION, cwd: root, source: 'startup' });
  return { carnet, root, workspace };
}

const addAgent = (carnet: Carnet, name: string) =>
  carnet.agents.start(SESSION, { name, task: `${name} task`, kind: 'implement' });

test('an entry is its whole file, a section only its lines', () => {
  const { carnet } = setup();
  const folder = shopSpec(43);
  carnet.specs.add(SESSION, { path: folder });

  expect(carnet.specs.piece(SESSION, 'overview')).toMatchObject({
    revision: '43',
    text: OVERVIEW,
    lines: null,
  });
  expect(carnet.specs.piece(SESSION, 'overview#9.1')).toMatchObject({
    section: '9.1',
    text: '## 9.1 Cart\nCart text.\n',
    lines: { from: 3, to: 4 },
  });
  expect(carnet.specs.piece(SESSION, 'features/checkout').text).toBe('# Checkout\nPay.\n');
});

test('an unknown entry or section gives what exists, never a file', () => {
  const { carnet } = setup();
  const folder = shopSpec();

  expect(() => carnet.specs.piece(SESSION, 'overview')).toThrow('no spec folder is attached');
  carnet.specs.add(SESSION, { path: folder });

  expect(() => carnet.specs.piece(SESSION, 'cart')).toThrow(
    `No spec entry cart\n${folder}: overview, features/checkout`,
  );
  const missing = () => carnet.specs.piece(SESSION, 'overview#9.3');
  expect(missing).toThrow('- Overview\n- 9.1 Cart\n- 9.2 Order');
  expect(missing).not.toThrow('Cart text');
  expect(() => carnet.specs.piece(SESSION, 'overview#')).toThrow('No section starting with ""');
});

test('files outside the folder are refused, through a link or ..', () => {
  const { carnet } = setup();
  const outside = write(tempDirectory('outside-'), { 'secret.md': '# Secret\ntoken\n' });
  const folder = write(tempDirectory('spec-'), {
    'rucher-index.yaml': index([
      { path: 'link.md', id: 'link', sections: ['Secret'] },
      { path: 'folder/secret.md', id: 'through' },
      { path: 'inner.md', id: 'inner' },
    ]),
    'real.md': '# Real\n',
  });
  symlinkSync(join(outside, 'secret.md'), join(folder, 'link.md'));
  symlinkSync(outside, join(folder, 'folder'));
  symlinkSync(join(folder, 'real.md'), join(folder, 'inner.md'));
  carnet.specs.add(SESSION, { path: folder });

  for (const ref of ['link', 'link#Secret', 'through']) {
    expect(() => carnet.specs.piece(SESSION, ref)).toThrow('leads outside the spec folder');
  }
  expect(carnet.specs.piece(SESSION, 'inner').text).toBe('# Real\n');

  writeFileSync(join(folder, 'rucher-index.yaml'), index([{ path: '../secret.md', id: 'up' }]));
  expect(carnet.specs.read(SESSION)[0]!.stale).toContain('without . or ..');

  unlinkSync(join(folder, 'rucher-index.yaml'));
  write(outside, { 'index.yaml': index([{ path: 'real.md' }]) });
  symlinkSync(join(outside, 'index.yaml'), join(folder, 'rucher-index.yaml'));
  expect(carnet.specs.read(SESSION)[0]!.problem).toContain('leads outside the spec folder');
  expect(() => carnet.specs.add(SESSION, { path: folder, index: '../index.yaml' })).toThrow(
    'a file name in the spec folder',
  );
});

test('a folder without an index is not attached', () => {
  const { carnet } = setup();
  const folder = write(tempDirectory('spec-'), { 'a.md': '# A\n' });

  expect(() => carnet.specs.add(SESSION, { path: folder })).toThrow('No index rucher-index.yaml');
  expect(() => carnet.specs.add(SESSION, { path: join(folder, 'a.md') })).toThrow('No spec folder');
  expect(carnet.specs.folders(SESSION)).toEqual([]);
});

function contents(folder: string): string[] {
  return readdirSync(folder, { recursive: true, encoding: 'utf8' })
    .sort()
    .map((path) => {
      const file = join(folder, path);
      const stat = statSync(file);
      return `${path} ${stat.mtimeMs} ${stat.isFile() ? readFileSync(file, 'utf8') : ''}`;
    });
}

test('nothing is ever written in a spec folder', () => {
  const { carnet } = setup();
  const folder = shopSpec(1);
  const before = contents(folder);

  carnet.specs.add(SESSION, { path: folder });
  carnet.specs.read(SESSION);
  carnet.specs.piece(SESSION, 'overview#9.2');
  carnet.specs.changes(SESSION, { revision: '1' });
  carnet.specs.stale(SESSION);
  carnet.specs.remove(SESSION, { path: folder });

  expect(contents(folder)).toEqual(before);
});

test('the workspace folders come first, then the session ones, then the agent own', () => {
  const shared = shopSpec();
  const feature = write(tempDirectory('spec-'), {
    'index.yaml': index([{ path: 'feature.md' }]),
    'feature.md': '# Feature\n',
  });
  const own = write(tempDirectory('spec-'), {
    'rucher-index.yaml': index([{ path: 'own.md' }, { path: 'o.md', id: 'overview' }]),
    'own.md': '# Own\n',
    'o.md': '# Other\n',
  });
  const { carnet } = setup(() => [shared]);
  addAgent(carnet, 'cart');
  carnet.specs.add(SESSION, { path: own, agent: 'cart' });
  carnet.specs.add(SESSION, { path: feature, index: 'index.yaml' });
  carnet.specs.add(SESSION, { path: feature, index: 'index.yaml' });
  carnet.specs.add(SESSION, { path: shared });

  expect(carnet.specs.folders(SESSION).map(({ level, path }) => [level, path])).toEqual([
    ['workspace', shared],
    ['session', feature],
  ]);
  expect(
    carnet.specs.folders(SESSION, { agent: 'cart' }).map(({ level, path }) => [level, path]),
  ).toEqual([
    ['workspace', shared],
    ['session', feature],
    ['agent', own],
  ]);
  expect(() => carnet.specs.piece(SESSION, 'own')).toThrow('No spec entry own');
  expect(carnet.specs.piece(SESSION, 'own', { agent: 'cart' }).text).toBe('# Own\n');
  expect(() => carnet.specs.piece(SESSION, 'overview', { agent: 'cart' })).toThrow(
    `Several spec folders hold overview, name one: ${shared}, ${own}`,
  );
  expect(carnet.specs.piece(SESSION, 'overview', { agent: 'cart', folder: own }).text).toBe(
    '# Other\n',
  );

  expect(() => carnet.specs.remove(SESSION, { path: own })).toThrow('No spec folder');
  carnet.specs.remove(SESSION, { path: own, agent: 'cart' });
  expect(carnet.specs.folders(SESSION, { agent: 'cart' })).toHaveLength(2);
});

test('a broken folder is reported and leaves the others readable', () => {
  const { carnet } = setup((root) => [join(root, 'gone')]);
  carnet.specs.add(SESSION, { path: shopSpec() });

  expect(carnet.specs.read(SESSION).map((folder) => folder.problem !== undefined)).toEqual([
    true,
    false,
  ]);
  expect(carnet.specs.piece(SESSION, 'overview').text).toBe(OVERVIEW);
  expect(() => carnet.specs.piece(SESSION, 'cart')).toThrow('No spec folder');
});

test('specs of workspace.json that is no list of absolute paths is refused', () => {
  for (const specs of ['docs', ['docs'], [{ folder: '/docs' }]]) {
    const { carnet } = setup(() => specs);
    expect(() => carnet.specs.folders(SESSION)).toThrow('specs is a list of folders');
  }
});

test('changes since a revision: modified, added and removed entries and sections', () => {
  const { carnet } = setup();
  const folder = shopSpec(43);
  carnet.specs.add(SESSION, { path: folder });

  expect(carnet.specs.changes(SESSION, { revision: '43' })[0]!.entries).toEqual([]);

  // An edit that keeps the number still counts as a change since it.
  write(folder, { 'overview.md': OVERVIEW.replace('Cart text.', 'Basket text.') });
  carnet.specs.read(SESSION);
  write(folder, {
    'rucher-index.yaml': index(
      [{ path: 'overview.md', id: 'overview', sections: ['9.1', '9.3'] }, { path: 'refund.md' }],
      44,
    ),
    'refund.md': '# Refund\n',
  });

  expect(carnet.specs.changes(SESSION, { revision: '43' })[0]).toMatchObject({
    since: { revision: '43' },
    revision: '44',
    entries: [
      {
        id: 'overview',
        change: 'modified',
        descriptionMayBeStale: true,
        sections: [
          { title: '9.1', change: 'modified' },
          { title: '9.3', change: 'added' },
          { title: '9.2', change: 'removed' },
        ],
      },
      { id: 'refund', change: 'added' },
      { id: 'features/checkout', change: 'removed' },
    ],
  });
  expect(carnet.specs.changes(SESSION, { revision: '40' })[0]!.problem).toBe(
    'Never read at revision 40; revisions seen: 43, 44',
  );
});

test('a spec without revision is compared by date', () => {
  const { carnet } = setup();
  const folder = shopSpec();
  carnet.specs.add(SESSION, { path: folder });
  const at = carnet.now().toISOString();
  write(folder, { 'features/checkout.md': '# Checkout\nPay twice.\n' });

  expect(carnet.specs.changes(SESSION, { at })[0]!.entries).toMatchObject([
    { id: 'features/checkout', change: 'modified' },
  ]);
  expect(carnet.specs.changes(SESSION, { at: '2000-01-01T00:00:00.000Z' })[0]!.problem).toContain(
    'Never read by 2000',
  );
});

test('each reader sees what it read that changed since', () => {
  const { carnet } = setup();
  const folder = shopSpec(1);
  carnet.specs.add(SESSION, { path: folder });
  addAgent(carnet, 'cart');
  carnet.specs.piece(SESSION, 'overview#9.1', { agent: 'cart' });
  carnet.specs.piece(SESSION, 'overview#9.2', { agent: 'cart' });
  carnet.specs.piece(SESSION, 'features/checkout', { agent: 'cart' });
  carnet.specs.piece(SESSION, 'overview');

  expect(carnet.specs.stale(SESSION, { agent: 'cart' })).toEqual([]);

  write(folder, { 'overview.md': OVERVIEW.replace('Order text.', 'New order.') });
  unlinkSync(join(folder, 'features/checkout.md'));

  expect(carnet.specs.stale(SESSION, { agent: 'cart' })).toMatchObject([
    { ref: 'overview#9.2', change: 'modified', readRevision: '1' },
    { ref: 'features/checkout', change: 'removed' },
  ]);
  expect(carnet.specs.stale(SESSION).map((read) => read.ref)).toEqual(['overview']);

  carnet.specs.piece(SESSION, 'overview#9.2', { agent: 'cart' });
  expect(carnet.specs.stale(SESSION, { agent: 'cart' }).map((read) => read.ref)).toEqual([
    'features/checkout',
  ]);
});

function detachedRows(carnet: Carnet) {
  return carnet.db
    .prepare('SELECT path, place, session_id AS sessionId FROM detached_specs ORDER BY id')
    .all() as { path: string; place: string; sessionId: string | null }[];
}

test('a detach keeps the folder, and past or dormant sessions keep theirs attached', () => {
  const { carnet } = setup();
  const folder = shopSpec();
  carnet.specs.add(SESSION, { path: folder });
  const stored = carnet.specs.folders(SESSION)[0]!.path;
  carnet.specs.remove(SESSION, { path: folder });
  expect(carnet.specs.folders(SESSION)).toEqual([]);
  expect(detachedRows(carnet)).toEqual([{ path: stored, place: 'session', sessionId: SESSION }]);

  carnet.specs.add(SESSION, { path: folder });
  expect(detachedRows(carnet)).toEqual([]);
  carnet.sessions.done(SESSION);
  expect(carnet.specs.folders(SESSION).map((item) => item.path)).toEqual([stored]);
  carnet.sessions.hide(SESSION);
  expect(carnet.specs.folders(SESSION).map((item) => item.path)).toEqual([stored]);
  expect(detachedRows(carnet)).toEqual([]);
});

test('archive by hand, by age, of a workspace, and purge keep the folders', () => {
  const { carnet, root } = setup();
  const folder = shopSpec();
  carnet.specs.add(SESSION, { path: folder });
  const stored = carnet.specs.folders(SESSION)[0]!.path;
  carnet.sessions.drop(SESSION);
  expect(carnet.specs.folders(SESSION)).toEqual([]);
  expect(detachedRows(carnet)).toEqual([{ path: stored, place: 'session', sessionId: SESSION }]);

  const aged = '11111111-99c7-4c8f-8447-50ce30696e5a';
  carnet.sessions.upsertFromHook({ session_id: aged, cwd: root, source: 'startup' });
  carnet.specs.add(aged, { path: folder });
  carnet.db
    .prepare('UPDATE sessions SET last_active_at = ? WHERE id = ?')
    .run('2020-01-01T00:00:00.000Z', aged);
  // Age counts the workspace's active days after the session went idle.
  for (let day = 1; day <= 10; day++) {
    carnet.db
      .prepare(`INSERT INTO events (session, type, at) VALUES (?, 'session.started', ?)`)
      .run(SESSION, `2026-10-${String(day).padStart(2, '0')}T12:00:00.000Z`);
  }
  carnet.sessions.sweepAged();
  expect(detachedRows(carnet).find((row) => row.sessionId === aged)).toMatchObject({
    path: stored,
    place: 'session',
  });

  const kept = '22222222-99c7-4c8f-8447-50ce30696e5a';
  carnet.sessions.upsertFromHook({ session_id: kept, cwd: root, source: 'startup' });
  carnet.specs.add(kept, { path: folder });
  carnet.workspaces.archive();
  expect(carnet.specs.folders(kept)).toEqual([]);
  expect(detachedRows(carnet).find((row) => row.sessionId === kept)).toMatchObject({
    path: stored,
    place: 'session',
  });

  carnet.db
    .prepare('UPDATE sessions SET last_active_at = ? WHERE id = ?')
    .run('2020-01-01T00:00:00.000Z', SESSION);
  carnet.sessions.purge(kept, 3);
  expect(detachedRows(carnet).some((row) => row.path === stored)).toBe(true);
});

test('a workspace detach records the typed path, and a later attach by another spelling clears it', () => {
  const home = tempDirectory('home-');
  const folder = write(join(home, 'specs'), {
    'rucher-index.yaml': index(ENTRIES),
    'overview.md': OVERVIEW,
    'features/checkout.md': '# Checkout\nPay.\n',
  });
  const env = { ...testHome(), HOME: home };
  const created = createWorkspace('shop', { env });
  writeWorkspaceSpecs(created.definition, ['~/specs']);
  const workspace = loadWorkspace('shop', env);
  const carnet = new Carnet(openDatabase(MEMORY_DB), workspace, { now: makeClock(), env });
  carnet.sessions.upsertFromHook({
    session_id: SESSION,
    cwd: workspace.runDirectory,
    source: 'startup',
  });

  carnet.specs.detachFromWorkspace({ path: '~/specs' });
  expect(detachedRows(carnet)).toEqual([{ path: '~/specs', place: 'workspace', sessionId: null }]);
  expect(
    JSON.parse(readFileSync(join(workspace.definition, 'workspace.json'), 'utf8')).specs,
  ).toEqual([]);

  carnet.specs.add(SESSION, { path: folder });
  expect(detachedRows(carnet)).toEqual([]);
});

test('a session merged into another brings its folders and reads', () => {
  const { carnet, root } = setup();
  const [shared, own] = [shopSpec(), shopSpec()];
  const other = '11111111-99c7-4c8f-8447-50ce30696e5a';
  carnet.sessions.upsertFromHook({ session_id: other, cwd: root, source: 'startup' });
  carnet.specs.add(SESSION, { path: shared });
  carnet.specs.add(other, { path: shared });
  carnet.specs.add(other, { path: own });
  carnet.specs.piece(other, 'features/checkout', { folder: own });

  carnet.sessions.merge(other, SESSION);

  expect(carnet.specs.folders(SESSION).map((folder) => folder.path)).toEqual([shared, own]);
  write(own, { 'features/checkout.md': 'changed\n' });
  expect(carnet.specs.stale(SESSION).map((read) => read.ref)).toEqual(['features/checkout']);
});

test('a merge keeps the latest read of a piece both sessions read', () => {
  const { carnet, root } = setup();
  const folder = shopSpec();
  const other = '11111111-99c7-4c8f-8447-50ce30696e5a';
  carnet.sessions.upsertFromHook({ session_id: other, cwd: root, source: 'startup' });
  carnet.specs.add(SESSION, { path: folder });
  carnet.specs.add(other, { path: folder });
  carnet.specs.piece(other, 'features/checkout');
  write(folder, { 'features/checkout.md': 'changed\n' });
  carnet.specs.piece(SESSION, 'features/checkout');

  carnet.sessions.merge(other, SESSION);

  expect(carnet.specs.stale(SESSION)).toEqual([]);
});

test('a folder that cannot be read leaves its pieces unreadable, not removed', () => {
  const { carnet } = setup();
  const folder = shopSpec();
  carnet.specs.add(SESSION, { path: folder });
  carnet.specs.piece(SESSION, 'overview#9.1');
  unlinkSync(join(folder, 'rucher-index.yaml'));

  expect(carnet.specs.stale(SESSION)).toMatchObject([
    { ref: 'overview#9.1', change: 'unreadable', problem: expect.stringContaining('No index') },
  ]);
});

test('a folder is named like it is attached, with its index when attached twice', () => {
  const { carnet, root } = setup();
  const folder = shopSpec();
  write(folder, { 'other.yaml': index([{ path: 'overview.md', id: 'overview' }]) });
  symlinkSync(folder, join(root, 'linked'));
  carnet.specs.add(SESSION, { path: folder });
  carnet.specs.add(SESSION, { path: folder, index: 'other.yaml' });
  const piece = (options: { folder?: string; index?: string; cwd?: string }) => () =>
    carnet.specs.piece(SESSION, 'overview', options);

  expect(piece({ folder })).toThrow(`name one: ${folder}, ${folder} (index other.yaml)`);
  for (const named of [`${folder}/`, join(root, 'linked')]) {
    expect(piece({ folder: named, index: 'other.yaml' })).not.toThrow();
  }
  expect(piece({ folder: 'linked', cwd: root, index: 'other.yaml' })).not.toThrow();
  expect(piece({ folder: root })).toThrow(`No spec folder ${root} is attached: ${folder}, `);
});

test('files are read while other connections can write', () => {
  const root = tempDirectory();
  const path = join(tempDirectory(), 'carnet.db');
  const db = openDatabase(path);
  const other = openDatabase(path);
  other.exec('PRAGMA busy_timeout = 0');
  const carnet = new Carnet(db, testWorkspace(root), { env: testHome(), now: makeClock() });
  carnet.sessions.upsertFromHook({ session_id: SESSION, cwd: root, source: 'startup' });
  const folder = shopSpec();
  const prepare = db.prepare.bind(db);
  let listed = 0;
  let locked = 0;
  // The folders are listed just before their files are read.
  db.prepare = (sql) => {
    if (sql.includes('FROM spec_folders WHERE')) {
      listed += 1;
      try {
        other.exec('BEGIN IMMEDIATE');
        other.exec('COMMIT');
      } catch {
        locked += 1;
      }
    }
    return prepare(sql);
  };

  carnet.specs.add(SESSION, { path: folder });
  carnet.specs.read(SESSION);
  carnet.specs.piece(SESSION, 'overview#9.1');
  carnet.specs.changes(SESSION, { at: carnet.now().toISOString() });
  carnet.specs.stale(SESSION);

  expect(listed).toBeGreaterThan(3);
  expect(locked).toBe(0);
  db.close();
  other.close();
});

test('a detach from an agent is undone for it, also once it is closed', () => {
  const { carnet } = setup();
  const folder = shopSpec();
  addAgent(carnet, 'cart');
  carnet.specs.add(SESSION, { path: folder, agent: 'cart' });
  carnet.specs.remove(SESSION, { path: folder, agent: 'cart' });
  carnet.agents.drop(SESSION, 'cart');

  expect(
    carnet.specs.undetach({ level: 'session', session: SESSION }, { path: folder }),
  ).toBeUndefined();
  carnet.specs.undetach({ level: 'agent', session: SESSION, agent: 'cart' }, { path: folder });
  expect(carnet.specs.folders(SESSION, { agent: 'cart' })).toMatchObject([
    { level: 'agent', path: folder },
  ]);
});
