import { reactive } from 'vue';
import type { Desk } from '../desk/store.ts';

/**
 * One read at a time, and one more after it when asked meanwhile, so that reads slower than the
 * changes still land. A call is over once a read started after it is.
 */
export function coalesced(read: () => Promise<void>): () => Promise<void> {
  let running: Promise<void> | undefined;
  let after: Promise<void> | undefined;
  function start(): Promise<void> {
    after = undefined;
    running = read().finally(() => {
      if (!after) running = undefined;
    });
    return running;
  }
  return () => {
    if (!running) return start();
    after ??= running.then(start, start);
    return after;
  };
}

// One read for a modal view, taken again when the server says something changed.
export function createRead<T>(read: () => Promise<T>) {
  const state = reactive({ data: null as T | null, error: null as string | null, loaded: false });
  return {
    state,
    load: coalesced(async () => {
      try {
        state.data = (await read()) as typeof state.data;
        state.error = null;
      } catch (error) {
        state.error = (error as Error).message;
      }
      state.loaded = true;
    }),
  };
}

export const readFindings = (desk: Pick<Desk, 'request'>, session: string, agent: string) =>
  desk.request('findings.list', { session, agent, all: true });

const RELOAD_MS = 250;

// Several changes in a row read once. Returns how to stop.
export function onChanged(desk: Pick<Desk, 'onChanges'>, reload: () => void): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  // Not put off by what follows: changes that never pause would hold the read back for good.
  const stop = desk.onChanges(() => {
    timer ??= setTimeout(() => {
      timer = undefined;
      reload();
    }, RELOAD_MS);
  });
  return () => {
    clearTimeout(timer);
    stop();
  };
}
