import {
  type JobLine,
  type JobStepView,
  RucherError,
  type StepLive,
  type StepState,
} from '@rucher/protocol';
import type { Snapshot } from '../desk/store.ts';
import { NOT_HANDLED } from './gestures.ts';

export const LIVE_PLAN = 'cache-planner';
export const LIVE_LEAD = 'lead-90';
const JOB = 90;
const TITLE = 'Cache layer';

type Session = Snapshot['workspaces'][number]['sessions'][number];

// id, title, column, row, after, the step its loop sends back to.
type Row = [string, string, number, number, string[], string?];
const ROWS: Row[] = [
  ['s1', 'Schema and migration', 0, 0, []],
  ['r1', 'Schema review', 1, 0, ['s1'], 's1'],
  ['s2', 'Redis client', 0, 1, []],
  ['r2', 'Client review', 1, 1, ['s2'], 's2'],
  ['s4', 'Front headers', 0, 2, []],
  ['m4', 'Measure hit rate', 1, 2, ['s4']],
  ['s3', 'Invalidation', 2, 0.5, ['r1', 'r2']],
  ['r3', 'Invalidation review', 3, 0.5, ['s3'], 's3'],
  ['s5', 'End to end tests', 4, 0.5, ['r3', 'm4']],
  ['r5', 'Final review', 5, 0.5, ['s5'], 's5'],
];

interface At {
  state: StepState;
  text: string;
  tone: string;
  why?: string;
  round?: number;
  choices?: StepLive['choices'];
}

const waits = (on: string): At => ({
  state: 'waiting',
  text: `waits for ${on}`,
  tone: 'next',
  why: `Waits for ${on}.`,
});
const work: At = { state: 'running', text: 'at work', tone: 'working' };
const applied: At = { state: 'applied', text: 'applied', tone: 'done' };
const accepted: At = { state: 'done', text: 'accepted', tone: 'done' };
const handed: At = {
  state: 'handed-in',
  text: 'handed in · waits on you',
  tone: 'yours',
  why: 'Its changes wait to be applied.',
};
const held: At = {
  state: 'held',
  text: 'handed in · waits for Client review',
  tone: 'held',
  why: 'Waits for Client review.',
};
const machine: At = {
  state: 'running',
  text: 'held by the machine',
  tone: 'held',
  why: 'the machine is short of memory',
};

const BLOCKED: At = {
  state: 'blocked',
  text: 'blocked',
  tone: 'yours',
  why: 'measure-hits was closed without delivering. Waiting for it: End to end tests',
  choices: [
    { item: `step:${JOB}:m4`, option: 'step:start', label: 'Start again' },
    { item: `step:${JOB}:m4`, option: 'step:skip', label: 'Skip' },
  ],
};

const START: Record<string, At> = {
  s1: {
    state: 'ready',
    text: 'ready · waits for your yes',
    tone: 'yours',
    why: 'Waits for your yes to start wave 1: Schema and migration, Redis client, Front headers.',
    choices: [{ item: `wave:${JOB}:1`, option: 'wave:start', label: 'Start them' }],
  },
  r1: waits('Schema and migration'),
  s2: { state: 'ready', text: 'ready', tone: 'next', why: 'Ready: the server starts it.' },
  r2: waits('Redis client'),
  s4: { state: 'ready', text: 'ready', tone: 'next', why: 'Ready: the server starts it.' },
  m4: waits('Front headers'),
  s3: waits('2 steps'),
  r3: waits('Invalidation'),
  s5: waits('2 steps'),
  r5: waits('End to end tests'),
};

// What each moment changes from the one before.
const FRAMES: Record<string, At>[] = [
  START,
  { s1: work, s2: machine, s4: work },
  { s1: handed, s2: work, s4: applied, r1: work, m4: work },
  {
    s1: { ...work, text: 'sent back · round 2 of 3', round: 2 },
    r1: { ...held, text: 'handed in · waits for Schema and migration', round: 2 },
    s2: held,
    r2: work,
  },
  { s1: applied, r1: accepted, s2: applied, r2: accepted, s3: work, m4: BLOCKED },
];

// What the block says of each moment.
const MOVES: [step: string, text: string][][] = [
  [],
  [],
  [['s1', 'cache-s1 ended · review']],
  [
    ['r1', 'cache-r1 ended · review · 3 findings, 1 blocking'],
    ['r1', 'step r1 sent back, round 2 of 3'],
    ['r2', 'step r2 sent back, round 2 of 3'],
  ],
  [['m4', 'step m4 blocked: measure-hits was closed without delivering']],
];

export function mockLiveJob(
  session: Session,
  changed: (session: string) => void,
  tickMs: number,
  told: (line: JobLine) => void = () => {},
) {
  const now: Record<string, At> = {};
  let frame = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const agentOf = (id: string): string | null => {
    const at = now[id]!;
    if (at.state === 'waiting' || at.state === 'ready' || at.state === 'skipped') return null;
    return `cache-${id}`;
  };

  const views = (): JobStepView[] =>
    ROWS.map(([id, title, column, row, after, back]) => {
      const { state, text, tone, why, choices, round = 0 } = now[id]!;
      return {
        step: {
          id,
          title,
          kind: back ? 'review' : 'implement',
          brief: { goal: `${title} of the cache layer`, why: 'speed', done: 'tests pass' },
          ...(back ? { loop: { back } } : {}),
        },
        wave: column + 1,
        column,
        row,
        after,
        state,
        waitsOn: state === 'waiting' ? after : [],
        move: tone === 'yours' ? 'user' : null,
        agent: agentOf(id),
        round: back ? round : 0,
        ...(back ? { rounds: 3 } : {}),
        abbr: back ? 'rv' : 'im',
        runTag: 'claude·cold·opus·medium',
        level: 2,
        live: { text, tone, ...(why ? { why } : {}), ...(choices ? { choices } : {}) },
      };
    });

  let played: Session['jobs'][number] | undefined;
  const openedAt = new Date().toISOString();
  const groups: NonNullable<JobLine['block']>['groups'] = [];
  let moves = 0;
  let head = '';

  const line = (): JobLine => ({
    id: `job-${JOB}`,
    job: JOB,
    title: TITLE,
    text: head,
    at: openedAt,
    events: [],
    block: { head, groups: structuredClone(groups) },
  });

  function move(step: string, text: string): void {
    let group = groups.find((one) => one.key === step);
    if (!group) {
      const title = ROWS.find(([id]) => id === step)![1];
      groups.push((group = { key: step, title: `${step} · ${title}`, lines: [] }));
    }
    group.lines.push({ id: `move-${++moves}`, text, at: new Date().toISOString() });
  }
  // The session as listed, the played job holding its own agents.
  const listed = (view: Session): Session => {
    if (view.id !== session.id || !played) return view;
    const own = new Set(played.agents);
    const others = view.jobs.map((job) => ({
      ...job,
      agents: job.agents.filter((name) => !own.has(name)),
    }));
    return { ...view, jobs: [...others, played] };
  };

  const template = session.agents[0]!;
  function publish(): void {
    const steps = views();
    const done = steps.filter((one) => ['applied', 'done', 'skipped'].includes(one.state)).length;
    const names = steps.flatMap((one) => one.agent ?? []);
    for (const name of [LIVE_LEAD, LIVE_PLAN, ...names]) {
      if (session.agents.some((agent) => agent.name === name)) continue;
      const agent: Session['agents'][number] = {
        ...structuredClone(template),
        id: 900 + session.agents.length,
        name,
        status: 'running',
      };
      delete agent.planApproved;
      agent.blocked = false;
      if (name === LIVE_LEAD) {
        Object.assign(agent, { role: 'orchestrator', kind: 'orchestrator', abbr: 'orc' });
      }
      if (name === LIVE_PLAN) agent.planApproved = true;
      session.agents.push(agent);
    }
    const job = {
      id: JOB,
      title: TITLE,
      owner: 'session' as const,
      lead: 'orchestrator' as const,
      leader: { name: LIVE_LEAD, state: 'at rest' },
      state: 'open' as const,
      agents: [LIVE_LEAD, LIVE_PLAN, ...names],
      finished: [],
      steps,
      progress: { text: `${done} of ${steps.length} steps`, plan: LIVE_PLAN },
    };
    played = job;
    const last = groups
      .flatMap((group) => group.lines)
      .toSorted((left, right) => Number(left.id.slice(5)) - Number(right.id.slice(5)))
      .at(-1)?.text;
    head = [last, `${done} of ${steps.length} steps`].filter(Boolean).join(' · ');
  }

  function show(next: Record<string, At>): void {
    Object.assign(now, next);
    publish();
  }

  show(FRAMES[0]!);

  function play(): void {
    if (timer !== undefined || frame === FRAMES.length - 1) return;
    timer = setTimeout(() => {
      timer = undefined;
      for (const [step, text] of MOVES[++frame]!) move(step, text);
      show(FRAMES[frame]!);
      changed(session.id);
      told(line());
      play();
    }, tickMs);
  }

  function handle(method: string, params: Record<string, unknown>): unknown {
    if (method === 'pending.reply' && String(params.item).includes(`:${JOB}`)) {
      if (params.option === 'step:start') {
        throw new RucherError('INVALID_STATUS', 'Step m4 cannot start again: its repo is gone');
      }
      if (params.option === 'step:skip') {
        show({ m4: { state: 'skipped', text: 'skipped', tone: 'skipped' } });
      } else show({ s1: work });
      changed(session.id);
      play();
      return { line: null, next: null };
    }
    if (method === 'job.show' && params.job === JOB) {
      play();
      return { title: TITLE, steps: views() };
    }
    if (params.agent !== LIVE_PLAN) return NOT_HANDLED;
    if (method === 'questions.list') return { questions: [], discussing: [] };
    if (method !== 'plan.show') return NOT_HANDLED;
    play();
    return {
      version: 1,
      author: 'agent',
      content: '## Plan\n\nCache the catalog.\n',
      frozen: false,
      versions: [{ n: 1, author: 'agent', at: new Date().toISOString() }],
      steps: views(),
      stepEdit: { refused: 'Approved at version 1: amend the plan by its text.' },
    };
  }

  return { handle, listed, line };
}
