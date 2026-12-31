import { reactive } from 'vue';
import type { JobStepView } from '@rucher/protocol';
import type { Desk } from '../desk/store.ts';
import { coalesced } from './read.ts';

export function createJobView(desk: Pick<Desk, 'request'>, session: string, job: number) {
  const state = reactive({
    steps: null as JobStepView[] | null,
    error: null as string | null,
    // A choice that was refused: reading the job again says nothing of it.
    replyError: null as string | null,
    busy: false,
  });

  const load = coalesced(async () => {
    try {
      const { steps } = await desk.request('job.show', { session, job });
      Object.assign(state, { steps, error: null });
    } catch (error) {
      state.error = (error as Error).message;
    }
  });

  // A step's choice answers the item that waits, as the item itself would.
  async function answer(item: string, option: string): Promise<void> {
    if (state.busy) return;
    state.busy = true;
    state.replyError = null;
    try {
      await desk.request('pending.reply', { session, item, option }, { timeoutMs: 10 * 60_000 });
    } catch (error) {
      state.replyError = (error as Error).message;
    }
    await load();
    state.busy = false;
  }

  return { state, load, answer };
}
