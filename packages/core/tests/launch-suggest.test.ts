import {
  KindsListResultSchema,
  KindsShowResultSchema,
  LaunchSuggestResultSchema,
} from '@rucher/protocol';
import { globalConfigPath } from '@rucher/config';
import { rucherPaths } from '@rucher/system';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import * as z from 'zod/v4';
import {
  type Carnet,
  enrichStatusView,
  kindsListData,
  kindsShowData,
  type LaunchHost,
} from '../src/index.ts';
import { SESSION, withSession } from './helpers.ts';

const FORK: LaunchHost = { forkUnavailable: null };
const NO_FORK: LaunchHost = { forkUnavailable: 'the claude-code harness cannot fork' };

function parses(schema: z.ZodType, value: unknown): void {
  const parsed = schema.safeParse(value);
  expect(parsed.error ? z.prettifyError(parsed.error) : undefined).toBeUndefined();
}

function suggest(carnet: Carnet, input: Parameters<Carnet['suggestLaunch']>[1], host = FORK) {
  const result = carnet.suggestLaunch(SESSION, input, host);
  parses(LaunchSuggestResultSchema, result);
  return result;
}

test("a fork takes the main's run and needs no mission", () => {
  const { carnet } = withSession();
  expect(suggest(carnet, { kind: 'plan', task: 'Cache the reads' })).toMatchObject({
    kind: 'plan',
    mode: 'fork',
    forkUnavailable: null,
    harness: 'claude-code',
    runSource: "the session's",
    repos: [],
    mission: null,
    problems: [],
  });
});

test('without a fork the proposal goes cold and pre-fills the mission from the task and attachments', () => {
  const { carnet, root } = withSession();
  carnet.agents.start(SESSION, { name: 'redis', task: 't', kind: 'plan' });
  const doc = join(root, 'api', 'cache.md');
  writeFileSync(doc, '# Cache design\n');
  const result = suggest(
    carnet,
    {
      kind: 'implement',
      task: 'Add a Redis cache to the product reads',
      attachments: [
        { type: 'deliverable', agent: 'redis', section: 'plan' },
        { type: 'doc', path: doc },
      ],
    },
    NO_FORK,
  );
  expect(result).toMatchObject({
    mode: 'cold',
    forkUnavailable: NO_FORK.forkUnavailable,
    repos: ['api'],
    problems: [],
  });
  expect(result.runSource).toMatch(/^run\.default \(/);
  expect(result.mission).toBe(
    'Add a Redis cache to the product reads.\n\nAttached: the plan of redis and api/cache.md.',
  );
  expect(result.name).toBe('add-redis-cache');
  // A read stores no document.
  expect(carnet.references.list(SESSION, { all: true })).toEqual([]);
});

test('choices agent.create would refuse come back as problems', () => {
  const { carnet } = withSession();
  const result = suggest(
    carnet,
    {
      kind: 'research',
      mode: 'fork',
      model: 'opus',
      effort: 'max',
      attachments: [
        { type: 'for_main', agent: 'ghost' },
        { type: 'doc', path: 'docs/cache.md' },
        { type: 'ref', id: 9 },
      ],
    },
    { forkUnavailable: 'the main has not started', efforts: () => ['low', 'high'] },
  );
  expect(result.mode).toBe('fork');
  expect(result.problems).toEqual([
    'No fork: the main has not started',
    expect.stringMatching(/^A fork keeps the session's harness and model/),
    'opus does not take effort max: it takes only low, high',
    'No agent ghost in this session',
    'A document is given by absolute path, not docs/cache.md',
    'No reference 9 in this session',
  ]);
  expect(() => carnet.suggestLaunch(SESSION, {}, FORK)).toThrow(/kind is required/);
  expect(() => carnet.suggestLaunch(SESSION, { kind: 'nope' }, FORK)).toThrow(/No kind named nope/);
});

test('a job suggests its next step with what the step before hands on', () => {
  const { carnet, root } = withSession();
  carnet.agents.create(SESSION, {
    name: 'cart',
    task: 't',
    kind: 'implement',
    isolated: '/wt/cart',
    then: [{ kind: 'review', via: 'spawn' }],
  });
  const path = join(root, 'cart.md');
  writeFileSync(path, '## Done\n\n- cart\n');
  carnet.agents.finishWith(SESSION, 'cart', { reportPath: path });
  const result = suggest(carnet, {
    kind: 'review',
    job: 1,
    mode: 'cold',
    task: 'Review the cart',
  });
  expect(result).toMatchObject({ kind: 'review', problems: [] });
  expect(result.mission).toMatch(/^Review the cart\./);
});

test('a main above context.coldAbove suggests cold', () => {
  const { carnet } = withSession();
  expect(suggest(carnet, { kind: 'plan' }, { ...FORK, mainTokens: 190_000 })).toMatchObject({
    mode: 'fork',
    mainContext: { tokens: 190_000, coldAbove: 180_000 },
    suggestCold: true,
  });
  expect(suggest(carnet, { kind: 'plan' }, { ...FORK, mainTokens: 20_000 }).suggestCold).toBe(
    false,
  );
});

test('the kinds reads match the protocol', () => {
  const { carnet } = withSession();
  const kinds = kindsListData(carnet.kinds());
  parses(KindsListResultSchema, kinds);
  expect(kinds.kinds.find((kind) => kind.name === 'plan')).toEqual({
    name: 'plan',
    layer: 'built-in',
    extends: null,
    path: null,
    valid: true,
    abbr: 'pl',
    mode: 'fork',
    access: ['read-only'],
    target: 'none',
    problems: false,
  });
  const plan = kindsShowData(carnet.kinds(), 'plan');
  parses(KindsShowResultSchema, plan);
  expect(plan).toMatchObject({
    kind: { name: 'plan', mode: 'fork' },
    chain: [{ name: 'plan', layer: 'built-in', path: null }],
    sources: { abbr: 'plan', contract: 'plan' },
  });
  expect(() => kindsShowData(carnet.kinds(), 'nope')).toThrow(/No kind named nope/);
});

test('targets are main and the open worktree agents at rest; none for a kind with no target', () => {
  const { carnet, root } = withSession();
  expect(suggest(carnet, { kind: 'review' }).targets).toEqual(['main']);
  expect(suggest(carnet, { kind: 'plan' }).targets).toEqual([]);
  carnet.agents.create(SESSION, {
    name: 'cart',
    task: 't',
    kind: 'implement',
    isolated: '/wt/cart',
  });
  expect(suggest(carnet, { kind: 'review' }).targets).toEqual(['main']);
  const path = join(root, 'cart.md');
  writeFileSync(path, '## Done\n\n- cart\n');
  carnet.agents.finishWith(SESSION, 'cart', { reportPath: path });
  expect(suggest(carnet, { kind: 'review' }).targets).toEqual(['main', 'cart']);
});

test('attachable lists what each agent with a report hands on, a plan only from a kind that produces one', () => {
  const { carnet, root } = withSession();
  const finish = (name: string) => {
    const path = join(root, `${name}.md`);
    writeFileSync(path, '## Plan\n\n1. Step\n');
    carnet.agents.finishWith(SESSION, name, { reportPath: path });
  };
  carnet.agents.create(SESSION, { name: 'redis', task: 't', kind: 'plan' });
  carnet.agents.create(SESSION, { name: 'scan', task: 't', kind: 'research' });
  const attachable = () =>
    enrichStatusView(carnet.status.view({ all: true }), { compact: false }).sessions[0]!.attachable;
  expect(attachable()).toEqual([]);
  finish('redis');
  finish('scan');
  expect(attachable()).toEqual([
    {
      label: 'the plan of redis',
      attachment: { type: 'deliverable', agent: 'redis', section: 'plan' },
    },
    {
      label: 'the report of redis',
      attachment: { type: 'deliverable', agent: 'redis', section: 'report' },
    },
    { label: 'the summary of redis', attachment: { type: 'for_main', agent: 'redis' } },
    {
      label: 'the report of scan',
      attachment: { type: 'deliverable', agent: 'scan', section: 'report' },
    },
    { label: 'the summary of scan', attachment: { type: 'for_main', agent: 'scan' } },
  ]);
  const view = carnet.status.view({ all: true });
  const archived = { ...view, sessions: [{ ...view.sessions[0]!, age: 'archived' as const }] };
  expect(enrichStatusView(archived, { compact: false }).sessions[0]!.attachable).toEqual([]);
});

test('a cold launch with a blank mission is a problem; the mission left out is not', () => {
  const { carnet } = withSession();
  expect(suggest(carnet, { kind: 'review', mode: 'cold', target: 'main' }).problems).toEqual([]);
  expect(
    suggest(carnet, { kind: 'review', mode: 'cold', target: 'main', mission: ' ' }).problems,
  ).toEqual([expect.stringMatching(/needs a mission/)]);
  expect(
    suggest(carnet, { kind: 'review', mode: 'cold', target: 'main', mission: 'Review it.' })
      .problems,
  ).toEqual([]);
});

test('name and label come from the task, else from the mission', () => {
  const { carnet } = withSession();
  expect(suggest(carnet, { kind: 'plan', task: 'Cache the reads. Quickly.' })).toMatchObject({
    name: 'cache-reads-quickly',
    label: 'Cache the reads.',
  });
  expect(
    suggest(carnet, { kind: 'plan', mission: 'Index the orders table. Then report.' }),
  ).toMatchObject({ name: 'index-orders-table', label: 'Index the orders table.' });
  expect(suggest(carnet, { kind: 'plan' })).toMatchObject({ name: null, label: null });
});

test('a default on a harness that is off is a problem of the suggestion', () => {
  const { carnet } = withSession();
  const path = globalConfigPath(rucherPaths(carnet.env).config);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify({ harness: { 'claude-code': { enabled: false } } }));
  const result = suggest(carnet, { kind: 'research', mode: 'cold', mission: 'Look.' });
  expect(result.harness).toBe('claude-code');
  expect(result.problems.join(' ')).toMatch(/claude-code is off in Harnesses/);
});

test('a type on a harness that is off is a problem of the suggestion', () => {
  const { carnet } = withSession();
  const path = globalConfigPath(rucherPaths(carnet.env).config);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(
    path,
    JSON.stringify({
      harness: { 'claude-code': { enabled: false } },
      run: { review: 'claude-code/opus' },
    }),
  );
  const result = suggest(carnet, {
    kind: 'review',
    mode: 'cold',
    target: 'main',
    mission: 'Review it.',
  });
  expect(result.problems.join(' ')).toMatch(/claude-code is off in Harnesses/);
});

test('a broken config is a problem of the suggestion, not its failure', () => {
  const { carnet } = withSession();
  const path = globalConfigPath(rucherPaths(carnet.env).config);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify({ run: { review: { modle: 'opus' } } }));
  expect(suggest(carnet, { kind: 'research', mode: 'cold' })).toMatchObject({
    runSource: 'unresolved',
    problems: [expect.stringContaining('modle')],
  });
});

test('a broken config with no last valid copy is a problem of a cold suggestion only', () => {
  const { carnet } = withSession();
  const path = globalConfigPath(rucherPaths(carnet.env).config);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify({ atonomy: 'auto' }));
  expect(suggest(carnet, { kind: 'plan', task: 'Cache the reads' }).problems).toEqual([]);
  expect(suggest(carnet, { kind: 'research', mode: 'cold', mission: 'Look.' })).toMatchObject({
    runSource: 'unresolved',
    problems: [expect.stringContaining('atonomy')],
  });
});

test('an unknown job is a problem of the suggestion, not its failure', () => {
  const { carnet } = withSession();
  expect(suggest(carnet, { kind: 'research', mode: 'cold', job: 99 })).toMatchObject({
    kind: 'research',
  });
});
