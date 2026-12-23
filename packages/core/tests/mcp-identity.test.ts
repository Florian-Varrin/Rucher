import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import { expect, test } from 'vite-plus/test';
import type { CallerIdentity, Carnet } from '../src/index.ts';
import { createCarnetServer } from '../../mcp/src/index.ts';
import { makeCarnet, SESSION } from './helpers.ts';

const CHILD = '7d1e0f42-5b6a-4c3d-9e8f-0a1b2c3d4e5f';
const UNKNOWN = '1f2e3d4c-5b6a-4978-8695-a4b3c2d1e0f9';

async function connect(
  carnet: Carnet,
  env: NodeJS.ProcessEnv,
  cwd: string,
  identity?: CallerIdentity,
  mode?: 'server',
) {
  const server = createCarnetServer({ carnet, env, cwd, ppid: 1, identity, mode });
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
  const identity = { session: SESSION, agent: agent.id };
  return { carnet, root, identity, env: {} };
}

test('a bound agent acts as itself with no hook row', async () => {
  const { carnet, root, env, identity } = boundAgent();
  const call = await connect(carnet, env, root, identity);
  expect((await call('agent_brief', { name: 'banner' })).isError).toBe(false);
  expect((await call('agent_update', { name: 'banner', status: 'running' })).isError).toBe(false);
  expect((await call('log_read')).isError).toBe(false);
  const report = join(root, 'banner.md');
  writeFileSync(report, '# banner\n');
  expect((await call('agent_done', { name: 'banner', report_path: report })).text).toContain(
    'banner',
  );
  expect(carnet.agents.require(SESSION, 'banner').status).toBe('review');
});

test('a bound agent cannot act for another agent nor call main tools', async () => {
  const { carnet, root, env, identity } = boundAgent();
  carnet.agents.start(SESSION, { name: 'other', task: 't', kind: 'research' });
  const call = await connect(carnet, env, root, identity);
  const other = await call('agent_done', { name: 'other', report_path: '/tmp/o.md' });
  expect(other.isError).toBe(true);
  expect(other.text).toMatch(/^AGENT_BOUND:/);
  const start = await call('agent_start', { name: 'more', task: 't', kind: 'research' });
  expect(start.text).toMatch(/^AGENT_BOUND:/);
  expect(carnet.agents.get(SESSION, 'more')).toBeUndefined();
  expect((await call('table_set', { text: 'x' })).text).toMatch(/^AGENT_BOUND:/);
});

test('a main token cannot call an agent tool', async () => {
  const { carnet, root } = makeCarnet();
  carnet.sessions.ensure(SESSION, root);
  carnet.agents.start(SESSION, { name: 'banner', task: 't', kind: 'research' });
  const call = await connect(carnet, {}, root, { session: SESSION, agent: null }, 'server');
  expect((await call('pass_to_session', { name: 'banner', text: 'hello' })).text).toMatch(
    /^AGENT_BOUND:/,
  );
  expect((await call('agent_brief', { name: 'banner' })).text).toMatch(/^AGENT_BOUND:/);
});

test('an agent id that is not an open agent of the session is refused', async () => {
  const { carnet, root, env, identity } = boundAgent();
  const wrongSession = await connect(carnet, env, root, { ...identity, session: CHILD });
  expect((await wrongSession('agent_brief', { name: 'banner' })).text).toMatch(/^AGENT_BOUND:/);
  carnet.agents.drop(SESSION, 'banner');
  const closed = await connect(carnet, env, root, identity);
  expect((await closed('agent_brief', { name: 'banner' })).text).toMatch(/^AGENT_BOUND:/);
});

test('a bound agent reads only its own session', async () => {
  const { carnet, root, env, identity } = boundAgent();
  carnet.sessions.name(SESSION, 'mine');
  carnet.sessions.ensure(CHILD, root);
  const call = await connect(carnet, env, root, identity);
  expect((await call('log_read', { session: SESSION })).isError).toBe(false);
  expect((await call('agent_list', { session: 'mine' })).isError).toBe(false);
  expect((await call('log_read', { session: CHILD })).text).toMatch(/^AGENT_BOUND:/);
  const unknown = await call('log_read', { session: UNKNOWN });
  expect(unknown.text).toMatch(/^SESSION_NOT_FOUND:/);
  expect(carnet.sessions.get(UNKNOWN)).toBeUndefined();
});

test('a main identity reads another session but never an unknown full id', async () => {
  const { carnet, root } = makeCarnet();
  carnet.sessions.ensure(SESSION, root);
  carnet.sessions.ensure(CHILD, root);
  const call = await connect(carnet, {}, root, { session: SESSION, agent: null });
  expect((await call('log_read', { session: CHILD })).isError).toBe(false);
  expect((await call('log_read', { session: UNKNOWN })).text).toMatch(/^SESSION_NOT_FOUND:/);
  expect(carnet.sessions.get(UNKNOWN)).toBeUndefined();
});

test('a bound agent cannot journal as someone else', async () => {
  const { carnet, root, env, identity } = boundAgent();
  carnet.agents.start(SESSION, { name: 'other', task: 't', kind: 'research' });
  const call = await connect(carnet, env, root, identity);

  const logged = await call('log_event', { type: 'committed', agent: 'other', commit: 'abc123' });
  expect(logged.isError).toBe(true);
  expect(logged.text).toMatch(/^AGENT_BOUND:/);
  expect(carnet.events.read(SESSION).some((event) => event.type === 'committed')).toBe(false);

  const dropped = await call('log_event', { type: 'dropped', agent: 'other' });
  expect(dropped.text).toMatch(/^AGENT_BOUND:/);
  const promoted = await call('log_event', { type: 'promoted', agent: 'other' });
  expect(promoted.text).toMatch(/^AGENT_BOUND:/);
  expect(
    carnet.events
      .read(SESSION)
      .some((event) => event.agent === 'other' && event.type !== 'started'),
  ).toBe(false);

  expect(
    (await call('log_event', { type: 'committed', agent: 'banner', commit: 'def456' })).isError,
  ).toBe(false);
  expect(
    carnet.events
      .read(SESSION)
      .some((event) => event.agent === 'banner' && event.type === 'committed'),
  ).toBe(true);

  expect((await call('log_event', { type: 'tested' })).isError).toBe(false);
  expect(carnet.events.read(SESSION).find((event) => event.type === 'tested')).toMatchObject({
    agent: 'banner',
  });
});

test('without a bound agent, the journal keeps the named agent', async () => {
  const { carnet, root } = makeCarnet();
  carnet.sessions.ensure(SESSION, root);
  carnet.agents.start(SESSION, { name: 'other', task: 't', kind: 'research' });
  const call = await connect(carnet, { CLAUDE_CODE_SESSION_ID: SESSION }, root);
  expect((await call('log_event', { type: 'promoted', agent: 'other' })).isError).toBe(false);
  expect(
    carnet.events
      .read(SESSION)
      .some((event) => event.agent === 'other' && event.type === 'promoted'),
  ).toBe(true);
  expect((await call('log_event', { type: 'tested' })).isError).toBe(false);
  expect(carnet.events.read(SESSION).find((event) => event.type === 'tested')?.agent).toBeNull();
});

test('a main identity resolves its session and keeps the main tools', async () => {
  const { carnet, root } = makeCarnet();
  carnet.sessions.ensure(SESSION, root);
  const call = await connect(carnet, { CLAUDE_CODE_SESSION_ID: CHILD }, root, {
    session: SESSION,
    agent: null,
  });
  expect((await call('table_set', { text: 'From the server' })).isError).toBe(false);
  expect(carnet.table.get(SESSION)?.text).toBe('From the server');
});

test('without an identity, an inherited RUCHER_SESSION_ID is ignored', async () => {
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
