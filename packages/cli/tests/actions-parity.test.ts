import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { Carnet, MEMORY_DB, openDatabase } from '@rucher/carnet';
import { TOOLS } from '@rucher/carnet/mcp';
import { expect, test } from 'vite-plus/test';
import { notesAdd, notesDrop } from '../src/commands/notes.ts';
import { sessionsDrop } from '../src/commands/sessions.ts';
import { makeClock, makeIo, SESSION, tempDirectory, workspaceAt } from './helpers.ts';

function shop(): Carnet {
  const root = tempDirectory();
  mkdirSync(join(root, 'shop-api'));
  const workspace = workspaceAt(root, 'shop', [join(root, 'shop-api')]);
  const carnet = new Carnet(openDatabase(MEMORY_DB), workspace, { now: makeClock() });
  carnet.sessions.upsertFromHook({ session_id: SESSION, cwd: root, source: 'startup' });
  carnet.sessions.name(SESSION, 'shop-auth');
  return carnet;
}

function tool(carnet: Carnet, name: string, args: Record<string, unknown>): string {
  const definition = TOOLS.find((candidate) => candidate.name === name);
  if (!definition) throw new Error(`no tool ${name}`);
  return definition.run(carnet, SESSION, definition.schema.parse(args)).text;
}

function rows(carnet: Carnet, sql: string): unknown[] {
  return carnet.db.prepare(sql).all();
}

const notes = (carnet: Carnet) =>
  rows(
    carnet,
    `SELECT number, kind, text, dropped_at IS NOT NULL AS dropped, dropped_reason,
       (SELECT group_concat(repo) FROM note_repos WHERE note = notes.id) AS repos
     FROM notes ORDER BY number`,
  );

test('note_add and note_drop give the rows of rucher notes add and drop', () => {
  const byTool = shop();
  tool(byTool, 'note_add', {
    kind: 'learning',
    text: 'the build needs Node 24',
    repos: ['shop-api'],
  });
  tool(byTool, 'note_drop', { id: 1, reason: 'stale' });
  const byCli = shop();
  notesAdd(byCli, makeIo(), {
    kind: 'learning',
    text: 'the build needs Node 24',
    repos: ['shop-api'],
  });
  notesDrop(byCli, makeIo(), [1], { reason: 'stale' });
  expect(notes(byTool)).toEqual(notes(byCli));
  expect(notes(byCli)).toEqual([
    expect.objectContaining({
      kind: 'learning',
      dropped: 1,
      dropped_reason: 'stale',
      repos: 'shop-api',
    }),
  ]);
});

test('session_drop gives the rows of rucher sessions drop', () => {
  const sessions = (carnet: Carnet) => rows(carnet, 'SELECT id, name, kind, status FROM sessions');
  const byTool = shop();
  tool(byTool, 'session_drop', { name: 'shop-auth' });
  const byCli = shop();
  sessionsDrop(byCli, 'shop-auth', makeIo());
  expect(sessions(byTool)).toEqual(sessions(byCli));
  expect(byCli.sessions.require(SESSION).status).toBe('archived');
});
