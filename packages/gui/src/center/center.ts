import { reactive } from 'vue';

export type CenterView =
  | { type: 'chat' }
  | { type: 'questions' | 'triage'; session: string; agent: string }
  // agent null: the first one waiting.
  | { type: 'report'; session: string; agent: string | null };

const NOTICE_MS = 6000;

export function closesPanel(event: KeyboardEvent): boolean {
  if (event.key !== 'Escape') return false;
  const target = event.target as HTMLElement | null;
  return target?.tagName !== 'TEXTAREA' && target?.tagName !== 'INPUT';
}

// A report is read beside its agent's chat, so selecting that agent keeps it; any other selection leaves.
export function closesCenter(
  view: CenterView,
  selected: { session: string; agent: string | null } | null | undefined,
): boolean {
  if (view.type === 'chat') return false;
  if (view.type === 'report' && selected) {
    return selected.session !== view.session || selected.agent !== view.agent;
  }
  return true;
}

export function createCenter() {
  const state = reactive<{ view: CenterView; notice: string | null }>({
    view: { type: 'chat' },
    notice: null,
  });
  let noticeTimer: ReturnType<typeof setTimeout> | undefined;
  return {
    state,
    open(view: CenterView): void {
      state.view = view;
    },
    close(): void {
      state.view = { type: 'chat' };
    },
    // A gesture carried out: the panel gives way to the line.
    finish(line: string): void {
      state.view = { type: 'chat' };
      state.notice = line;
      clearTimeout(noticeTimer);
      noticeTimer = setTimeout(() => (state.notice = null), NOTICE_MS);
    },
  };
}

export type Center = ReturnType<typeof createCenter>;
