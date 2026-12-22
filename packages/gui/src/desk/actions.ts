import { nextTick } from 'vue';
import type { Center } from '../center/center.ts';
import { treeOf } from '../tree/tree.ts';
import type { LaunchProposalView } from '@rucher/protocol';
import type { Launcher, LaunchPreset } from '../launch/store.ts';
import type { Desk } from './store.ts';

// Reads an agent's report over the session's view, carrying out `pick` when given. The session is
// selected, never the agent, and the report opens once the selection settled, since a new selection
// closes it.
export async function openReport(
  desk: Pick<Desk, 'select'>,
  center: Pick<Center, 'open'>,
  session: string,
  agent: string,
  pick?: string,
): Promise<void> {
  desk.select({ session, agent: null });
  await nextTick();
  center.open({ type: 'report', session, agent, pick });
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
