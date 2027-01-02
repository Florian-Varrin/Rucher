import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test } from 'vite-plus/test';
import { createWorkspace } from '@rucher/core';
import type { SpecHolder } from '@rucher/protocol';
import { connectOrSpawn } from '@rucher/protocol/node';
import { startServer } from '../src/index.ts';
import { fakeHarness } from './fake-harness.ts';
import { roomy } from './roomy.ts';

const cleanups: (() => Promise<void> | void)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const INDEX = "version: 1\nentries:\n  - path: a.md\n    description: 'A'\n    type: feature\n";

async function served() {
  const root = mkdtempSync(join(tmpdir(), 'rucher-attach-'));
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  const env: NodeJS.ProcessEnv = {
    RUCHER_HOME: root,
    HOME: root,
    CLAUDE_CONFIG_DIR: join(root, 'claude'),
  };
  const folder = join(root, 'shop-specs');
  mkdirSync(folder);
  writeFileSync(join(folder, 'a.md'), '# A\n');
  writeFileSync(join(folder, 'rucher-index.yaml'), INDEX);
  const { definition } = createWorkspace('shop', { repos: [], env });
  createWorkspace('blog', { repos: [], env });
  const file = join(definition, 'workspace.json');
  // Written by hand: four spaces and an inline list.
  const source = '{\n    "repos": [],\n    "harnesses": {}\n}\n';
  writeFileSync(file, source);
  const server = await startServer({
    env,
    version: '0.0.0-test',
    harness: () => fakeHarness(),
    history: () => Promise.resolve({ messages: [], start: 0, total: 0 }),
    socketPath: join(root, 'run', 'server.sock'),
    idleMinutes: 0,
    decider: roomy,
    closeTimeoutMs: 1_000,
    log: { path: join(root, 'server.log'), write: () => undefined },
  });
  const client = await connectOrSpawn({
    socketPath: server.socketPath,
    clientInfo: { name: 'test' },
  });
  cleanups.push(async () => {
    client.close();
    await server.stop();
  });
  const { session } = await client.request('session.create', {
    workspace: 'shop',
    name: 'cart',
    kind: 'active',
  });
  const holders = async () =>
    (await client.request('spec.list', { workspace: 'shop' })).folders.flatMap((found) =>
      found.holders.map((holder) => holder.level),
    );
  const written = () => readFileSync(file, 'utf8');
  const onSession: SpecHolder = { level: 'session', session: session.id };
  const at = { workspace: 'shop', folder };
  return { client, root, folder, file, definition, source, written, holders, onSession, at };
}

const onWorkspace: SpecHolder = { level: 'workspace' };

test('attach, move and detach rewrite only the specs of workspace.json', async () => {
  const { client, folder, source, written, holders, onSession, at } = await served();
  const withSpecs = (specs: string) =>
    source.replace('"harnesses": {}\n', `"harnesses": {},\n    "specs": ${specs}\n`);

  await client.request('spec.attach', { ...at, holder: onSession });
  expect(await holders()).toEqual(['session']);
  expect(written()).toBe(source);

  await client.request('spec.move', { ...at, from: onSession, to: onWorkspace });
  expect(await holders()).toEqual(['workspace']);
  expect(written()).toBe(withSpecs(`[\n        "${folder}"\n    ]`));

  await client.request('spec.detach', { ...at, holder: onWorkspace });
  expect(await holders()).toEqual([]);
  expect(written()).toBe(withSpecs('[]'));
});

test('an invalid index is refused with its lines, and nothing is attached', async () => {
  const { client, root, folder, source, written, holders, onSession, at } = await served();
  await expect(
    client.request('spec.attach', { ...at, folder: root, holder: onWorkspace }),
  ).rejects.toThrow('No index rucher-index.yaml');
  writeFileSync(join(folder, 'rucher-index.yaml'), `${INDEX}extra: 1\n`);
  for (const holder of [onWorkspace, onSession]) {
    await expect(client.request('spec.attach', { ...at, holder })).rejects.toThrow(/line 6/);
  }
  expect(await holders()).toEqual([]);
  expect(written()).toBe(source);
});

test('a folder without an index is refused with the request to write one', async () => {
  const { client, root, onSession, at } = await served();
  const attach = client.request('spec.attach', { ...at, folder: root, holder: onSession });
  await expect(attach).rejects.toMatchObject({
    data: { spec: { folder: root, attach: 'session' } },
  });
});

test('a move whose source cannot be detached leaves the folder where it was', async () => {
  const { client, holders, definition, onSession, at } = await served();
  await client.request('spec.attach', { ...at, holder: onWorkspace });
  chmodSync(definition, 0o500);
  cleanups.push(() => chmodSync(definition, 0o700));
  await expect(
    client.request('spec.move', { ...at, from: onWorkspace, to: onSession }),
  ).rejects.toThrow();
  expect(await holders()).toEqual(['workspace']);
});

test('the mode and the line ends of workspace.json are kept', async () => {
  const { client, folder, file, source, written, at } = await served();
  writeFileSync(file, source.replaceAll('\n', '\r\n'));
  chmodSync(file, 0o600);
  await client.request('spec.attach', { ...at, holder: onWorkspace });
  expect(statSync(file).mode & 0o777).toBe(0o600);
  expect(written()).toContain(`"specs": [\r\n        "${folder}"`);
  expect(written().replaceAll('\r\n', '')).not.toContain('\n');
});

test('a move or a detach without an index leaves the other indexes attached', async () => {
  const { client, folder, holders, onSession, at } = await served();
  writeFileSync(join(folder, 'other.yaml'), INDEX);
  await client.request('spec.attach', { ...at, holder: onWorkspace });
  await client.request('spec.attach', { ...at, index: 'other.yaml', holder: onWorkspace });
  await client.request('spec.move', { ...at, from: onWorkspace, to: onSession });
  expect(await holders()).toEqual(['workspace', 'session']);
  await client.request('spec.detach', { ...at, holder: onSession });
  expect(await holders()).toEqual(['workspace']);
});

test('a move onto the same holder keeps the attachment, whatever else the holder says', async () => {
  const { client, holders, onSession, at } = await served();
  await client.request('spec.attach', { ...at, holder: onWorkspace });
  await client.request('spec.move', {
    ...at,
    from: onWorkspace,
    to: { ...onSession, level: 'workspace' },
  });
  expect(await holders()).toEqual(['workspace']);
});

test('a broken workspace.json refuses attach and leaves the file', async () => {
  const { client, file, written, holders, at } = await served();
  writeFileSync(file, '{ broken');
  await expect(client.request('spec.attach', { ...at, holder: onWorkspace })).rejects.toThrow(
    /workspace\.json/,
  );
  expect(written()).toBe('{ broken');
  expect(await holders()).toEqual([]);
});

test('reattach refuses a session of another workspace', async () => {
  const { client, onSession, at } = await served();
  await client.request('spec.attach', { ...at, holder: onSession });
  await client.request('spec.detach', { ...at, holder: onSession });
  const { session: other } = await client.request('session.create', {
    workspace: 'blog',
    name: 'post',
    kind: 'active',
  });
  await expect(client.request('spec.reattach', { ...at, session: other.id })).rejects.toThrow(
    /in workspace shop/,
  );
  for (const method of ['spec.list', 'spec.summary'] as const) {
    await expect(client.request(method, { workspace: 'shop', session: other.id })).rejects.toThrow(
      /in workspace shop/,
    );
  }
  const blog = await client.request('spec.list', { workspace: 'blog' });
  expect(blog.folders).toEqual([]);
});

test('detach and move refuse while a running agent would lose the spec, unless confirmed', async () => {
  const { client, onSession, at } = await served();
  await client.request('spec.attach', { ...at, holder: onSession });
  await client.request('agent.create', {
    session: onSession.session!,
    name: 'cart',
    task: 'Read the checkout spec',
    kind: 'research',
    mode: 'cold',
    mission: 'Read the spec',
    attachments: [{ type: 'doc', path: 'a' }],
  });
  await expect(client.request('spec.detach', { ...at, holder: onSession })).rejects.toMatchObject({
    data: { code: 'SPEC_IN_USE', agents: ['cart'] },
  });
  await client.request('spec.detach', { ...at, holder: onSession, confirm: true });
  await client.request('spec.reattach', { ...at, session: onSession.session });
  const { session: other } = await client.request('session.create', {
    workspace: 'shop',
    name: 'order',
    kind: 'active',
  });
  await expect(
    client.request('spec.move', {
      ...at,
      from: onSession,
      to: { level: 'session', session: other.id },
    }),
  ).rejects.toMatchObject({ data: { code: 'SPEC_IN_USE' } });
  await client.request('spec.move', {
    ...at,
    from: onSession,
    to: { level: 'session', session: other.id },
    confirm: true,
  });
});

// Detached lines of what is attached are hidden: the attachment is dropped by hand to see the row.
const detachedAfterEdit = async ({ client, file, source }: Awaited<ReturnType<typeof served>>) => {
  writeFileSync(file, source);
  const listed = await client.request('spec.list', { workspace: 'shop' });
  return listed.groups?.find((group) => group.id === 'detached')?.lines;
};

test('a move records no detached line', async () => {
  const context = await served();
  const { client, onSession, at } = context;
  await client.request('spec.attach', { ...at, holder: onSession });
  await client.request('spec.move', { ...at, from: onSession, to: onWorkspace });
  expect(await detachedAfterEdit(context)).toEqual([]);
});

test('a detach whose workspace.json cannot be written leaves the spec attached', async () => {
  const context = await served();
  const { client, holders, definition, at } = context;
  await client.request('spec.attach', { ...at, holder: onWorkspace });
  chmodSync(definition, 0o500);
  cleanups.push(() => chmodSync(definition, 0o700));
  await expect(client.request('spec.detach', { ...at, holder: onWorkspace })).rejects.toThrow();
  expect(await holders()).toEqual(['workspace']);
  chmodSync(definition, 0o700);
  expect(await detachedAfterEdit(context)).toEqual([]);
});

test('a linked spelling detaches the folder attached to the workspace', async () => {
  const { client, root, folder, holders, at } = await served();
  const link = join(root, 'linked');
  symlinkSync(folder, link);
  await client.request('spec.attach', { ...at, holder: onWorkspace });
  await client.request('spec.detach', { ...at, folder: link, holder: onWorkspace });
  expect(await holders()).toEqual([]);
});

test('a holder that names no owner of the workspace is refused', async () => {
  const { client, holders, onSession, at } = await served();
  const { session: other } = await client.request('session.create', {
    workspace: 'blog',
    name: 'post',
    kind: 'active',
  });
  const refused: [SpecHolder, string][] = [
    [{ level: 'session', session: other.id }, 'in workspace shop'],
    [{ level: 'session', session: 'unknown' }, 'No session unknown'],
    [{ level: 'session' }, 'Pick a session'],
    [{ ...onSession, level: 'agent' }, 'Name the agent'],
  ];
  for (const [holder, reason] of refused) {
    await expect(client.request('spec.attach', { ...at, holder })).rejects.toThrow(reason);
  }
  expect(await holders()).toEqual([]);
});

test('a detach is undone without reading the index', async () => {
  const { client, root, folder, source, written, holders, onSession, at } = await served();
  const index = join(folder, 'rucher-index.yaml');
  for (const holder of [onSession, onWorkspace]) {
    await client.request('spec.attach', { ...at, holder });
    await client.request('spec.detach', { ...at, holder });
    writeFileSync(index, `${INDEX}extra: 1\n`);
    const elsewhere = holder === onSession ? onWorkspace : onSession;
    await expect(client.request('spec.undetach', { ...at, holder: elsewhere })).rejects.toThrow(
      /line 6/,
    );
    await client.request('spec.undetach', { ...at, holder });
    expect(await holders()).toEqual([holder.level]);

    await client.request('spec.detach', { ...at, holder });
    renameSync(folder, join(root, 'moved'));
    await client.request('spec.undetach', { ...at, holder });
    expect(await holders()).toEqual([holder.level]);
    await expect(client.request('spec.undetach', { ...at, holder })).rejects.toThrow(
      'No spec folder',
    );

    await client.request('spec.detach', { ...at, holder });
    renameSync(join(root, 'moved'), folder);
    writeFileSync(index, INDEX);
  }
  expect(await holders()).toEqual([]);
  expect(written()).toBe(
    source.replace('"harnesses": {}\n', '"harnesses": {},\n    "specs": []\n'),
  );
});

test('a detach is undone after the folder was attached elsewhere', async () => {
  const { client, holders, onSession, at } = await served();
  await client.request('spec.attach', { ...at, holder: onWorkspace });
  await client.request('spec.detach', { ...at, holder: onWorkspace });
  await client.request('spec.attach', { ...at, holder: onSession });

  await client.request('spec.undetach', { ...at, holder: onWorkspace });
  expect(await holders()).toEqual(['workspace', 'session']);
});

test('the stored spelling a detach returns undoes it once the folder is gone', async () => {
  const { client, root, folder, holders, onSession, at } = await served();
  const link = join(root, 'link');
  symlinkSync(folder, link);
  await client.request('spec.attach', { ...at, holder: onSession });
  await client.request('spec.attach', { ...at, folder: link, holder: onWorkspace });

  const detached = await client.request('spec.detach', { ...at, folder: link, holder: onSession });
  expect(detached.folder).toBe(realpathSync(folder));
  renameSync(folder, join(root, 'moved'));
  await client.request('spec.undetach', { ...at, folder: detached.folder, holder: onSession });
  expect(await holders()).toEqual(['workspace', 'session']);
});
