// Vim-like motions in a textarea. Ctrl+[ enters normal mode so Esc stays free while idle.

export interface VimState {
  insert: boolean;
}

export function vimKey(event: KeyboardEvent, field: HTMLTextAreaElement, state: VimState): boolean {
  if (event.metaKey || event.altKey || event.isComposing) return false;
  if (state.insert) {
    // The physical key too: on layouts where [ needs AltGr, Ctrl alone never yields '['.
    if (event.ctrlKey && (event.key === '[' || event.code === 'BracketLeft')) {
      state.insert = false;
      event.preventDefault();
      return true;
    }
    return false;
  }
  if (event.ctrlKey) return false;
  const value = field.value;
  let at = field.selectionStart;
  const set = (next: number) => {
    const clamped = Math.max(0, Math.min(value.length, next));
    field.setSelectionRange(clamped, clamped);
  };
  switch (event.key) {
    case 'i':
      state.insert = true;
      break;
    case 'a':
      state.insert = true;
      set(at + 1);
      break;
    case 'h':
      set(at - 1);
      break;
    case 'l':
      set(at + 1);
      break;
    case '0':
      set(value.lastIndexOf('\n', at - 1) + 1);
      break;
    case '$': {
      const end = value.indexOf('\n', at);
      set(end === -1 ? value.length : end);
      break;
    }
    case 'j':
    case 'k': {
      const start = value.lastIndexOf('\n', at - 1) + 1;
      const column = at - start;
      if (event.key === 'j') {
        const next = value.indexOf('\n', at);
        if (next === -1) break;
        const after = value.indexOf('\n', next + 1);
        set(Math.min(next + 1 + column, after === -1 ? value.length : after));
      } else if (start > 0) {
        const prev = value.lastIndexOf('\n', start - 2) + 1;
        set(Math.min(prev + column, start - 1));
      }
      break;
    }
    case 'w': {
      const match = /\S+\s*/.exec(value.slice(at));
      set(at + (match ? match[0].length : 0));
      break;
    }
    case 'b': {
      const before = value.slice(0, at).replace(/\s+$/, '');
      const match = /\S+$/.exec(before);
      set(match ? before.length - match[0].length : 0);
      break;
    }
    case 'x':
      if (at < value.length) {
        field.value = value.slice(0, at) + value.slice(at + 1);
        field.dispatchEvent(new Event('input'));
        set(at);
      }
      break;
    default:
      if (event.key.length === 1) event.preventDefault();
      return event.key.length === 1;
  }
  event.preventDefault();
  return true;
}
