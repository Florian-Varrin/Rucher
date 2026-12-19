import { reactive } from 'vue';
import type { ChatTarget, Client } from '@rucher/protocol';
import type { Target } from '../pupitre/store.ts';
import {
  addContext,
  addNotice,
  addUserMessage,
  appendHistoryEvents,
  applyEvent,
  type ChatEvent,
  endTurn,
  loadHistory,
  newThread,
  removeItem,
  type StreamMode,
  type Thread,
} from './thread.ts';

const HISTORY_LIMIT = 200;

export interface Recipients {
  // The agents a runner works for now: `@all` reaches them with the main.
  working: readonly string[];
}

export interface Chat {
  // By threadKey: the main's under its session id.
  threads: Record<string, Thread>;
  attach: (client: Client) => void;
  thread(target: Target): Thread;
  open(target: Target): Promise<void>;
  // From the open thread, to wherever the target sends it.
  send(from: Target, target: ChatTarget, text: string, recipients: Recipients): Promise<void>;
  interrupt(target: Target): Promise<void>;
  compact(target: Target, focus?: string): Promise<void>;
  setMode(target: Target, mode: StreamMode): void;
}

export function threadKey(target: Target): string {
  return target.agent === null ? target.session : `${target.session}/${target.agent}`;
}

function chatTarget(target: Target): ChatTarget {
  return target.agent === null ? { to: 'main' } : { to: 'agent', name: target.agent };
}

// The thread of each runner, the main's and every agent's, fed by the chat events as they come.
export function createChat(): Chat {
  const threads = reactive<Record<string, Thread>>({});
  let client: Client | undefined;
  let counter = 0;

  function thread(target: Target): Thread {
    threads[threadKey(target)] ??= newThread(target.agent === null ? 'messages' : 'full');
    return threads[threadKey(target)]!;
  }

  function feed(session: string, agent: string | undefined, event: ChatEvent): void {
    applyEvent(thread({ session, agent: agent ?? null }), event);
  }

  function failed(target: Target, error: unknown): void {
    addNotice(thread(target), `notice-${++counter}`, (error as Error).message);
  }

  async function pullEvents(target: Target): Promise<void> {
    const current = thread(target);
    if (!client || current.history !== 'loaded') return;
    try {
      const { messages } = await client.request('chat.history', {
        session: target.session,
        ...(target.agent === null ? {} : { agent: target.agent }),
        limit: HISTORY_LIMIT,
      });
      appendHistoryEvents(current, messages);
    } catch (error) {
      failed(target, error);
    }
  }

  function reached(from: Target, target: ChatTarget, recipients: Recipients): Target[] {
    const main = { session: from.session, agent: null };
    switch (target.to) {
      case 'main':
        return [main];
      case 'agent':
        return [{ session: from.session, agent: target.name }];
      case 'all':
        return [main, ...recipients.working.map((agent) => ({ session: from.session, agent }))];
      case 'thread':
        return [];
    }
  }

  return {
    threads,
    attach: (connected) => {
      client = connected;
      client.on('chat.delta', (event) =>
        feed(event.session, event.agent, { type: 'delta', ...event }),
      );
      client.on('chat.message', (event) =>
        feed(event.session, event.agent, { type: 'message', ...event }),
      );
      client.on('chat.reasoning', (event) =>
        feed(event.session, event.agent, { type: 'reasoning', ...event }),
      );
      client.on('chat.tool', (event) =>
        feed(event.session, event.agent, { type: 'tool', ...event }),
      );
      client.on('turn.changed', (event) => {
        if (event.turn !== 'working') {
          const target = { session: event.session, agent: event.agent ?? null };
          endTurn(thread(target));
          // An agent's end is pulled once, from agent.status.
          if (!event.agent) void pullEvents(target);
        }
      });
      client.on('agent.status', (event) => {
        if (event.activity !== 'working' && event.activity !== 'waiting') {
          const target = { session: event.session, agent: event.agent };
          endTurn(thread(target));
          void pullEvents(target);
          void pullEvents({ session: event.session, agent: null });
        }
      });
      client.on('main.context', (event) => {
        addContext(
          thread({ session: event.session, agent: null }),
          `context-${++counter}`,
          event.lines,
          event.via,
        );
      });
    },
    thread,
    async open(target) {
      const current = thread(target);
      if (!client || current.history !== 'none') return;
      current.history = 'loading';
      try {
        const { messages } = await client.request('chat.history', {
          session: target.session,
          ...(target.agent === null ? {} : { agent: target.agent }),
          limit: HISTORY_LIMIT,
        });
        loadHistory(current, messages);
      } catch (error) {
        current.history = 'none';
        failed(target, error);
      }
    },
    async send(from, target, text, recipients) {
      if (!client) return;
      const reach = reached(from, target, recipients);
      const optimistic: { target: Target; id: string }[] = [];
      for (const each of reach) {
        const id = `sent-${++counter}`;
        addUserMessage(thread(each), id, text);
        optimistic.push({ target: each, id });
      }
      if (!reach.some((each) => threadKey(each) === threadKey(from))) {
        const shown = `@${target.to === 'agent' ? target.name : target.to} ${text}`;
        const id = `sent-${++counter}`;
        addUserMessage(thread(from), id, shown);
        optimistic.push({ target: from, id });
      }
      try {
        await client.request('chat.send', { session: from.session, target, text });
      } catch (error) {
        for (const item of optimistic) removeItem(thread(item.target), item.id);
        failed(from, error);
      }
    },
    async interrupt(target) {
      try {
        await client?.request('chat.interrupt', {
          session: target.session,
          target: chatTarget(target),
        });
      } catch (error) {
        failed(target, error);
      }
    },
    async compact(target, focus) {
      try {
        await client?.request('chat.compact', {
          session: target.session,
          target: chatTarget(target),
          ...(focus ? { focus } : {}),
        });
      } catch (error) {
        failed(target, error);
      }
    },
    setMode(target, mode) {
      thread(target).mode = mode;
    },
  };
}
