import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { Carnet, MEMORY_DB, openDatabase } from '@rucher/core';
import { TOOLS } from '@rucher/core';
import { expect, test } from 'vite-plus/test';
import { sessionsArchive } from '../src/commands/sessions.ts';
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

test('session_archive gives the rows of rucher sessions archive', () => {
  const sessions = (carnet: Carnet) => rows(carnet, 'SELECT id, name, kind, status FROM sessions');
  const byTool = shop();
  tool(byTool, 'session_archive', { name: 'shop-auth' });
  const byCli = shop();
  sessionsArchive(byCli, 'shop-auth', makeIo());
  expect(sessions(byTool)).toEqual(sessions(byCli));
  expect(byCli.sessions.require(SESSION).archivedAt).not.toBeNull();
});
