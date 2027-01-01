import { createSSRApp } from 'vue';
import { renderToString } from 'vue/server-renderer';
import { describe, expect, test } from 'vite-plus/test';
import type { JobStepView, StepProblem, StepState, UndrawnStep } from '@rucher/protocol';
import {
  CARD,
  firstNode,
  type Graph,
  graphOf,
  LOOP_LABEL,
  neighbour,
  type Node,
  notesOf,
} from '../src/modal/graph.ts';
import PlanGraph from '../src/modal/PlanGraph.vue';

interface Given {
  id: string;
  title?: string;
  column?: number;
  row?: number;
  after?: string[];
  back?: string;
  state?: StepState;
  round?: number;
  waitsOn?: string[];
  move?: JobStepView['move'];
}

function view({ id, title = id, back, after = [], ...given }: Given): JobStepView {
  return {
    step: {
      id,
      title,
      kind: 'implement',
      brief: { goal: `Do ${title}`, why: 'w', done: 'd' },
      ...(back ? { loop: { back } } : {}),
    },
    wave: 1,
    column: given.column ?? 0,
    row: given.row ?? 0,
    after,
    state: given.state ?? (after.length > 0 ? 'waiting' : 'ready'),
    waitsOn: given.waitsOn ?? after,
    move: given.move ?? null,
    agent: null,
    round: given.round ?? 0,
    ...(back ? { rounds: 3 } : {}),
    abbr: 'im',
    runTag: 'claude·cold·opus·medium',
    level: 2,
  };
}

type Row = [string, string, number, number, string[], string?];
// Ten steps and five loops, laid out as a server does.
const ROWS: Row[] = [
  ['s1', 'Schema + migration', 0, 0, []],
  ['r1', 'Schema review', 1, 0, ['s1'], 's1'],
  ['s2', 'Redis client', 0, 1, []],
  ['r2', 'Client review', 1, 1, ['s2'], 's2'],
  ['s4', 'Front headers', 0, 2, []],
  ['m4', 'Measure hit rate', 1, 2, ['s4'], 's4'],
  ['s3', 'Invalidation', 2, 0.5, ['r1', 'r2']],
  ['r3', 'Invalidation review', 3, 0.5, ['s3'], 's3'],
  ['s5', 'E2E tests', 4, 0.5, ['r3', 'm4']],
  ['r5', 'Final review', 5, 0.5, ['s5'], 's5'],
];
const plan = (over: Record<string, Partial<Given>> = {}): JobStepView[] =>
  ROWS.map(([id, title, column, row, after, back]) =>
    view({ id, title, column, row, after, ...(back ? { back } : {}), ...over[id] }),
  );

const node = (nodes: Node[], id: string): Node => nodes.find((one) => one.id === id)!;

const render = (props: {
  steps: JobStepView[];
  problems?: StepProblem[];
  warnings?: StepProblem[];
  selected?: string;
}) => renderToString(createSSRApp(PlanGraph, { selected: null, ...props }));

const overlap = (a: Node, x: number, y: number, width: number, height: number) =>
  x < a.x + CARD.width && x + width > a.x && y < a.y + CARD.height && y + height > a.y;

describe('the plan of ten steps and five loops', () => {
  const graph = graphOf(plan());

  test('every step, arrow and loop is there, and no card or label covers another', () => {
    expect(graph.nodes).toHaveLength(10);
    expect(graph.edges).toHaveLength(9);
    expect(graph.loops.map(({ text }) => text)).toEqual(Array(5).fill('up to 3 rounds'));
    for (const one of graph.nodes) {
      for (const other of graph.nodes.filter((next) => next !== one)) {
        expect(overlap(one, other.x, other.y, CARD.width, CARD.height)).toBe(false);
      }
      for (const loop of graph.loops) {
        expect(overlap(one, loop.x, loop.y, LOOP_LABEL, 20)).toBe(false);
      }
    }
  });

  test('a screen reader gets each step with what it follows and its loop', () => {
    expect(node(graph.nodes, 's3').label).toBe(
      'Invalidation, implement, claude cold opus medium, load medium, waits for 2 steps, follows Schema review and Client review',
    );
    expect(node(graph.nodes, 'r2').label).toContain('loops back to Redis client, up to 3 rounds');
  });

  test('the arrow keys reach every step', () => {
    const go = (from: string, ...ways: Parameters<typeof neighbour>[2][]) =>
      ways.reduce((at, way) => neighbour(graph.nodes, at, way) ?? at, node(graph.nodes, from)).id;
    expect(firstNode(graph.nodes)!.id).toBe('s1');
    expect(go('s1', 'down')).toBe('s2');
    expect(go('s1', 'down', 'down')).toBe('s4');
    expect(go('s4', 'right')).toBe('m4');
    expect(go('s1', 'right', 'right')).toBe('s3');
    expect(go('s3', 'right', 'right', 'right')).toBe('r5');
    expect(go('r5', 'right')).toBe('r5');
    expect(go('s3', 'left')).toBe('r1');
    expect(go('s1', 'up')).toBe('s1');
  });

  test('it is one tab stop, on the selected step, whose brief and state are read below', async () => {
    const html = await render({ steps: plan(), selected: 's3' });
    expect(html.match(/<button/g)).toHaveLength(10);
    expect(html.match(/tabindex="-1"/g)).toHaveLength(9);
    expect(html).toContain('Do Invalidation');
    expect(html).toContain('Plan graph, 10 steps, 5 loops');
    for (const shown of ['[im]', 'claude·cold·opus·medium', 'load medium', 'waits for 2 steps']) {
      expect(html).toContain(shown);
    }
  });

  test('a loop sent back says its round, and what waits on the person stands out', () => {
    const live = graphOf(
      plan({
        s1: { state: 'applied' },
        r1: { state: 'done' },
        s2: { state: 'running', move: 'agent' },
        r2: { state: 'held', round: 1, waitsOn: ['s2'] },
        m4: { state: 'running', move: 'user' },
      }),
    );
    expect(live.loops.filter(({ active }) => active).map(({ text }) => text)).toEqual([
      'round 1 of 3',
    ]);
    expect(live.loops[0]!.text).toBe('0 rounds');
    expect(node(live.nodes, 'm4')).toMatchObject({ tone: 'yours', state: 'waits on you' });
    expect(node(live.nodes, 's3').tone).toBe('unstarted');
  });
});

test('a single step is a graph without arrows', async () => {
  const graph = graphOf([view({ id: 's1' })]);
  expect([graph.nodes.length, graph.edges.length, graph.loops.length]).toEqual([1, 0, 0]);
  expect(neighbour(graph.nodes, graph.nodes[0]!, 'right')).toBeUndefined();
  expect(await render({ steps: [view({ id: 's1' })] })).toContain('tabindex="0"');
});

test('a long arrow runs on its own row and turns just before its target', () => {
  const graph = graphOf([
    view({ id: 'a' }),
    view({ id: 'x', row: 1 }),
    view({ id: 'b1', column: 1, after: ['a'] }),
    view({ id: 'b2', column: 1, row: 2, after: ['a'] }),
    view({ id: 'd', column: 2, after: ['b1', 'x'] }),
  ]);
  const long = graph.edges.find(({ id }) => id === 'x>d')!;
  const from = node(graph.nodes, 'x');
  const to = node(graph.nodes, 'd');
  const height = from.y + CARD.height / 2;
  expect(long.points.slice(0, 2)).toEqual([
    [from.x + CARD.width + 2, height],
    [to.x - 20, height],
  ]);
  for (const one of graph.nodes.filter((next) => next.column === 1)) {
    expect(height < one.y || height > one.y + CARD.height).toBe(true);
  }
});

// What no drawing may do: a line through a card, or two unrelated lines on one another.
function faults(graph: Graph): string[] {
  const lines = [...graph.edges, ...graph.loops];
  const parts = lines.flatMap((line) =>
    line.points.slice(1).map((end, index) => ({ line, a: line.points[index]!, b: end })),
  );
  const span = (x: number, y: number) => [Math.min(x, y), Math.max(x, y)] as const;
  const through = parts.flatMap(({ line, a, b }) =>
    graph.nodes
      .filter((card) => {
        const [x1, x2] = span(a[0], b[0]);
        const [y1, y2] = span(a[1], b[1]);
        return x1 < card.x + CARD.width && x2 > card.x && y1 < card.y + CARD.height && y2 > card.y;
      })
      .map((card) => `${line.id} crosses ${card.id}`),
  );
  const shared = parts.flatMap((one, index) =>
    parts.slice(index + 1).flatMap((other) => {
      const [x, y] = [one.line, other.line];
      // Loops never share: each keeps its own height and ends.
      const related = x === y || ((x.from === y.from || x.to === y.to) && !('text' in x));
      if (related) return [];
      for (const axis of [0, 1] as const) {
        const across = axis === 0 ? 1 : 0;
        if (one.a[across] !== one.b[across] || other.a[across] !== other.b[across]) continue;
        if (Math.abs(one.a[across] - other.a[across]) > 1) continue;
        const [a1, a2] = span(one.a[axis], one.b[axis]);
        const [b1, b2] = span(other.a[axis], other.b[axis]);
        if (Math.min(a2, b2) - Math.max(a1, b1) > 1) return [`${x.id} runs along ${y.id}`];
      }
      return [];
    }),
  );
  const labels = graph.loops.flatMap((loop) =>
    graph.nodes
      .filter((card) => overlap(card, loop.x, loop.y, LOOP_LABEL, 20))
      .map((card) => `the label of ${loop.id} covers ${card.id}`),
  );
  const stacked = graph.loops.flatMap((loop, index) =>
    graph.loops
      .slice(index + 1)
      .filter((next) => Math.abs(loop.x - next.x) < LOOP_LABEL && Math.abs(loop.y - next.y) < 16)
      .map((next) => `the labels of ${loop.id} and ${next.id} overlap`),
  );
  return [...through, ...shared, ...labels, ...stacked];
}

const graphFrom = (rows: Row[]) =>
  graphOf(
    rows.map(([id, title, column, row, after, back]) =>
      view({ id, title, column, row, after, ...(back ? { back } : {}) }),
    ),
  );

test('the mockup, the long arrow and a single step are drawn without a fault', () => {
  expect(faults(graphOf(plan()))).toEqual([]);
  expect(faults(graphOf([view({ id: 's1' })]))).toEqual([]);
});

test('a loop back to a higher row goes round the cards between', () => {
  // As a server lays out three reviewed steps, their tests, then a review of the whole job.
  const graph = graphFrom([
    ['s1', 's1', 0, 0, []],
    ['r1', 'r1', 1, 0, ['s1'], 's1'],
    ['s2', 's2', 0, 1, []],
    ['r2', 'r2', 1, 1, ['s2'], 's2'],
    ['s3', 's3', 0, 2, []],
    ['r3', 'r3', 1, 2, ['s3'], 's3'],
    ['e2e', 'e2e', 2, 1, ['r1', 'r2', 'r3']],
    ['final', 'final', 3, 1, ['e2e'], 's1'],
  ]);
  expect(graph.loops).toHaveLength(4);
  expect(faults(graph)).toEqual([]);
});

test('a loop sent below the cards keeps off the loops of the bottom row', () => {
  // As a server lays it out, the review of the whole job looping back to the first step.
  const graph = graphFrom([
    ['s0', 's0', 0, 0, []],
    ['s1', 's1', 0, 1, []],
    ['r1', 'r1', 1, 0.5, ['s1', 's0'], 's0'],
    ['s2', 's2', 0, 2, []],
    ['r2', 'r2', 1, 2, ['s2'], 's2'],
    ['f', 'f', 2, 1.5, ['r1', 'r2'], 's0'],
  ]);
  expect(faults(graph)).toEqual([]);
});

test.each([
  ['alone', false],
  ['each reviewed', true],
])('arrows with neither end in common never share a line, %s', (_, reviewed) => {
  const last = reviewed ? 2 : 1;
  const steps: Row[] = ['a', 'b', 'c'].flatMap((id, row): Row[] => [
    [id, id, 0, row, []],
    ...(reviewed ? [[`r${id}`, `r${id}`, 1, row, [id], id] as Row] : []),
  ]);
  const from = (id: string) => (reviewed ? `r${id}` : id);
  const graph = graphFrom([
    ...steps,
    ['x', 'x', last, 1, [from('a'), from('c')]],
    ['y', 'y', last, 2, [from('b')]],
  ]);
  expect(faults(graph)).toEqual([]);
});

test('two loops back to one step keep their own line and label', () => {
  const graph = graphFrom([
    ['s', 's', 0, 0, []],
    ['r1', 'r1', 1, 0, ['s'], 's'],
    ['r2', 'r2', 2, 0, ['r1'], 's'],
  ]);
  const [first, second] = graph.loops;
  expect(faults(graph)).toEqual([]);
  expect(first!.points.at(-1)![0]).not.toBe(second!.points.at(-1)![0]);
  // Past the end of the other loop's line.
  expect(second!.x).toBeGreaterThanOrEqual(Math.max(...first!.points.map(([x]) => x)));
});

const LEFT_OUT: UndrawnStep = {
  title: 'Client',
  line: 6,
  problems: [{ step: 's1', field: 'id', message: 'is used twice', line: 6 }],
};

test('a step left out is named apart from the card that has its id', () => {
  const graph = graphOf(plan(), LEFT_OUT.problems, [], [LEFT_OUT]);
  expect(node(graph.nodes, 's1').errors).toEqual([]);
  expect(notesOf(LEFT_OUT.problems, [], [LEFT_OUT])).toEqual([
    { error: true, text: 'Error in Client · id: is used twice · line 6' },
  ]);
});

test('broken YAML is told, with nothing to draw', () => {
  const broken = { step: null, field: 'steps', message: 'Flow sequence is not closed', line: 4 };
  expect(notesOf([broken])).toEqual([
    { error: true, text: 'Error · steps: Flow sequence is not closed · line 4' },
  ]);
});

test('errors and warnings are marked on their step and read with it', async () => {
  const problems: StepProblem[] = [
    { step: 's3', field: 'deps.0', message: 'there is no step s9', line: 12, fix: 'remove it' },
    { step: null, field: 'steps', message: 'a second steps block: only one is read' },
  ];
  const warnings: StepProblem[] = [
    { step: 's3', field: 'run.effort', message: 'the model takes no effort' },
  ];
  const graph = graphOf(plan(), problems, warnings);
  const marked = node(graph.nodes, 's3');
  expect(marked.marks).toBe('1 error, 1 warning');
  expect(marked.label).toContain('error: deps.0: there is no step s9 · line 12 · remove it');
  const html = await render({ steps: plan(), problems, warnings, selected: 's3' });
  expect(html).toContain('⚠ 1 error, 1 warning');
  expect(html).toContain('Error · deps.0: there is no step s9');
  expect(notesOf(problems, warnings).map(({ text }) => text)).toEqual([
    'Error in s3 · deps.0: there is no step s9 · line 12 · remove it',
    'Error · steps: a second steps block: only one is read',
    'Warning in s3 · run.effort: the model takes no effort',
  ]);
});

test('a step that reads no agent says what it reads and draws no way back', () => {
  const steps = [
    view({ id: 's1' }),
    { ...view({ id: 'r1', column: 1, back: 's1' }), reads: 'the whole job', sendsBack: false },
  ];
  const graph = graphOf(steps);
  expect(graph.loops).toEqual([]);
  expect(node(graph.nodes, 'r1').reads).toBe('the whole job');
  expect(node(graph.nodes, 'r1').label).toContain('reads the whole job');
});
