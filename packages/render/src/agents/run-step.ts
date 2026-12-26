import type { WorkflowStep } from '@rucher/protocol';
import type { Agent, WorkflowRun } from '@rucher/carnet';

export interface RunStep {
  // `chain`: the steps of a job, numbered as that job, not a workflow run.
  run: WorkflowRun & { chain?: boolean | undefined };
  index: number;
  step: WorkflowStep;
  // The agent holds the run's step and the run waits on its gesture.
  current: boolean;
  // Current: the then step that moves the run on, when there is a next step or the step sets one.
  transition?: string | undefined;
  // Past its step: the spawn it gave, no longer a next step of its own.
  taken?: string | undefined;
  // Current on a loop step: the rounds it may send back and those already sent.
  loop?:
    | {
        back: string;
        rounds: number;
        used: number;
        exhausted?: string | undefined;
        // False: no findings to send back per item, so a round is the supervisor's send-back of
        // the deliverable, and the next step leads unless the agent recommends it.
        findings?: boolean | undefined;
        recommended?: boolean | undefined;
      }
    | undefined;
  // A loop sent work back to this agent: once it finishes, this reviewer is resumed.
  backTo?: Agent | undefined;
}

export function runThen(step: RunStep | undefined): {
  first?: string[] | undefined;
  drop?: string | undefined;
} {
  if (!step) return {};
  if (!step.current) return { drop: step.taken };
  const loop = step.loop;
  const offersBack = loop?.findings !== false || loop.recommended === true;
  const lead =
    loop && (loop.used < loop.rounds ? (offersBack ? loop.back : undefined) : loop.exhausted);
  const first = [lead, step.transition].filter((text): text is string => text !== undefined);
  return first.length ? { first } : {};
}

export function runTitle(run: RunStep['run']): string {
  return run.chain ? `Job ${run.id}` : `Workflow ${run.name} (run ${run.id})`;
}

export function runLabel(step: RunStep): string {
  const { run, index } = step;
  const steps = run.workflow.steps;
  const next = step.current ? steps[index + 1] : undefined;
  const after = next ? `, next ${next.kind} (${next.via ?? 'spawn'})` : '';
  const loop = step.loop ? `, round ${step.loop.used} of ${step.loop.rounds} sent back` : '';
  return `${runTitle(run)}: step ${index + 1}/${steps.length} ${steps[index]?.kind}${after}${loop}`;
}
