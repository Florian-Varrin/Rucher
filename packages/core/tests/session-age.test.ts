import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import { Carnet, handleSessionStart, MEMORY_DB, openDatabase, sessionCan } from '../src/index.ts';
import { tempDirectory, testHome, testWorkspace } from './helpers.ts';

const ID = '0360889d-99c7-4c8f-8447-50ce30696e5a';
const OTHER = '1360889d-99c7-4c8f-8447-50ce30696e5a';

// Noon, so that a day added is always another local day.
function setup() {
  const root = tempDirectory();
  mkdirSync(join(root, 'api'));
  let time = Date.parse('2026-03-02T12:00:00.000Z');
  const carnet = new Carnet(openDatabase(MEMORY_DB), testWorkspace(root), {
    now: () => new Date((time += 1000)),
    env: testHome(),
  });
  carnet.sessions.create({ id: ID, kind: 'active', name: 'cache', cwd: root });
  carnet.sessions.end(ID);
  carnet.sessions.create({ id: OTHER, kind: 'active', name: 'cart', cwd: root });
  carnet.sessions.end(OTHER);
  // Each call is a day on which the workspace had work.
  const days = (count: number) => {
    for (let index = 0; index < count; index++) {
      time += 24 * 60 * 60 * 1000;
      carnet.turn.start(OTHER);
      carnet.turn.end(OTHER);
    }
  };
  const session = () => carnet.sessions.require(ID);
  const state = () => carnet.sessions.states([session()]).get(ID)!;
  const can = () => {
    const { done, hide } = sessionCan({ ...session(), ...state() }, { compact: false });
    return { done, hide };
  };
  return { carnet, root, days, session, state, can };
}

test('done takes an idle recent session to past, hide takes a past one to dormant', () => {
  const { carnet, session, state, can } = setup();
  const { lastActiveAt } = session();
  const journal = carnet.events.read(ID);
  expect(can()).toEqual({ done: true, hide: false });
  expect(() => carnet.sessions.hide(ID)).toThrow(
    'Session cache is recent: only a past session can be hidden',
  );

  carnet.sessions.done(ID);
  expect(state().age).toBe('past');
  expect(can()).toEqual({ done: false, hide: true });
  expect(() => carnet.sessions.done(ID)).toThrow(
    'Session cache is past: only a recent session can be marked done',
  );

  carnet.sessions.hide(ID);
  expect(state().age).toBe('dormant');
  expect(can()).toEqual({ done: false, hide: false });
  expect(() => carnet.sessions.done(ID)).toThrow('Session cache is dormant');
  expect(() => carnet.sessions.hide(ID)).toThrow('Session cache is dormant');
  expect(session().lastActiveAt).toBe(lastActiveAt);
  expect(carnet.events.read(ID)).toEqual(journal);
});

test('a running, waiting or archived session is refused', () => {
  const { carnet, can } = setup();
  const refused = (code: string) => {
    for (const action of [carnet.sessions.done, carnet.sessions.hide]) {
      expect(() => action(ID)).toThrow(expect.objectContaining({ code }));
    }
    expect(can()).toEqual({ done: false, hide: false });
  };
  carnet.sessions.attach(ID, { kind: 'server' });
  carnet.turn.start(ID);
  refused('SESSION_NOT_IDLE');
  carnet.turn.wait(ID);
  refused('SESSION_NOT_IDLE');
  carnet.turn.end(ID);
  expect(() => carnet.sessions.done(ID, { permissionPending: true })).toThrow(
    'Session cache is not idle: mark it done once it is',
  );
  carnet.sessions.drop(ID);
  refused('SESSION_ARCHIVED');
});

test('a message or a resume gives the session its own age back', () => {
  const { carnet, root, days, state } = setup();
  const resumed = () =>
    handleSessionStart(carnet, { session_id: ID, cwd: root, source: 'resume' }, {});
  const past = () => carnet.sessions.done(ID);
  const dormant = () => {
    past();
    carnet.sessions.hide(ID);
  };
  for (const choose of [past, dormant]) {
    choose();
    carnet.turn.start(ID);
    carnet.turn.end(ID);
    expect(state().age).toBe('recent');

    choose();
    carnet.sessions.attach(ID, { kind: 'server' });
    carnet.sessions.detachServer(ID);
    expect(state().age).toBe('recent');

    choose();
    resumed();
    carnet.sessions.end(ID);
    expect(state().age).toBe('recent');
  }

  days(4);
  carnet.sessions.hide(ID);
  resumed();
  carnet.sessions.end(ID);
  expect(state().age).toBe('recent');
});

test('a compaction, a rename and the end of its process keep the choice', () => {
  const { carnet, root, state } = setup();
  carnet.sessions.attach(ID, { kind: 'interactive', pid: 1, pidStart: 'x', at: 'now' });
  carnet.sessions.done(ID);
  handleSessionStart(carnet, { session_id: ID, cwd: root, source: 'compact' }, {});
  carnet.sessions.name(ID, 'cache-v2');
  carnet.sessions.detach(ID, 1);
  carnet.sessions.end(ID);
  expect(state().age).toBe('past');
});

test('after done the session ages from its last activity', () => {
  const { carnet, days, state } = setup();
  carnet.sessions.done(ID);
  days(9);
  expect(state().age).toBe('past');
  days(1);
  expect(state().age).toBe('dormant');
  days(49);
  expect(state().age).toBe('dormant');
  days(1);
  expect(state().age).toBe('archived');
});

test('search finds a hidden session', () => {
  const { carnet, state } = setup();
  carnet.sessions.done(ID);
  carnet.sessions.hide(ID);
  expect(state().age).toBe('dormant');
  expect(carnet.search.find('cache').sessions.map((match) => match.session.id)).toContain(ID);
});

test('merging a session into a hidden one makes it recent again', () => {
  const { carnet, state } = setup();
  carnet.sessions.done(ID);
  carnet.sessions.hide(ID);
  carnet.turn.start(OTHER);
  carnet.turn.end(OTHER);
  carnet.sessions.merge(OTHER, ID);
  expect(state().age).toBe('recent');
});
