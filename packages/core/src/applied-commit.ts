// A commit asked of applied work and not made yet, kept with its apply.

import type { Agent } from '@rucher/carnet';
import { commitsBySetting } from './gestures.ts';
import { permissionFor } from './permissions.ts';
import type { Carnet } from './carnet.ts';

interface Handed {
  from: string;
  why: string;
  at: string;
  told?: string | undefined;
}

export interface AskedCommit {
  // The hand-in it was asked of.
  doneAt?: string | null | undefined;
  // It rests on a permission, which the user may take back.
  permitted: boolean;
  // It rests on `gestures.commit` alone, which the user may turn off.
  bySetting?: boolean | undefined;
  // The user's, when they are what let it through.
  words?: string | undefined;
  // The applies it waits for.
  behind?: number[] | undefined;
  // Left by the job's orchestrator to the session.
  handed?: Handed | undefined;
}

const repoOf = (carnet: Carnet, id: number) => carnet.applies.get(id)!.repos[0]?.repo;

const agentOf = (carnet: Carnet, id: number) => carnet.agents.byId(carnet.applies.agentId(id)!)!;

function recorded(carnet: Carnet, id: number): AskedCommit | undefined {
  const repo = repoOf(carnet, id);
  return repo
    ? (carnet.applies.providerData(id, repo)?.asked as AskedCommit | undefined)
    : undefined;
}

export function setAskedCommit(carnet: Carnet, id: number, asked: AskedCommit | undefined): void {
  const repo = repoOf(carnet, id);
  const data = repo ? carnet.applies.providerData(id, repo) : undefined;
  if (!data) return;
  const kept = asked && { ...asked, doneAt: agentOf(carnet, id).doneAt };
  carnet.applies.record(id, repo!, { providerData: { ...data, asked: kept } });
}

/** Handed in, and neither closed nor set to work again. */
export const commitable = ({ status, pendingStatus }: Agent) => status === 'test' && !pendingStatus;

/** None for work no longer applied, taken up again or given up, or no longer allowed. */
export function askedCommit(carnet: Carnet, id: number): AskedCommit | undefined {
  if (carnet.applies.get(id)?.state !== 'applied') return undefined;
  const asked = recorded(carnet, id);
  if (!asked) return undefined;
  const agent = agentOf(carnet, id);
  if (!commitable(agent) || agent.doneAt !== asked.doneAt) return undefined;
  if (asked.bySetting && !commitsBySetting(carnet)) return undefined;
  const { session, job } = agent;
  return !asked.permitted || permissionFor(carnet, session, job, 'commit') ? asked : undefined;
}

const isApplied = (carnet: Carnet, id: number) => carnet.applies.get(id)?.state === 'applied';

const appliedOf = (carnet: Carnet, agentId: number) =>
  carnet.applies.ofAgent(agentId).filter(({ state }) => state === 'applied');

const blockersOf = (carnet: Carnet, agentId: number) =>
  appliedOf(carnet, agentId)
    .flatMap(
      ({ id }) => askedCommit(carnet, id)?.behind?.filter((one) => isApplied(carnet, one)) ?? [],
    )
    .map((id) => agentOf(carnet, id));

/** What the commit of an agent's work waits for, by name; none when it waits for nothing. */
export const commitBehind = (carnet: Carnet, agentId: number): string[] => [
  ...new Set(blockersOf(carnet, agentId).map(({ name }) => name)),
];

/** Whether all it waits for is work of closed agents, which only the user settles. */
export function behindOnlyClosed(carnet: Carnet, agentId: number): boolean {
  const blockers = blockersOf(carnet, agentId);
  return blockers.length > 0 && blockers.every(({ status }) => status === 'closed');
}

/** The commit asked of an agent's applied work. */
export const askedOf = (carnet: Carnet, agentId: number): AskedCommit | undefined =>
  appliedOf(carnet, agentId)
    .map(({ id }) => askedCommit(carnet, id))
    .find(Boolean);

/** Whether its commit was refused with nothing else in its way, and nobody has it in hand since. */
export function commitRefused(carnet: Carnet, agentId: number): boolean {
  const asked = askedOf(carnet, agentId);
  return !!asked && !asked.behind && !asked.handed;
}

/** The handover to the session of an agent's commit. */
export function handedCommit(carnet: Carnet, agentId: number): AskedCommit['handed'] {
  return appliedOf(carnet, agentId)
    .map(({ id }) => askedCommit(carnet, id)?.handed)
    .find(Boolean);
}

export function handToSession(
  carnet: Carnet,
  agentId: number,
  { from, why }: { from: string; why: string },
): void {
  const handed = { from, why, at: carnet.now().toISOString() };
  const known = askedOf(carnet, agentId) ?? { permitted: true };
  for (const { id } of appliedOf(carnet, agentId)) {
    const asked = askedCommit(carnet, id);
    if (asked?.handed) continue;
    setAskedCommit(carnet, id, { ...(asked ?? known), handed });
  }
}

export interface HandedCommit {
  agent: string;
  from: string;
  why: string;
  words?: string | undefined;
}

/** The handovers the session has not been told, marked as told. */
export function takeHandovers(carnet: Carnet, session: string): HandedCommit[] {
  const found = new Map<string, HandedCommit>();
  const at = carnet.now().toISOString();
  for (const { stack } of carnet.applies.status()) {
    for (const entry of stack) {
      if (entry.session !== session) continue;
      const asked = askedCommit(carnet, entry.id);
      if (!asked?.handed || asked.handed.told) continue;
      setAskedCommit(carnet, entry.id, { ...asked, handed: { ...asked.handed, told: at } });
      const { words } = asked;
      found.set(entry.agent, { agent: entry.agent, ...asked.handed, words });
    }
  }
  return [...found.values()];
}

/**
 * The applied work of others in the same repos, which a refused commit of `ids` may need: not what
 * itself waits for one of them.
 */
export function commitBlockers(carnet: Carnet, ids: readonly number[]): number[] {
  const own = new Set(ids.map((id) => carnet.applies.agentId(id)));
  const repos = new Set(ids.flatMap((id) => carnet.applies.get(id)!.repos.map((one) => one.repo)));
  const waitsOnOwn = (id: number, seen: Set<number>): boolean =>
    (askedCommit(carnet, id)?.behind ?? []).some((one) => {
      if (ids.includes(one)) return true;
      if (seen.has(one)) return false;
      seen.add(one);
      return waitsOnOwn(one, seen);
    });
  const found = carnet.applies
    .status()
    .filter(({ repo }) => repos.has(repo))
    .flatMap(({ stack }) => stack)
    .filter(({ id }) => !own.has(carnet.applies.agentId(id)) && !waitsOnOwn(id, new Set()))
    .map(({ id }) => id);
  return [...new Set(found)];
}

export interface DueCommit {
  session: string;
  ids: number[];
  permitted: boolean;
  bySetting?: boolean | undefined;
  words?: string | undefined;
}

/** The waiting commits whose wait is over, one per agent, oldest work first. */
export function dueCommits(carnet: Carnet): DueCommit[] {
  const due = new Map<number, DueCommit>();
  for (const { stack } of carnet.applies.status()) {
    for (const { id, session } of stack) {
      const asked = askedCommit(carnet, id);
      if (!asked?.behind || asked.behind.some((one) => isApplied(carnet, one))) continue;
      const agentId = carnet.applies.agentId(id)!;
      const { permitted, bySetting, words } = asked;
      const one = due.get(agentId) ?? { session, ids: [], permitted, bySetting, words };
      if (!one.ids.includes(id)) one.ids.push(id);
      due.set(agentId, one);
    }
  }
  return [...due.values()].sort((a, b) => a.ids[0]! - b.ids[0]!);
}
