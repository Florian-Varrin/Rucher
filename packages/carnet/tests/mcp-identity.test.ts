import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import { expect, test } from 'vite-plus/test';
import type { Carnet } from '../src/index.ts';
import { createCarnetServer } from '../src/mcp/index.ts';
import { makeCarnet, SESSION } from './helpers.ts';

const CHILD = '7d1e0f42-5b6a-4c3d-9e8f-0a1b2c3d4e5f';

async function connect(carnet: Carnet, env: NodeJS.ProcessEnv, cwd: string) {
  const server = createCarnetServer({ carnet, env, cwd, ppid: 1 });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const client = new Client({ name: 'test', version: '0.0.0' });
  await client.connect(clientTransport);
  return async (name: string, args: Record<string, unknown> = {}) => {
    const result = await client.callTool({ name, arguments: args });
    const text = (result.content as { text?: string }[]).map((part) => part.text ?? '').join('');
    return { text, isError: result.isError === true };
  };
}

function boundAgent() {
  const { carnet, root } = makeCarnet();
  carnet.sessions.ensure(SESSION, root);
  const agent = carnet.agents.start(SESSION, { name: 'banner', task: 't', kind: 'research' });
  const env = { RUCHER_SESSION_ID: SESSION, RUCHER_AGENT_ID: String(agent.id) };
  return { carnet, root, env };
}

test('a bound agent acts as itself with no hook row', async () => {
  const { carnet, root, env } = boundAgent();
  const call = await connect(carnet, env, root);
  expect((await call('agent_brief', { name: 'banner' })).isError).toBe(false);
  expect((await call('agent_update', { name: 'banner', status: 'running' })).isError).toBe(false);
  expect((await call('note_list')).isError).toBe(false);
  const report = join(root, 'banner.md');
  writeFileSync(report, '# banner\n');
  expect((await call('agent_done', { name: 'banner', report_path: report })).text).toContain(
    'banner',
  );
  expect(carnet.agents.require(SESSION, 'banner').status).toBe('review');
});

test('a bound agent cannot act for another agent nor call main tools', async () => {
  const { carnet, root, env } = boundAgent();
  carnet.agents.start(SESSION, { name: 'other', task: 't', kind: 'research' });
  const call = await connect(carnet, env, root);
  const other = await call('agent_done', { name: 'other', report_path: '/tmp/o.md' });
  expect(other.isError).toBe(true);
  expect(other.text).toMatch(/^AGENT_BOUND:/);
  const start = await call('agent_start', { name: 'more', task: 't', kind: 'research' });
  expect(start.text).toMatch(/^AGENT_BOUND:/);
  expect(carnet.agents.get(SESSION, 'more')).toBeUndefined();
  expect((await call('table_set', { text: 'x' })).text).toMatch(/^AGENT_BOUND:/);
});

test('an agent id that is not an open agent of the session is refused', async () => {
  const { carnet, root, env } = boundAgent();
  const wrongSession = await connect(carnet, { ...env, RUCHER_SESSION_ID: CHILD }, root);
  expect((await wrongSession('agent_brief', { name: 'banner' })).text).toMatch(/^AGENT_BOUND:/);
  carnet.agents.drop(SESSION, 'banner');
  const closed = await connect(carnet, env, root);
  expect((await closed('agent_brief', { name: 'banner' })).text).toMatch(/^AGENT_BOUND:/);
});

test('without RUCHER_AGENT_ID, an inherited RUCHER_SESSION_ID is ignored', async () => {
  const { carnet, root } = makeCarnet();
  carnet.sessions.ensure(SESSION, root);
  const call = await connect(
    carnet,
    { RUCHER_SESSION_ID: SESSION, CLAUDE_CODE_SESSION_ID: CHILD },
    root,
  );
  expect((await call('table_set', { text: 'In the fork' })).isError).toBe(false);
  expect(carnet.table.get(CHILD)?.text).toBe('In the fork');
  expect(carnet.table.get(SESSION)).toBeUndefined();
});
