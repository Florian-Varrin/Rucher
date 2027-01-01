import { reactive } from 'vue';

const NOTICE_MS = 6000;
const WARNED_MS = 20_000;

// The line a gesture leaves, shown a few seconds.
export function createNotice() {
  const state = reactive({ text: null as string | null });
  let timer: ReturnType<typeof setTimeout> | undefined;
  return {
    state,
    show(line: string, ms = NOTICE_MS): void {
      state.text = line;
      clearTimeout(timer);
      timer = setTimeout(() => (state.text = null), ms);
    },
  };
}

export type Notice = ReturnType<typeof createNotice>;

export function showLaunched(
  notice: Pick<Notice, 'show'>,
  name: string,
  warnings: readonly string[] = [],
): void {
  const launched = `${name} launched`;
  if (warnings.length) notice.show([launched, ...warnings].join('. '), WARNED_MS);
  else notice.show(launched);
}
