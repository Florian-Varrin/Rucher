import { join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import { Carnet, DEFAULT_PURGE_DAYS, MEMORY_DB, openDatabase } from '../src/index.ts';
import { tempDirectory, testHome, workspaceAt } from './helpers.ts';

const DAY = 24 * 60 * 60 * 1000;

function setup() {
  const root = tempDirectory();
  // Noon, so that a day added is always another local day.
  let time = Date.parse('2026-03-02T12:00:00.000Z');
  const carnet = new Carnet(
    openDatabase(MEMORY_DB),
    workspaceAt(root, 'shop', [join(root, 'api')]),
    { now: () => new Date((time += 1000)), env: testHome() },
  );
  for (const [id, kind] of [
    ['tmp', 'temp'],
    ['named', 'active'],
    ['busy', 'active'],
  ] as const) {
    carnet.sessions.create({ id, kind, name: id, cwd: root });
    carnet.sessions.end(id);
  }
  // Each one is a day on which the workspace had work.
  const days = (count: number) => {
    for (let index = 0; index < count; index++) {
      time += DAY;
      carnet.turn.start('busy');
      carnet.turn.end('busy');
    }
  };
  const session = (id: string) => carnet.sessions.require(id);
  const age = (id: string) => carnet.sessions.states([session(id)]).get(id)!.age;
  return { carnet, days, session, age };
}

test('a pinned session never ages, is archived or purged by itself, even a temporary one', () => {
  const { carnet, days, session, age } = setup();
  const { lastActiveAt } = session('tmp');
  carnet.sessions.pin('tmp');
  days(100);

  expect(age('tmp')).toBe('recent');
  expect(session('tmp').lastActiveAt).toBe(lastActiveAt);
  expect(carnet.sessions.sweepAged().map(({ id }) => id)).toEqual(['named']);
  expect(carnet.sessions.purge('busy', DEFAULT_PURGE_DAYS)).toEqual([]);
  expect(session('tmp').archivedAt).toBeNull();
});

test('pinning brings a past or hidden session back', () => {
  const { carnet, age } = setup();
  carnet.sessions.done('named');
  carnet.sessions.hide('named');
  carnet.sessions.pin('named');
  expect(age('named')).toBe('recent');
  carnet.sessions.unpin('named');
  expect(age('named')).toBe('recent');
});

test('an unpinned session ages again, counted from the unpin', () => {
  const { carnet, days, age } = setup();
  carnet.sessions.pin('tmp');
  days(100);
  carnet.sessions.unpin('tmp');

  expect(age('tmp')).toBe('recent');
  expect(carnet.sessions.purge('busy', DEFAULT_PURGE_DAYS)).not.toContain('tmp');
  days(1);
  expect(age('tmp')).toBe('past');
  days(2);
  expect(age('tmp')).toBe('dormant');
  expect(carnet.sessions.purge('busy', DEFAULT_PURGE_DAYS)).toContain('tmp');
});

test('Done removes the pin and leaves the session past, however long it was pinned', () => {
  const { carnet, days, session, age } = setup();
  carnet.sessions.pin('named');
  days(100);
  carnet.sessions.done('named');

  expect(session('named').pinnedAt).toBeNull();
  expect(age('named')).toBe('past');
});

test('archiving by hand removes the pin, and an archived session cannot be pinned', () => {
  const { carnet, session } = setup();
  carnet.sessions.pin('named');
  carnet.sessions.drop('named');

  expect(session('named').pinnedAt).toBeNull();
  expect(() => carnet.sessions.pin('named')).toThrow('Session named is archived');
});

test('a merge carries the pin to the session merged into', () => {
  const { carnet, days, session, age } = setup();
  carnet.sessions.pin('tmp');
  carnet.sessions.merge('tmp', 'named');
  days(100);

  expect(session('tmp').pinnedAt).toBeNull();
  expect(session('named').pinnedAt).not.toBeNull();
  expect(age('named')).toBe('recent');
});
