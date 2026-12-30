import type { FrozenStep, PlanJobStep } from '@rucher/carnet';
import type { KindDefinition } from '@rucher/protocol';
import {
  noRepoPromoteText,
  noRepoStepText,
  noRepoText,
  severalReposStepText,
} from '@rucher/render';
import { RucherError } from '@rucher/protocol';
import type { Carnet } from './carnet.ts';
import { WORKSPACE_PROVIDER } from './domains.ts';

/** Whether an agent of this kind has no repository to be given a space of. */
export const lacksRepo = (carnet: Carnet, definition: KindDefinition): boolean =>
  !!carnet.workspace && !carnet.workspace.repos.length && WORKSPACE_PROVIDER.needed(definition);

/** What to tell the user when steps cannot run here, and what comes next once they can. */
export function noRepoFor(
  carnet: Carnet,
  steps: readonly FrozenStep[],
  next = 'approve',
): string | undefined {
  const stuck = steps.filter(({ kindDef }) => lacksRepo(carnet, kindDef));
  if (!stuck.length) return undefined;
  return noRepoText(
    stuck.map(({ step }) => step.id),
    carnet.workspace!.name,
    next,
  );
}

export function refuseWithoutRepo(carnet: Carnet, definition: KindDefinition): void {
  if (!lacksRepo(carnet, definition)) return;
  throw new RucherError(
    'ISOLATION_REQUIRED',
    noRepoPromoteText(definition.name, carnet.workspace!.name),
  );
}

/** Why starting this step again cannot work, as the workspace stands. */
export function stuckStepText(
  carnet: Carnet,
  session: string,
  { job, step, kindDef }: PlanJobStep,
): string | undefined {
  if (lacksRepo(carnet, kindDef)) return noRepoStepText(carnet.workspace!.name);
  const repos = carnet.workspace?.repos ?? [];
  if (repos.length < 2 || step.repos?.length || !WORKSPACE_PROVIDER.needed(kindDef)) {
    return undefined;
  }
  // The agent it continues may bring its worktree.
  const before = carnet.steps.list(job).find((row) => row.step.id === step.continue)?.agentId;
  const agent = before == null ? undefined : carnet.agents.byId(before);
  if (agent?.session === session && agent.status !== 'closed') return undefined;
  return severalReposStepText(repos.map(({ name }) => name));
}
