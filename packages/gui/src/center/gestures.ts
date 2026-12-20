import { nextTick } from 'vue';
import type { Chat } from '../chat/store.ts';
import type { Launcher } from '../launch/store.ts';
import { spawnAgent } from '../pupitre/actions.ts';
import type { Pupitre } from '../pupitre/store.ts';
import type { Center } from './center.ts';

export function focusComposer(): Promise<void> {
  return nextTick().then(() =>
    document.querySelector<HTMLTextAreaElement>('[data-testid="composer"]')?.focus(),
  );
}

export function createGestures(pupitre: Pupitre, chat: Chat, launcher: Launcher, center: Center) {
  // A discussion goes on in the main's chat: the server tells the main which item is open.
  async function toMain(session: string): Promise<void> {
    center.close();
    pupitre.select({ session, agent: null });
    await focusComposer();
  }

  return {
    toMain,
    async askMain(session: string, text: string): Promise<void> {
      await chat.send({ session, agent: null }, { to: 'main' }, text, { working: [] });
      await toMain(session);
    },
    async spawn(session: string, preset: Parameters<typeof spawnAgent>[3]): Promise<void> {
      center.close();
      await spawnAgent(pupitre, launcher, session, preset);
    },
  };
}
