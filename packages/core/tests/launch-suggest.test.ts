import {
  KindsListResultSchema,
  KindsShowResultSchema,
  LaunchSuggestResultSchema,
  WorkflowsListResultSchema,
  WorkflowsShowResultSchema,
} from '@rucher/protocol';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import * as z from 'zod/v4';
import {
  type Carnet,
  kindsListData,
  kindsShowData,
  type LaunchHost,
  workflowsListData,
  workflowsShowData,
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
    workflow: null,
    stepIndex: null,
    mode: 'fork',
    forkUnavailable: null,
    harness: 'claude-code',
    runSource: "the main's",
    worktree: false,
    mission: null,
    askMain: null,
    problems: [],
  });
});

test('without a fork the card goes cold and pre-fills the mission from the task and attachments', () => {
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
    worktree: true,
    problems: [],
  });
  expect(result.runSource).toMatch(/^run\.default \(/);
  expect(result.mission).toBe(
    'Add a Redis cache to the product reads.\n\nYou are an implement agent. Attached: the plan of redis and api/cache.md.',
  );
  expect(result.askMain).toBe(
    'Launch a cold implement agent for this task: Add a Redis cache to the product reads. Attached: the plan of redis and api/cache.md. Write its mission, then launch it: `agent_create` with `kind: implement`, `cold: true` and the attachments.',
  );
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
    expect.stringMatching(/^A fork keeps the main's harness and model/),
    'opus does not take effort max',
    'No agent ghost in this session',
    'A document is given by absolute path, not docs/cache.md',
    'No reference 9 in this session',
  ]);
  expect(() => carnet.suggestLaunch(SESSION, {}, FORK)).toThrow(/kind is required/);
  expect(() => carnet.suggestLaunch(SESSION, { kind: 'nope' }, FORK)).toThrow(
    /No kind or workflow named nope/,
  );
});

test('a workflow suggests its first step; a run its next spawn with what the step before hands on', () => {
  const { carnet, root } = withSession();
  expect(suggest(carnet, { kind: 'feature' })).toMatchObject({
    kind: 'research',
    workflow: 'feature',
    stepIndex: 0,
  });
  const finish = (body: string) => {
    const path = join(root, `cart-${Math.random().toString(36).slice(2)}.md`);
    writeFileSync(path, body);
    carnet.agents.finishWith(SESSION, 'cart', { reportPath: path });
  };
  carnet.agents.create(SESSION, { name: 'cart', task: 't', kind: 'feature', baseCommit: 'abc' });
  finish('## For the main\n\nok\n');
  carnet.agents.promoteWith(SESSION, 'cart', { kind: 'plan' });
  finish('## Plan\n\n1. Add the table\n');
  carnet.agents.promoteWith(SESSION, 'cart', { kind: 'implement', worktree: '/wt/cart' });
  finish('## Done\n\n- cart\n');
  const result = suggest(carnet, { workflowRun: 1, mode: 'cold', task: 'Review the cart' });
  expect(result).toMatchObject({ kind: 'review', workflow: 'feature', stepIndex: 3 });
  expect(result.mission).toMatch(
    /^Review the cart\.\n\nYou are a review agent, step 4 of the feature workflow\./,
  );
  // The main is not told what Carnet attaches from the step before.
  expect(result.askMain).toBe(
    'Launch a cold review agent as step 4 of the feature workflow for this task: Review the cart. Write its mission, then launch it: `agent_create` with `workflow_run: 1` and `cold: true`.',
  );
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

test('the kinds and workflows reads match the protocol', () => {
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
  const workflows = workflowsListData(carnet.workflows());
  parses(WorkflowsListResultSchema, workflows);
  expect(workflows.workflows.find((workflow) => workflow.name === 'feature')?.steps).toEqual([
    'research',
    'plan',
    'implement',
    'review',
  ]);
  const feature = workflowsShowData(carnet.workflows(), 'feature');
  parses(WorkflowsShowResultSchema, feature);
  expect(feature.workflow.steps[3]).toMatchObject({ kind: 'review', via: 'spawn' });
  expect(() => workflowsShowData(carnet.workflows(), 'nope')).toThrow(/No workflow named nope/);
});
