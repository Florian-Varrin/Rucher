import { type WorkflowDefinition, type WorkflowStep } from '@rucher/protocol';
import type { Attachment } from './agent-json.ts';
import type { Agent } from './agents.ts';
import type { Carnet } from './carnet.ts';
import { lenientSetting } from './config/profiles.ts';
import { deliverablesOf } from './end-steps.ts';
import { CarnetError } from './errors.ts';
import { isOpen } from './findings.ts';
import { findWorkflow, stepTransition } from './workflow-registry.ts';
import { isOpenRun, type WorkflowRun } from './workflow-runs.ts';

export const DEFAULT_REVIEW_ROUNDS = 3;

export interface RunStep {
  run: WorkflowRun;
  index: number;
  step: WorkflowStep;
  // The agent holds the run's step and the run waits on its gesture.
  current: boolean;
  // Current: the then step that moves the run on, when there is a next step or the step sets one.
  transition?: string | undefined;
  // Past its step: the spawn it gave, no longer a next step of its own.
  taken?: string | undefined;
  // Current on a loop step: the rounds it may send back and those already sent.
  loop?: { back: string; rounds: number; used: number } | undefined;
  // A loop sent work back to this agent: once it finishes, this reviewer is resumed.
  backTo?: Agent | undefined;
}

export function loopRounds(carnet: Carnet, step: WorkflowStep): number {
  if (step.loop?.rounds !== undefined) return step.loop.rounds;
  const value = lenientSetting(carnet.env, carnet.workspace, 'autonomy.budget.reviewRounds');
  return typeof value === 'number' ? value : DEFAULT_REVIEW_ROUNDS;
}

export function runStepOf(carnet: Carnet, agent: Agent): RunStep | undefined {
  if (agent.workflowRun === null || agent.stepIndex === null) return undefined;
  const run = carnet.runs.get(agent.workflowRun);
  const step = run?.workflow.steps[agent.stepIndex];
  if (!run || !step) return undefined;
  const index = agent.stepIndex;
  const transition = stepTransition(run.workflow.steps, index);
  if (isOpenRun(run) && run.agentId === agent.id && run.stepIndex === index) {
    const loop = step.loop && {
      back: step.loop.back,
      rounds: loopRounds(carnet, step),
      used: run.reviewRounds,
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
export function runThen(step: RunStep | undefined): {
  first?: string[] | undefined;
  drop?: string | undefined;
} {
  if (!step) return {};
  if (!step.current) return { drop: step.taken };
  const roundsLeft = step.loop && step.loop.used < step.loop.rounds;
  const first = [roundsLeft ? step.loop!.back : undefined, step.transition].filter(
    (text): text is string => text !== undefined,
  );
  return first.length ? { first } : {};
}

export function loopSpent(step: RunStep | undefined): boolean {
  return !!step?.current && !!step.loop && step.loop.used >= step.loop.rounds;
}

export function runLabel(step: RunStep): string {
  const { run, index } = step;
  const steps = run.workflow.steps;
  const next = step.current ? steps[index + 1] : undefined;
  const after = next ? `, next ${next.kind} (${next.via ?? 'spawn'})` : '';
  const loop = step.loop ? `, round ${step.loop.used} of ${step.loop.rounds} sent back` : '';
  return `Workflow ${run.name} (run ${run.id}): step ${index + 1}/${steps.length} ${steps[index]?.kind}${after}${loop}`;
}

export interface RunStart {
  workflow: WorkflowDefinition;
  index: number;
  run?: WorkflowRun | undefined;
  // The agent whose step comes before, for a spawn inside a run.
  previous?: Agent | undefined;
}

/** What agent_start starts: a kind, a workflow from its first step or `from`, or a run's next spawn. */
export function planRunStart(
  carnet: Carnet,
  session: string,
  input: { kind?: string | undefined; from?: string | undefined; workflowRun?: number | undefined },
): RunStart | undefined {
  if (input.workflowRun !== undefined) {
    const run = carnet.runs.get(input.workflowRun);
    if (!run || run.session !== session) {
      throw new CarnetError('INVALID_WORKFLOW', `No workflow run ${input.workflowRun} here`);
    }
    if (!isOpenRun(run)) {
      throw new CarnetError('INVALID_WORKFLOW', `Workflow run ${run.id} is ${run.status}`);
    }
    const steps = run.workflow.steps;
    const next = steps[run.stepIndex + 1];
    const transition = stepTransition(steps, run.stepIndex);
    const previous = run.agentId === null ? undefined : carnet.agents.byId(run.agentId);
    if (run.status === 'looping') {
      throw new CarnetError(
        'INVALID_WORKFLOW',
        `Workflow run ${run.id} loops: ${previous?.name ?? 'its reviewer'} is resumed first`,
      );
    }
    if (!next || transition !== `spawn ${next.kind}`) {
      throw new CarnetError(
        'INVALID_WORKFLOW',
        next
          ? `Workflow run ${run.id} goes on by ${transition}: ${previous?.name ?? 'its agent'} is promoted, nothing is started`
          : `Workflow run ${run.id} is on its last step`,
      );
    }
    if (input.kind && input.kind !== next.kind) {
      throw new CarnetError(
        'INVALID_WORKFLOW',
        `Workflow run ${run.id} starts ${next.kind} next, not ${input.kind}`,
      );
    }
    return { workflow: run.workflow, index: run.stepIndex + 1, run, previous };
  }
  const kinds = carnet.kinds();
  const workflows = input.kind && !kinds.top.has(input.kind) ? carnet.workflows(kinds) : undefined;
  const workflow = workflows && findWorkflow(workflows, input.kind!);
  if (workflows && !workflow) {
    throw new CarnetError(
      'INVALID_KIND',
      `No kind or workflow named ${input.kind}: ${[...kinds.resolved.keys(), ...workflows.resolved.keys()].join(', ')}`,
    );
  }
  if (!workflow) {
    if (input.from) {
      throw new CarnetError(
        'INVALID_WORKFLOW',
        `from goes with a workflow, not kind ${input.kind}`,
      );
    }
    return undefined;
  }
  const index = input.from ? workflow.steps.findIndex((step) => step.kind === input.from) : 0;
  if (index < 0) {
    throw new CarnetError(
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
