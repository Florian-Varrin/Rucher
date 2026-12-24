import { parseConfig } from '@rucher/config';
import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import { join } from 'node:path';
import { beforeEach, expect, test } from 'vite-plus/test';
import type { Carnet } from '../src/index.ts';
import { createCarnetServer } from '../../mcp/src/index.ts';
import { sessionLabel, worktreeCommand, worktreeSuffix } from '../src/code/worktree-name.ts';
import { makeCarnet, SESSION } from './helpers.ts';

let carnet: Carnet;
let root: string;
let client: Client;

async function call(name: string, args: Record<string, unknown> = {}) {
  const result = await client.callTool({ name, arguments: args });
  return (result.content as { text?: string }[]).map((content) => content.text ?? '').join('\n');
}

beforeEach(async () => {
  ({ carnet, root } = makeCarnet());
  const server = createCarnetServer({
    carnet,
    env: { CLAUDE_CODE_SESSION_ID: SESSION },
    cwd: root,
    ppid: 1,
  });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  client = new Client({ name: 'test', version: '0.0.0' });
  await client.connect(clientTransport);
});

test('the command nests the branch under the prefix and the folder under the run directory', () => {
  expect(
    worktreeCommand({
      prefix: 'rucher/',
      label: 'shop',
      name: 'cart',
      suffix: 'k3x9',
      runDirectory: '/run/ws',
      base: 'abc1234',
    }),
  ).toBe('git worktree add -b rucher/shop/cart-k3x9 /run/ws/worktrees/shop/cart-k3x9 abc1234');
  expect(worktreeCommand({ prefix: 'ai/', label: 's', name: 'x', suffix: 'aaaa' })).toBe(
    'git worktree add -b ai/s/x-aaaa <scratchpad>/worktrees/s/x-aaaa <base>',
  );
});

test('a session is labelled by its name, else by the start of its id', () => {
  expect(sessionLabel({ id: SESSION, name: 'shop auth' })).toBe('shop-auth');
  expect(sessionLabel({ id: SESSION, name: null })).toBe('0360889d');
  expect(sessionLabel({ id: SESSION, name: '..' })).toBe('0360889d');
  expect(worktreeSuffix()).toMatch(/^[a-z0-9]{4}$/);
});

test('branches.prefix is a ref path ending with a slash', () => {
  expect(parseConfig({ branches: { prefix: 'ai/agents/' } }, 'test').get('branches.prefix')).toBe(
    'ai/agents/',
  );
  for (const prefix of ['rucher', 'a b/', '.x/', 'x..y/', 'x.lock/', '/']) {
    expect(() => parseConfig({ branches: { prefix } }, 'test')).toThrow('branches.prefix');
  }
});

test('agent_start without a worktree gives the command to create it', async () => {
  const text = await call('agent_start', {
    name: 'cart',
    task: 't',
    kind: 'implement',
    base_commit: 'abc1234',
  });
  expect(text).toContain('ISOLATION_REQUIRED');
  const label = sessionLabel(carnet.sessions.require(SESSION));
  const leaf = `cart-[a-z0-9]{4}`;
  expect(text).toMatch(
    new RegExp(
      `git worktree add -b rucher/${label}/${leaf} ${join(carnet.workspace!.runDirectory, 'worktrees', label, leaf)} abc1234`,
    ),
  );
  expect(carnet.agents.get(SESSION, 'cart')).toBeUndefined();
});

test('a promotion into a worktree kind needs a worktree or false', async () => {
  await call('agent_start', { name: 'look', task: 't', kind: 'research', sandbox: 'sandboxes/l' });
  const refused = await call('agent_promote', { name: 'look', kind: 'implement' });
  expect(refused).toContain('ISOLATION_REQUIRED');
  expect(refused).toMatch(/git worktree add -b rucher\/\S+\/look-[a-z0-9]{4} /);
  expect(carnet.agents.get(SESSION, 'look')).toMatchObject({
    kind: 'research',
    sandbox: expect.stringContaining('sandboxes'),
  });
  expect(
    await call('agent_promote', { name: 'look', kind: 'implement', isolated: false }),
  ).toContain('promoted to implement');
  expect(carnet.agents.get(SESSION, 'look')).toMatchObject({
    kind: 'implement',
    isolatedSpace: null,
  });
});

test('a worktree given by path is kept as is', async () => {
  await call('agent_start', { name: 'old', task: 't', kind: 'implement', isolated: '/tmp/wt/old' });
  expect(carnet.agents.get(SESSION, 'old')?.isolatedSpace).toBe('/tmp/wt/old');
});

test('an interactive main still passing worktree is refused and nothing changes', async () => {
  await call('agent_start', { name: 'look', task: 't', kind: 'research' });
  const refused = 'INVALID_INPUT: worktree is now isolated';
  expect(
    await call('agent_start', { name: 'old', task: 't', kind: 'free', worktree: '/tmp/wt/old' }),
  ).toBe(refused);
  expect(
    await call('agent_promote', { name: 'look', kind: 'implement', worktree: '/tmp/wt/look' }),
  ).toBe(refused);
  expect(carnet.agents.get(SESSION, 'old')).toBeUndefined();
  expect(carnet.agents.get(SESSION, 'look')?.kind).toBe('research');
});
