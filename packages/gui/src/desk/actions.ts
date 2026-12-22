import { nextTick, ref } from 'vue';
import type { Center } from '../center/center.ts';
import { type AgentView, type Card, cardOf } from './status.ts';
import { treeOf } from '../tree/tree.ts';
import type { LaunchProposalView } from '@rucher/protocol';
import type { Launcher, LaunchPreset } from '../launch/store.ts';
import type { Desk, Target } from './store.ts';

// Opens an agent's pending gesture in the main's view: the main is selected, never the agent, and
// the proposal opens once the selection settled, since a new selection closes the questions and triage
// proposals.
export async function openGesture(
  desk: Pick<Desk, 'select'>,
  center: Pick<Center, 'open'>,
  session: string,
  agent: AgentView,
  served: boolean,
  gesture: Card | null = served ? cardOf(agent) : null,
  pick?: string,
): Promise<void> {
  if (!gesture) return;
  desk.select({ session, agent: null });
  await nextTick();
  if (gesture === 'report') center.open({ type: gesture, session, agent: agent.name, pick });
  else center.open({ type: gesture, session, agent: agent.name });
}

export function reorderedQueue(waiting: string[], agent: string, delta: number): string[] | null {
  const at = waiting.indexOf(agent);
  const next = at + delta;
  if (at < 0 || next < 0 || next >= waiting.length) return null;
  const order = [...waiting];
  const [moved] = order.splice(at, 1);
  order.splice(next, 0, moved!);
  return order;
}

// A keyboard reorder mode over the waiting queue: arrows move the focused agent, Enter or Esc leave.
export function createReorder(
  desk: Pick<Desk, 'pinWaiting'>,
  queue: () => { session: string; waiting: string[] } | null,
) {
  const active = ref(false);

  async function move(agent: string, delta: number): Promise<boolean> {
    const current = queue();
    const order = current && reorderedQueue(current.waiting, agent, delta);
    if (!current || !order) return false;
    try {
      await desk.pinWaiting(current.session, order);
      return true;
    } catch {
      return false;
    }
  }

  // Returns whether the key was taken, so the caller stops its default.
  function key(name: string, agent: string): boolean {
    if (!active.value) return false;
    if (name === 'ArrowUp' || name === 'ArrowDown') {
      void move(agent, name === 'ArrowUp' ? -1 : 1);
      return true;
    }
    if (name === 'Escape' || name === 'Enter') {
      active.value = false;
      return true;
    }
    return false;
  }

  return {
    active,
    toggle: () => (active.value = !active.value),
    move,
    key,
  };
}

export function revealTarget(
  desk: Pick<Desk, 'select'>,
  reveal: ((target: Target) => void) | undefined,
  session: string,
): void {
  (reveal ?? desk.select)({ session, agent: null });
}

export function launchAgent(
  launcher: Pick<Launcher, 'open'>,
  session: string,
  workspace: string | null,
  preset: LaunchPreset = {},
): Promise<unknown> {
  return launcher.open(session, workspace || null, preset);
}

export function spawnAgent(
  desk: Pick<Desk, 'state'>,
  launcher: Pick<Launcher, 'open'>,
  session: string,
  preset: LaunchPreset,
): Promise<unknown> {
  const owner = treeOf(desk.state).find((item) =>
    item.sessions.some((candidate) => candidate.id === session),
  );
  return launchAgent(launcher, session, owner?.name ?? null, preset);
}

// Asks the main or launches, by the step shown; either way the main's thread tells what follows.
// Selecting the main again would close an open card or discussion.
export async function submitLaunch(
  desk: Pick<Desk, 'state' | 'select'>,
  launcher: Pick<Launcher, 'state' | 'ask' | 'launch'>,
): Promise<void> {
  const { session, step } = launcher.state;
  const result = step === 'request' ? await launcher.ask() : await launcher.launch();
  if (result === null || !session) return;
  const { selected } = desk.state;
  if (selected?.session !== session || selected.agent !== null) {
    desk.select({ session, agent: null });
  }
}

export function openLaunchProposal(
  desk: Pick<Desk, 'state'>,
  launcher: Pick<Launcher, 'openProposal'>,
  session: string,
  proposal: LaunchProposalView,
): Promise<void> {
  const owner = treeOf(desk.state).find((item) =>
    item.sessions.some((candidate) => candidate.id === session),
  );
  return launcher.openProposal(session, owner?.name || null, proposal);
}
