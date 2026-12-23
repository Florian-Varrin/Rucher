import { reactive } from 'vue';

const NOTICE_MS = 6000;

// The line a gesture leaves, shown a few seconds.
export function createNotice() {
  const state = reactive({ text: null as string | null });
  let timer: ReturnType<typeof setTimeout> | undefined;
  return {
    state,
    show(line: string): void {
      state.text = line;
      clearTimeout(timer);
      timer = setTimeout(() => (state.text = null), NOTICE_MS);
    },
  };
}

export type Notice = ReturnType<typeof createNotice>;
