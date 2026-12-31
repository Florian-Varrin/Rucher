import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import { handleSessionStart } from '../src/index.ts';
import { SESSION, tempDirectory, withSession } from './helpers.ts';

const CHILD = 'b7c1d2e3-0000-4000-8000-000000000001';

function transcripts(cwd: string) {
  const config = tempDirectory('claude-config-');
  const project = join(config, 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'));
  mkdirSync(project, { recursive: true });
  const write = (id: string, records: object[]) =>
    writeFileSync(
      join(project, `${id}.jsonl`),
      records.map((record) => JSON.stringify(record)).join('\n') + '\n',
    );
  return { config, write };
}

function named() {
  const made = withSession();
  const { carnet } = made;
  carnet.sessions.setKind(SESSION, 'active', 'shop-auth');
  carnet.sessions.recordPromptVersion(SESSION, 'v1');
  carnet.agents.start(SESSION, { name: 'cache', task: 'cache keys', kind: 'implement' });
  carnet.agents.pairSubagent(SESSION, 'host-cache');
  carnet.agents.finish(SESSION, 'cache', { reportPath: '/cache.md', hasQuestions: false });
  carnet.table.set(SESSION, { text: 'cache applying' });
  carnet.turn.start(SESSION);
  return made;
}

test('a conversation the harness carries on under a new id stays the same session', () => {
  const { carnet, root } = named();
  const { config, write } = transcripts(root);
  write(SESSION, [{ type: 'user' }, { type: 'continued-in', continuedInSessionId: CHILD }]);
  const result = handleSessionStart(
    carnet,
    { session_id: CHILD, cwd: root, source: 'fork' },
    { RUCHER_SESSION_ID: SESSION, harnessEnv: { CLAUDE_CONFIG_DIR: config } },
  );
  expect(result.session).toMatchObject({
    id: CHILD,
    name: 'shop-auth',
    kind: 'active',
    promptVersion: 'v1',
    parentId: null,
  });
  expect(carnet.sessions.get(SESSION)).toMatchObject({ name: null });
  expect(carnet.sessions.get(SESSION)?.archivedAt).not.toBeNull();
  expect(carnet.turn.get(SESSION)).toBeNull();
  expect(carnet.agents.get(CHILD, 'cache')?.status).toBe('running');
  expect(carnet.table.get(CHILD)?.text).toBe('cache applying');
  const types = carnet.events.read(CHILD, 50).map((event) => event.type);
  expect(types).toContain('session.resumed');
  expect(types).not.toContain('session.forked');
  // The fork's SubagentStop now arrives under the new id and still publishes its report.
  carnet.agents.stopSubagent(CHILD, 'host-cache');
  expect(carnet.agents.get(CHILD, 'cache')).toMatchObject({ status: 'apply', pendingStatus: null });
});

test('derived-from in the new transcript is enough when the old one lacks continued-in', () => {
  const { carnet, root } = named();
  const { config, write } = transcripts(root);
  write(SESSION, [{ type: 'user' }]);
  write(CHILD, [
    {
      type: 'derived-from',
      sessions: [
        { id: SESSION, via: 'resume' },
        { id: SESSION, via: 'fork' },
      ],
    },
  ]);
  const result = handleSessionStart(
    carnet,
    { session_id: CHILD, cwd: root, source: 'fork' },
    { RUCHER_SESSION_ID: SESSION, harnessEnv: { CLAUDE_CONFIG_DIR: config } },
  );
  expect(result.session.name).toBe('shop-auth');
});

test('a rucher fork stays a child session', () => {
  const { carnet, root } = named();
  const { config, write } = transcripts(root);
  write(SESSION, [{ type: 'user' }]);
  const result = handleSessionStart(
    carnet,
    { session_id: CHILD, cwd: root, source: 'fork' },
    { RUCHER_SESSION_ID: SESSION, harnessEnv: { CLAUDE_CONFIG_DIR: config } },
  );
  expect(result.session).toMatchObject({ id: CHILD, parentId: SESSION, name: null });
  expect(carnet.sessions.get(SESSION)?.name).toBe('shop-auth');
  expect(carnet.events.read(CHILD, 50).map((event) => event.type)).toContain('session.forked');
});

test('a missing parent transcript falls back to a child session', () => {
  const { carnet, root } = named();
  const { config } = transcripts(root);
  const result = handleSessionStart(
    carnet,
    { session_id: CHILD, cwd: root, source: 'fork' },
    { RUCHER_SESSION_ID: SESSION, harnessEnv: { CLAUDE_CONFIG_DIR: config } },
  );
  expect(result.session.parentId).toBe(SESSION);
});

test('merging a session ends its turn', () => {
  const { carnet } = named();
  carnet.sessions.ensure(CHILD);
  carnet.sessions.merge(SESSION, CHILD);
  expect(carnet.turn.get(SESSION)).toBeNull();
});
