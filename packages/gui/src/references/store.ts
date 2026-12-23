import { reactive } from 'vue';
import type { Client, ReferenceData } from '@rucher/protocol';

export interface ReferencesState {
  session: string | null;
  references: ReferenceData[];
  error: string | null;
  // Counts what the person did that the list should show.
  asked: number;
}

export interface References {
  readonly state: ReferencesState;
  attach(client: Client): void;
  show(session: string | null): Promise<void>;
  add(paths: readonly string[]): Promise<void>;
  remove(id: number): Promise<void>;
  // Attaches what was dropped.
  drop(paths: readonly string[]): Promise<void>;
  fail(message: string): void;
}

// The selected session's reference documents, read again when the feed moves one of them.
export function createReferences(): References {
  const state = reactive<ReferencesState>({ session: null, references: [], error: null, asked: 0 });
  let client: Client | undefined;
  let asked = 0;
  let listError: string | null = null;

  async function load(): Promise<void> {
    const session = state.session;
    const ask = ++asked;
    if (!client || !session) {
      state.references = [];
      return;
    }
    try {
      const { references } = await client.request('ref.list', { session });
      if (ask !== asked) return;
      state.references = references.filter((item) => item.scope === 'session');
      if (state.error === listError) state.error = null;
      listError = null;
    } catch (error) {
      if (ask === asked) state.error = listError = (error as Error).message;
    }
  }

  async function add(paths: readonly string[]): Promise<void> {
    const session = state.session;
    if (!client || !session) return;
    state.error = null;
    const failed: string[] = [];
    for (const path of paths) {
      try {
        await client.request('ref.add', { session, path });
      } catch (error) {
        failed.push((error as Error).message);
      }
    }
    if (failed.length > 0) {
      state.error = failed.join('\n');
      state.asked++;
    }
    await load();
  }

  return {
    state,
    add,
    async drop(paths) {
      await add(paths);
      state.asked++;
    },
    attach(connected) {
      client = connected;
      client.on('changes', ({ changes }) => {
        if (
          changes.some(
            (change) => change.entity === 'reference' && change.session === state.session,
          )
        ) {
          void load();
        }
      });
      void load();
    },
    async show(session) {
      if (session === state.session) return;
      state.session = session;
      state.references = [];
      state.error = null;
      await load();
    },
    async remove(id) {
      const session = state.session;
      if (!client || !session) return;
      try {
        await client.request('ref.remove', { session, ref: String(id) });
        state.error = null;
      } catch (error) {
        state.error = (error as Error).message;
      }
      await load();
    },
    fail(message) {
      state.error = message;
      state.asked++;
    },
  };
}
