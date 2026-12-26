import type {
  JobStepView,
  Step,
  StepMove,
  StepProblem,
  StepState,
  StepStatus,
} from '@rucher/protocol';
import { JOB_TARGET, targetWords } from './agents.ts';

export interface StepAgent {
  name: string;
  status: string;
  // On its environment, or on an open agent.
  blocked: boolean;
  // Its job's owner is to settle it.
  expected?: boolean;
}

export interface StepRun {
  step: Step;
  status: StepStatus;
  round: number;
  agent?: StepAgent | undefined;
  // A verify that has not passed: what follows it waits.
  holding?: boolean | undefined;
}

// A verify skipped releases what follows it, whatever its findings.
const holds = (run: StepRun) => !!run.holding && run.status !== 'skipped';

const SETTLED: ReadonlySet<string> = new Set(['applied', 'done', 'skipped']);
const DELIVERED: ReadonlySet<string> = new Set(['handed-in', ...SETTLED]);
// The statuses of an agent that has handed in what it was asked.
const HANDED_IN: ReadonlySet<string> = new Set(['review', 'apply', 'test']);

/** Whether the step reads what is applied, the job or a range, and so no step's agent. */
export function readsApplied(step: Step): boolean {
  return step.target === JOB_TARGET || !!step.target?.startsWith('main:');
}

// The steps it starts on as soon as they hand in, and whose apply waits for it: the one it targets
// and the one its loop sends back to.
function reads(step: Step): string[] {
  if (readsApplied(step)) return [];
  return [...new Set([step.target, step.loop?.back].filter((id) => id !== undefined))];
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

/** The pairs of steps that can run at the same time and name a repo in common. */
export function sharedRepos(
  steps: readonly Step[],
): { first: string; second: string; repos: string[] }[] {
  const byId = new Map(steps.map((step) => [step.id, step]));
  const before = (id: string): Set<string> => {
    const found = new Set<string>();
    const queue = [id];
    for (const at of queue) {
      const step = byId.get(at);
      if (!step) continue;
      const ties = [
        ...waited(step),
        ...reads(step),
        ...(step.target === 'job' ? jobSteps(byId, at) : []),
      ];
      for (const tie of ties.filter((tie) => !found.has(tie))) {
        found.add(tie);
        queue.push(tie);
      }
    }
    return found;
  };
  const earlier = new Map(steps.map(({ id }) => [id, before(id)]));
  return steps.flatMap((second, index) =>
    steps.slice(0, index).flatMap((first) => {
      const repos = (second.repos ?? []).filter((repo) => first.repos?.includes(repo));
      const ordered =
        earlier.get(second.id)!.has(first.id) || earlier.get(first.id)!.has(second.id);
      return repos.length && !ordered ? [{ first: first.id, second: second.id, repos }] : [];
    }),
  );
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

// Where the arrows into each step come from: a step waited for hands over through those that read it.
function arrows(
  steps: ReadonlyMap<string, Step>,
  column: (id: string) => number,
): Map<string, string[]> {
  const found = new Map<string, string[]>();
  const of = (step: Step): string[] => {
    const known = found.get(step.id);
    if (known) return known;
    found.set(step.id, []);
    const earlier = (id: string) => steps.has(id) && column(id) < column(step.id);
    let from: string[];
    if (step.target === 'job') {
      const read = jobSteps(steps, step.id);
      const passed = new Set(read.flatMap((id) => of(steps.get(id)!)));
      from = read.filter((id) => !passed.has(id));
    } else {
      from = waited(step).flatMap((dep) => {
        const readers = [...steps.values()]
          .filter((other) => other.id !== step.id && reads(other).includes(dep))
          .map((other) => other.id)
          .filter(earlier);
        return readers.length > 0 ? readers : [dep];
      });
      from.push(...reads(step));
    }
    from = [...new Set(from)].filter(earlier);
    found.set(step.id, from);
    return from;
  };
  for (const step of steps.values()) of(step);
  return found;
}

// Each step level with what it follows, parallel ones below each other, and none on the line of an
// arrow that crosses its column.
function rows(
  ids: readonly string[],
  column: (id: string) => number,
  after: ReadonlyMap<string, readonly string[]>,
): Map<string, number> {
  const row = new Map<string, number>();
  const mean = (list: readonly string[]) =>
    list.reduce((sum, id) => sum + row.get(id)!, 0) / list.length;
  for (const at of [...new Set(ids.map(column))].sort((a, b) => a - b)) {
    const crossing = ids
      .filter((id) => column(id) > at)
      .flatMap((id) => after.get(id)!)
      .filter((id) => column(id) < at)
      .map((id) => row.get(id)!);
    const wanted = ids
      .filter((id) => column(id) === at)
      .map((id) => {
        const from = after.get(id)!;
        const near = from.filter((other) => column(other) === at - 1);
        const list = near.length > 0 ? near : from;
        // Halves only: a finer step would not keep two arrows apart.
        return { id, row: list.length > 0 ? Math.round(mean(list) * 2) / 2 : 0 };
      })
      .sort((a, b) => a.row - b.row);
    let next = 0;
    for (const one of wanted) {
      let place = Math.max(one.row, next);
      let taken = crossing.find((other) => Math.abs(other - place) < 1);
      while (taken !== undefined) {
        place = taken + 1;
        taken = crossing.find((other) => Math.abs(other - place) < 1);
      }
      row.set(one.id, place);
      next = place + 1;
    }
  }
  return row;
}

function appliedView(step: Step): Pick<JobStepView, 'reads' | 'sendsBack'> {
  if (!readsApplied(step)) return {};
  return { reads: targetWords(step.target!)!, ...(step.loop ? { sendsBack: false } : {}) };
}

/** Where each step stands, from what the job keeps of it and the agent that does it. */
export function stepViews(runs: readonly StepRun[]): JobStepView[] {
  const byId = new Map(runs.map((run) => [run.step.id, run]));
  const steps = new Map(runs.map((run) => [run.step.id, run.step]));
  const settled = (id: string) => {
    const run = byId.get(id);
    return !!run && !holds(run) && SETTLED.has(run.status);
  };
  const waitsOn = (step: Step): string[] => {
    // Work that was reviewed is waited for along with its review.
    const before = waited(step).flatMap((id) => {
      const dep = steps.get(id);
      return [id, ...(dep ? reads(dep) : [])];
    });
    // Continuing a review takes over what was reviewed: handed in is enough.
    const continued = step.continue === undefined ? undefined : steps.get(step.continue);
    const taken = continued ? reads(continued) : [];
    const unmet = before.filter(
      (id) =>
        !reads(step).includes(id) && !(taken.includes(id) ? DELIVERED.has(state(id)) : settled(id)),
    );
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
    if (holds(run) && (SETTLED.has(status) || status === 'handed-in')) return 'handed-in';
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
    // What reads the applied code sees a rework once it is applied.
    const unread = readsApplied(step)
      ? !settled(back)
      : ['running', 'blocked'].includes(state(back));
    return unread ? [back] : [];
  };

  const { wave, column } = places(steps);
  const after = arrows(steps, column);
  const row = rows(
    runs.map((run) => run.step.id),
    column,
    after,
  );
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
    if (move === 'user' && agent?.expected) move = null;
    return {
      step,
      ...appliedView(step),
      wave: wave(step.id),
      column: column(step.id),
      row: row.get(step.id)!,
      after: after.get(step.id)!,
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
