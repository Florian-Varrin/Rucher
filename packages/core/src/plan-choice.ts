import { type Agent, deliverablesOf, keptSteps, sharedRepos } from '@rucher/carnet';
import type { Step, StepProblem } from '@rucher/protocol';
import { chainLeavesLine, loopLimitLine, overlapLine } from '@rucher/render';
import type { Carnet } from './carnet.ts';
import { checkPlan, resolvePlan } from './plan-check.ts';
import { noRepoFor } from './no-repo.ts';
import { readPlanSteps } from './plan-steps.ts';
import { reportWithPlan } from './plans.ts';
import { extractSection, stepCount } from './report.ts';
import type { StepRunHost } from './step-run.ts';
import { loopRounds } from './chain-steps.ts';

export interface PlanChoice {
  version: number;
  // The steps it has in the job.
  approved?: number | undefined;
  // `noRepo`: why it cannot be approved in this workspace.
  approvable?: { steps: number; notes: string; noRepo?: string | undefined } | undefined;
  // Several steps that cannot be approved: what is wrong with the block, none without one.
  split?: { problems: StepProblem[] } | undefined;
  // One agent each is what to recommend, by approving or by splitting.
  several: boolean;
}

/** Where a plan's steps stand: in the job, left to approve, or left to write. */
export function planChoice(
  carnet: Carnet,
  session: string,
  agent: Agent,
  host: StepRunHost = {},
): PlanChoice {
  const latest = carnet.plans.latest(agent.id);
  const version = latest?.n ?? 0;
  const held = carnet.steps.ofPlan(agent.id).length;
  if (latest?.frozenAt) return { version, approved: held || undefined, several: false };
  const content = latest?.content ?? reportWithPlan(carnet, agent) ?? '';
  const read = readPlanSteps(content);
  const drafts = read?.drafts ?? [];
  if (!drafts.length && !read?.problems.length) {
    // A version edited by hand may have no heading left.
    const several = stepCount(extractSection(content, ['plan']) ?? latest?.content) > 1;
    return { version, several, ...(several ? { split: { problems: [] } } : {}) };
  }
  // A plan of one step is offered as written, errors included.
  if (drafts.length !== 1) {
    const { problems } = checkPlan(carnet, session, content, host, agent);
    if (problems) return { version, several: true, split: { problems } };
  }
  const complete = drafts
    .map(({ fields }) => fields)
    .filter((step): step is Step => step.id !== undefined);
  // A step left as written keeps the rounds approved for it.
  const kept = keptSteps(carnet.steps.ofPlan(agent.id), complete);
  const replaced = agent.job === null ? [] : carnet.steps.besidePlan(agent.job, agent.id).replaced;
  const notes = [
    ...complete.flatMap(({ id, loop }) => {
      if (!loop) return [];
      const rounds = kept.get(id)?.step.loop?.rounds ?? loopRounds(carnet, { loop });
      return [loopLimitLine({ step: id, back: loop.back, rounds })];
    }),
    ...sharedRepos(complete).map(overlapLine),
    ...(replaced.length ? [chainLeavesLine(replaced.map(({ step }) => step.kind!))] : []),
  ].join('\n');
  const noRepo = noRepoFor(carnet, resolvePlan(carnet, session, content, host, agent).steps);
  return {
    version,
    approvable: { steps: drafts.length, notes, ...(noRepo ? { noRepo } : {}) },
    several: drafts.length > 1,
  };
}

/** What an agent recommends to do next; never one agent for a plan of several steps. */
export function recommendedThenOf(carnet: Carnet, agent: Agent): Agent['recommendedThen'] {
  const then = agent.recommendedThen;
  if (then?.then !== 'promote implement' || !deliverablesOf(agent).includes('plan')) return then;
  const plan = extractSection(reportWithPlan(carnet, agent) ?? '', ['plan']);
  return stepCount(plan) > 1 ? null : then;
}

// A new message only reaches an agent with a conversation to go on with.
export const canSplit = (agent: Agent): boolean => !!agent.harnessRef;
