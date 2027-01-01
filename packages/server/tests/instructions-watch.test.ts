import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, expect, test } from 'vite-plus/test';
import { createWorkspace, removeWorkspaceRepo } from '@rucher/core';
import { connectOrSpawn } from '@rucher/protocol/node';
import { rucherPaths } from '@rucher/system';
import { bootHost } from './bare-host.ts';
import { LONG } from '../../system/tests/patience.ts';

const cleanups: (() => Promise<void> | void)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function served() {
  const host = await bootHost(undefined, {});
  cleanups.push(() => host.stop());
  const client = await connectOrSpawn({
    socketPath: host.socketPath,
    clientInfo: { name: 'test' },
  });
  cleanups.unshift(() => client.close());
  const changed: (string | null)[] = [];
  const settings: (string | null)[] = [];
  client.on('instructions.changed', (event) => changed.push(event.workspace));
  client.on('settings.changed', (event) => settings.push(event.workspace));
  await client.request('state.subscribe', {});
  return { host, client, changed, settings, config: rucherPaths(host.env).config };
}

test('saving a rule writes the file, and a hand edit is noticed', async () => {
  const { client, changed, config } = await served();
  mkdirSync(join(config, 'rules'), { recursive: true });
  const saved = await client.request('instructions.save', {
    id: 'rules/plan.md',
    text: 'Plan first\n',
  });
  expect(readFileSync(saved.path, 'utf8')).toBe('Plan first\n');
  await expect.poll(() => changed.length, LONG).toBeGreaterThan(0);
  const afterSave = changed.length;
  writeFileSync(saved.path, 'Plan by hand\n');
  await expect.poll(() => changed.slice(afterSave), LONG).toContain(null);
  expect((await client.request('instructions.show', { id: 'rules/plan.md' })).text).toBe(
    'Plan by hand\n',
  );
});

test('a workspace AGENTS.md changed by hand is noticed', async () => {
  const { client, changed, config } = await served();
  const file = join(config, 'workspaces', 'shop', 'AGENTS.md');
  writeFileSync(file, 'Shop by hand\n');
  await expect.poll(() => changed, LONG).toContain('shop');
  expect(
    (await client.request('instructions.show', { workspace: 'shop', id: 'AGENTS.md' })).text,
  ).toBe('Shop by hand\n');
});

test('a lockfile at a repo root does not announce instructions', async () => {
  const { host, changed, settings } = await served();
  const repo = join(host.root, 'repos', 'shop-api');
  writeFileSync(join(repo, 'AGENTS.md'), 'Repo rules\n');
  await expect.poll(() => changed, LONG).toContain('shop');
  const afterRules = changed.length;
  const afterSettings = settings.length;
  writeFileSync(join(repo, 'pnpm-lock.yaml'), 'lock\n');
  await new Promise((resolve) => setTimeout(resolve, 400));
  expect(changed.slice(afterRules)).toEqual([]);
  expect(settings.slice(afterSettings)).toEqual([]);
  writeFileSync(join(repo, 'AGENTS.md'), 'Repo rules again\n');
  await expect.poll(() => changed.slice(afterRules), LONG).toContain('shop');
});

test('a shared repo notifies every workspace, and a removed repo drops its watcher', async () => {
  const { host, changed, config } = await served();
  const repo = join(host.root, 'repos', 'shop-api');
  createWorkspace('blog', { repos: [repo], env: host.env });
  await new Promise((resolve) => setTimeout(resolve, 400));
  writeFileSync(join(config, 'workspaces', 'blog', 'AGENTS.md'), 'Blog\n');
  await expect.poll(() => changed, LONG).toContain('blog');
  changed.length = 0;
  writeFileSync(join(repo, 'AGENTS.md'), 'Shared\n');
  await expect
    .poll(() => [...changed].sort((a, b) => String(a).localeCompare(String(b))), LONG)
    .toEqual(['blog', 'shop']);
  removeWorkspaceRepo('shop', repo, host.env);
  await expect.poll(() => changed, LONG).toContain('shop');
  await new Promise((resolve) => setTimeout(resolve, 400));
  const afterDrop = changed.length;
  writeFileSync(join(repo, 'AGENTS.md'), 'Shared again\n');
  await expect.poll(() => changed.slice(afterDrop), LONG).toContain('blog');
  expect(changed.slice(afterDrop)).not.toContain('shop');
});
