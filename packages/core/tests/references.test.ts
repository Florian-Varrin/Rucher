import { mkdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import { handleSessionStart, MEMORY_DB, migrate, schemaVersion } from '../src/index.ts';
import { SESSION, tempDirectory, withSession } from './helpers.ts';

const OTHER = '7b1e0c3a-0000-4000-8000-000000000009';

function doc(root: string, name: string, body: string): string {
  const path = join(root, 'docs', name);
  mkdirSync(join(root, 'docs'), { recursive: true });
  writeFileSync(path, body);
  return path;
}

test('v19 adds reference_docs, one active session document per path', () => {
  const db = new DatabaseSync(MEMORY_DB);
  db.exec('PRAGMA foreign_keys = ON');
  migrate(db, 18);
  migrate(db, 19);
  expect(schemaVersion(db)).toBe(19);
  db.exec(`
    INSERT INTO sessions (id, workspace, kind, status, created_at, last_active_at)
    VALUES ('s1', 'shop', 'temp', 'idle', 'a', 'a');
    INSERT INTO reference_docs (session, scope, path, added_at) VALUES ('s1', 'session', '/a.md', 'a');
    INSERT INTO reference_docs (session, scope, path, added_at) VALUES ('s1', 'agent', '/a.md', 'a');
    INSERT INTO reference_docs (session, scope, path, added_at) VALUES ('s1', 'agent', '/a.md', 'a');
  `);
  expect(() =>
    db.exec(
      "INSERT INTO reference_docs (session, scope, path, added_at) VALUES ('s1', 'session', '/a.md', 'a')",
    ),
  ).toThrow('UNIQUE');
});

test('a document added through a symlinked path and its real path is one row', () => {
  const { carnet } = withSession();
  const outside = tempDirectory();
  const real = doc(outside, 'spec.md', '# Spec\n');
  symlinkSync(join(outside, 'docs'), join(outside, 'linked'));
  const first = carnet.references.add(SESSION, join(outside, 'linked', 'spec.md'));
  expect(carnet.references.add(SESSION, real).id).toBe(first.id);
  expect(first.path).toBe(realpathSync(real));
});

test('a reference title stops at the first heading', () => {
  const { carnet, root } = withSession();
  const early = doc(root, 'early.md', `# Early\n${'x'.repeat(2_000)}\n# Later\n`);
  expect(carnet.references.add(SESSION, early).title).toBe('Early');
});

test('session documents: added once, listed live with title and size, removed softly', () => {
  const { carnet, root } = withSession();
  const spec = doc(root, 'spec.md', '# Cache spec\n\nbody\n');
  const added = carnet.references.add(SESSION, 'docs/spec.md', { cwd: root });
  expect(added).toMatchObject({ scope: 'session', path: spec, title: 'Cache spec', bytes: 19 });
  expect(carnet.references.add(SESSION, spec).id).toBe(added.id);
  expect(() => carnet.references.add(SESSION, join(root, 'nope.md'))).toThrow('No file');
  expect(() => carnet.references.add(SESSION, doc(root, 'a.txt', 'x'))).toThrow('markdown');
  writeFileSync(spec, '# Cache spec v2\n');
  expect(carnet.references.list(SESSION)[0]).toMatchObject({ title: 'Cache spec v2', bytes: 16 });
  rmSync(spec);
  expect(carnet.references.list(SESSION)[0]).toMatchObject({ missing: true, bytes: null });
  expect(carnet.references.remove(SESSION, String(added.id)).removedAt).not.toBeNull();
  expect(carnet.references.list(SESSION)).toEqual([]);
  expect(carnet.references.list(SESSION, { all: true })).toHaveLength(1);
});

test("an agent's documents are its ref attachments, listed with the session's", () => {
  const { carnet, root } = withSession();
  carnet.references.add(SESSION, doc(root, 'spec.md', '# Spec\n'));
  carnet.agents.start(SESSION, { name: 'cache', task: 't', kind: 'research' });
  const ticket = carnet.references.add(SESSION, doc(root, 'ticket.md', '# Ticket\n'), {
    agent: 'cache',
  });
  expect(ticket.scope).toBe('agent');
  expect(carnet.agents.require(SESSION, 'cache').attachments).toEqual([
    { type: 'ref', id: ticket.id },
  ]);
  carnet.references.add(SESSION, ticket.path, { agent: 'cache' });
  expect(carnet.agents.require(SESSION, 'cache').attachments).toHaveLength(1);
  expect(carnet.references.list(SESSION).map((reference) => reference.title)).toEqual(['Spec']);
  expect(
    carnet.references.list(SESSION, { agent: 'cache' }).map((reference) => reference.title),
  ).toEqual(['Spec', 'Ticket']);
});

test('a merged session brings its documents, a shared one kept once', () => {
  const { carnet, root } = withSession();
  carnet.sessions.upsertFromHook({ session_id: OTHER, cwd: root, source: 'startup' });
  const spec = doc(root, 'spec.md', '# Spec\n');
  carnet.references.add(SESSION, spec);
  carnet.references.add(OTHER, spec);
  carnet.references.add(OTHER, doc(root, 'plan.md', '# Plan\n'));
  carnet.sessions.merge(OTHER, SESSION);
  expect(carnet.references.list(SESSION).map((reference) => reference.title)).toEqual([
    'Spec',
    'Plan',
  ]);
  expect(carnet.references.list(OTHER, { all: true })).toEqual([]);
});

test('a session start lists the session documents, not their content', () => {
  const { carnet, root } = withSession();
  const start = () =>
    handleSessionStart(
      carnet,
      { session_id: SESSION, cwd: root, source: 'resume' },
      { RUCHER_SESSION_ID: SESSION },
    ).additionalContext ?? '';
  expect(start()).not.toContain('Reference documents');
  const spec = doc(root, 'spec.md', '# Cache spec\n\nsecret body\n');
  carnet.references.add(SESSION, spec);
  const context = start();
  expect(context).toContain('Reference documents of this session (1)');
  expect(context).toContain(`Cache spec · ${spec}`);
  expect(context).not.toContain('secret body');
});
