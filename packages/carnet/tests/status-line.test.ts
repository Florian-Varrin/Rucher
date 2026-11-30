import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import {
  labelStatusLine,
  renderStatusLine,
  statusLinePath,
  writeStatusLine,
} from '../src/index.ts';
import { SESSION, withSession } from './helpers.ts';

function env(): NodeJS.ProcessEnv {
  return { RUCHER_HOME: mkdtempSync(join(tmpdir(), 'rucher-line-')) };
}

function line(carnet: ReturnType<typeof withSession>['carnet'], lag: string | null = null) {
  return renderStatusLine(carnet.status.view(carnet.sessions.require(SESSION)), lag);
}

test('nothing to show gives an empty line', () => {
  const { carnet } = withSession();
  expect(line(carnet)).toBe('');
});

test('the main state comes first, then the first waiting agent spelled out, then the counts', () => {
  const { carnet } = withSession();
  carnet.agents.start(SESSION, { name: 'cache', task: 't', kind: 'analyze' });
  carnet.questions.add(SESSION, 'cache', [
    { text: 'Where?', recommendation: 'Redis' },
    { text: 'TTL?', recommendation: '5 min' },
  ]);
  carnet.agents.finish(SESSION, 'cache', { reportPath: 'c.md', hasQuestions: true });
  carnet.agents.start(SESSION, { name: 'auth', task: 't', kind: 'research' });
  carnet.agents.finish(SESSION, 'auth', { reportPath: 'a.md', hasQuestions: false });
  carnet.agents.start(SESSION, { name: 'billing', task: 't', kind: 'implement' });
  carnet.turn.start(SESSION);
  expect(line(carnet)).toBe(
    '⚙️ working · next: ❓ [an] cache validate · 2 questions · ❓1 👀1 · ⏳1',
  );
  carnet.turn.wait(SESSION);
  expect(line(carnet)).toContain('⏸ waiting on you · next:');
  carnet.turn.fail(SESSION);
  expect(line(carnet)).toContain('⚠ turn failed · next:');
});

test('only running agents keep it short', () => {
  const { carnet } = withSession();
  carnet.agents.start(SESSION, { name: 'billing', task: 't', kind: 'implement' });
  expect(line(carnet)).toBe('⏳1');
});

test('agents waiting on another agent are counted apart', () => {
  const { carnet } = withSession();
  carnet.agents.start(SESSION, { name: 'theme-vue', task: 't', kind: 'implement' });
  carnet.agents.start(SESSION, { name: 'theme-pass', task: 't', kind: 'analyze' });
  carnet.agents.update(SESSION, 'theme-pass', { status: 'discussing', blockedOn: 'theme-vue' });
  expect(line(carnet)).toBe('⏳1 · ⛓1');
});

test('a running agent with a blocker counts as blocked, not running', () => {
  const { carnet } = withSession();
  carnet.agents.start(SESSION, { name: 'theme-vue', task: 't', kind: 'implement' });
  carnet.agents.start(SESSION, { name: 'theme-pass', task: 't', kind: 'analyze' });
  carnet.agents.update(SESSION, 'theme-pass', { status: 'running', blockedOn: 'theme-vue' });
  expect(line(carnet)).toBe('⏳1 · ⛓1');
});

test('the plugin lag warning replaces everything else', () => {
  const { carnet } = withSession();
  carnet.turn.start(SESSION);
  expect(line(carnet, 'plugin behind the CLI: update it')).toBe('plugin behind the CLI: update it');
});

test('the line is written to a file per session, and removed once the session is archived', () => {
  const { carnet } = withSession();
  const home = env();
  carnet.turn.start(SESSION);
  writeStatusLine(carnet, SESSION, { env: home });
  const path = statusLinePath(SESSION, home);
  expect(readFileSync(path, 'utf8')).toBe('⚙️ working\n');
  carnet.sessions.setStatus(SESSION, 'archived');
  writeStatusLine(carnet, SESSION, { env: home });
  expect(existsSync(path)).toBe(false);
});

test('the MCP server reports each tool call so the line can follow it', async () => {
  const { Client } = await import('@modelcontextprotocol/client');
  const { InMemoryTransport } = await import('@modelcontextprotocol/server');
  const { createCarnetServer } = await import('../src/mcp/index.ts');
  const { carnet, root } = withSession();
  const seen: string[] = [];
  const server = createCarnetServer({
    carnet,
    env: { CLAUDE_CODE_SESSION_ID: SESSION },
    cwd: root,
    ppid: 1,
    afterTool: (_carnet, sessionId) => seen.push(sessionId),
  });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const client = new Client({ name: 'test', version: '0.0.0' });
  await client.connect(clientTransport);
  await client.callTool({ name: 'table_set', arguments: { text: 'reading' } });
  expect(seen).toEqual([SESSION]);
});

test('the label is added only to a line that shows something', () => {
  expect(labelStatusLine('⏳1')).toBe('rucher · ⏳1');
  expect(labelStatusLine('')).toBe('');
});
