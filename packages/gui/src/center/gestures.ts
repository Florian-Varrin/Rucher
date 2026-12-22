import { nextTick } from 'vue';
import type { Thread } from '@rucher/protocol';
import type { Launcher } from '../launch/store.ts';
import { openLaunchProposal } from '../desk/actions.ts';
import { cardOf } from '../desk/status.ts';
import type { Desk } from '../desk/store.ts';
import type { Center } from './center.ts';

export function focusComposer(): Promise<void> {
  return nextTick().then(() =>
    document.querySelector<HTMLElement>('[data-testid="composer"]')?.focus(),
  );
}

const composerForm = (): HTMLFormElement | null =>
  document.activeElement?.closest('[data-testid="composer"]')?.closest('form') ?? null;

export const composerFocused = (): boolean => composerForm() !== null;

export const submitComposer = (): void =>
  void composerForm()?.dispatchEvent(new CustomEvent('steer'));

export function createGestures(desk: Desk, launcher: Launcher, center: Center) {
  return {
    // The launch proposal a gesture made, once the state holds it.
    async openProposal(session: string, id: number): Promise<void> {
      const find = () =>
        desk.state.snapshot?.workspaces
          .flatMap((workspace) => workspace.sessions)
          .find((candidate) => candidate.id === session)
          ?.proposals.find((item) => item.id === id);
      let proposal = find();
      if (!proposal) {
        try {
          await desk.refresh();
        } catch (error) {
          center.finish((error as Error).message);
          return;
        }
        proposal = find();
      }
      if (!proposal) {
        center.finish(`Error: launch proposal ${id} is not in the state; see the Desk.`);
        return;
      }
      center.close();
      await openLaunchProposal(desk, launcher, session, proposal);
    },
    // Nothing is left to answer: the agent's next action takes the card's place, else the line tells.
    async openNext(session: string, agent: string, line: string): Promise<void> {
      const { view } = center.state;
      const left = () => center.state.view !== view;
      try {
        await desk.refresh();
      } catch {
        if (!left()) center.finish(line);
        return;
      }
      if (left()) return;
      const found = desk.state.snapshot?.workspaces
        .flatMap((workspace) => workspace.sessions)
        .find((candidate) => candidate.id === session)
        ?.agents.find((candidate) => candidate.name === agent);
      const card = found ? cardOf(found) : null;
      if (card === null || card === 'questions') center.finish(line);
      else center.open({ type: card, session, agent });
    },
    // A discussion opens in the center, where the card was.
    openThread(session: string, thread: Thread): void {
      center.open({ type: 'thread', session, agent: thread.agent, thread: thread.id });
    },
  };
}
