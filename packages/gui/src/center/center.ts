import { reactive } from 'vue';

export type CenterView =
  | { type: 'chat' }
  | { type: 'questions' | 'triage'; session: string; agent: string }
  // The discussion of one item with its agent.
  | { type: 'thread'; session: string; agent: string; thread: number }
  // agent null: the first one waiting.
  | { type: 'report'; session: string; agent: string | null };

// The views that take the chat's place; a report docks under it.
export function centerCard(
  view: CenterView,
): Extract<CenterView, { type: 'questions' | 'triage' | 'thread' }> | null {
  return view.type === 'questions' || view.type === 'triage' || view.type === 'thread'
    ? view
    : null;
}

const NOTICE_MS = 6000;

// A field that took Esc itself (leaving a vim mode) marks the event prevented.
export function closesPanel(event: KeyboardEvent): boolean {
  if (event.key !== 'Escape' || event.defaultPrevented) return false;
  const target = event.target as HTMLElement | null;
  return target?.tagName !== 'TEXTAREA' && target?.tagName !== 'INPUT';
}

// A report is read under the main's chat, so selecting that main keeps it; any other selection leaves.
export function closesCenter(
  view: CenterView,
  selected: { session: string; agent: string | null } | null | undefined,
): boolean {
  if (view.type === 'chat') return false;
  if (view.type === 'report' && selected) {
    return selected.session !== view.session || selected.agent !== null;
  }
  return true;
}

// The report docks under the chat only while that session's main is the open one.
export function dockedReport(
  view: CenterView,
  selected: { session: string; agent: string | null } | null | undefined,
): Extract<CenterView, { type: 'report' }> | null {
  return view.type === 'report' && selected?.session === view.session && selected.agent === null
    ? view
    : null;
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
