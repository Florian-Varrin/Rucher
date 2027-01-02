import {
  type JobStepView,
  type Level,
  LEVEL_WORDS,
  type StepLive,
  type StepProblem,
  type StepState,
  type UndrawnStep,
} from '@rucher/protocol';
import type { Direction } from '../shell/commands.ts';
import { path, type Point, route } from './routes.ts';

export { CARD, LOOP_LABEL } from './routes.ts';

const SETTLED: ReadonlySet<StepState> = new Set(['applied', 'done', 'skipped']);
const NOT_STARTED: ReadonlySet<StepState> = new Set(['waiting', 'ready']);

export type Tone = 'pending' | 'unstarted' | 'working' | 'yours' | 'settled' | 'skipped' | 'held';

// The server's tones, on a running job; one it adds later shows as not started.
const LIVE_TONES: Record<string, Tone> = {
  done: 'settled',
  skipped: 'skipped',
  working: 'working',
  yours: 'yours',
  held: 'held',
  next: 'unstarted',
};
// So a state reads without its colour.
const GLYPHS: Partial<Record<Tone, string>> = {
  settled: '✓',
  skipped: '–',
  working: '▶',
  yours: '●',
  held: '⏸',
  unstarted: '○',
};

export interface Node {
  id: string;
  column: number;
  row: number;
  x: number;
  y: number;
  kind: string;
  title: string;
  goal: string;
  // What it reads when that is no step's work.
  reads: string | null;
  state: string;
  tone: Tone;
  // Only on a running job.
  glyph: string | null;
  why: string | null;
  // The state and its reason, whole.
  tip: string;
  choices: NonNullable<StepLive['choices']>;
  change: string | null;
  agent: string | null;
  live: boolean;
  runTag: string | null;
  level: Level | null;
  load: NonNullable<JobStepView['load']> | null;
  // The load of a step that takes much of the machine.
  heavy: string | null;
  follows: string[];
  errors: StepProblem[];
  warnings: StepProblem[];
  // `1 error, 2 warnings`, empty without any.
  marks: string;
  label: string;
}

export interface Edge {
  id: string;
  from: string;
  to: string;
  points: Point[];
  line: string;
  head: string;
  lit: boolean;
}

export interface Loop extends Edge {
  active: boolean;
  text: string;
  x: number;
  y: number;
}

export interface Graph {
  nodes: Node[];
  edges: Edge[];
  loops: Loop[];
  width: number;
  height: number;
}

export const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`;

export const problemText = ({ field, message, line, fix }: StepProblem): string =>
  [`${field}: ${message}`, line === undefined ? '' : `line ${line}`, fix ?? '']
    .filter(Boolean)
    .join(' · ');

const same = (a: StepProblem, b: StepProblem): boolean =>
  a.step === b.step && a.field === b.field && a.message === b.message && a.line === b.line;

// What concerns a step that is on the graph, not one left out that bears the same id.
const drawnOnly = (list: readonly StepProblem[], left: readonly StepProblem[]) =>
  list.filter((one) => !left.some((other) => same(one, other)));

export interface Note {
  error: boolean;
  text: string;
}

/** Every problem and warning of a plan, a step left out of the graph named by its title. */
export function notesOf(
  problems: readonly StepProblem[] = [],
  warnings: readonly StepProblem[] = [],
  undrawn: readonly UndrawnStep[] = [],
): Note[] {
  const notes = (list: readonly StepProblem[], error: boolean, title?: string): Note[] =>
    list.map((one) => {
      const where = title ?? one.step;
      const head = `${error ? 'Error' : 'Warning'}${where ? ` in ${where}` : ''}`;
      return { error, text: `${head} · ${problemText(one)}` };
    });
  return [
    ...notes(
      drawnOnly(
        problems,
        undrawn.flatMap((one) => one.problems),
      ),
      true,
    ),
    ...undrawn.flatMap((one) => notes(one.problems, true, one.title)),
    ...notes(
      drawnOnly(
        warnings,
        undrawn.flatMap((one) => one.warnings ?? []),
      ),
      false,
    ),
    ...undrawn.flatMap((one) => notes(one.warnings ?? [], false, one.title)),
  ];
}

const STATES: Record<Exclude<StepState, 'waiting' | 'running'>, string> = {
  ready: 'ready',
  held: 'held',
  'handed-in': 'handed in',
  blocked: 'blocked',
  applied: '✓ applied',
  done: '✓ done',
  skipped: 'skipped',
};

function stateText({ state, waitsOn, move }: JobStepView): string {
  if (state === 'waiting') return `waits for ${plural(waitsOn.length, 'step')}`;
  if (state === 'running') return move === 'user' ? 'waits on you' : 'working';
  return STATES[state];
}

function toneOf({ state, move }: JobStepView, started: boolean): Tone {
  if (move === 'user') return 'yours';
  if (state === 'running') return 'working';
  if (SETTLED.has(state)) return 'settled';
  return started && NOT_STARTED.has(state) ? 'unstarted' : 'pending';
}

function loopText({ state, round, rounds }: JobStepView): string {
  if (SETTLED.has(state)) return plural(round, 'round');
  if (round > 0) return rounds === undefined ? `round ${round}` : `round ${round} of ${rounds}`;
  return rounds === undefined ? 'loop' : `up to ${plural(rounds, 'round')}`;
}

const head = ([x, y]: Point, to: 'right' | 'up'): string =>
  to === 'right'
    ? `M${x - 9} ${y - 5}L${x} ${y}L${x - 9} ${y + 5}Z`
    : `M${x - 5} ${y + 2}L${x} ${y - 7}L${x + 5} ${y + 2}Z`;

// A server that sends no layout: one card below the other.
const placed = (view: JobStepView, index: number) => ({
  column: view.column,
  row: view.row ?? index,
});

export function graphOf(
  steps: readonly JobStepView[],
  problems: readonly StepProblem[] = [],
  warnings: readonly StepProblem[] = [],
  undrawn: readonly UndrawnStep[] = [],
): Graph {
  const errorsDrawn = drawnOnly(
    problems,
    undrawn.flatMap((one) => one.problems),
  );
  const warningsDrawn = drawnOnly(
    warnings,
    undrawn.flatMap((one) => one.warnings ?? []),
  );
  const started = steps.some(({ state }) => !NOT_STARTED.has(state));
  const titles = new Map(steps.map(({ step }) => [step.id, step.title]));
  const of = (list: readonly StepProblem[], id: string) => list.filter((one) => one.step === id);
  const nodes = steps.map((view, index): Node => {
    const { step } = view;
    const { column, row } = placed(view, index);
    const kind = step.kind ?? step.preset ?? '';
    const follows = (view.after ?? []).filter((id) => titles.has(id));
    const errors = of(errorsDrawn, step.id);
    const noted = of(warningsDrawn, step.id);
    const marks = [
      errors.length > 0 ? plural(errors.length, 'error') : '',
      noted.length > 0 ? plural(noted.length, 'warning') : '',
    ]
      .filter(Boolean)
      .join(', ');
    const { live } = view;
    const state = live?.text ?? stateText(view);
    const tone = live ? (LIVE_TONES[live.tone] ?? 'unstarted') : toneOf(view, started);
    const back = view.sendsBack === false ? undefined : step.loop && titles.get(step.loop.back);
    // A reason that says the state again, or says more of the same wait, is read alone.
    const why = live?.why ?? '';
    const said = why.toLowerCase();
    const repeats = said === `${state.toLowerCase()}.`;
    const waits = /^waits for /i.test(state) && said.startsWith('waits for ');
    const label = [
      step.title,
      kind,
      view.reads ? `reads ${view.reads}` : '',
      view.runTag?.replaceAll('·', ' '),
      view.level ? `load ${LEVEL_WORDS[view.level]}` : '',
      waits && !repeats ? '' : state.replace('✓ ', ''),
      repeats ? '' : why,
      view.change ?? '',
      follows.length > 0 ? `follows ${follows.map((id) => titles.get(id)).join(' and ')}` : '',
      back ? `loops back to ${back}, ${loopText(view)}` : '',
      ...errors.map((one) => `error: ${problemText(one)}`),
      ...noted.map((one) => `warning: ${problemText(one)}`),
    ]
      .filter(Boolean)
      .join(', ')
      .replaceAll('., ', '. ');
    return {
      id: step.id,
      column,
      row,
      x: 0,
      y: 0,
      kind: view.abbr ?? kind,
      title: step.title,
      goal: step.brief.goal,
      reads: view.reads ?? null,
      state,
      tone,
      glyph: live ? (GLYPHS[tone] ?? null) : null,
      why: live?.why ?? null,
      tip: waits || repeats ? why : [state, why].filter(Boolean).join(' · '),
      choices: live?.choices ?? [],
      change: view.change ?? null,
      agent: view.agent,
      live: live !== undefined,
      runTag: view.runTag ?? null,
      level: view.level ?? null,
      load: view.load ?? null,
      heavy: view.level && view.level >= 3 ? LEVEL_WORDS[view.level] : null,
      follows: follows.map((id) => titles.get(id)!),
      errors,
      warnings: noted,
      marks,
      label,
    };
  });
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const views = new Map(steps.map((view) => [view.step.id, view]));
  const routes = route(
    nodes,
    steps.flatMap((view) =>
      (view.after ?? []).filter((id) => byId.has(id)).map((from) => ({ from, to: view.step.id })),
    ),
    steps.flatMap((view) => {
      const back = view.sendsBack === false ? undefined : view.step.loop?.back;
      return back !== undefined && byId.has(back) ? [{ from: view.step.id, to: back }] : [];
    }),
  );
  for (const node of nodes) {
    node.x = routes.left(node.column);
    node.y = routes.top(node.row);
  }
  const edges = routes.edges.map(({ from, to, points }): Edge => {
    const lit =
      !started || SETTLED.has(views.get(from)!.state) || !NOT_STARTED.has(views.get(to)!.state);
    return {
      id: `${from}>${to}`,
      from,
      to,
      points,
      line: path([...points.slice(0, -1), [points.at(-1)![0] - 7, points.at(-1)![1]]]),
      head: head(points.at(-1)!, 'right'),
      lit,
    };
  });
  const loops = routes.loops.map(({ from, to, points, label }): Loop => {
    const view = views.get(from)!;
    const active = view.round > 0 && !SETTLED.has(view.state) && views.get(to)!.state === 'running';
    return {
      id: `${from}<${to}`,
      from,
      to,
      points,
      line: path(points),
      head: head(points.at(-1)!, 'up'),
      lit: active || !started || view.round > 0,
      active,
      text: loopText(view),
      ...label,
    };
  });
  return {
    nodes,
    // The lit ones last, so they run over the others where they join.
    edges: edges.sort((a, b) => Number(a.lit) - Number(b.lit)),
    loops,
    width: routes.width,
    height: routes.height,
  };
}

// Where the focus starts: the first step on the left.
export const firstNode = (nodes: readonly Node[]): Node | undefined =>
  [...nodes].sort((a, b) => a.column - b.column || a.row - b.row)[0];

// Left and right go to the nearest step of the next column, up and down stay in the column.
export function neighbour(nodes: readonly Node[], from: Node, way: Direction): Node | undefined {
  const sign = way === 'left' || way === 'up' ? -1 : 1;
  const across = way === 'left' || way === 'right';
  const ahead = nodes.filter((node) =>
    across
      ? (node.column - from.column) * sign > 0
      : node.column === from.column && (node.row - from.row) * sign > 0,
  );
  return ahead.sort(
    (a, b) =>
      (across ? (a.column - b.column) * sign : 0) ||
      Math.abs(a.row - from.row) - Math.abs(b.row - from.row) ||
      a.row - b.row,
  )[0];
}
