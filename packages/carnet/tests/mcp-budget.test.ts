import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import { expect, test } from 'vite-plus/test';
import { createCarnetServer, INSTRUCTIONS } from '../src/mcp/index.ts';
import { makeCarnet, SESSION } from './helpers.ts';

// Claude Code keeps the server instructions and every tool definition in context on each turn of
// every session, so their size is a budget.
const INSTRUCTIONS_BUDGET = 1200;
const TOOLS_BUDGET = 21_000;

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
  expect(Buffer.byteLength(JSON.stringify(tools))).toBeLessThan(TOOLS_BUDGET);
  await client.close();
});
