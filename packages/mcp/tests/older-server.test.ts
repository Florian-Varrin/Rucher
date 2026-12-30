import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, test } from 'vite-plus/test';
import { openCarnet } from '@rucher/core';
import { databasePath, processStart, serverLockPath } from '../../system/src/index.ts';
import { createCarnetServer } from '../src/index.ts';
import { SESSION } from '../../core/tests/helpers.ts';

test('under an older server a tool call answers what to run', async () => {
  const env = { RUCHER_HOME: mkdtempSync(join(tmpdir(), 'mcp-')), CLAUDE_CODE_SESSION_ID: SESSION };
  mkdirSync(dirname(databasePath(env)), { recursive: true });
  const db = new DatabaseSync(databasePath(env));
  db.exec(readFileSync(new URL('../../core/tests/fixtures/v19.sql', import.meta.url), 'utf8'));
  db.close();
  mkdirSync(dirname(serverLockPath(env)), { recursive: true });
  const holder = { pid: process.ppid, pidStart: processStart(process.ppid) };
  writeFileSync(serverLockPath(env), JSON.stringify(holder));

  const server = createCarnetServer({
    carnet: () => openCarnet({ env }),
    env,
    cwd: env.RUCHER_HOME,
    ppid: 1,
  });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const client = new Client({ name: 'older', version: '0.0.0' });
  await client.connect(clientTransport);
  const result = await client.callTool({ name: 'agent_list', arguments: {} });
  expect(result).toMatchObject({
    isError: true,
    content: [{ text: expect.stringContaining('rucher server stop --force') }],
  });
  await client.close();
});
