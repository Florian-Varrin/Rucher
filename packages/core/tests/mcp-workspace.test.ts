import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import { expect, test } from 'vite-plus/test';
import { createWorkspace, openCarnet } from '../src/index.ts';
import { createCarnetServer } from '../../mcp/src/index.ts';
import { SESSION, tempDirectory } from './helpers.ts';

test('tools return NO_WORKSPACE from a repo of a workspace, since a repo never picks one', async () => {
  const api = tempDirectory('repo-api-');
  const env = { RUCHER_HOME: tempDirectory('home-'), CLAUDE_CODE_SESSION_ID: SESSION };
  createWorkspace('shop', { env, repos: [api] });
  const server = createCarnetServer({
    carnet: () => openCarnet({ cwd: api, env }),
    env,
    cwd: api,
    ppid: 1,
  });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const client = new Client({ name: 'test', version: '0.0.0' });
  await client.connect(clientTransport);
  const result = await client.callTool({
    name: 'agent_start',
    arguments: { name: 'login-form', task: 'Add the login form', kind: 'implement' },
  });
  expect(result.isError).toBe(true);
  expect(JSON.stringify(result.content)).toMatch(/NO_WORKSPACE/);
});
