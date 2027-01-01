import { direction, stepOf } from '../shell/commands.ts';
import { digitRow } from './series.ts';

export type CardKey = { step: -1 | 1 } | { row: number } | 'choose' | 'write' | 'back' | 'ignore';

// What a key does on the card while no text is typed: there a letter never starts writing.
export function cardKey(
  event: KeyboardEvent,
  // `option`: the focus is on an option's row; `free`: there is a free answer; `onFree`: its row is
  // the selected one.
  at: { button: boolean; option: boolean; free: boolean; onFree: boolean; back?: boolean },
): CardKey | null {
  // Space would click the row: a sentence typed on the card must not answer it.
  if (event.key === ' ' && at.option) return 'ignore';
  const way = direction(event);
  if (way === 'up' || way === 'down') return { step: stepOf(way) };
  const digit = digitRow(event);
  if (digit !== null) return { row: digit };
  // A button takes its own Enter.
  if (event.key === 'Enter' && !at.button) return at.onFree ? 'write' : 'choose';
  if (event.key === 'Backspace' && at.back && !event.repeat) return 'back';
  if (!at.free || event.shiftKey) return null;
  return event.key === 'Tab' || event.key.toLowerCase() === 'i' ? 'write' : null;
}

// A field where a letter is text.
export function isTextField(element: Element | null): boolean {
  const { tagName, type, isContentEditable } = (element ?? {}) as Partial<HTMLInputElement>;
  if (isContentEditable || tagName === 'TEXTAREA') return true;
  return tagName === 'INPUT' && type !== 'radio' && type !== 'checkbox';
}
