import { reactive } from 'vue';
import type { JobStepView } from '@rucher/protocol';
import { choiceEarly, type ChoiceDesk, sendChoice } from './choose.ts';
import { coalesced } from './read.ts';

export function createJobView(desk: ChoiceDesk, session: string, job: number) {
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

  async function answer(item: string, option: string): Promise<void> {
    if (state.busy || choiceEarly(desk, session, item)?.effect) return;
    state.replyError = null;
    const { shown, sent } = sendChoice(desk, session, item, option, load);
    if (!shown) state.busy = true;
    try {
      await sent;
    } catch (error) {
      state.replyError = (error as Error).message;
    }
    if (shown) return;
    await load();
    state.busy = false;
  }

  return { state, load, answer };
}
