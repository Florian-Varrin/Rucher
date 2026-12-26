import { rucherPaths } from '@rucher/system';
import {
  type ChainStep,
  parseThen,
  RucherError,
  type Step,
  stepTransition,
  type WorkflowDefinition,
  type WorkflowStep,
} from '@rucher/protocol';
import type { Attachment } from '@rucher/carnet';
import type { Agent } from '@rucher/carnet';
import type { Carnet } from './carnet.ts';
import { lenientSetting } from '@rucher/config';
import { agentTarget, deliverablesOf } from '@rucher/carnet';
import { isOpen, mayProduce } from '@rucher/carnet';
import { findWorkflow, workflowStepProblems } from '@rucher/config';
import { chainName, isOpenRun, type StepChain, type WorkflowRun } from '@rucher/carnet';
import { type JobSource, joinedJob } from './jobs.ts';
import type { RunStep } from '@rucher/render';

export type { RunStep } from '@rucher/render';

export const DEFAULT_REVIEW_ROUNDS = 3;

export function loopRounds(
  carnet: Carnet,
  step: { loop?: { rounds?: number | undefined } | undefined },
): number {
  if (step.loop?.rounds !== undefined) return step.loop.rounds;
  const value = lenientSetting(
    rucherPaths(carnet.env).config,
    carnet.workspace,
    'autonomy.budget.reviewRounds',
  );
  return typeof value === 'number' ? value : DEFAULT_REVIEW_ROUNDS;
}

export function runStepOf(carnet: Carnet, agent: Agent): RunStep | undefined {
  let run: RunStep['run'] | undefined;
  let index: number;
  if (agent.workflowRun !== null && agent.stepIndex !== null) {
    run = carnet.runs.get(agent.workflowRun);
    index = agent.stepIndex;
  } else {
    const place = carnet.steps.placeOf(agent);
    if (!place) return undefined;
    ({ run, index } = place);
  }
  const step = run?.workflow.steps[index];
  if (!run || !step) return undefined;
  const transition = stepTransition(run.workflow.steps, index);
  if (isOpenRun(run) && run.agentId === agent.id && run.stepIndex === index) {
    const loop = step.loop && {
      back: step.loop.back,
      // Spent at once when no agent can be sent back to.
      rounds: agent.target && !agentTarget(agent.target) ? 0 : loopRounds(carnet, step),
      used: run.reviewRounds,
      exhausted: step.loop.exhausted,
      findings: mayProduce(agent, 'findings'),
      recommended: agent.recommendedThen?.then === step.loop.back,
    };
    return { run, index, step, current: true, transition, loop };
  }
  const reviewer =
    run.status === 'looping' && run.stepIndex === index + 1 && run.agentId !== null
      ? carnet.agents.byId(run.agentId)
      : undefined;
  return {
    run,
    index,
    step,
    current: false,
    taken: run.stepIndex > index && transition?.startsWith('spawn ') ? transition : undefined,
    backTo: reviewer?.target === agent.name && reviewer.status !== 'closed' ? reviewer : undefined,
  };
}

/** The then steps a run puts first, in order, and the one it already took. */
export function loopSpent(step: RunStep | undefined): boolean {
  return !!step?.current && !!step.loop && step.loop.used >= step.loop.rounds;
}

/** The agent whose workflow loop holds this one, from the first round to the end of the loop. */
export function heldBy(carnet: Carnet, session: string, name: string): Agent | undefined {
  return carnet.status.held(session).get(name);
}

/** Refuses what takes a held agent out of its loop. */
export function requireNotHeld(carnet: Carnet, session: string, name: string, what: string): void {
  const looper = heldBy(carnet, session, name);
  if (!looper) return requireNotWaitingOnTarget(carnet, session, name, what);
  const step = runStepOf(carnet, looper);
  const round = step?.loop ? `, round ${step.loop.used} of ${step.loop.rounds}` : '';
  throw new RucherError(
    'TARGET_HELD',
    `${name} is held by ${looper.name}: ${loopingText(step)}${round}, so ${what} is refused`,
    `Take the loop's Back, or close ${looper.name} to end the loop`,
  );
}

const loopingText = (step: RunStep | undefined) =>
  step?.run.chain ? `job ${step.run.id} loops` : `workflow run ${step?.run.id} loops`;

const AT_WORK: ReadonlySet<string> = new Set(['running', 'blocked', 'answer', 'discussing']);

// The other side of a loop: the reviewer, while its target reworks.
function requireNotWaitingOnTarget(
  carnet: Carnet,
  session: string,
  name: string,
  what: string,
): void {
  const agent = carnet.agents.get(session, name);
  if (!agent?.target || agent.status === 'closed') return;
  const step = runStepOf(carnet, agent);
  if (!step?.current || !step.loop) return;
  const target = carnet.agents.get(session, agent.target);
  if (!target || target.status === 'closed') return;
  // A message resumes the reviewer before the rework is in: the round still holds it.
  const reworking = step.run.chain
    ? (step.run as StepChain).reworking
    : step.loop.used > 0 && AT_WORK.has(target.status);
  if (step.run.status !== 'looping' && !reworking) return;
  throw new RucherError(
    'TARGET_HELD',
    `${name} is held by ${target.name}: ${loopingText(step)}, round ${step.loop.used} of ${step.loop.rounds}, so ${what} is refused`,
    `Take the loop's Back once ${target.name} handed in, or close ${name} to end the loop`,
  );
}

export interface RunStart {
  workflow: WorkflowDefinition;
  index: number;
  run?: WorkflowRun | undefined;
  // The agent whose step comes before, for a spawn inside a run.
  previous?: Agent | undefined;
  // A job's steps instead of a run: those a then writes, or the one the launch takes.
  chain?: { steps: (ids: readonly string[]) => Step[] } | { job: number; id: string } | undefined;
}

/**
 * The workflow a launch's `then` fixes: `kind`, then its steps; the problems when it is not
 * one.
 */
export function chainWorkflow(
  carnet: Carnet,
  input: {
    kind?: string | undefined;
    from?: string | undefined;
    workflowRun?: number | undefined;
    then: readonly ChainStep[];
  },
): { workflow?: WorkflowDefinition; problems: string[] } {
  const kinds = carnet.kinds();
  if (input.workflowRun !== undefined) {
    return { problems: ['then does not go with workflowRun: a run has its steps already'] };
  }
  if (input.from) return { problems: ['then does not go with from: a chain starts at its kind'] };
  if (!input.kind) return { problems: ['then needs the kind the chain starts with'] };
  if (!kinds.top.has(input.kind)) {
    return { problems: [`then goes with a kind, not ${input.kind}: a workflow has its steps`] };
  }
  const steps: WorkflowStep[] = [
    { kind: input.kind },
    ...input.then.map(({ loop, ...step }): WorkflowStep => {
      return loop ? { ...step, loop: { back: 'resume source', ...loop } } : step;
    }),
  ];
  const problems = workflowStepProblems(steps, kinds);
  if (problems.length) return { problems };
  return {
    workflow: {
      name: chainName(steps.map((step) => step.kind)),
      layer: 'inline',
      steps,
      notes: '',
    },
    problems,
  };
}

const CHAIN_DEPTH = 2;

/** A chain as one line: its first kind, then each step, a looping one marked. */
export function chainLabel(kind: string, then: readonly ChainStep[]): string {
  return [kind, ...then.map((step) => step.kind + (step.loop ? ' (loop)' : ''))].join(' → ');
}

/**
 * The chains a kind's then offers, each valid as `then`: its follow-up steps, alone or one
 * more.
 */
export function suggestedChains(
  carnet: Carnet,
  kind: string,
): { label: string; then: ChainStep[] }[] {
  const kinds = carnet.kinds();
  const found: { label: string; then: ChainStep[] }[] = [];
  const extend = (chain: ChainStep[], last: string): void => {
    for (const text of kinds.resolved.get(last)?.value.then ?? []) {
      const parsed = parseThen(text);
      if (!parsed?.kind || (parsed.primitive !== 'spawn' && parsed.primitive !== 'promote')) {
        continue;
      }
      const step: ChainStep = { kind: parsed.kind, via: parsed.primitive };
      const options = [step, ...(parsed.primitive === 'spawn' ? [{ ...step, loop: {} }] : [])];
      for (const option of options) {
        const then = [...chain, option];
        const steps = [
          { kind },
          ...then.map(({ loop, ...rest }) =>
            loop ? { ...rest, loop: { back: 'resume source', ...loop } } : rest,
          ),
        ];
        if (workflowStepProblems(steps as WorkflowStep[], kinds).length) continue;
        found.push({ label: chainLabel(kind, then), then });
      }
      if (chain.length + 1 < CHAIN_DEPTH) extend([...chain, step], parsed.kind);
    }
  };
  extend([], kind);
  return found;
}

// What a launch's `then` keeps in its job.
function chainSteps(
  carnet: Carnet,
  workflow: WorkflowDefinition,
  task: string,
  mission: string | undefined,
): (ids: readonly string[]) => Step[] {
  return (ids) =>
    workflow.steps.map(({ kind, via, mode, run, loop }, index): Step => {
      const before = ids[index - 1];
      let after: Partial<Step> = {};
      if (before !== undefined) {
        const targeted = !!loop || carnet.kindDefinition(kind).target !== 'none';
        if (via === 'promote') after = { continue: before };
        else after = targeted ? { target: before } : { deps: [before] };
      }
      return {
        id: ids[index]!,
        title: index === 0 ? task : kind,
        kind,
        ...after,
        ...(mode ? { mode } : {}),
        ...(run ? { run } : {}),
        ...(loop && before !== undefined
          ? {
              loop: {
                back: before,
                ...(loop.rounds === undefined ? {} : { rounds: loop.rounds }),
                ...(loop.exhausted === undefined ? {} : { exhausted: loop.exhausted }),
              },
            }
          : {}),
        brief: { goal: task, why: mission?.trim() || task, done: 'Its work is handed in' },
      };
    });
}

// The step of a job a launch of its kind takes, when nothing else says what it does.
function pendingStart(
  carnet: Carnet,
  session: string,
  input: { [Key in keyof JobSource]?: JobSource[Key] | undefined } & { kind?: string | undefined },
): RunStart | undefined {
  // An agent for findings is extra work, not a step.
  if (!input.kind || input.attachments?.some(({ type }) => type === 'findings')) return undefined;
  const { job: said, target, attachments, origin } = input;
  const job = joinedJob(carnet, session, {
    job: said,
    target,
    attachments,
    origin,
    name: '',
    task: '',
  });
  if (job === undefined) return undefined;
  const pending = carnet.steps.pending(session, job, input.kind, input.target);
  if (!pending) return undefined;
  if (pending.loopingAgent !== undefined) {
    if (said === undefined) return undefined;
    throw new RucherError(
      'INVALID_WORKFLOW',
      `Job ${job} loops: ${pending.loopingAgent} is resumed first`,
    );
  }
  return {
    workflow: pending.place.run.workflow,
    index: pending.place.index,
    previous: pending.previousId === undefined ? undefined : carnet.agents.byId(pending.previousId),
    chain: { job: pending.job, id: pending.id },
  };
}

/** What agent_start starts: a kind, a workflow from its first step or `from`, or a run's next spawn. */
export function planRunStart(
  carnet: Carnet,
  session: string,
  input: {
    kind?: string | undefined;
    from?: string | undefined;
    workflowRun?: number | undefined;
    then?: readonly ChainStep[] | undefined;
    task?: string | undefined;
    mission?: string | undefined;
  } & Partial<Pick<JobSource, 'job' | 'target' | 'attachments' | 'origin'>>,
): RunStart | undefined {
  if (input.then?.length) {
    const chain = chainWorkflow(carnet, { ...input, then: input.then });
    if (!chain.workflow) throw new RucherError('INVALID_WORKFLOW', chain.problems.join('; '));
    const task = input.task?.trim() || input.kind!;
    const steps = chainSteps(carnet, chain.workflow, task, input.mission);
    return { workflow: chain.workflow, index: 0, chain: { steps } };
  }
  if (input.workflowRun !== undefined) {
    const run = carnet.runs.get(input.workflowRun);
    if (!run || run.session !== session) {
      throw new RucherError('INVALID_WORKFLOW', `No workflow run ${input.workflowRun} here`);
    }
    if (!isOpenRun(run)) {
      throw new RucherError('INVALID_WORKFLOW', `Workflow run ${run.id} is ${run.status}`);
    }
    const steps = run.workflow.steps;
    const next = steps[run.stepIndex + 1];
    const transition = stepTransition(steps, run.stepIndex);
    const previous = run.agentId === null ? undefined : carnet.agents.byId(run.agentId);
    if (run.status === 'looping') {
      throw new RucherError(
        'INVALID_WORKFLOW',
        `Workflow run ${run.id} loops: ${previous?.name ?? 'its reviewer'} is resumed first`,
      );
    }
    if (!next || transition !== `spawn ${next.kind}`) {
      throw new RucherError(
        'INVALID_WORKFLOW',
        next
          ? `Workflow run ${run.id} goes on by ${transition}: ${previous?.name ?? 'its agent'} is promoted, nothing is started`
          : `Workflow run ${run.id} is on its last step`,
      );
    }
    if (input.kind && input.kind !== next.kind) {
      throw new RucherError(
        'INVALID_WORKFLOW',
        `Workflow run ${run.id} starts ${next.kind} next, not ${input.kind}`,
      );
    }
    return { workflow: run.workflow, index: run.stepIndex + 1, run, previous };
  }
  const kinds = carnet.kinds();
  const workflows = input.kind && !kinds.top.has(input.kind) ? carnet.workflows(kinds) : undefined;
  const workflow = workflows && findWorkflow(workflows, input.kind!);
  if (!workflows && !input.from) {
    const step = pendingStart(carnet, session, input);
    if (step) return step;
  }
  if (workflows && !workflow) {
    throw new RucherError(
      'INVALID_KIND',
      `No kind or workflow named ${input.kind}: ${[...kinds.resolved.keys(), ...workflows.resolved.keys()].join(', ')}`,
    );
  }
  if (!workflow) {
    if (input.from) {
      throw new RucherError(
        'INVALID_WORKFLOW',
        `from goes with a workflow, not kind ${input.kind}`,
      );
    }
    return undefined;
  }
  const index = input.from ? workflow.steps.findIndex((step) => step.kind === input.from) : 0;
  if (index < 0) {
    throw new RucherError(
      'INVALID_WORKFLOW',
      `Workflow ${workflow.name} has no ${input.from} step: ${workflow.steps.map((step) => step.kind).join(', ')}`,
    );
  }
  return { workflow, index };
}

/** What a spawned step starts from: the deliverable of the step before, still open. */
export function handedOn(carnet: Carnet, previous: Agent): Attachment[] {
  const attachments: Attachment[] = [];
  const handed = deliverablesOf(previous);
  if (handed.includes('report')) attachments.push({ type: 'for_main', agent: previous.id });
  if (handed.includes('plan')) {
    attachments.push({ type: 'deliverable', agent: previous.id, section: 'plan' });
  }
  if (handed.includes('findings')) {
    const open = carnet.findings
      .list(previous.session, previous.name)
      .filter(isOpen)
      .map((finding) => finding.n);
    if (open.length) attachments.push({ type: 'findings', review: previous.id, n: open });
  }
  return attachments;
}
