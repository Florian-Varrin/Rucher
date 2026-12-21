import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import { suggestAgentName } from '../src/index.ts';
import { SESSION, withSession } from './helpers.ts';

const PREPARED = {
  name: 'redis-cache',
  task: 'Add a Redis cache',
  kind: 'research',
  mode: 'cold' as const,
  mission: 'Find where the reads are slow.',
};

test('a request is stored, worded for the main, and shown as requested', () => {
  const { carnet } = withSession();
  const { card, text } = carnet.launchCards.request(SESSION, {
    instruction: 'Look at the cache.\nTwo lines.',
    kind: 'feature',
  });
  expect(card).toMatchObject({ id: 1, status: 'requested', card: null });
  expect(text).toContain('Launch request 1.');
  expect(text).toContain('Look at the cache.\nTwo lines.');
  expect(text).toContain('Workflow: feature, chosen by the human, keep it.');
  expect(text).toContain('`launch_prepare` with card 1');
  expect(carnet.status.session(carnet.sessions.require(SESSION)).cards).toMatchObject([
    { id: 1, status: 'requested', card: null },
  ]);
});

test('a request names a kind or a workflow that exists, and attachments it can resolve', () => {
  const { carnet } = withSession();
  expect(() => carnet.launchCards.request(SESSION, { instruction: 'x', kind: 'nope' })).toThrow(
    /No kind or workflow named nope/,
  );
  expect(() =>
    carnet.launchCards.request(SESSION, {
      instruction: 'x',
      attachments: [{ type: 'for_main', agent: 'ghost' }],
    }),
  ).toThrow(/No agent ghost/);
  expect(carnet.launchCards.open(SESSION)).toEqual([]);
  expect(carnet.launchCards.request(SESSION, { instruction: 'x' }).text).toContain(
    'Kind or workflow: not chosen',
  );
});

test('a prepared card is checked, then makes the session wait on the human', () => {
  const { carnet } = withSession();
  carnet.launchCards.request(SESSION, { instruction: 'Look at the cache' });
  expect(carnet.status.session(carnet.sessions.require(SESSION)).activity).not.toBe('waiting');

  expect(() => carnet.launchCards.prepare(SESSION, 1, { ...PREPARED, mission: undefined })).toThrow(
    /runs cold.*pass a mission/s,
  );
  expect(() => carnet.launchCards.prepare(SESSION, 1, { ...PREPARED, kind: 'nope' })).toThrow(
    /No kind or workflow named nope/,
  );
  expect(() => carnet.launchCards.prepare(SESSION, 9, PREPARED)).toThrow(/No launch card 9/);
  expect(carnet.launchCards.require(SESSION, 1).status).toBe('requested');

  carnet.launchCards.prepare(SESSION, 1, PREPARED);
  const view = carnet.status.session(carnet.sessions.require(SESSION));
  expect(view.activity).toBe('waiting');
  expect(view.cards).toMatchObject([{ id: 1, status: 'ready', card: PREPARED }]);
});

test('agent.create with a card launches it once, and refuses a card not ready', () => {
  const { carnet } = withSession();
  carnet.launchCards.request(SESSION, { instruction: 'Look at the cache' });
  const launch = (card: number) =>
    carnet.agents.create(SESSION, {
      name: 'redis-cache',
      task: 'Add a Redis cache',
      kind: 'research',
      cold: true,
      mission: 'm',
      card,
    });
  expect(() => launch(1)).toThrow(/Launch card 1 is requested, not ready/);
  expect(carnet.agents.list(SESSION)).toEqual([]);
  carnet.launchCards.prepare(SESSION, 1, PREPARED);
  const { agent } = launch(1);
  expect(carnet.launchCards.require(SESSION, 1)).toMatchObject({
    status: 'launched',
    agentId: agent.id,
  });
  expect(carnet.status.session(carnet.sessions.require(SESSION)).cards).toEqual([]);
  expect(() => launch(1)).toThrow(/Launch card 1 is launched/);
});

test('a failed launch leaves the card ready, and a dismissed card cannot be launched', () => {
  const { carnet } = withSession();
  carnet.launchCards.request(SESSION, { instruction: 'a' });
  carnet.launchCards.prepare(SESSION, 1, PREPARED);
  expect(() =>
    carnet.agents.create(SESSION, { name: 'x', task: 't', kind: 'research', cold: true, card: 1 }),
  ).toThrow(/mission/);
  expect(carnet.launchCards.require(SESSION, 1).status).toBe('ready');
  carnet.launchCards.dismiss(SESSION, 1);
  expect(carnet.launchCards.open(SESSION)).toEqual([]);
  expect(() => carnet.launchCards.dismiss(SESSION, 1)).toThrow(/already dismissed/);
});

test('archiving a session dismisses its open cards', () => {
  const { carnet } = withSession();
  carnet.launchCards.request(SESSION, { instruction: 'a' });
  carnet.sessions.drop(SESSION);
  expect(carnet.launchCards.open(SESSION)).toEqual([]);
});

test('a name is made of the key words of a task, without stopwords or kind words', () => {
  const { carnet } = withSession();
  const kinds = carnet.kinds();
  const name = (task: string, taken: string[] = []) =>
    suggestAgentName(task, kinds, new Set(taken));
  expect(name('Add a Redis cache to the product reads')).toBe('add-redis-cache');
  expect(name('Plan the cache of the reviews')).toBe('cache-reviews');
  expect(name('Cache les accents de la clé')).toBe('cache-accents-cle');
  expect(name('add redis cache', ['add-redis-cache', 'add-redis-cache-2'])).toBe(
    'add-redis-cache-3',
  );
  expect(name('the plan of a review')).toBeNull();
});

test("the human's pick is kept: a card defaults to it and refuses another kind", () => {
  const { carnet } = withSession();
  carnet.launchCards.request(SESSION, {
    instruction: 'Look at the cache',
    kind: 'research',
  });
  expect(() => carnet.launchCards.prepare(SESSION, 1, { ...PREPARED, kind: 'plan' })).toThrow(
    /The human chose research: keep it, not plan/,
  );
  const { kind: _kind, ...withoutKind } = PREPARED;
  carnet.launchCards.prepare(SESSION, 1, withoutKind);
  expect(carnet.launchCards.require(SESSION, 1).card).toMatchObject({ kind: 'research' });
});

test("the request's attachments are the card's unless the main gives others", () => {
  const { carnet, root } = withSession();
  const doc = join(root, 'api', 'cache.md');
  writeFileSync(doc, '# Cache\n');
  const attachments = [{ type: 'doc' as const, path: doc }];
  carnet.launchCards.request(SESSION, { instruction: 'a', kind: 'research', attachments });
  carnet.launchCards.prepare(SESSION, 1, PREPARED);
  expect(carnet.launchCards.require(SESSION, 1).card?.attachments).toEqual(attachments);
});

test('a card is checked like agent.create: no kind word in the name, a fork possible', () => {
  const { carnet } = withSession();
  carnet.launchCards.request(SESSION, { instruction: 'a' });
  expect(() => carnet.launchCards.prepare(SESSION, 1, { ...PREPARED, name: 'plan-cache' })).toThrow(
    /kind word "plan"/,
  );
  expect(() =>
    carnet.launchCards.prepare(
      SESSION,
      1,
      { ...PREPARED, mode: 'fork', mission: undefined },
      { forkUnavailable: 'the main has no conversation yet' },
    ),
  ).toThrow(/No fork: the main has no conversation yet/);
});

test('a name held by another ready card is refused', () => {
  const { carnet } = withSession();
  carnet.launchCards.request(SESSION, { instruction: 'a' });
  carnet.launchCards.request(SESSION, { instruction: 'b' });
  carnet.launchCards.prepare(SESSION, 1, PREPARED);
  expect(() => carnet.launchCards.prepare(SESSION, 2, PREPARED)).toThrow(
    /Another launch card already has the name redis-cache/,
  );
  carnet.launchCards.prepare(SESSION, 1, { ...PREPARED, task: 'Again' });
});
