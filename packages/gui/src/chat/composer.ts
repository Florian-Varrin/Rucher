export type VimMode = 'insert' | 'normal' | 'visual' | 'replace';

export type EscapeAction = 'vim' | 'interrupt' | 'leave';

// With vim, Esc first leaves insert or visual mode or a pending command (vim's own), then leaves
// the composer. Without vim, it stops a working runner, else leaves the composer.
export function escapeAction(
  vim: { mode: VimMode; pending: boolean } | null,
  running: boolean,
): EscapeAction {
  if (vim) return vim.mode === 'normal' && !vim.pending ? 'leave' : 'vim';
  return running ? 'interrupt' : 'leave';
}
