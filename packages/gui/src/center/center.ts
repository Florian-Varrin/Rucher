import { reactive } from 'vue';

export type CenterView =
  | { type: 'chat' }
  | { type: 'questions' | 'triage'; session: string; agent: string }
  // The discussion of one item with its agent.
  | { type: 'thread'; session: string; agent: string; thread: number }
  // A permission or a question of the session, docked like a report.
  | { type: 'permission'; session: string; id: string }
  // agent null: the first one waiting. pick: the option to carry out, as it is typed.
  | { type: 'report'; session: string; agent: string | null; pick?: string | undefined };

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
  if (target?.tagName === 'INPUT') {
    return ['radio', 'checkbox'].includes((target as HTMLInputElement).type);
  }
  return target?.tagName !== 'TEXTAREA';
}

// A key held on the last answer of a card would also validate the card that opens after it.
export function isHeldPick(event: KeyboardEvent): boolean {
  return event.repeat && /^(Enter|[a1-9])$/.test(event.key);
}

// A report is read under the main's chat, so selecting that main keeps it; any other selection leaves.
export function closesCenter(
  view: CenterView,
  selected: { session: string; agent: string | null } | null | undefined,
): boolean {
  if (view.type === 'chat') return false;
  if ((view.type === 'report' || view.type === 'permission') && selected) {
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

export function dockedPermission(
  view: CenterView,
  selected: { session: string; agent: string | null } | null | undefined,
): Extract<CenterView, { type: 'permission' }> | null {
  return view.type === 'permission' && selected?.session === view.session && selected.agent === null
    ? view
    : null;
}

export function createCenter() {
  const state = reactive<{ view: CenterView; asked: number; notice: string | null }>({
    view: { type: 'chat' },
    // Counts the openings: a view asked again while it shows takes the focus back.
    asked: 0,
    notice: null,
  });
  let noticeTimer: ReturnType<typeof setTimeout> | undefined;
  return {
    state,
    open(view: CenterView): void {
      state.view = view;
      state.asked++;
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
