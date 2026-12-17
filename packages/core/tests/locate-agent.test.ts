import { expect, test } from 'vite-plus/test';
import { locateAgent } from '../src/index.ts';
import { makeCarnet, SESSION } from './helpers.ts';

const OTHER = '7a1c2e90-5b44-4f0e-9d3a-0c8e1f2b3a4d';

function twoSessions() {
  const made = makeCarnet();
  made.carnet.sessions.upsertFromHook({ session_id: SESSION, cwd: made.root, source: 'startup' });
  made.carnet.sessions.upsertFromHook({ session_id: OTHER, cwd: made.root, source: 'startup' });
  return made;
}

test('finds an agent of a session other than the most recently active one', () => {
  const { carnet } = twoSessions();
  carnet.agents.start(SESSION, { name: 'cache', task: 't', kind: 'plan' });
  expect(carnet.sessions.default()?.id).toBe(OTHER);
  expect(locateAgent(carnet, 'cache').session.id).toBe(SESSION);
});

test('an archived session is left out', () => {
  const { carnet } = twoSessions();
  carnet.agents.start(SESSION, { name: 'cache', task: 't', kind: 'plan' });
  carnet.sessions.drop(SESSION);
  expect(() => locateAgent(carnet, 'cache')).toThrow(
    'No agent "cache" in the open sessions of this workspace',
  );
});

test('an open agent wins over a closed homonym, two open ones are ambiguous', () => {
  const { carnet } = twoSessions();
  carnet.agents.start(SESSION, { name: 'cache', task: 't', kind: 'plan' });
  carnet.agents.start(OTHER, { name: 'cache', task: 't', kind: 'plan' });
  carnet.agents.close(OTHER, 'cache', { type: 'dropped', note: 'x' });
  expect(locateAgent(carnet, 'cache').session.id).toBe(SESSION);
  carnet.agents.start(OTHER, { name: 'cache', task: 't', kind: 'plan' });
  expect(() => locateAgent(carnet, 'cache')).toThrow(/"cache" is in several sessions: .*--session/);
});
