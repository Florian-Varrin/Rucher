import {
  type Agent,
  deliverablesOf,
  type PlanJobStep,
  type ProviderData,
  readsApplied,
  type Session,
} from '@rucher/carnet';
import { chooseRun, type Harness, harnessOffText, kindBases, type RunChoice } from '@rucher/config';
import { launchConfig, resolvedConfig } from '../config.ts';
import { type Effort, RucherError } from '@rucher/protocol';
import { noRepoStepText } from '@rucher/render';
import { mkdir, notesDirectory, realPath, reportsDirectory } from '@rucher/system';
import { type AgentEffect } from '../agent-runtime.ts';
import type { Carnet } from '../carnet.ts';
import { lacksRepo } from '../no-repo.ts';
import { harnessCatalogue } from '../harnesses/served.ts';
import type { PreparedTarget } from '../review-target.ts';
import { REVIEW_TARGETS, WORKSPACE_PROVIDER } from '../domains.ts';
import { suggestAgentName } from '../launch-suggest.ts';
import type { StepRunHost } from '../step-run.ts';
import { handedOn, heldBy } from '../chain-steps.ts';
import { promote, reviewedSpace, startInSpace } from './launch.ts';

export interface SchedulerHost extends StepRunHost {
  // What was written ahead for the steps that read the job or a range.
  targets?: ((job: number, step: string) => PreparedTarget | undefined) | undefined;
  atWork?: ((agent: number) => boolean) | undefined;
}

const refuse = (message: string): never => {
  throw new RucherError('INVALID_STEP', message);
};

function agentOfStep(carnet: Carnet, job: number, id: string): Agent | undefined {
  const found = carnet.steps.list(job).find(({ step }) => step.id === id);
  return found?.agentId == null ? undefined : carnet.agents.byId(found.agentId);
}

const isOpen = (agent: Agent | undefined): agent is Agent => !!agent && agent.status !== 'closed';

// Whether what was frozen can still run; thrown otherwise.
function requireRunnable(
  carnet: Carnet,
  main: Session,
  { step, kindDef }: PlanJobStep,
  host: SchedulerHost,
): void {
  const harness = step.run?.harness;
  const catalogue = harnessCatalogue(main, host);
  const unavailable = harness && catalogue(harness).unavailable;
  if (unavailable) refuse(`it was approved for ${harness}: ${unavailable}`);
  if (harness) {
    let off = false;
    try {
      off =
        resolvedConfig(carnet.env, carnet.workspace, { strict: false }).values.get(
          `harness.${harness}.enabled`,
        ) === false;
    } catch (error) {
      if (!(error instanceof RucherError) || error.code !== 'CONFIG_INVALID') throw error;
      // A fork, or a continue that its agent may carry on, starts: whether the harness is off
      // cannot be known. A cold step is refused.
      if (step.mode !== 'fork' && step.continue === undefined) throw error;
    }
    if (off) refuse(`it was approved for ${harness}: ${harnessOffText(harness)}`);
  }
  if (step.mode !== 'fork' || step.continue !== undefined) return;
  if (host.forkUnavailable) refuse(`it cannot fork: ${host.forkUnavailable}`);
  const fixed = chooseRun({
    kind: step.kind!,
    bases: kindBases(carnet.kinds(), kindDef.name),
    context: 'fork',
    step: step.run as RunChoice,
    parent: {
      harness: (main.harness ?? undefined) as Harness | undefined,
      model: main.model ?? undefined,
    },
    interface: main.interface,
    config: launchConfig(carnet.env, carnet.workspace, false),
    catalogue,
  }).issues.find((issue) => issue.type === 'fixed');
  if (fixed) refuse(fixed.message);
}

// The agent a step works on, or the one its loop sends back to.
function targetOf(carnet: Carnet, job: number, { step }: PlanJobStep): Agent | undefined {
  const id = readsApplied(step) ? undefined : (step.target ?? step.loop?.back);
  if (id === undefined) return undefined;
  const agent = agentOfStep(carnet, job, id);
  if (isOpen(agent)) return agent;
  const why = agentOfStep(carnet, job, id) ? 'whose agent is closed' : 'which no agent did';
  return refuse(`it works on step ${id}, ${why}`);
}

function repoOf({ step }: PlanJobStep): string | undefined {
  if ((step.repos?.length ?? 0) > 1) {
    refuse(`it names ${step.repos!.join(', ')}: the server makes one worktree per agent`);
  }
  return step.repos?.[0];
}

/** Whether a write under way changes what a job with this destination, or none, starts from. */
export function repoBusy(carnet: Carnet, aim: ProviderData | null): boolean {
  const { workspace } = carnet;
  const main = new Set(workspace?.repos.map((repo) => realPath(repo.path)));
  return carnet.applies
    .locks()
    .some(({ repo }) =>
      aim ? WORKSPACE_PROVIDER.aimTouches(workspace, aim, repo) : main.has(realPath(repo)),
    );
}

const SETTLED: ReadonlySet<string> = new Set(['applied', 'done', 'skipped']);

// Whether what the continued step reviewed is still to be applied.
function reviewUnapplied(carnet: Carnet, { job, step }: PlanJobStep): boolean {
  const rows = carnet.steps.list(job);
  const before = rows.find((row) => row.step.id === step.continue)?.step;
  const reviewed = [before?.target, before?.loop?.back];
  return rows.some((row) => reviewed.includes(row.step.id) && !SETTLED.has(row.status));
}

// A step whose changes the worktree of the agent carrying on was made without.
function missingFrom(
  carnet: Carnet,
  { job, step }: PlanJobStep,
  taken: Agent | undefined,
): string | undefined {
  return (step.deps ?? []).find((id) => {
    const other = id === step.continue ? undefined : agentOfStep(carnet, job, id);
    return !!other?.isolatedSpace && !other.nothingToApply && other.id !== taken?.id;
  });
}

// The reviewed worktree the agent would take over to carry this step on.
function takesOver(carnet: Carnet, session: string, frozen: PlanJobStep, agent: Agent) {
  return reviewedSpace(carnet, session, agent, frozen.kindDef, { kind: frozen.step.kind! });
}

// Whether the worktree the step needs is there, or can be made.
function hasSpace(carnet: Carnet, session: string, frozen: PlanJobStep, agent: Agent): boolean {
  const { kindDef, step } = frozen;
  if (agent.isolatedSpace || !WORKSPACE_PROVIDER.needed(kindDef)) return true;
  try {
    WORKSPACE_PROVIDER.check(carnet, session, {
      name: agent.name,
      kind: kindDef.name,
      repo: step.repos?.[0],
    });
  } catch (error) {
    if (!(error instanceof RucherError)) throw error;
    return false;
  }
  return true;
}

/**
 * Whether the agent of the step it continues can carry this one on: as soon as it is accepted when
 * that takes over reviewed work, which nothing else would let be applied.
 */
export function canCarryOn(
  carnet: Carnet,
  session: string,
  frozen: PlanJobStep,
  agent: Agent,
  waitsOn: readonly string[],
): boolean {
  if (!agent.harnessRef || (frozen.step.repos?.length ?? 0) > 1) return false;
  let taken;
  try {
    taken = takesOver(carnet, session, frozen, agent);
  } catch {
    return false;
  }
  if (!taken) {
    return !reviewUnapplied(carnet, frozen) && hasSpace(carnet, session, frozen, agent);
  }
  return (
    waitsOn.every((id) => id === frozen.step.continue) &&
    missingFrom(carnet, frozen, taken.reviewed) === undefined
  );
}

// Carried on by the agent of the step it continues. Undefined: a new one does it.
function continued(
  carnet: Carnet,
  session: string,
  frozen: PlanJobStep,
  host: SchedulerHost,
): AgentEffect[] | undefined {
  const { job, step, kindDef } = frozen;
  const from = step.continue!;
  const rows = carnet.steps.list(job);
  const before = rows.find((row) => row.step.id === from)!;
  const agent = agentOfStep(carnet, job, from);
  if (!isOpen(agent) || !agent.harnessRef) {
    if (before.status === 'skipped' || carnet.steps.restarted(session, job, step.id)) {
      return undefined;
    }
    return refuse(
      `it continues step ${from}, whose agent ${agent ? `${agent.name} is closed` : 'is gone'}: start it again to give it to a new agent`,
    );
  }
  // Its agent is taken up once it rests on that step, one continuation at a time.
  const busy = rows.some((row) => row.agentId === agent.id && row.status === 'running');
  const first = rows.find(
    (row) => row.status === 'pending' && row.step.continue === from && row.step.kind === step.kind,
  );
  if (busy || first?.step.id !== step.id) return [];
  if (!['review', 'apply', 'test'].includes(agent.status) || agent.pendingStatus) return [];
  const taken = takesOver(carnet, session, frozen, agent);
  if (!taken && reviewUnapplied(carnet, frozen)) return [];
  if (agent.isolatedSpace || taken) {
    const changed = missingFrom(carnet, frozen, taken?.reviewed);
    if (changed) {
      const owner = taken?.reviewed.name ?? agent.name;
      return refuse(`the worktree of ${owner} was made before step ${changed} was applied`);
    }
  }
  const { effects, agent: next } = promote(carnet, session, agent.name, {
    kind: step.kind,
    frozen: kindDef,
    level: step.level,
    repo: repoOf(frozen),
    deliver: step.deliver ?? frozen.deliver,
    efforts: host.efforts as ((model: string) => readonly string[]) | undefined,
    models: host.models,
    forkUnavailable: host.forkUnavailable,
    ...(readsApplied(step) ? { target: step.target, wholeJob: true } : {}),
  });
  // An accepted step is settled: the promotion moves nothing of it.
  carnet.steps.bind(job, step.id, next.id);
  host.targets?.(job, step.id)?.place(next.id);
  carnet.mainContext.enqueue(session, {
    kind: 'step.started',
    agentId: next.id,
    data: { job, step: step.id, name: next.name },
  });
  return effects;
}

/**
 * Gives a ready step to an agent, as it was frozen at the approval. Nothing when it is not to start
 * any more, or not yet; thrown when it cannot run as frozen.
 */
export function startPlanStep(
  carnet: Carnet,
  session: string,
  job: number,
  id: string,
  host: SchedulerHost,
): AgentEffect[] {
  const frozen = carnet.steps.frozen(job).find((one) => one.step.id === id);
  if (!frozen || frozen.status !== 'pending' || frozen.agentId !== null) return [];
  const main = carnet.sessions.require(session);
  requireRunnable(carnet, main, frozen, host);
  const { step, kindDef, preset } = frozen;
  if (lacksRepo(carnet, kindDef)) refuse(noRepoStepText(carnet.workspace!.name));
  // A worktree made while the repo is being written would start from half of it.
  const { destination } = carnet.jobs.require(session, job);
  if ((WORKSPACE_PROVIDER.needed(kindDef) || readsApplied(step)) && repoBusy(carnet, destination)) {
    return [];
  }
  let prepared: PreparedTarget | undefined;
  if (readsApplied(step)) {
    // Written before this write, and again once the applies it was made from differ.
    prepared = host.targets?.(job, id);
    const now = REVIEW_TARGETS.stamp(carnet, { session, job, target: step.target! });
    if (prepared?.stamp !== now) return [];
  }
  if (step.continue !== undefined) {
    const effects = continued(carnet, session, frozen, host);
    if (effects) return effects;
    // A new agent starts without what was reviewed until it is applied.
    if (reviewUnapplied(carnet, frozen)) return [];
  }
  // A new agent: a cold one is refused when the config cannot be read.
  if (step.mode !== 'fork') launchConfig(carnet.env, carnet.workspace, true);
  const target = targetOf(carnet, job, frozen);
  // Another loop holds it: it is taken once that one ends.
  if (target && heldBy(carnet, session, target.name)) return [];
  const kinds = carnet.kinds();
  const taken = new Set(carnet.agents.list(session).map((agent) => agent.name));
  const name =
    suggestAgentName(step.title, kinds, taken) ??
    suggestAgentName(`step ${step.id}`, kinds, taken) ??
    carnet.agents.successorName(session, `${job}-step`);
  const { agent, discard } = startInSpace(carnet, session, {
    name,
    definition: kindDef,
    deliver: step.deliver ?? frozen.deliver,
    repo: () => repoOf(frozen),
    agent: {
      kind: step.kind!,
      target: readsApplied(step) ? step.target : target?.name,
      onLoop: !!step.loop && !readsApplied(step),
      wholeJob: true,
      task: step.title,
      job,
      harness: step.run?.harness as Harness | undefined,
      model: step.run?.model,
      effort: step.run?.effort as Effort | undefined,
      context: step.mode === 'fork' ? 'fork' : 'cold',
      level: step.level,
      preset,
    },
  });
  try {
    carnet.steps.bind(job, step.id, agent.id);
    carnet.events.log(session, { type: 'step_given', agent: agent.name, agentId: agent.id });
    prepared?.place(agent.id);
    const before = target
      ? [target]
      : [...(step.deps ?? []), ...(step.continue ? [step.continue] : [])].flatMap(
          (dep) => agentOfStep(carnet, job, dep) ?? [],
        );
    const handed = before.filter((one) => deliverablesOf(one).length > 0);
    carnet.agents.attach(
      agent.id,
      handed.flatMap((one) => handedOn(carnet, one)),
    );
    if (carnet.workspace) {
      for (const folder of [reportsDirectory(carnet.workspace), notesDirectory(carnet.workspace)]) {
        mkdir(folder, { recursive: true });
      }
    }
    carnet.mainContext.enqueue(session, {
      kind: 'step.started',
      agentId: agent.id,
      data: { job, step: step.id, name: agent.name },
    });
    return [{ type: 'launch', agent: agent.id }];
  } catch (error) {
    discard();
    throw error;
  }
}
