import type { Command } from '../shell/commands.ts';

const KEY = 'rucher.gui.recents';
const MAX = 20;

export interface Recents {
  // Newest first.
  list(): string[];
  record(id: string): void;
}

export const actionRecent = (action: string): string => `action:${action}`;
export const sessionRecent = (session: string): string => `session:${session}`;
export const agentRecent = (session: string, agent: string): string => `agent:${session}/${agent}`;

type Storage_ = Pick<Storage, 'getItem' | 'setItem'>;

function browserStorage(): Storage_ | undefined {
  try {
    return globalThis.localStorage;
  } catch {
    return undefined;
  }
}

export function createRecents(storage: Storage_ | undefined = browserStorage()): Recents {
  let ids: string[] = [];
  function list(): string[] {
    try {
      const saved: unknown = JSON.parse(storage?.getItem(KEY) ?? 'null');
      if (Array.isArray(saved)) ids = saved.filter((id) => typeof id === 'string').slice(0, MAX);
    } catch {
      // What this window recorded stays.
    }
    return [...ids];
  }
  return {
    list,
    record(id) {
      ids = [id, ...list().filter((other) => other !== id)].slice(0, MAX);
      try {
        storage?.setItem(KEY, JSON.stringify(ids));
      } catch {
        // Kept in memory only.
      }
    },
  };
}

// The registry as both ways in run it: an action that ran is a recent, unless it asks to confirm.
export function recording<Host>(
  commands: readonly Command<Host>[],
  recents: Recents,
): Command<Host>[] {
  return commands.map((command) =>
    command.namespace === undefined || command.confirm
      ? command
      : {
          ...command,
          run: async (host: Host, args: string, event?: KeyboardEvent) => {
            const why = await command.run(host, args, event);
            if (!why) recents.record(actionRecent(command.id));
            return why;
          },
        },
  );
}
