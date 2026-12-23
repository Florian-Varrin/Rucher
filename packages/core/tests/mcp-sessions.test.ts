import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import { beforeEach, expect, test } from 'vite-plus/test';
import type { Carnet } from '../src/index.ts';
import { createCarnetServer } from '../../mcp/src/index.ts';
import { SESSION, withSession } from './helpers.ts';

let carnet: Carnet;
let client: Client;

async function call(name: string, args: Record<string, unknown> = {}) {
  const result = await client.callTool({ name, arguments: args });
  const text = (result.content as { type: string; text?: string }[])
    .map((content) => content.text ?? '')
    .join('\n');
  return { text, isError: result.isError === true, data: result.structuredContent };
}

beforeEach(async () => {
  const made = withSession();
  carnet = made.carnet;
  const server = createCarnetServer({
    carnet,
    env: { CLAUDE_CODE_SESSION_ID: SESSION },
    cwd: made.root,
    ppid: 1,
  });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  client = new Client({ name: 'test', version: '0.0.0' });
  await client.connect(clientTransport);
});

test('session_new names, renames and refuses a name taken by another session', async () => {
  const named = await call('session_new', { name: 'shop-auth', purpose: 'Login flow' });
  expect(named.text).toBe(
    'Session named shop-auth. Ask the human to run /rename shop-auth in Claude Code so the titles match.',
  );
  expect(carnet.sessions.get(SESSION)).toMatchObject({ name: 'shop-auth', kind: 'active' });
  expect((await call('session_new', { name: 'shop-login' })).isError).toBe(false);
  expect(carnet.sessions.get(SESSION)).toMatchObject({ name: 'shop-login', purpose: 'Login flow' });

  carnet.sessions.ensure('other');
  carnet.sessions.name('other', 'shop-cart');
  const taken = await call('session_new', { name: 'shop-cart' });
  expect(taken.isError).toBe(true);
  expect(taken.text).toContain('SESSION_NAME_TAKEN');
});

test('session_list hides temporary sessions unless asked and marks the current one', async () => {
  carnet.sessions.ensure('temp');
  await call('session_new', { name: 'shop-auth' });
  expect((await call('session_list')).text).toBe('shop-auth [active, idle, recent] (current)');
  const all = await call('session_list', { include_temp: true });
  expect(all.text.split('\n')).toEqual([
    'shop-auth [active, idle, recent] (current)',
    'temp [temp, idle, recent]',
  ]);
});

test('session_archive closes a session by name, unknown names are tool errors', async () => {
  carnet.sessions.ensure('other');
  carnet.sessions.name('other', 'shop-cart');
  carnet.agents.start('other', { name: 'banner', task: 't', kind: 'plan' });
  expect((await call('session_archive', { name: 'shop-cart' })).text).toBe(
    'Session shop-cart archived',
  );
  expect(carnet.sessions.get('other')?.archivedAt).not.toBeNull();
  expect(carnet.agents.list('other')).toEqual([]);
  const unknown = await call('session_archive', { name: 'nope' });
  expect(unknown.isError).toBe(true);
  expect(unknown.text).toContain('SESSION_NOT_FOUND');
});

test('session_archive refuses a live working session, but the main may archive its own', async () => {
  carnet.sessions.ensure('other');
  carnet.sessions.name('other', 'shop-cart');
  carnet.sessions.setStatus('other', 'running');
  carnet.turn.start('other');
  const refused = await call('session_archive', { name: 'shop-cart' });
  expect(refused.isError).toBe(true);
  expect(refused.text).toContain('SESSION_NOT_IDLE');

  await call('session_new', { name: 'shop-auth' });
  carnet.sessions.setStatus(SESSION, 'running');
  carnet.turn.start(SESSION);
  expect((await call('session_archive', { name: 'shop-auth' })).text).toBe(
    'Session shop-auth archived',
  );
});

test('session_resume_info gives the state, last events and resume command', async () => {
  carnet.sessions.ensure('other');
  carnet.sessions.name('other', 'shop-cart', 'Cart page');
  carnet.agents.start('other', { name: 'banner', task: 'Add banner', kind: 'plan' });
  const info = await call('session_resume_info', { name: 'shop-cart' });
  expect(info.text).toContain('Rucher session shop-cart (Cart page)');
  expect(info.text).toContain('⏳ [pl] banner');
  expect(info.text).toMatch(/Last events\n {2}\d\d:\d\d {2}started {2}banner {2}Add banner/);
  expect(info.text.endsWith('Resume with: rucher resume shop-cart --ws test-workspace')).toBe(true);
  const own = await call('session_resume_info');
  expect(own.text).toContain(`Resume with: rucher resume ${SESSION} --ws test-workspace`);
});

test('log_read returns the last events oldest first', async () => {
  expect((await call('log_read')).text).toBe('no events yet');
  for (let index = 0; index < 3; index++)
    carnet.events.log(SESSION, { type: 'tested', note: `n${index}` });
  const read = await call('log_read', { limit: 2 });
  expect(read.text).toMatch(/^\d\d:\d\d {2}tested {2}n1\n\d\d:\d\d {2}tested {2}n2$/);
  expect((await call('log_read', { limit: 0 })).isError).toBe(true);
});

test('a write tool refuses a session argument instead of writing to the current session', async () => {
  carnet.sessions.ensure('other');
  carnet.sessions.name('other', 'shop-cart');
  carnet.agents.start('other', { name: 'banner', task: 't', kind: 'plan' });
  carnet.agents.start(SESSION, { name: 'banner', task: 't', kind: 'plan' });
  const refused = await call('agent_drop', { name: 'banner', session: 'shop-cart' });
  expect(refused.isError).toBe(true);
  expect(refused.text).toContain('INVALID_INPUT');
  expect(carnet.agents.list(SESSION)).toHaveLength(1);
  expect(carnet.agents.list('other')).toHaveLength(1);
  expect((await call('agent_list', { session: 'shop-cart' })).isError).toBe(false);
});

test('a read of a named session works when the calling session cannot be resolved', async () => {
  const made = withSession();
  made.carnet.sessions.name(SESSION, 'shop-cart');
  const server = createCarnetServer({ carnet: made.carnet, env: {}, cwd: made.root, ppid: 1 });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const other = new Client({ name: 'test', version: '0.0.0' });
  await other.connect(clientTransport);
  const result = await other.callTool({ name: 'log_read', arguments: { session: 'shop-cart' } });
  expect(result.isError).not.toBe(true);
  const unnamed = await other.callTool({ name: 'log_read', arguments: {} });
  expect(unnamed.isError).toBe(true);
});
