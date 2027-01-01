import {
  type Deliver,
  type DeliverInput,
  DeliverSchema,
  deliverText,
  RucherError,
} from '@rucher/protocol';
import type { KindDefinition } from '@rucher/protocol';
import { type Agent, deliverOf } from '@rucher/carnet';
import { type ConfigLevels, kindBases, resolveDeliver } from '@rucher/config';
import { type Delivery, taskWithoutDestination } from '@rucher/render';
import type { Carnet } from '../carnet.ts';
import { configLevels } from '../config.ts';
import { currentBranch, holdsSnapshot, mainBranch } from './git-branches.ts';
import { branchPrefix } from './worktree-name.ts';

/** How far the worktree of an agent of this kind goes. */
export function resolveFor(
  carnet: Carnet,
  kindDef: KindDefinition,
  launch: DeliverInput | undefined,
  destination?: string,
): Deliver {
  // A job with a destination never delivers to the main checkout.
  const aimed = (deliver: Deliver): Deliver =>
    destination && deliver.target === 'main' ? { ...deliver, target: 'task' } : deliver;
  const resolve = (config?: Omit<ConfigLevels, 'session'>) =>
    aimed(
      resolveDeliver({
        kind: kindDef.name,
        bases: kindBases(carnet.kinds(), kindDef.name),
        kindDefault: kindDef.deliver,
        launch: launch === undefined ? undefined : DeliverSchema.parse(launch),
        config,
      }).value,
    );
  // A verification reads the integrated state: the configured default does not move it.
  if (kindDef.root === 'verify') return resolve();
  try {
    return resolve(configLevels(carnet.env, carnet.workspace));
  } catch (error) {
    // A broken config file never stops a fork from starting: the kind's deliver holds.
    if (!(error instanceof RucherError) || error.code !== 'CONFIG_INVALID') throw error;
    return resolve();
  }
}

/** The kind's definition as the agent keeps it: deliver resolved when it works in a worktree, else none. */
export function withDeliver(
  carnet: Carnet,
  name: string,
  kindDef: KindDefinition,
  worktree: string | undefined,
  launch: DeliverInput | undefined,
  destination?: string,
): KindDefinition {
  const { deliver: _, ...rest } = kindDef;
  if (!worktree) {
    if (launch) {
      throw new RucherError(
        'DELIVER_UNAVAILABLE',
        `${name} works without a worktree: deliver only says how far a worktree goes`,
      );
    }
    return rest;
  }
  const value = resolveFor(carnet, kindDef, launch, destination);
  if (value.target === 'task' && !destination) {
    throw new RucherError('DELIVER_UNAVAILABLE', taskWithoutDestination(deliverText(value), name));
  }
  if (value.target === 'task' && value.level === 'pr') {
    throw new RucherError(
      'DELIVER_UNAVAILABLE',
      `deliver ${deliverText(value)} for ${name}: no pull request is opened from a destination; pass level commit, or target own`,
    );
  }
  if (value.target === 'own' && holdsSnapshot(worktree)) {
    throw new RucherError(
      'DELIVER_UNAVAILABLE',
      `deliver ${deliverText(value)} for ${name}: its worktree starts from your uncommitted work, which its branch would publish; deliver it to main, or launch a new agent`,
    );
  }
  const base = value.target === 'own' ? (destination ?? mainBranch(worktree)) : undefined;
  return { ...rest, deliver: base ? { ...value, base } : value };
}

/** Where the agent's deliver stands; on its own branch, read from git. */
export function delivery(carnet: Carnet, agent: Agent): Delivery | undefined {
  const deliver = deliverOf(agent);
  if (!deliver || !agent.isolatedSpace) return undefined;
  const result: Delivery = {
    deliver,
    committed: carnet.events.hasAgentEvent(agent.id, 'committed'),
    pushed: carnet.events.hasAgentEvent(agent.id, 'pushed'),
    worktree: agent.isolatedSpace,
  };
  if (deliver.target !== 'own') return result;
  const branch = currentBranch(agent.isolatedSpace);
  // The branch the worktree was cut from, recorded at launch, else the main checkout's today.
  const base = deliver.base ?? mainBranch(agent.isolatedSpace);
  const prefix = branchPrefix(carnet.env, carnet.workspace);
  let problem: string | undefined;
  if (!branch) problem = `no branch could be read in ${agent.isolatedSpace}`;
  else if (!branch.startsWith(prefix)) {
    problem = `its branch ${branch} is outside ${prefix}, where Rucher keeps its branches`;
  } else if (holdsSnapshot(agent.isolatedSpace)) {
    problem = `its branch ${branch} holds your uncommitted work: do not push it`;
  } else if (!base) problem = 'the main checkout is on no branch, so the PR has no base';
  else if (branch === base) problem = `its branch ${branch} is the main checkout's`;
  return { ...result, branch, base, problem };
}
