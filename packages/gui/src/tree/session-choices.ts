import type { MethodResult } from '@rucher/protocol';
import { type Ref, ref, type ShallowRef, shallowRef, watch } from 'vue';
import type { Desk, SessionRun } from '../desk/store.ts';

export function withRun(
  run: SessionRun,
  patch: { [Key in keyof SessionRun]: SessionRun[Key] | undefined },
): SessionRun {
  return Object.fromEntries(Object.entries({ ...run, ...patch }).filter(([, value]) => value));
}

// What the server offers for the run picked, which loses what the harness does not take. Pending
// until the answer for the current picks is in.
export function followChoices(
  desk: Desk,
  workspace: () => string,
  run: Ref<SessionRun>,
): {
  choices: ShallowRef<MethodResult<'session.choices'> | null>;
  pending: Ref<boolean>;
} {
  const choices = shallowRef<MethodResult<'session.choices'> | null>(null);
  const pending = ref(true);
  let asked = 0;

  async function ask(): Promise<void> {
    const ask = ++asked;
    pending.value = true;
    const picked = run.value;
    try {
      const answer = await desk.request('session.choices', {
        workspace: workspace(),
        ...picked,
      });
      if (ask !== asked) return;
      choices.value = answer;
      const { unheld = [] } = answer;
      if (unheld.length) {
        // Asked again for what is left.
        run.value = withRun(
          run.value,
          Object.fromEntries(unheld.map((field) => [field, undefined])),
        );
        return;
      }
    } catch {
      if (ask !== asked) return;
      // An older server offers no choice: the session starts on its defaults.
      choices.value = null;
    }
    pending.value = false;
  }

  watch(
    () => [
      workspace(),
      run.value.harness,
      run.value.model,
      run.value.effort,
      JSON.stringify(desk.state.snapshot?.harnesses),
    ],
    () => void ask(),
    { immediate: true, flush: 'sync' },
  );
  return { choices, pending };
}
