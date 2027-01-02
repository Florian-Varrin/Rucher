import { direction } from '../shell/commands.ts';

export type SettingsKey =
  | { type: 'close' }
  | { type: 'clear-search' }
  | { type: 'search' }
  | { type: 'category'; delta: 1 | -1 }
  | { type: 'enter-settings' }
  | { type: 'leave-settings' }
  | { type: 'undo' };

export interface SettingsKeyState {
  query: string;
  inSearch: boolean;
  inCategories: boolean;
  inSettings: boolean;
  inField: boolean;
  inText: boolean;
}

export function settingsKey(event: KeyboardEvent, state: SettingsKeyState): SettingsKey | null {
  const mod = event.ctrlKey || event.metaKey;
  if (mod && !event.altKey && event.key.toLowerCase() === 'f') return { type: 'search' };
  if (mod && !event.altKey && event.key.toLowerCase() === 'z') {
    return state.inText ? null : { type: 'undo' };
  }
  if (event.key === 'Escape') {
    return state.query ? { type: 'clear-search' } : { type: 'close' };
  }
  if (state.inSearch || state.inField) return null;
  const way = event.key.length === 1 ? direction(event) : arrow(event.key);
  if (state.inCategories && way === 'up') return { type: 'category', delta: -1 };
  if (state.inCategories && way === 'down') return { type: 'category', delta: 1 };
  if (state.inCategories && way === 'right') return { type: 'enter-settings' };
  if (state.inSettings && way === 'left') return { type: 'leave-settings' };
  return null;
}

function arrow(key: string): ReturnType<typeof direction> {
  if (key === 'ArrowUp') return 'up';
  if (key === 'ArrowDown') return 'down';
  if (key === 'ArrowLeft') return 'left';
  if (key === 'ArrowRight') return 'right';
  return null;
}

export function isField(target: EventTarget | null): boolean {
  const element = target as HTMLElement | null;
  if (!element?.tagName) return false;
  return (
    element.isContentEditable ||
    element.tagName === 'INPUT' ||
    element.tagName === 'TEXTAREA' ||
    element.getAttribute?.('role') === 'combobox'
  );
}

export function isTextField(target: EventTarget | null): boolean {
  const element = target as HTMLElement | null;
  if (!element?.tagName) return false;
  if (element.isContentEditable || element.tagName === 'TEXTAREA') return true;
  if (element.tagName !== 'INPUT') return false;
  const type = (element as HTMLInputElement).type;
  return (
    type !== 'button' &&
    type !== 'checkbox' &&
    type !== 'radio' &&
    type !== 'submit' &&
    type !== 'range'
  );
}

export function stepCategory<T>(list: readonly T[], current: T, delta: 1 | -1): T {
  const at = list.indexOf(current);
  const next = at < 0 ? 0 : (at + delta + list.length) % list.length;
  return list[next] ?? current;
}
