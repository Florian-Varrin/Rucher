import { afterEach, expect, test } from 'vite-plus/test';
import { ERROR_CODES } from '@rucher/protocol';
import { connectOrSpawn } from '@rucher/protocol/node';
import { bootHost } from './bare-host.ts';

const cleanups: (() => Promise<void> | void)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

test('apply.status is served, and what needs an engine says it is not available', async () => {
  const host = await bootHost();
  cleanups.push(() => host.stop());
  const client = await connectOrSpawn({
    socketPath: host.socketPath,
    clientInfo: { name: 'test' },
  });
  cleanups.unshift(() => client.close());
  const { session } = await client.request('session.create', {
    workspace: 'shop',
    name: 'cart',
    kind: 'active',
  });

  expect(await client.request('apply.status', { session: session.id })).toEqual({ repos: [] });
  await expect(
    client.request('apply.enqueue', { session: session.id, agents: ['cart'] }),
  ).rejects.toMatchObject({ code: ERROR_CODES.NOT_SUPPORTED });
});
