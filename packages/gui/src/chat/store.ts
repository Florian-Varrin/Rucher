import { reactive } from 'vue';
import type { Client } from '@rucher/protocol';
import {
  addNotice,
  addUserMessage,
  applyEvent,
  type ChatEvent,
  endTurn,
  loadHistory,
  newThread,
  type StreamMode,
  type Thread,
} from './thread.ts';

const HISTORY_LIMIT = 200;

export interface Chat {
  threads: Record<string, Thread>;
  attach: (client: Client) => void;
  thread(session: string): Thread;
  open(session: string): Promise<void>;
  send(session: string, text: string): Promise<void>;
  interrupt(session: string): Promise<void>;
  setMode(session: string, mode: StreamMode): void;
}

// The main's thread of each session, fed by the chat events of every session as they come.
export function createChat(): Chat {
  const threads = reactive<Record<string, Thread>>({});
  let client: Client | undefined;
  let counter = 0;

  function thread(session: string): Thread {
    threads[session] ??= newThread('messages');
    return threads[session];
  }

  function feed(session: string, agent: string | undefined, event: ChatEvent): void {
    // Agents' threads come with the server's agents.
    if (agent !== undefined) return;
    applyEvent(thread(session), event);
  }

  function failed(session: string, error: unknown): void {
    addNotice(thread(session), `notice-${++counter}`, (error as Error).message);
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
        if (event.agent === undefined && event.turn !== 'working') endTurn(thread(event.session));
      });
    },
    thread,
    async open(session) {
      const current = thread(session);
      if (!client || current.history !== 'none') return;
      current.history = 'loading';
      try {
        const { messages } = await client.request('chat.history', {
          session,
          limit: HISTORY_LIMIT,
        });
        loadHistory(current, messages);
      } catch (error) {
        current.history = 'none';
        failed(session, error);
      }
    },
    async send(session, text) {
      if (!client) return;
      addUserMessage(thread(session), `sent-${++counter}`, text);
      try {
        await client.request('chat.send', { session, target: { to: 'main' }, text });
      } catch (error) {
        failed(session, error);
      }
    },
    async interrupt(session) {
      try {
        await client?.request('chat.interrupt', { session, target: { to: 'main' } });
      } catch (error) {
        failed(session, error);
      }
    },
    setMode(session, mode) {
      thread(session).mode = mode;
    },
  };
}
