import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { expect, test } from 'vite-plus/test';
import { type AgentRuntime, type CallerIdentity, registerRucherQuestions } from '@rucher/core';
import { createHttpHandler } from '../src/index.ts';
import { makeCarnet, SESSION } from '../../core/tests/helpers.ts';

const OTHER = '7d1e0f42-5b6a-4c3d-9e8f-0a1b2c3d4e5f';
const UNKNOWN = '1f2e3d4c-5b6a-4978-8695-a4b3c2d1e0f9';

function served() {
  const { carnet, root } = makeCarnet();
  carnet.sessions.ensure(SESSION, root);
  const banner = carnet.agents.start(SESSION, { name: 'banner', task: 't', kind: 'research' });
  carnet.agents.start(SESSION, { name: 'other', task: 't', kind: 'research' });
  const tokens = new Map<string, CallerIdentity>([
    ['main-token', { session: SESSION, agent: null }],
    ['banner-token', { session: SESSION, agent: banner.id }],
  ]);
  const handler = createHttpHandler({
    carnetOf: () => carnet,
    identify: (token) => tokens.get(token),
  });
  const fetch = (input: string | URL | Request, init?: RequestInit) =>
    handler.fetch(new Request(input, init));
  return { carnet, root, fetch };
}

async function connect(fetch: typeof globalThis.fetch, token: string) {
  const transport = new StreamableHTTPClientTransport(new URL('http://127.0.0.1/mcp'), {
    fetch,
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
  });
  const client = new Client({ name: 'test', version: '0.0.0' });
  await client.connect(transport);
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const result = await client.callTool({ name, arguments: args });
    return (result.content as { text?: string }[]).map((part) => part.text ?? '').join('');
  };
  return { client, call };
}

test('each token acts as its own caller; another agent and main tools are refused', async () => {
  const { carnet, fetch } = served();
  const main = await connect(fetch, 'main-token');
  expect(await main.call('table_set', { text: 'From the server' })).not.toMatch(/^[A-Z_]+:/);
  expect(carnet.table.get(SESSION)?.text).toBe('From the server');
  const agent = await connect(fetch, 'banner-token');
  expect(await agent.call('agent_update', { name: 'other', status: 'running' })).toMatch(
    /^AGENT_BOUND:/,
  );
  expect(await agent.call('table_set', { text: 'x' })).toMatch(/^AGENT_BOUND:/);
  expect(await agent.call('agent_update', { name: 'banner', status: 'running' })).not.toMatch(
    /^AGENT_BOUND:/,
  );
  await main.client.close();
  await agent.client.close();
});

test('an agent token refuses another session; no token creates one', async () => {
  const { carnet, root, fetch } = served();
  carnet.sessions.ensure(OTHER, root);
  const main = await connect(fetch, 'main-token');
  const agent = await connect(fetch, 'banner-token');
  expect(await main.call('log_read', { session: OTHER })).not.toMatch(/^[A-Z_]+:/);
  expect(await agent.call('log_read', { session: SESSION })).not.toMatch(/^[A-Z_]+:/);
  expect(await agent.call('log_read', { session: OTHER })).toMatch(/^AGENT_BOUND:/);
  for (const { call } of [main, agent]) {
    expect(await call('log_read', { session: UNKNOWN })).toMatch(/^SESSION_NOT_FOUND:/);
  }
  expect(carnet.sessions.get(UNKNOWN)).toBeUndefined();
  await main.client.close();
  await agent.client.close();
});

test('the server mode hides the tool that registers a harness subagent', async () => {
  const { fetch } = served();
  const { client } = await connect(fetch, 'main-token');
  const names = (await client.listTools()).tools.map((tool) => tool.name);
  expect(names).toContain('table_set');
  expect(names).toContain('agent_create');
  expect(names).not.toContain('agent_start');
  await client.close();
});

test('a request without a known token gets 401', async () => {
  const { fetch } = served();
  const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
  const headers = { 'content-type': 'application/json', accept: 'application/json' };
  expect((await fetch('http://127.0.0.1/mcp', { method: 'POST', body, headers })).status).toBe(401);
  const wrong = { ...headers, Authorization: 'Bearer nope' };
  expect(
    (await fetch('http://127.0.0.1/mcp', { method: 'POST', body, headers: wrong })).status,
  ).toBe(401);
});

test('a call waiting on a person reports progress, so its client keeps waiting', async () => {
  const { carnet } = served();
  const handler = createHttpHandler({
    carnetOf: () => {
      carnet.db.prepare("UPDATE sessions SET harness = 'grok-build' WHERE id = ?").run(SESSION);
      return carnet;
    },
    identify: () => ({ session: SESSION, agent: null }),
    progressMs: 50,
    runtime: {
      ask: () => ({
        answer: new Promise((resolve) => setTimeout(() => resolve({ text: 'answered' }), 600)),
        dropped: () => {},
      }),
    } as unknown as AgentRuntime,
  });
  registerRucherQuestions('grok-build');
  const { client } = await connect(
    (input, init) => handler.fetch(new Request(input, init)),
    'main-token',
  );
  const result = await client.callTool(
    { name: 'question_ask', arguments: { questions: [{ question: 'Which one?' }] } },
    { timeout: 300, resetTimeoutOnProgress: true, onprogress: () => {} },
  );
  expect(result.content).toEqual([{ type: 'text', text: 'answered' }]);
  await client.close();
});
