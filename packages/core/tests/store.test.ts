import { requireKind } from '@rucher/config';
import { mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import { createWorkspace, loadWorkspace, openCarnetStore } from '../src/index.ts';
import { makeClock, tempDirectory } from './helpers.ts';

const A_SESSION = '11111111-1111-4111-8111-111111111111';
const B_SESSION = '22222222-2222-4222-8222-222222222222';

function twoWorkspaces() {
  const env = {
    RUCHER_HOME: tempDirectory('rucher-home-'),
    CLAUDE_CONFIG_DIR: tempDirectory('claude-config-'),
  };
  createWorkspace('alpha', { env });
  createWorkspace('beta', { env });
  const store = openCarnetStore({ env, now: makeClock() });
  const alpha = store.workspace('alpha');
  const beta = store.workspace('beta');
  alpha.sessions.upsertFromHook({ session_id: A_SESSION, source: 'startup' });
  beta.sessions.upsertFromHook({ session_id: B_SESSION, source: 'startup' });
  return { env, store, alpha, beta };
}

test('one store and one connection serve two workspaces, each seeing only its own rows', () => {
  const { store, alpha, beta } = twoWorkspaces();
  expect(alpha.db).toBe(store.db);
  expect(beta.db).toBe(store.db);

  alpha.sessions.name(A_SESSION, 'checkout', 'Redis cache for the cart');
  beta.sessions.name(B_SESSION, 'billing', 'Invoice numbering');
  alpha.agents.start(A_SESSION, { name: 'cart-ttl', task: 'Plan the eviction', kind: 'plan' });
  beta.agents.start(B_SESSION, { name: 'invoice-seq', task: 'Plan the sequence', kind: 'plan' });
  alpha.notes.add({ kind: 'learning', text: 'Carts expire after a day' });
  beta.notes.add({ kind: 'learning', text: 'Invoices never reuse a number' });
  alpha.notes.recordActiveDay();

  expect(alpha.sessions.list().map((session) => session.id)).toEqual([A_SESSION]);
  expect(beta.sessions.list().map((session) => session.id)).toEqual([B_SESSION]);
  expect(alpha.notes.list().map((note) => note.text)).toEqual(['Carts expire after a day']);
  expect(beta.notes.list().map((note) => note.text)).toEqual(['Invoices never reuse a number']);
  expect(
    store.db
      .prepare('SELECT workspace FROM active_days')
      .all()
      .map((row) => row.workspace),
  ).toEqual(['alpha']);

  const find = (carnet: typeof alpha, question: string) =>
    carnet.search.find(question).sessions.map((match) => match.session.id);
  expect(find(alpha, 'redis')).toEqual([A_SESSION]);
  expect(find(beta, 'redis')).toEqual([]);
  expect(find(beta, 'invoice')).toEqual([B_SESSION]);
  expect(find(alpha, 'invoice')).toEqual([]);

  const status = alpha.status.render(alpha.sessions.require(A_SESSION));
  expect(status).toContain('cart-ttl');
  expect(status).not.toContain('invoice-seq');
  expect(store.workspace('alpha')).toBe(alpha);
  store.close();
});

test('forSession routes each session to the Carnet of its workspace', () => {
  const { store, alpha, beta } = twoWorkspaces();
  expect(store.forSession(A_SESSION)).toBe(alpha);
  expect(store.forSession(B_SESSION)).toBe(beta);
  expect(() => store.forSession('33333333-3333-4333-8333-333333333333')).toThrow(
    expect.objectContaining({ code: 'SESSION_NOT_FOUND' }),
  );
  expect(() => store.workspace('gamma')).toThrow(
    expect.objectContaining({ code: 'WORKSPACE_NOT_FOUND' }),
  );
  store.close();
});

test('a kind edited in one workspace is reloaded there, the other keeps its definitions', () => {
  const { store, alpha, beta } = twoWorkspaces();
  const kinds = join(beta.requireWorkspace().definition, 'kinds');
  mkdirSync(kinds, { recursive: true });
  const file = join(kinds, 'spike.md');
  writeFileSync(file, '---\nextends: research\nabbr: sp\n---\nTry it.\n');
  const alphaKinds = alpha.kinds();
  expect(requireKind(beta.kinds(), 'spike').abbr).toBe('sp');
  expect(beta.kinds()).toBe(beta.kinds());
  expect(alpha.kinds().resolved.has('spike')).toBe(false);

  writeFileSync(file, '---\nextends: research\nabbr: sq\n---\nTry it.\n');
  utimesSync(file, new Date('2030-01-01'), new Date('2030-01-01'));
  expect(requireKind(beta.kinds(), 'spike').abbr).toBe('sq');
  expect(alpha.kinds()).toBe(alphaKinds);
  store.close();
});

test('a workspace.json change rebuilds that workspace Carnet only', () => {
  const { env, store, alpha, beta } = twoWorkspaces();
  const repo = tempDirectory('repo-');
  const path = join(alpha.requireWorkspace().definition, 'workspace.json');
  writeFileSync(path, JSON.stringify({ name: 'alpha', repos: [{ path: repo }], harnesses: {} }));
  utimesSync(path, new Date('2030-01-01'), new Date('2030-01-01'));
  expect(loadWorkspace('alpha', env)).toBe(loadWorkspace('alpha', env));
  const rebuilt = store.workspace('alpha');
  expect(rebuilt).not.toBe(alpha);
  expect(rebuilt.requireWorkspace().repos.map((entry) => entry.path)).toEqual([repo]);
  expect(store.workspace('beta')).toBe(beta);
  expect(store.forSession(A_SESSION)).toBe(rebuilt);
  store.close();
});
