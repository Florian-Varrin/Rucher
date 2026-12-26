import type {
  JobStepView,
  Step,
  StepMove,
  StepProblem,
  StepState,
  StepStatus,
} from '@rucher/protocol';

export interface StepAgent {
  name: string;
  status: string;
  // On its environment, or on an open agent.
  blocked: boolean;
}

export interface StepRun {
  step: Step;
  status: StepStatus;
  round: number;
  agent?: StepAgent | undefined;
}

const SETTLED: ReadonlySet<string> = new Set(['applied', 'done', 'skipped']);
const DELIVERED: ReadonlySet<string> = new Set(['handed-in', ...SETTLED]);
// The statuses of an agent that has handed in what it was asked.
const HANDED_IN: ReadonlySet<string> = new Set(['review', 'apply', 'test']);

// The steps it starts on as soon as they hand in, and whose apply waits for it: the one it targets
// (`job` and `main:<range>` name none) and the one its loop sends back to. `target: job` has none:
// it reads what is applied, its loop's `back` included.
function reads(step: Step): string[] {
  if (step.target === 'job') return [];
  const target = step.target?.startsWith('main:') ? undefined : step.target;
  return [...new Set([target, step.loop?.back].filter((id) => id !== undefined))];
}

// The steps it starts after.
function waited(step: Step): string[] {
  const read = reads(step);
  return [...(step.deps ?? []), ...(step.continue ? [step.continue] : [])].filter(
    (id) => !read.includes(id),
  );
}

// What `target: job` reads: the other steps, but those that come after it.
function jobSteps(steps: ReadonlyMap<string, Step>, review: string): string[] {
  const after = new Set([review]);
  let size = 0;
  while (size < after.size) {
    size = after.size;
    for (const step of steps.values()) {
      if ([...waited(step), ...reads(step)].some((id) => after.has(id))) after.add(step.id);
    }
  }
  return [...steps.values()]
    .filter((step) => step.target !== 'job' && !after.has(step.id))
    .map((step) => step.id);
}

/** Two loops that send back to one step take turns: one has to wait for the other. */
export function loopProblems(steps: readonly Step[]): StepProblem[] {
  const byId = new Map(steps.map((step) => [step.id, step]));
  const comesAfter = (id: string, before: string, seen = new Set<string>()): boolean => {
    const step = byId.get(id);
    if (!step || seen.has(id)) return false;
    seen.add(id);
    return [...waited(step), ...reads(step)].some(
      (tie) => tie === before || comesAfter(tie, before, seen),
    );
  };
  const loops = steps.filter((step) => step.loop);
  return loops.flatMap((step, index) => {
    const back = step.loop!.back;
    const other = loops
      .slice(0, index)
      .find(
        (earlier) =>
          earlier.loop!.back === back &&
          !comesAfter(step.id, earlier.id) &&
          !comesAfter(earlier.id, step.id),
      );
    if (!other) return [];
    const message = `${other.id} already loops with ${back}: make ${step.id} wait for ${other.id} (deps: [${other.id}]) or send it back to another step`;
    return [{ step: step.id, field: 'loop.back', message }];
  });
}

// A value per id, computed once; `looping` stands for a reference back into a cycle.
function memo<T>(compute: (id: string) => T, looping: T): (id: string) => T {
  const values = new Map<string, T>();
  return (id) => {
    if (!values.has(id)) {
      values.set(id, looping);
      values.set(id, compute(id));
    }
    return values.get(id)!;
  };
}

function places(steps: ReadonlyMap<string, Step>) {
  const readers = (id: string, but: string) =>
    [...steps.values()].filter((step) => step.id !== but && reads(step).includes(id));
  const wave: (id: string) => number = memo((id) => {
    const step = steps.get(id);
    if (!step) return 0;
    const shared = reads(step).map(wave);
    const before = step.target === 'job' ? jobSteps(steps, id) : waited(step);
    return Math.max(1 + Math.max(0, ...before.map(wave)), ...shared);
  }, 0);
  const column: (id: string) => number = memo((id) => {
    const step = steps.get(id);
    if (!step) return -1;
    // What waits for a step also waits for what reads it: its apply does.
    const before =
      step.target === 'job'
        ? jobSteps(steps, id)
        : waited(step).flatMap((dep) => [dep, ...readers(dep, id).map((reader) => reader.id)]);
    return 1 + Math.max(-1, ...[...before, ...reads(step)].map(column));
  }, -1);
  return { wave, column };
}

/** Where each step stands, from what the job keeps of it and the agent that does it. */
export function stepViews(runs: readonly StepRun[]): JobStepView[] {
  const byId = new Map(runs.map((run) => [run.step.id, run]));
  const steps = new Map(runs.map((run) => [run.step.id, run.step]));
  const settled = (id: string) => SETTLED.has(byId.get(id)?.status ?? '');
  const waitsOn = (step: Step): string[] => {
    const unmet = waited(step).filter((id) => !settled(id));
    unmet.push(...reads(step).filter((id) => !DELIVERED.has(state(id))));
    if (step.target === 'job') {
      unmet.push(...jobSteps(steps, step.id).filter((id) => !settled(id)));
    }
    return [...new Set(unmet)];
  };
  const state: (id: string) => StepState = memo<StepState>((id) => {
    const run = byId.get(id);
    if (!run) return 'waiting';
    const { status, agent, step } = run;
    if (SETTLED.has(status)) return status as StepState;
    if (status === 'blocked') return 'blocked';
    if (status === 'pending') return waitsOn(step).length > 0 ? 'waiting' : 'ready';
    if (!agent) return status as StepState;
    if (agent.status === 'closed') return status === 'running' ? 'blocked' : 'handed-in';
    if (agent.blocked) return 'blocked';
    // Whatever is stored: a rework, or a question asked during one, is the agent at work.
    return HANDED_IN.has(agent.status) ? 'handed-in' : 'running';
  }, 'waiting');

  // A step is held by those still to read it; one that loops, also while its `back` is at work.
  const holders = (step: Step): string[] => {
    const readers = runs
      .filter((run) => reads(run.step).includes(step.id) && !settled(run.step.id))
      .map((run) => run.step.id);
    if (readers.length > 0) return readers;
    const back = step.loop?.back;
    if (back === undefined) return [];
    // What reads the job sees a rework once it is applied.
    const unread =
      step.target === 'job' ? !settled(back) : ['running', 'blocked'].includes(state(back));
    return unread ? [back] : [];
  };

  const { wave, column } = places(steps);
  return runs.map((run) => {
    const { step, agent } = run;
    const base = state(step.id);
    const held = base === 'handed-in' ? holders(step) : [];
    const current: StepState = held.length > 0 ? 'held' : base;
    let move: StepMove = null;
    if (current === 'ready') move = 'server';
    else if (current === 'blocked' || current === 'handed-in') move = 'user';
    else if (current === 'running') {
      move = !agent || agent.status === 'running' ? 'agent' : 'user';
    }
    return {
      step,
      wave: wave(step.id),
      column: column(step.id),
      state: current,
      waitsOn: current === 'waiting' ? waitsOn(step) : held,
      move,
      agent: agent?.name ?? null,
      round: run.round,
    };
  });
}

/** Steps nobody has started, as a plan writes them. */
export function plannedSteps(steps: readonly Step[]): JobStepView[] {
  return stepViews(steps.map((step) => ({ step, status: 'pending', round: 0 })));
}
