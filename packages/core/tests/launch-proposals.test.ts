import { globalConfigPath } from '@rucher/config';
import { rucherPaths } from '@rucher/system';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import { enrichStatusView, suggestAgentName } from '../src/index.ts';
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
  const { proposal, text } = carnet.launchProposals.request(SESSION, {
    instruction: 'Look at the cache.\nTwo lines.',
    kind: 'research',
  });
  expect(proposal).toMatchObject({ id: 1, status: 'requested', fields: null });
  expect(text).toContain('Launch request 1.');
  expect(text).toContain('Look at the cache.\nTwo lines.');
  expect(text).toContain('Kind: research, chosen by the human, keep it.');
  expect(text).toContain('`launch_prepare` with proposal 1');
  expect(carnet.status.session(carnet.sessions.require(SESSION)).proposals).toMatchObject([
    { id: 1, status: 'requested', fields: null },
  ]);
});

test('a request names a kind that exists, and attachments it can resolve', () => {
  const { carnet } = withSession();
  expect(() => carnet.launchProposals.request(SESSION, { instruction: 'x', kind: 'nope' })).toThrow(
    /No kind named nope/,
  );
  expect(() =>
    carnet.launchProposals.request(SESSION, {
      instruction: 'x',
      attachments: [{ type: 'for_main', agent: 'ghost' }],
    }),
  ).toThrow(/No agent ghost/);
  expect(carnet.launchProposals.open(SESSION)).toEqual([]);
  expect(carnet.launchProposals.request(SESSION, { instruction: 'x' }).text).toContain(
    'Kind: not chosen',
  );
});

test('a prepared proposal is checked, then makes the session wait on the human', () => {
  const { carnet } = withSession();
  carnet.launchProposals.request(SESSION, { instruction: 'Look at the cache' });
  expect(carnet.status.session(carnet.sessions.require(SESSION)).activity).not.toBe('waiting');

  expect(() =>
    carnet.launchProposals.prepare(SESSION, 1, { ...PREPARED, mission: undefined }),
  ).toThrow(/runs cold.*pass a mission/s);
  expect(() => carnet.launchProposals.prepare(SESSION, 1, { ...PREPARED, kind: 'nope' })).toThrow(
    /No kind named nope/,
  );
  expect(() => carnet.launchProposals.prepare(SESSION, 9, PREPARED)).toThrow(
    /No launch proposal 9/,
  );
  expect(carnet.launchProposals.require(SESSION, 1).status).toBe('requested');

  carnet.launchProposals.prepare(SESSION, 1, PREPARED);
  const view = carnet.status.session(carnet.sessions.require(SESSION));
  expect(view.activity).toBe('waiting');
  expect(view.proposals).toMatchObject([{ id: 1, status: 'ready', fields: PREPARED }]);
});

test('agent.create with a proposal launches it once, and refuses a proposal not ready', () => {
  const { carnet } = withSession();
  carnet.launchProposals.request(SESSION, { instruction: 'Look at the cache' });
  const launch = (proposal: number) =>
    carnet.agents.create(SESSION, {
      name: 'redis-cache',
      task: 'Add a Redis cache',
      kind: 'research',
      cold: true,
      mission: 'm',
      proposal,
    });
  expect(() => launch(1)).toThrow(/Launch proposal 1 is requested, not ready/);
  expect(carnet.agents.list(SESSION)).toEqual([]);
  carnet.launchProposals.prepare(SESSION, 1, PREPARED);
  const { agent } = launch(1);
  expect(carnet.launchProposals.require(SESSION, 1)).toMatchObject({
    status: 'launched',
    agentId: agent.id,
  });
  expect(carnet.status.session(carnet.sessions.require(SESSION)).proposals).toEqual([]);
  expect(() => launch(1)).toThrow(/Launch proposal 1 is launched/);
});

test('a failed launch leaves the proposal ready, and a dismissed proposal cannot be launched', () => {
  const { carnet } = withSession();
  carnet.launchProposals.request(SESSION, { instruction: 'a' });
  carnet.launchProposals.prepare(SESSION, 1, PREPARED);
  expect(() => carnet.agents.create(SESSION, { name: 'plan-cache', proposal: 1 })).toThrow(
    /kind word/,
  );
  expect(carnet.launchProposals.require(SESSION, 1).status).toBe('ready');
  carnet.launchProposals.dismiss(SESSION, 1);
  expect(carnet.launchProposals.open(SESSION)).toEqual([]);
  expect(() => carnet.launchProposals.dismiss(SESSION, 1)).toThrow(/already dismissed/);
});

test('archiving a session dismisses its open proposals', () => {
  const { carnet } = withSession();
  carnet.launchProposals.request(SESSION, { instruction: 'a' });
  carnet.sessions.drop(SESSION);
  expect(carnet.launchProposals.open(SESSION)).toEqual([]);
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

test("the human's pick is kept: a proposal defaults to it and refuses another kind", () => {
  const { carnet } = withSession();
  carnet.launchProposals.request(SESSION, {
    instruction: 'Look at the cache',
    kind: 'research',
  });
  expect(() => carnet.launchProposals.prepare(SESSION, 1, { ...PREPARED, kind: 'plan' })).toThrow(
    /The human chose research: keep it, not plan/,
  );
  const { kind: _kind, ...withoutKind } = PREPARED;
  carnet.launchProposals.prepare(SESSION, 1, withoutKind);
  expect(carnet.launchProposals.require(SESSION, 1).fields).toMatchObject({ kind: 'research' });
});

test("the request's attachments are the proposal's unless the main gives others", () => {
  const { carnet, root } = withSession();
  const doc = join(root, 'api', 'cache.md');
  writeFileSync(doc, '# Cache\n');
  const attachments = [{ type: 'doc' as const, path: doc }];
  carnet.launchProposals.request(SESSION, { instruction: 'a', kind: 'research', attachments });
  carnet.launchProposals.prepare(SESSION, 1, PREPARED);
  expect(carnet.launchProposals.require(SESSION, 1).fields?.attachments).toEqual(attachments);
});

test('a proposal is checked like agent.create: no kind word in the name, a fork possible', () => {
  const { carnet } = withSession();
  carnet.launchProposals.request(SESSION, { instruction: 'a' });
  expect(() =>
    carnet.launchProposals.prepare(SESSION, 1, { ...PREPARED, name: 'plan-cache' }),
  ).toThrow(/kind word "plan"/);
  expect(() =>
    carnet.launchProposals.prepare(
      SESSION,
      1,
      { ...PREPARED, mode: 'fork', mission: undefined },
      { forkUnavailable: 'the main has no conversation yet' },
    ),
  ).toThrow(/No fork: the main has no conversation yet/);
});

test('agent.create with a proposal takes the stored fields when the client omits them', () => {
  const { carnet } = withSession();
  carnet.launchProposals.request(SESSION, { instruction: 'Look at the cache' });
  carnet.launchProposals.prepare(SESSION, 1, PREPARED);
  const { agent } = carnet.agents.create(SESSION, { proposal: 1 });
  expect(agent).toMatchObject({ name: 'redis-cache', kind: 'research' });
  expect(carnet.launchProposals.require(SESSION, 1).status).toBe('launched');
});

test('an empty attachments list keeps the request attachments', () => {
  const { carnet, root } = withSession();
  const doc = join(root, 'api', 'cache.md');
  writeFileSync(doc, '# Cache\n');
  const attachments = [{ type: 'doc' as const, path: doc }];
  carnet.launchProposals.request(SESSION, { instruction: 'a', kind: 'research', attachments });
  carnet.launchProposals.prepare(SESSION, 1, { ...PREPARED, attachments: [] });
  expect(carnet.launchProposals.require(SESSION, 1).fields?.attachments).toEqual(attachments);
});

test('prepare refuses a review with no target, and an archived session', () => {
  const { carnet } = withSession();
  carnet.launchProposals.request(SESSION, { instruction: 'Review it', kind: 'review' });
  expect(() =>
    carnet.launchProposals.prepare(SESSION, 1, {
      name: 'cache-check',
      task: 'Review the cache',
      kind: 'review',
      mode: 'cold',
      mission: 'Review the cache.',
    }),
  ).toThrow(/needs a target/);
  carnet.sessions.drop(SESSION);
  expect(() => carnet.launchProposals.request(SESSION, { instruction: 'again' })).toThrow(
    /archived/,
  );
});

test('launch.suggest skips a name a ready proposal already holds', () => {
  const { carnet } = withSession();
  carnet.launchProposals.request(SESSION, { instruction: 'Add a Redis cache' });
  carnet.launchProposals.prepare(SESSION, 1, { ...PREPARED, name: 'add-redis-cache' });
  const suggestion = carnet.suggestLaunch(
    SESSION,
    { kind: 'research', task: 'Add a Redis cache' },
    { forkUnavailable: null },
  );
  expect(suggestion.name).toBe('add-redis-cache-2');
});

test('an unreadable ready proposal is skipped and does not keep the session waiting', () => {
  const { carnet } = withSession();
  carnet.launchProposals.request(SESSION, { instruction: 'Look at the cache' });
  carnet.launchProposals.prepare(SESSION, 1, PREPARED);
  carnet.db.prepare(`UPDATE launch_proposals SET fields = 'not-json' WHERE id = 1`).run();
  expect(carnet.launchProposals.open(SESSION)).toEqual([]);
  expect(() => carnet.launchProposals.require(SESSION, 1)).toThrow(/unreadable/);
  const view = carnet.status.session(carnet.sessions.require(SESSION));
  expect(view.proposals).toEqual([]);
  expect(view.activity).not.toBe('waiting');
});

test('a name held by another ready proposal is refused', () => {
  const { carnet } = withSession();
  carnet.launchProposals.request(SESSION, { instruction: 'a' });
  carnet.launchProposals.request(SESSION, { instruction: 'b' });
  carnet.launchProposals.prepare(SESSION, 1, PREPARED);
  expect(() => carnet.launchProposals.prepare(SESSION, 2, PREPARED)).toThrow(
    /Another launch proposal already has the name redis-cache/,
  );
  carnet.launchProposals.prepare(SESSION, 1, { ...PREPARED, task: 'Again' });
});

test('agent.create without a task takes the label of the mission', () => {
  const { carnet } = withSession();
  const { agent } = carnet.agents.create(SESSION, {
    name: 'ttl-scan',
    kind: 'research',
    cold: true,
    mission: 'Look at the Redis cache. Then report on the TTLs.',
  });
  expect(agent.task).toBe('Look at the Redis cache.');
  expect(() => carnet.agents.create(SESSION, { name: 'other', kind: 'research' })).toThrow(
    /a task or a mission/,
  );
});

test('a proposal view carries the request as one line', () => {
  const { carnet } = withSession();
  carnet.launchProposals.request(SESSION, { instruction: 'Audit the TTLs.\nThen report.' });
  const view = enrichStatusView(carnet.status.view({ all: true }), { compact: false });
  expect(view.sessions[0]!.proposals[0]!.label).toBe('Audit the TTLs.');
});

test('a proposal prepared again drops the problem it had', () => {
  const { carnet } = withSession();
  const { id } = carnet.launchProposals.add(SESSION, { instruction: 'Look at the cache' });
  expect(carnet.launchProposals.ready(SESSION, id, PREPARED, 'No repo').problem).toBe('No repo');
  expect(carnet.launchProposals.prepare(SESSION, id, PREPARED).problem).toBeNull();
  carnet.launchProposals.ready(SESSION, id, PREPARED, 'No repo');
  expect(carnet.launchProposals.dismiss(SESSION, id).problem).toBe('No repo');
});

test("the main's own proposal is ready at once, and revised like any other", () => {
  const { carnet } = withSession();
  const proposal = carnet.launchProposals.propose(SESSION, PREPARED);
  expect(proposal).toMatchObject({
    id: 1,
    status: 'ready',
    request: { instruction: 'Find where the reads are slow.' },
    fields: PREPARED,
  });
  expect(carnet.status.session(carnet.sessions.require(SESSION)).activity).toBe('waiting');
  expect(carnet.agents.list(SESSION)).toEqual([]);
  carnet.launchProposals.prepare(SESSION, 1, { ...PREPARED, kind: 'plan' });
  expect(carnet.launchProposals.require(SESSION, 1).fields).toMatchObject({ kind: 'plan' });
  expect(carnet.agents.create(SESSION, { proposal: 1 }).agent.name).toBe('redis-cache');
});

test('a proposal the checks refuse leaves no row', () => {
  const { carnet } = withSession();
  expect(() =>
    carnet.launchProposals.propose(SESSION, { ...PREPARED, mission: undefined }),
  ).toThrow(/runs cold.*pass a mission.*call launch_propose again/s);
  expect(carnet.launchProposals.open(SESSION)).toEqual([]);

  carnet.launchProposals.propose(SESSION, PREPARED);
  expect(() => carnet.launchProposals.propose(SESSION, PREPARED)).toThrow(
    /Another launch proposal already has the name redis-cache/,
  );
  carnet.agents.create(SESSION, { proposal: 1 });
  expect(() => carnet.launchProposals.propose(SESSION, PREPARED)).toThrow(
    /An open agent already has the name redis-cache/,
  );
  expect(carnet.launchProposals.open(SESSION)).toEqual([]);
});

test.each(['claude-code/haiku', 'claude-code'])(
  'an owner pick is refused when the preset names %s and run.allowed is set',
  (run) => {
    const { carnet } = withSession();
    const config = rucherPaths(carnet.env).config;
    mkdirSync(join(config, 'presets'), { recursive: true });
    writeFileSync(
      join(config, 'presets', 'quick.md'),
      `---\nname: quick\nkind: review\nmode: cold\nrun: ${run}\n---\nLook.\n`,
    );
    const path = globalConfigPath(config);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, JSON.stringify({ run: { allowed: ['claude-code/sonnet'] } }));
    const fields = {
      name: 'look',
      task: 't',
      preset: 'quick',
      mode: 'cold' as const,
      mission: 'Check it',
      target: 'main',
      model: 'opus',
    };
    expect(() => carnet.launchProposals.propose(SESSION, fields)).toThrow(
      /The preset names the run/,
    );
    expect(carnet.launchProposals.open(SESSION)).toEqual([]);
    const said = carnet.launchProposals.propose(SESSION, { ...fields, person: true });
    expect(said.fields).toMatchObject({ model: 'opus', person: true });
  },
);
