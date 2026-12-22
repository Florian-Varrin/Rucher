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
