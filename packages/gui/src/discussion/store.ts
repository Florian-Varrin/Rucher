import type { DiscussionItem, DiscussionSettlement, Thread } from '@rucher/protocol';
import type { Desk } from '../desk/store.ts';

// The calls of a discussion thread: opening one, reading it, and settling its item.
export function createDiscussions(desk: Pick<Desk, 'request'>) {
  return {
    async open(session: string, agent: string, item: DiscussionItem, n: number): Promise<Thread> {
      const { thread } = await desk.request('discussion.open', { session, agent, item, n });
      return thread;
    },
    async find(session: string, agent: string, id: number): Promise<Thread | undefined> {
      const { threads } = await desk.request('discussion.list', { session, agent });
      return threads.find((thread) => thread.id === id);
    },
    // The server applies the agent's proposal, or puts the item off.
    settle(session: string, thread: number, settle: DiscussionSettlement) {
      return desk.request('discussion.settle', { session, thread, settle });
    },
  };
}

export type Discussions = ReturnType<typeof createDiscussions>;
