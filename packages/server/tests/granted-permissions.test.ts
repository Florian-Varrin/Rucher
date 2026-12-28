import { afterEach, expect, test } from 'vite-plus/test';
import { Client as McpClient, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { connectOrSpawn } from '@rucher/protocol/node';
import { bootHost } from './bare-host.ts';
import type { FakeRunner } from './fake-harness.ts';

const cleanups: (() => Promise<void> | void)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

const soon = { timeout: 8_000 };

async function call(runner: FakeRunner, name: string, args: Record<string, unknown>) {
  const { url, token } = runner.opts.mcp;
  const mcp = new McpClient({ name: 'fake-agent', version: '0.0.0' });
  await mcp.connect(
    new StreamableHTTPClientTransport(new URL(url), {
      requestInit: { headers: { Authorization: `Bearer ${token}` } },
    }),
  );
  const result = await mcp.callTool({ name, arguments: args });
  await mcp.close();
  return JSON.stringify(result.content);
}

test('a permission is kept from what was typed, shown with it, and cancelled by the user', async () => {
  const host = await bootHost({});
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
  const words = 'Commit until the end of the feature';
  const allow = () => call(main(), 'job_allow', { acts: ['commit'], words });
  const main = () => host.harness.runners.findLast((runner) => !runner.opts.agent)!;
  const shown = async () => {
    const { workspaces } = await client.request('state.snapshot', {});
    return workspaces.flatMap((one) => one.sessions).find((one) => one.id === session.id)
      ?.permissions;
  };

  await client.request('chat.send', {
    session: session.id,
    target: { to: 'main' },
    text: 'Hello',
  });
  await expect.poll(() => main()?.sent.length ?? 0, soon).toBeGreaterThan(0);
  expect(await allow()).toContain('Not recorded');

  await client.request('chat.send', {
    session: session.id,
    target: { to: 'main' },
    text: `${words}.`,
  });
  await expect.poll(() => main().sent.length, soon).toBeGreaterThan(1);
  expect(await allow()).toContain('Permission given: commit in the next job');

  const [given] = (await shown())!;
  expect(given).toMatchObject({ acts: ['commit'], words });

  await client.request('permission.cancel', { session: session.id, id: given!.id });
  expect(await shown()).toBeUndefined();
  expect(await allow()).toContain('Not recorded');
});
