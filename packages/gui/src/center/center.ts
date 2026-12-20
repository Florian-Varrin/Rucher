import { reactive } from 'vue';

export type CenterView =
  | { type: 'chat' }
  | { type: 'questions' | 'triage'; session: string; agent: string }
  // agent null: the first one waiting.
  | { type: 'report'; session: string; agent: string | null };

export function createCenter() {
  const state = reactive<{ view: CenterView }>({ view: { type: 'chat' } });
  return {
    state,
    open(view: CenterView): void {
      state.view = view;
    },
    close(): void {
      state.view = { type: 'chat' };
    },
  };
}

export type Center = ReturnType<typeof createCenter>;
