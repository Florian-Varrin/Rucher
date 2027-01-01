import { mkdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, expect, test } from 'vite-plus/test';
import { createWorkspace, dropWorkspace } from '@rucher/core';
import { connectOrSpawn } from '@rucher/protocol/node';
import { rucherPaths } from '@rucher/system';
import { bootHost } from './bare-host.ts';
import { LONG } from '../../system/tests/patience.ts';

const cleanups: (() => Promise<void> | void)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function served(prepare?: (env: NodeJS.ProcessEnv) => void) {
  const host = await bootHost(undefined, {});
  prepare?.(host.env);
  if (prepare) await host.restart();
  cleanups.push(() => host.stop());
  const client = await connectOrSpawn({
    socketPath: host.socketPath,
    clientInfo: { name: 'test' },
  });
  cleanups.unshift(() => client.close());
  const changed: (string | null)[] = [];
  client.on('settings.changed', (event) => changed.push(event.workspace));
  await client.request('state.subscribe', {});
  return { host, client, changed, config: rucherPaths(host.env).config };
}

async function savedThenEdited(
  client: Awaited<ReturnType<typeof connectOrSpawn>>,
  changed: (string | null)[],
  set: { workspace?: string; key: string; value: unknown },
  edit: () => void,
  workspace: string | null,
) {
  await client.request('settings.set', set);
  await expect.poll(() => changed.length, LONG).toBeGreaterThan(0);
  const afterSave = changed.length;
  edit();
  await expect.poll(() => changed.slice(afterSave), LONG).toContain(workspace);
}

test('a hand edit after settings.set is noticed on the global file', async () => {
  const { client, changed, config } = await served();
  const file = join(config, 'config.json');
  await savedThenEdited(
    client,
    changed,
    { key: 'deliver.level', value: 'apply' },
    () => writeFileSync(file, '{ broken'),
    null,
  );
  const page = await client.request('settings.list', {});
  expect(page.file.broken?.message).toMatch(/config\.json/);
});

test('a hand edit after settings.set is noticed on a workspace file', async () => {
  const { client, changed, host } = await served();
  const file = join(rucherPaths(host.env).config, 'workspaces', 'shop', 'workspace.json');
  await savedThenEdited(
    client,
    changed,
    { workspace: 'shop', key: 'deliver.level', value: 'apply' },
    () => writeFileSync(file, '{ broken'),
    'shop',
  );
  const page = await client.request('settings.list', { workspace: 'shop' });
  expect(page.file.broken?.message).toMatch(/workspace\.json/);
});

test('a hand edit of a linked config file is noticed after settings.set', async () => {
  const real = { path: '' };
  const { client, changed } = await served((env) => {
    const config = rucherPaths(env).config;
    mkdirSync(config, { recursive: true });
    real.path = join(env.RUCHER_HOME!, 'linked-config.json');
    writeFileSync(real.path, '{}\n');
    symlinkSync(real.path, join(config, 'config.json'));
  });
  await savedThenEdited(
    client,
    changed,
    { key: 'deliver.level', value: 'apply' },
    () => writeFileSync(real.path, '{ broken'),
    null,
  );
  expect(readFileSync(real.path, 'utf8')).toBe('{ broken');
});

test('a workspace added later is watched after settings.set', async () => {
  const { client, changed, host } = await served();
  createWorkspace('blog', { repos: [], env: host.env });
  const file = join(rucherPaths(host.env).config, 'workspaces', 'blog', 'workspace.json');
  await savedThenEdited(
    client,
    changed,
    { workspace: 'blog', key: 'deliver.level', value: 'apply' },
    () => writeFileSync(file, '{ broken'),
    'blog',
  );
});

test('a hand edit of a profile is noticed', async () => {
  const { changed, config } = await served();
  const folder = join(config, 'profiles');
  mkdirSync(folder, { recursive: true });
  await expect.poll(() => changed.length, LONG).toBeGreaterThan(0);
  const afterCreate = changed.length;
  writeFileSync(join(folder, 'calm.md'), '---\nextends: assist\n---\n');
  await expect.poll(() => changed.slice(afterCreate), LONG).toContain(null);
});

test('a workspace made again under the same name is watched', async () => {
  const { client, changed, host } = await served();
  dropWorkspace('shop', { env: host.env });
  await expect.poll(() => changed.length, LONG).toBeGreaterThan(0);
  createWorkspace('shop', { repos: [], env: host.env });
  const file = join(rucherPaths(host.env).config, 'workspaces', 'shop', 'workspace.json');
  await savedThenEdited(
    client,
    changed,
    { workspace: 'shop', key: 'deliver.level', value: 'apply' },
    () => writeFileSync(file, '{ broken'),
    'shop',
  );
});

test('a renamed workspace no longer reports its old name', async () => {
  const { client, changed, host } = await served();
  const workspaces = join(rucherPaths(host.env).config, 'workspaces');
  renameSync(join(workspaces, 'shop'), join(workspaces, 'shop2'));
  await expect.poll(() => changed.length, LONG).toBeGreaterThan(0);
  const file = join(workspaces, 'shop2', 'workspace.json');
  await client.request('settings.set', {
    workspace: 'shop2',
    key: 'deliver.level',
    value: 'apply',
  });
  await expect.poll(() => changed.includes('shop2'), LONG).toBe(true);
  const afterSave = changed.length;
  writeFileSync(file, '{ broken');
  await expect.poll(() => changed.slice(afterSave), LONG).toContain('shop2');
  expect(changed.slice(afterSave)).not.toContain('shop');
});

test('a workspace whose folder is a link is watched', async () => {
  const { client, changed, host } = await served();
  const definition = join(rucherPaths(host.env).config, 'workspaces', 'shop');
  const real = join(host.env.RUCHER_HOME!, 'shop-definition');
  rmSync(real, { recursive: true, force: true });
  renameSync(definition, real);
  symlinkSync(real, definition);
  await savedThenEdited(
    client,
    changed,
    { workspace: 'shop', key: 'deliver.level', value: 'apply' },
    () => writeFileSync(join(real, 'workspace.json'), '{ broken'),
    'shop',
  );
});
