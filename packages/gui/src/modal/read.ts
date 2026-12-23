import { reactive } from 'vue';
import type { Desk } from '../desk/store.ts';

// One read for a modal view, taken again when the server says something changed.
export function createRead<T>(read: () => Promise<T>) {
  const state = reactive({ data: null as T | null, error: null as string | null, loaded: false });
  let turn = 0;
  return {
    state,
    async load(): Promise<void> {
      const mine = ++turn;
      try {
        const data = await read();
        if (mine !== turn) return;
        state.data = data as typeof state.data;
        state.error = null;
      } catch (error) {
        if (mine !== turn) return;
        state.error = (error as Error).message;
      }
      state.loaded = true;
    },
  };
}

export const readFindings = (desk: Pick<Desk, 'request'>, session: string, agent: string) =>
  desk.request('findings.list', { session, agent, all: true });

const RELOAD_MS = 250;

// Several changes in a row read once. Returns how to stop.
export function onChanged(desk: Pick<Desk, 'onChanges'>, reload: () => void): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stop = desk.onChanges(() => {
    clearTimeout(timer);
    timer = setTimeout(reload, RELOAD_MS);
  });
  return () => {
    clearTimeout(timer);
    stop();
  };
}
