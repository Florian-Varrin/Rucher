import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import { expect, test } from 'vite-plus/test';
import type { Carnet } from '../src/index.ts';
import { createCarnetServer, TOOLS } from '../src/mcp/index.ts';
import { makeCarnet, SESSION } from './helpers.ts';

const UNKNOWN = '7d1e0f42-5b6a-4c3d-9e8f-0a1b2c3d4e5f';

function totalChanges(carnet: Carnet): number {
  return Number(
    (carnet.db.prepare('SELECT total_changes() AS n').get() as { n: number | bigint }).n,
  );
}

function seeded() {
  const made = makeCarnet();
  const { carnet, root } = made;
  carnet.sessions.upsertFromHook({ session_id: SESSION, cwd: root, source: 'startup' });
  const report = (name: string, text: string) => {
    const path = join(root, `${name}.md`);
    writeFileSync(path, text);
    return path;
  };
  carnet.agents.start(SESSION, { name: 'cache', task: 't', kind: 'plan' });
  carnet.questions.add(SESSION, 'cache', [{ text: 'Where?', recommendation: 'Redis' }]);
  carnet.agents.finish(SESSION, 'cache', {
    reportPath: report('cache', '# c\n\n## Plan\n\n1. x\n'),
    hasQuestions: true,
  });
  carnet.agents.start(SESSION, { name: 'auth', task: 't', kind: 'implement' });
  carnet.agents.finish(SESSION, 'auth', {
    reportPath: report('auth', '# a\n\n## Done\n\nx\n'),
    hasQuestions: false,
  });
  carnet.agents.start(SESSION, { name: 'auth-check', task: 't', kind: 'review', target: 'auth' });
  carnet.findings.replace(SESSION, 'auth-check', [{ severity: 'blocking', text: 'Broken' }]);
  carnet.agents.finish(SESSION, 'auth-check', {
    reportPath: report('auth-check', '# r\n'),
    hasQuestions: false,
  });
  carnet.agents.start(SESSION, { name: 'late', task: 't', kind: 'research' });
  carnet.agents.pairSubagent(SESSION, 'id-late');
  carnet.agents.finish(SESSION, 'late', {
    reportPath: report('late', '# l\n'),
    hasQuestions: false,
  });
  carnet.table.set(SESSION, { text: 'Reviewing' });
  carnet.notes.add({ kind: 'decision', text: 'Keep reads pure', session: SESSION });
  carnet.references.add(SESSION, report('spec', '# spec\n'));
  return made;
}

async function connect(carnet: Carnet, env: NodeJS.ProcessEnv, cwd: string) {
  const server = createCarnetServer({ carnet, env, cwd, ppid: 1 });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const client = new Client({ name: 'test', version: '0.0.0' });
  await client.connect(clientTransport);
  return client;
}

const READ_CALLS: Record<string, Record<string, unknown>[]> = {
  agent_list: [{}, { kind: 'plan' }, { session: SESSION.slice(0, 8) }],
  agent_questions: [{ name: 'cache' }],
  agent_report: [{}, { name: 'cache' }, { name: 'auth' }, { name: 'auth-check' }, { name: 'late' }],
  review_findings: [{ name: 'auth-check' }, { name: 'auth-check', all: true }],
  ref_list: [{}, { name: 'cache' }],
  log_read: [{}, { limit: 5 }],
  session_list: [{}, { include_temp: true, include_archived: true }],
  session_resume_info: [{}],
  note_list: [{}, { query: 'pure' }],
  review_context: [{}],
  review_brief: [{}],
};

test('every read tool is exercised', () => {
  const reads = TOOLS.filter((tool) => tool.access === 'read').map((tool) => tool.name);
  expect(Object.keys(READ_CALLS).sort()).toEqual(reads.sort());
});

test('a read tool never writes, even long after an agent is overdue', async () => {
  const { carnet, root } = seeded();
  const client = await connect(carnet, { CLAUDE_CODE_SESSION_ID: SESSION }, root);
  // Far past the publish fallback: only a sweep may publish the pending fork.
  for (let index = 0; index < 300; index++) carnet.now();
  expect(carnet.agents.require(SESSION, 'late').pendingStatus).toBe('review');
  const before = totalChanges(carnet);
  for (const [name, calls] of Object.entries(READ_CALLS)) {
    for (const args of calls) {
      const result = await client.callTool({ name, arguments: args });
      expect(result.isError === true, `${name} ${JSON.stringify(args)}`).toBe(
        name.startsWith('review_') && name !== 'review_findings',
      );
      expect(totalChanges(carnet), `${name} ${JSON.stringify(args)}`).toBe(before);
    }
  }
  expect(carnet.agents.require(SESSION, 'late').status).toBe('running');
});

test('a read from an unknown session id creates no row', async () => {
  const { carnet, root } = seeded();
  const client = await connect(carnet, { CLAUDE_CODE_SESSION_ID: UNKNOWN }, root);
  const before = totalChanges(carnet);
  for (const [name, calls] of Object.entries(READ_CALLS)) {
    for (const args of calls) await client.callTool({ name, arguments: args });
  }
  await client.callTool({ name: 'agent_list', arguments: { session: UNKNOWN } });
  expect(totalChanges(carnet)).toBe(before);
  expect(carnet.sessions.get(UNKNOWN)).toBeUndefined();
});

test('a write tool records the session and touches it', async () => {
  const { carnet, root } = seeded();
  const client = await connect(carnet, { CLAUDE_CODE_SESSION_ID: UNKNOWN }, root);
  await client.callTool({ name: 'table_set', arguments: { text: 'Here' } });
  expect(carnet.sessions.get(UNKNOWN)).toMatchObject({ kind: 'temp' });
  const before = totalChanges(carnet);
  await client.callTool({ name: 'agent_brief', arguments: { name: 'nobody' } });
  expect(totalChanges(carnet)).toBeGreaterThan(before);
});
