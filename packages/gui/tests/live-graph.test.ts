import { createSSRApp } from 'vue';
import { renderToString } from 'vue/server-renderer';
import { describe, expect, test } from 'vite-plus/test';
import type { JobStepView, StepLive, StepState } from '@rucher/protocol';
import { jobGroups } from '../src/desk/jobs.ts';
import { graphOf } from '../src/modal/graph.ts';
import PlanGraph from '../src/modal/PlanGraph.vue';

function view(id: string, live: StepLive, over: Partial<JobStepView> = {}): JobStepView {
  return {
    step: { id, title: id, kind: 'implement', brief: { goal: `Do ${id}`, why: 'w', done: 'd' } },
    wave: 1,
    column: 0,
    row: 0,
    after: [],
    state: 'running',
    waitsOn: [],
    move: null,
    agent: null,
    round: 0,
    live,
    ...over,
  };
}

const STATES: [string, StepState, string, string, string][] = [
  ['waits', 'waiting', 'waits for Schema', 'next', 'unstarted'],
  ['ready', 'ready', 'ready', 'next', 'unstarted'],
  ['machine', 'running', 'held by the machine', 'held', 'held'],
  ['work', 'running', 'at work', 'working', 'working'],
  ['handed', 'handed-in', 'handed in', 'held', 'held'],
  ['back', 'running', 'sent back · round 2 of 3', 'working', 'working'],
  ['applied', 'applied', 'applied', 'done', 'settled'],
  ['accepted', 'done', 'accepted', 'done', 'settled'],
  ['blocked', 'blocked', 'blocked', 'yours', 'yours'],
  ['skipped', 'skipped', 'skipped', 'skipped', 'skipped'],
];

describe('a step of a running job', () => {
  test.each(STATES)('%s reads as the server says it', async (id, state, text, sent, tone) => {
    const steps = [view(id, { text, tone: sent, why: `Why of ${id}.` }, { state })];
    const [node] = graphOf(steps).nodes;
    expect(node).toMatchObject({ state: text, tone, why: `Why of ${id}.` });
    expect(node!.glyph).not.toBeNull();
    expect(node!.label).toContain(text);
    expect(node!.label).toContain(`Why of ${id}.`);
    const html = await renderToString(createSSRApp(PlanGraph, { steps, selected: null }));
    expect(html).toContain(text);
    expect(html).toContain('Job graph');
  });

  test('the state the client would have worked out is not shown', () => {
    const [node] = graphOf([
      view('a', { text: 'held by the machine', tone: 'held' }, { move: 'user' }),
    ]).nodes;
    expect(node).toMatchObject({ state: 'held by the machine', tone: 'held' });
  });

  test('a reason is read once and ends its own sentence in the name', () => {
    const name = (why: string) =>
      graphOf([view('a', { text: 'waits for b', tone: 'next', why }, { reads: 'the job' })])
        .nodes[0]!.label;
    expect(name('Waits for b.')).not.toContain('Waits for b');
    const twice = view('b', { text: 'held', tone: 'held', why: 'No room.' }, {});
    twice.change = 'changed in version 2';
    expect(graphOf([twice]).nodes[0]!.label).toContain('No room. changed in version 2');
  });

  test('a single step and loop are counted as such', async () => {
    const html = await renderToString(
      createSSRApp(PlanGraph, {
        steps: [view('a', { text: 'ready', tone: 'next' })],
        selected: null,
      }),
    );
    expect(html).toContain('Job graph, 1 step, 0 loops');
  });

  test('a tone the client does not know shows as not started', () => {
    expect(graphOf([view('a', { text: 'new', tone: 'later' })]).nodes[0]!.tone).toBe('unstarted');
  });

  test('its choices and its agent are there to take', async () => {
    const choices = [{ item: 'step:1:a', option: 'step:skip', label: 'Skip' }];
    const steps = [
      view('a', { text: 'blocked', tone: 'yours', choices }, { agent: 'cart', state: 'blocked' }),
    ];
    const html = await renderToString(createSSRApp(PlanGraph, { steps, selected: null }));
    expect(html).toContain('Choices for a');
    expect(html).toContain('data-testid="step-choice-step:skip"');
    expect(html).toContain('Open cart');
  });

  test('a step that differs from the approved ones is marked', async () => {
    const steps = [view('a', { text: 'ready', tone: 'next' }, { change: 'changed in version 3' })];
    const html = await renderToString(createSSRApp(PlanGraph, { steps, selected: null }));
    expect(html).toContain('data-testid="graph-change"');
    expect(html).toContain('changed in version 3');
  });

  test('a new state moves nothing', () => {
    const at = (text: string) =>
      graphOf([view('a', { text, tone: 'working' })]).nodes.map(({ x, y }) => [x, y]);
    expect(at('at work')).toEqual(at('sent back · round 2 of 3'));
  });
});

test("a job's line carries its progress", () => {
  const progress = { text: '4 of 9 steps', plan: 'planner' };
  const job = { id: 1, title: 'Cache', state: 'open', agents: [], finished: [], progress };
  const [group] = jobGroups({ jobs: [job as never], agents: [] });
  expect(group!.progress).toEqual(progress);
});
