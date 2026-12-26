import {
  type Agent,
  type Ctx,
  type KeptBrief,
  launchBriefOf,
  promotedOnStep,
  stepOfAgent,
} from '@rucher/carnet';

export interface AgentTaskBrief extends KeptBrief {
  // The goal of its plan step; without one, the mission is the goal.
  goal?: string | undefined;
  // The goal of a plan step it was promoted past.
  formerGoal?: string | undefined;
}

/** What an agent was asked for: its plan step's brief, else what its launch and promotions said. */
export function taskBriefOf(ctx: Ctx, agent: Agent): AgentTaskBrief {
  const held = stepOfAgent(ctx, agent.id);
  const launched = launchBriefOf(ctx, agent.id);
  if (!held) return launched;
  const { goal, why, done, budget } = held.step.brief;
  // What this launch names adds to what the step names.
  const named = [...(held.step.brief.refs ?? []), ...(launched.refs ?? [])];
  const refs = named.length > 0 ? [...new Set(named)] : undefined;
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
