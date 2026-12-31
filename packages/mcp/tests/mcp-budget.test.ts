import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import { expect, test } from 'vite-plus/test';
import { INSTRUCTIONS, SERVER_INSTRUCTIONS } from '@rucher/core';
import { createCarnetServer } from '../src/index.ts';
import { makeCarnet, SESSION } from '../../core/tests/helpers.ts';

// Claude Code keeps the server instructions and every tool definition in context on each turn of
// every session, so their size is a budget.
const INSTRUCTIONS_BUDGET = 1200;
const TOOLS_BUDGET = 17_000;
const READS_OF_OTHER_SESSIONS = [
  'agent_inject',
  'agent_list',
  'agent_questions',
  'agent_report',
  'log_read',
  'review_findings',
];

test('the MCP instructions and tool definitions stay within their token budget', async () => {
  const { carnet, root } = makeCarnet();
  const server = createCarnetServer({
    carnet,
    env: { CLAUDE_CODE_SESSION_ID: SESSION },
    cwd: root,
    ppid: 1,
  });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const client = new Client({ name: 'budget', version: '0.0.0' });
  await client.connect(clientTransport);
  const { tools } = await client.listTools();
  expect(Buffer.byteLength(INSTRUCTIONS)).toBeLessThan(INSTRUCTIONS_BUDGET);
  const listed = JSON.stringify(tools);
  expect(Buffer.byteLength(listed)).toBeLessThan(TOOLS_BUDGET);
  expect(listed).not.toContain('$schema');
  expect(listed).not.toContain(String(Number.MAX_SAFE_INTEGER));
  const withSession = tools
    .filter((tool) => 'session' in (tool.inputSchema.properties ?? {}))
    .map((tool) => tool.name)
    .sort();
  expect(withSession).toEqual(READS_OF_OTHER_SESSIONS);
  await client.close();
});

// Server mode adds the launch tools; their definitions sit just under this cap.
const SERVER_TOOLS_BUDGET = 29_000;

test('the server MCP instructions and tool definitions stay within their token budget', async () => {
  const { carnet, root } = makeCarnet();
  const server = createCarnetServer({
    carnet,
    env: { CLAUDE_CODE_SESSION_ID: SESSION },
    cwd: root,
    ppid: 1,
    mode: 'server',
  });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const client = new Client({ name: 'budget', version: '0.0.0' });
  await client.connect(clientTransport);
  const { tools } = await client.listTools();
  expect(Buffer.byteLength(SERVER_INSTRUCTIONS)).toBeLessThan(4096);
  expect(Buffer.byteLength(JSON.stringify(tools))).toBeLessThan(SERVER_TOOLS_BUDGET);
  await client.close();
});

test('the question tool fits with the server tools', async () => {
  const { carnet, root } = makeCarnet();
  const server = createCarnetServer({
    carnet,
    env: { CLAUDE_CODE_SESSION_ID: SESSION },
    cwd: root,
    ppid: 1,
    mode: 'server',
    asks: true,
  });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const client = new Client({ name: 'budget', version: '0.0.0' });
  await client.connect(clientTransport);
  const { tools } = await client.listTools();
  expect(tools.map((tool) => tool.name)).toContain('question_ask');
  expect(Buffer.byteLength(JSON.stringify(tools))).toBeLessThan(SERVER_TOOLS_BUDGET);
  await client.close();
});
