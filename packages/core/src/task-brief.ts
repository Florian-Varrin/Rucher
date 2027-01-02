import {
  type Agent,
  agentTarget,
  type Ctx,
  getAgent,
  getAgentById,
  JOB_TARGET,
  type JobStep,
  type KeptBrief,
  launchBriefOf,
  listFrozenSteps,
  listJobSteps,
  mainTargetRange,
  promotedOnStep,
  promotionOf,
  stepOfAgent,
} from '@rucher/carnet';

export interface AgentTaskBrief extends KeptBrief {
  // The goal of its plan step; without one, the mission is the goal.
  goal?: string | undefined;
  // The goal of a plan step it was promoted past.
  formerGoal?: string | undefined;
}

const stepRefs = ({ step }: JobStep): string[] => step.brief.refs ?? [];

// The step's own, then those of the steps it reviews, verifies or fixes.
function refsOfStep(
  rows: readonly JobStep[],
  verifies: ReadonlySet<string>,
  held: JobStep,
  seen = new Set<string>(),
): string[] {
  const { step } = held;
  if (seen.has(step.id)) return [];
  seen.add(step.id);
  const named = [...stepRefs(held)];
  const about = [step.target, step.loop?.back];
  // A verify takes no target: its deps name what it checks, as for a read of a range.
  const readsDeps =
    verifies.has(step.id) ||
    (step.target !== undefined && mainTargetRange(step.target) !== undefined);
  for (const row of rows) {
    const { id, target, loop } = row.step;
    // A step that only carries another on is not about it.
    const continued = step.continue === id && (target !== undefined || loop !== undefined);
    if (step.target === JOB_TARGET) {
      named.push(...stepRefs(row));
    } else if (about.includes(id) || continued || (readsDeps && step.deps?.includes(id))) {
      named.push(...refsOfStep(rows, verifies, row, seen));
    }
  }
  return named;
}

/** The spec pieces of a job's step, with those of the steps it is about. */
export function refsOfJobStep(ctx: Ctx, job: number, id: string): string[] {
  const rows = listJobSteps(ctx, job);
  const held = rows.find(({ step }) => step.id === id);
  if (!held) return [];
  const verifies = listFrozenSteps(ctx, job).filter(({ kindDef }) => kindDef.root === 'verify');
  return [...new Set(refsOfStep(rows, new Set(verifies.map(({ step }) => step.id)), held))];
}

function refsOfAgent(ctx: Ctx, agent: Agent, seen = new Set<number>()): string[] {
  if (seen.has(agent.id)) return [];
  seen.add(agent.id);
  const held = stepOfAgent(ctx, agent.id);
  const named = held ? refsOfJobStep(ctx, held.job, held.step.id) : [];
  named.push(...(launchBriefOf(ctx, agent.id).refs ?? []));
  // A promoted reviewer is still about what it reviewed.
  const target = agent.target ?? promotionOf(ctx, agent.id)?.formerTarget;
  if (target === JOB_TARGET && agent.job !== null) {
    named.push(...listJobSteps(ctx, agent.job).flatMap(stepRefs));
  }
  const name = agentTarget(target);
  const other = name ? getAgent(ctx, agent.session, name) : undefined;
  if (other) named.push(...refsOfAgent(ctx, other, seen));
  for (const attachment of agent.attachments ?? []) {
    if (attachment.type !== 'findings') continue;
    const review = getAgentById(ctx, attachment.review);
    if (review) named.push(...refsOfAgent(ctx, review, seen));
  }
  return named;
}

/** What an agent was asked for: its plan step's brief, else what its launch and promotions said. */
export function taskBriefOf(ctx: Ctx, agent: Agent): AgentTaskBrief {
  const held = stepOfAgent(ctx, agent.id);
  const launched = launchBriefOf(ctx, agent.id);
  const named = [...new Set(refsOfAgent(ctx, agent))];
  const refs = named.length > 0 ? named : undefined;
  if (!held) return { ...launched, refs };
  const { goal, why, done, budget } = held.step.brief;
  if (!promotedOnStep(ctx, agent.id, held.job, held.step.id)) {
    return { goal, why, done, budget, refs };
  }
  const promoted = launchBriefOf(ctx, agent.id, { job: held.job, id: held.step.id });
  return {
    formerGoal: goal,
    formerDone: done,
    why: promoted.why ?? why,
    done: promoted.done,
    budget: promoted.budget ?? budget,
    refs,
  };
}
