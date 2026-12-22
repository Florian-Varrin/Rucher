import { nextTick } from 'vue';
import type { Center } from '../center/center.ts';
import { type AgentView, type Card, cardOf } from './status.ts';
import { type TreeSession, treeOf } from '../tree/tree.ts';
import type { LaunchProposalView, PendingItem } from '@rucher/protocol';
import type { Launcher, LaunchPreset } from '../launch/store.ts';
import type { Desk } from './store.ts';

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

// Opens what waits, in the session's view; a terminal session's items are answered in its terminal.
export async function openItem(
  desk: Pick<Desk, 'select' | 'state'>,
  center: Pick<Center, 'open'>,
  launcher: Pick<Launcher, 'openProposal'>,
  session: Pick<TreeSession, 'id' | 'served' | 'view'>,
  item: PendingItem,
): Promise<void> {
  const main = { session: session.id, agent: null };
  if (!session.served) {
    desk.select(main);
    return;
  }
  if (item.type === 'proposal') {
    const proposal = session.view?.proposals.find((one) => `proposal:${one.id}` === item.id);
    desk.select(main);
    if (proposal) await openLaunchProposal(desk, launcher, session.id, proposal);
    return;
  }
  if (item.type === 'permission' || item.type === 'session-question') {
    desk.select(main);
    await nextTick();
    const id = item.id.slice('permission:'.length);
    center.open({ type: 'permission', session: session.id, id });
    return;
  }
  const agent = session.view?.agents.find((one) => one.name === item.agent);
  if (!agent) return;
  if (item.thread) {
    desk.select(main);
    await nextTick();
    center.open({ type: 'thread', session: session.id, agent: agent.name, thread: item.thread.id });
    return;
  }
  const card =
    item.type === 'question' ? 'questions' : item.type === 'finding' ? 'triage' : 'report';
  await openGesture(desk, center, session.id, agent, true, card);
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
