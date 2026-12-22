import { EditorState, type Extension } from '@codemirror/state';
import { drawSelection, EditorView } from '@codemirror/view';
import { vim } from '@replit/codemirror-vim';

export const editorTheme = EditorView.theme({
  '&': { color: 'inherit', backgroundColor: 'transparent', fontSize: 'inherit' },
  '&.cm-focused': { outline: 'none' },
  '.cm-scroller': { fontFamily: 'inherit', lineHeight: '1.5', maxHeight: '40vh', overflow: 'auto' },
  '.cm-content': {
    padding: '8px 10px 2px',
    minHeight: '3em',
    caretColor: 'var(--accent, #f59e0b)',
  },
  '.cm-line': { padding: '0' },
  '.cm-placeholder': { color: 'var(--muted-2, #85857f)' },
  '.cm-cursor': { borderLeftColor: 'var(--accent, #f59e0b)' },
  '.cm-selectionBackground, &.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground':
    {
      background: 'rgb(245 158 11 / 0.3)',
    },
  '.cm-fat-cursor': {
    background: 'var(--accent, #f59e0b) !important',
    color: '#1a1204 !important',
  },
  '&:not(.cm-focused) .cm-fat-cursor': {
    background: 'none !important',
    outline: '1px solid var(--accent, #f59e0b)',
  },
  '.cm-vim-panel': { padding: '0 10px', fontFamily: 'var(--mono)', fontSize: 'var(--fs-s, 11px)' },
  '.cm-tooltip.cm-tooltip-autocomplete': {
    background: 'var(--panel-2, #17181b)',
    border: '1px solid var(--border-strong, #3a3c43)',
    borderRadius: '6px',
    boxShadow: '0 8px 24px rgb(0 0 0 / 0.5)',
  },
  '.cm-tooltip.cm-tooltip-autocomplete > ul': {
    fontFamily: 'var(--mono)',
    fontSize: 'var(--fs-s, 11px)',
    maxWidth: 'min(60rem, 90vw)',
  },
  '.cm-tooltip.cm-tooltip-autocomplete > ul > li': { padding: '3px 8px' },
  '.cm-tooltip.cm-tooltip-autocomplete > ul > completion-section': {
    padding: '4px 8px 2px',
    borderBottom: 'none',
    fontSize: 'var(--fs-xs)',
    color: 'var(--muted)',
    opacity: '1',
  },
  '.cm-tooltip.cm-tooltip-autocomplete > ul > li[aria-selected]': {
    background: 'var(--selected, #23242a)',
    color: 'var(--accent, #f59e0b)',
  },
  '.cm-completionDetail': {
    fontStyle: 'normal',
    fontFamily: 'var(--sans)',
    marginLeft: '1.5em',
    color: 'var(--muted, #9c9c96)',
  },
  '.cm-vim-panel input': { background: 'none', border: 'none', outline: 'none' },
});

export const baseExtensions: Extension[] = [
  drawSelection(),
  EditorState.allowMultipleSelections.of(true),
  EditorView.lineWrapping,
  editorTheme,
];

export function vimExtension(on: boolean): Extension {
  return on ? vim() : [];
}

// Tab moves focus out of the field in every vim mode: the editor never sees it.
export function leaveOnTab(event: KeyboardEvent): void {
  if (event.key === 'Tab' && !event.ctrlKey && !event.altKey && !event.metaKey) {
    event.stopPropagation();
  }
}

// Vim must still see an Esc it keeps, so the host prevents its default once bubbled. Vim stops the
// propagation of the keys it handles, so every keydown re-arms the guard.
export function escGuard() {
  let keeps = false;
  return {
    arm(event: KeyboardEvent, keep: boolean): void {
      keeps = event.key === 'Escape' && keep;
    },
    settle(event: KeyboardEvent): void {
      if (event.key !== 'Escape' || !keeps) return;
      keeps = false;
      event.preventDefault();
    },
  };
}
