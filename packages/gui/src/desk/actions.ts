import { treeOf } from '../tree/tree.ts';
import type { LaunchProposalView } from '@rucher/protocol';
import type { Launcher, LaunchPreset } from '../launch/store.ts';
import { type Notice, showLaunched } from '../shell/notice.ts';
import type { Desk } from './store.ts';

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
// Selecting it again would leave an open item.
export async function submitLaunch(
  desk: Pick<Desk, 'state' | 'select'>,
  launcher: Pick<Launcher, 'state' | 'ask' | 'launch'>,
  notice?: Pick<Notice, 'show'>,
): Promise<void> {
  const { session, step } = launcher.state;
  const result = step === 'request' ? await launcher.ask() : await launcher.launch();
  if (result === null || !session) return;
  // The thread tells the launch itself.
  if (notice && typeof result === 'object' && result.warnings?.length) {
    showLaunched(notice, result.agent.name, result.warnings);
  }
  if (desk.state.selected?.session !== session) desk.select({ session, agent: null });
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

// The launch proposal a gesture just made, once the state holds it.
export async function openMadeProposal(
  desk: Pick<Desk, 'state' | 'refresh'>,
  launcher: Pick<Launcher, 'openProposal'>,
  session: string,
  id: number,
): Promise<void> {
  const find = () =>
    treeOf(desk.state)
      .flatMap((item) => item.sessions)
      .find((candidate) => candidate.id === session)
      ?.view?.proposals.find((item) => item.id === id);
  let proposal = find();
  if (!proposal) {
    await desk.refresh();
    proposal = find();
  }
  if (!proposal) throw new Error(`Launch proposal ${id} is not in the state; see the jobs panel.`);
  await openLaunchProposal(desk, launcher, session, proposal);
}
