import { type Agent, type PlanJobStep, readsApplied } from '@rucher/carnet';
import { type JobStepView, RucherError } from '@rucher/protocol';
import { type AgentEffect, untoldMessage } from './agent-runtime.ts';
import type { Carnet } from './carnet.ts';
import { resolvedConfig } from './config.ts';
import { canCarryOn, repoBusy, type SchedulerHost } from './actions/plan-step.ts';
import { WORKSPACE_PROVIDER, REVIEW_TARGETS } from './domains.ts';
import { oncePerRead } from './read-cache.ts';
import type { PreparedTarget } from './review-target.ts';
import { advanceVerifyRounds } from './verify-rounds.ts';

export type { SchedulerHost } from './actions/plan-step.ts';

export interface BlockedStep {
  step: string;
  reason: string;
  // The steps that wait for it.
  holds: string[];
}

export interface JobSchedule {
  job: number;
  // Stopped by hand: nothing starts until told to go on.
  held: boolean;
  // Ready to start now.
  start: string[];
  // The steps of the wave that waits for a yes, when one of them is ready.
  confirm?: { wave: number; steps: string[] } | undefined;
  blocked: BlockedStep[];
  // Not started yet.
  left: number;
}

function confirms(carnet: Carnet): boolean {
  return oncePerRead(carnet, 'confirms', () => readConfirms(carnet));
}

function readConfirms(carnet: Carnet): boolean {
  try {
    const { values } = resolvedConfig(carnet.env, carnet.workspace);
    return values.get('waves.launch') !== 'auto';
  } catch (error) {
    // A broken config takes the careful value, and leaves what waits readable.
    if (!(error instanceof RucherError)) throw error;
    return true;
  }
}

function notStarted(steps: readonly PlanJobStep[]): PlanJobStep[] {
  return steps.filter((one) => one.status === 'pending' && one.agentId === null);
}

function byId(carnet: Carnet, session: string, job: number): Map<string, JobStepView> {
  return new Map(carnet.steps.views(session, job).map((view) => [view.step.id, view]));
}

/** An approval, or an amendment, stands for the yes of every step of the plan. */
export function confirmPlan(carnet: Carnet, session: string, job: number): void {
  const confirmed = carnet.steps.confirmed(session, job);
  const ids = notStarted(carnet.steps.frozen(job))
    .map(({ step }) => step.id)
    .filter((id) => !confirmed.has(id));
  carnet.steps.confirm(session, job, ids);
}

export interface AcceptableStep {
  job: number;
  step: string;
  // The step its agent goes on to.
  next: string;
}

/**
 * The step an agent handed in without changes to apply, when another continues it and the agent can
 * go on to it: closing it would be the only other way to accept the step.
 */
export function acceptableStep(
  carnet: Carnet,
  session: string,
  agent: Agent,
): AcceptableStep | undefined {
  const { job } = agent;
  if (job === null || (agent.isolatedSpace && !agent.nothingToApply)) return undefined;
  const steps = carnet.steps.frozen(job);
  const views = byId(carnet, session, job);
  const current = steps.find(
    (one) => one.agentId === agent.id && views.get(one.step.id)!.state === 'handed-in',
  );
  const next = current && notStarted(steps).find(({ step }) => step.continue === current.step.id);
  if (!next || carnet.steps.held(session, job)) return undefined;
  if (!canCarryOn(carnet, session, next, agent, views.get(next.step.id)!.waitsOn)) return undefined;
  return { job, step: current!.step.id, next: next.step.id };
}

function blockedReason(carnet: Carnet, session: string, one: PlanJobStep): string {
  if (one.agentId === null) {
    return carnet.steps.holdReason(session, one.job, one.step.id) ?? 'it could not start';
  }
  const agent = carnet.agents.byId(one.agentId);
  const name = agent?.name ?? 'its agent';
  if (agent && carnet.events.hasAgentEvent(agent.id, 'unapplied')) {
    return `the work of ${name} was unapplied`;
  }
  return `${name} was closed without delivering`;
}

/** Where the steps of a job's approved plan stand; undefined for a job without one. */
export function jobSchedule(carnet: Carnet, session: string, job: number): JobSchedule | undefined {
  const steps = carnet.steps.frozen(job);
  if (steps.length === 0) return undefined;
  const views = byId(carnet, session, job);
  const pending = notStarted(steps);
  const ready = pending.map(({ step }) => step.id).filter((id) => views.get(id)!.state === 'ready');
  const confirmed = confirms(carnet) ? carnet.steps.confirmed(session, job) : undefined;
  const asked = ready.filter((id) => confirmed && !confirmed.has(id));
  const wave = Math.min(...asked.map((id) => views.get(id)!.wave));
  const held = carnet.steps.held(session, job);
  return {
    job,
    held,
    start: held ? [] : ready.filter((id) => !asked.includes(id)),
    ...(asked.length > 0 && !held
      ? {
          confirm: {
            wave,
            steps: pending
              .map(({ step }) => step.id)
              .filter((id) => !confirmed!.has(id) && views.get(id)!.wave === wave),
          },
        }
      : {}),
    blocked: steps
      .filter((one) => one.status === 'blocked')
      .map((one) => ({
        step: one.step.id,
        reason: blockedReason(carnet, session, one),
        holds: [...views.values()]
          .filter((view) => view.waitsOn.includes(one.step.id))
          .map((view) => view.step.id),
      })),
    left: pending.length,
  };
}

/** The jobs of a session whose approved plan still has something to start or to say. */
export function sessionSchedules(carnet: Carnet, session: string): JobSchedule[] {
  return carnet.steps.planJobs(session).flatMap((job) => jobSchedule(carnet, session, job) ?? []);
}

function reasonOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Starts every step that is ready, one write each. One that cannot start as frozen is blocked with
 * why, and the others go on. Answers what is left to do for the agents.
 */
export function startReadySteps(
  carnet: Carnet,
  session: string,
  host: SchedulerHost,
  log: (line: string) => void = () => undefined,
): AgentEffect[] {
  const effects: AgentEffect[] = advanceVerifyRounds(carnet, session, host, log);
  for (const { job, start } of sessionSchedules(carnet, session)) {
    for (const step of start) {
      try {
        effects.push(...carnet.steps.start(session, job, step, host));
      } catch (error) {
        if (!(error instanceof RucherError)) log(`step ${step} of job ${job}: ${String(error)}`);
        setStepAside(carnet, session, job, step, reasonOf(error));
      }
    }
  }
  // Closing a step's agent blocks the step with no line of its own.
  for (const { job, blocked } of sessionSchedules(carnet, session)) {
    for (const one of blocked) tellBlocked(carnet, session, job, one);
  }
  return effects;
}

/** The harnesses the ready steps of a session name. */
export function readyHarnesses(carnet: Carnet, session: string): string[] {
  return sessionSchedules(carnet, session).flatMap(({ job, start }) => {
    const frozen = carnet.steps.frozen(job);
    return start.flatMap((id) => frozen.find((one) => one.step.id === id)?.step.run?.harness ?? []);
  });
}

export interface WantedTarget {
  job: number;
  step: string;
  // What it would be written from now.
  stamp: string;
  prepare: (signal: AbortSignal) => Promise<PreparedTarget>;
}

/** The ready steps that read the job or a range: what each reads is written before it starts. */
export function wantedTargets(carnet: Carnet, session: string): WantedTarget[] {
  return sessionSchedules(carnet, session).flatMap(({ job, start }) => {
    if (repoBusy(carnet, carnet.jobs.require(session, job).destination)) return [];
    const frozen = carnet.steps.frozen(job);
    return start.flatMap((id) => {
      const { step } = frozen.find((one) => one.step.id === id)!;
      if (!readsApplied(step)) return [];
      const continued = frozen.find((one) => one.step.id === step.continue)?.agentId ?? undefined;
      const read = { session, job, target: step.target!, repos: step.repos, reader: continued };
      return [
        {
          job,
          step: id,
          stamp: REVIEW_TARGETS.stamp(carnet, read),
          prepare: (signal) => REVIEW_TARGETS.prepare(carnet, read, signal),
        },
      ];
    });
  });
}

/** The jobs of a session with a review of the whole still to be written. */
export function jobsReviewAhead(carnet: Carnet, session: string): number[] {
  return carnet.steps.planJobs(session).filter((job) => carnet.steps.jobReviewAhead(session, job));
}

// Since it last started, the same step was set aside for the same reason.
function alreadyTold(
  carnet: Carnet,
  session: string,
  job: number,
  step: string,
  reason: string,
): boolean {
  const last = carnet.mainContext
    .list(session, { kinds: ['step.blocked', 'step.started'] })
    .map((item) => ({ ...item, data: item.data as { job: number; step: string; reason?: string } }))
    .filter(({ data }) => data.job === job && data.step === step)
    .reduce<{ id: number; kind: string; data: { reason?: string } } | undefined>(
      (found, item) => (found && found.id > item.id ? found : item),
      undefined,
    );
  return (
    last?.kind === 'step.blocked' &&
    WORKSPACE_PROVIDER.sameRefusal(carnet, session, last.data.reason ?? '', reason)
  );
}

/** Sets a step aside with why, and says so once. */
export function setStepAside(
  carnet: Carnet,
  session: string,
  job: number,
  step: string,
  reason: string,
): void {
  if (!carnet.steps.block(session, job, step, reason)) return;
  const holds = jobSchedule(carnet, session, job)!.blocked.find((one) => one.step === step)?.holds;
  tellBlocked(carnet, session, job, { step, reason, holds: holds ?? [] });
}

function tellBlocked(
  carnet: Carnet,
  session: string,
  job: number,
  { step, reason, holds }: BlockedStep,
): void {
  if (alreadyTold(carnet, session, job, step, reason)) return;
  carnet.mainContext.enqueue(session, {
    kind: 'step.blocked',
    data: { job, step, reason, holds },
  });
}

export interface Unstarted {
  agent: Agent;
  // What a promotion has yet to tell it.
  message?: string | undefined;
}

/**
 * The agents a step was given to that never got to work: a server stopped between the write and the
 * start of the process.
 */
export function unstartedAgents(carnet: Carnet, session: string): Unstarted[] {
  return carnet.steps
    .planJobs(session)
    .flatMap((job) => carnet.steps.frozen(job))
    .flatMap(({ status, agentId }): Unstarted[] => {
      if (status !== 'running' || agentId === null) return [];
      const agent = carnet.agents.byId(agentId);
      if (!agent || agent.status !== 'running' || agent.pendingStatus) return [];
      // Only one started from here: an agent launched by hand is the launcher's to start.
      if (
        carnet.events.hasAgentEvent(agent.id, 'step_given') &&
        !carnet.events.hasAgentEvent(agent.id, 'launched')
      ) {
        return [{ agent }];
      }
      return carnet.agents.untold(agent.id)
        ? [{ agent, message: untoldMessage(carnet, agent) }]
        : [];
    });
}
