import { direction } from '../shell/commands.ts';

export type VimMode = 'insert' | 'normal' | 'visual' | 'replace';

export type EscapeAction = 'vim' | 'leave';

// Esc never stops a run. With vim, it first leaves insert or visual mode or a pending command
// (vim's own), then the field; without vim, it leaves the field.
export function escapeAction(vim: { mode: VimMode; pending: boolean } | null): EscapeAction {
  if (vim) return vim.mode === 'normal' && !vim.pending ? 'leave' : 'vim';
  return 'leave';
}

interface Binding {
  key?: string;
  mac?: string;
  linux?: string;
  win?: string;
}

// Alt+arrows, Alt+L and Esc belong to the app: the editor must not take them.
export function withoutAltArrows<T extends Binding>(bindings: readonly T[]): T[] {
  const taken = /Alt-Arrow(Up|Down)|(?:^|-)(?:Alt|Ctrl)-l$|^Escape$/;
  return bindings.filter(
    (binding) =>
      ![binding.key, binding.mac, binding.linux, binding.win].some((k) => k && taken.test(k)),
  );
}

export type ComposerAction =
  | 'submit'
  | 'newline'
  | 'previous'
  | 'next'
  | 'open'
  | 'remove'
  | 'leave'
  // The suggested message is written in the field.
  | 'take'
  // The selection goes and the key is typed.
  | 'type';

export interface KeyState {
  // null without vim.
  vim: VimMode | null;
  empty: boolean;
  queued: number;
  // A row of a list is selected.
  picking: boolean;
  editing: boolean;
  // A suggested message shows in the field.
  suggested?: boolean;
}

type Key = Pick<
  KeyboardEvent,
  'key' | 'keyCode' | 'isComposing' | 'shiftKey' | 'ctrlKey' | 'metaKey' | 'altKey'
>;

export function composerAction(event: Key, state: KeyState): ComposerAction | null {
  // Safari sends the Enter that ends an input method with isComposing already false.
  if (event.isComposing || event.keyCode === 229) return null;
  if (event.ctrlKey || event.metaKey || event.altKey) return null;
  if (event.key === 'Tab') return state.suggested && !event.shiftKey ? 'take' : null;
  if (event.key === 'Enter') {
    if (event.shiftKey) return 'newline';
    return state.picking ? 'open' : 'submit';
  }
  const normal = state.vim === 'normal';
  // Elsewhere a letter is text the person means to write.
  const letters = normal || (state.picking && state.empty);
  const way = event.key.length > 1 || letters ? direction(event) : null;
  const up = way === 'up';
  if (event.shiftKey && !state.picking) return null;
  if (up && (state.picking || (state.empty && state.queued > 0))) return 'previous';
  if (event.key === 'Escape') {
    if (state.picking) return 'leave';
    return state.editing && (state.vim === null || normal) ? 'leave' : null;
  }
  if (!state.picking) return null;
  if (way === 'down') return 'next';
  if (event.key === 'Delete') return 'remove';
  return event.key.length === 1 ? 'type' : null;
}

// The row next to `current`: from none, the last one. Past the last row there is none, unless
// `stays`.
export function neighbour<T>(
  rows: readonly T[],
  current: T | undefined,
  delta: -1 | 1,
  stays = false,
): T | null {
  const at = current === undefined ? -1 : rows.indexOf(current);
  if (at < 0) return delta === -1 ? (rows.at(-1) ?? null) : null;
  return rows[Math.max(0, at + delta)] ?? (stays ? current! : null);
}
