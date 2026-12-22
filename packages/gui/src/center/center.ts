import { reactive } from 'vue';

// What takes the chat's place: the whole of what an item is about.
export type CenterView =
  | { type: 'chat' }
  | { type: 'triage'; session: string; agent: string }
  // agent null: the first one waiting. pick: the option to carry out, as it is typed.
  | { type: 'report'; session: string; agent: string | null; pick?: string | undefined };

export function centerCard(view: CenterView): Exclude<CenterView, { type: 'chat' }> | null {
  return view.type === 'chat' ? null : view;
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

// It reads over the session's own view: any other selection leaves it.
export function closesCenter(
  view: CenterView,
  selected: { session: string; agent: string | null } | null | undefined,
): boolean {
  if (view.type === 'chat') return false;
  return selected?.session !== view.session || selected.agent !== null;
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
