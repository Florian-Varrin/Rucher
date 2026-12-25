import { expect, test } from 'vite-plus/test';
import { composerAction, type KeyState, neighbour, type VimMode } from '../src/chat/composer.ts';

const key = (name: string, over: Partial<KeyboardEvent> = {}) => ({
  key: name,
  keyCode: 0,
  isComposing: false,
  shiftKey: false,
  ctrlKey: false,
  metaKey: false,
  altKey: false,
  ...over,
});

const state = (over: Partial<KeyState> = {}): KeyState => ({
  vim: null,
  empty: true,
  queued: 0,
  picking: false,
  editing: false,
  ...over,
});

const MODES: (VimMode | null)[] = [null, 'insert', 'normal', 'visual'];

test('Enter sends and Shift+Enter adds a line, with vim in any mode or without', () => {
  for (const vim of MODES) {
    expect(composerAction(key('Enter'), state({ vim, empty: false }))).toBe('submit');
    expect(composerAction(key('Enter', { shiftKey: true }), state({ vim }))).toBe('newline');
    // Left to the command registry.
    expect(composerAction(key('Enter', { ctrlKey: true }), state({ vim }))).toBeNull();
  }
});

test('the Enter of an input method does nothing', () => {
  expect(composerAction(key('Enter', { isComposing: true }), state())).toBeNull();
  expect(composerAction(key('Enter', { keyCode: 229 }), state())).toBeNull();
});

test('↑ selects a queued message from an empty field, k in vim normal mode too', () => {
  const queued = state({ queued: 2 });
  expect(composerAction(key('ArrowUp'), queued)).toBe('previous');
  expect(composerAction(key('k'), { ...queued, vim: 'normal' })).toBe('previous');
  expect(composerAction(key('k'), { ...queued, vim: 'insert' })).toBeNull();
  expect(composerAction(key('k'), queued)).toBeNull();
  expect(composerAction(key('ArrowUp'), { ...queued, empty: false })).toBeNull();
  expect(composerAction(key('ArrowUp'), state())).toBeNull();
});

test('with a row selected, Enter opens it, Delete removes it, Esc leaves and typing goes on', () => {
  for (const vim of MODES) {
    const picking = state({ vim, queued: 2, picking: true });
    expect(composerAction(key('Enter'), picking)).toBe('open');
    expect(composerAction(key('Delete'), picking)).toBe('remove');
    expect(composerAction(key('Escape'), picking)).toBe('leave');
    expect(composerAction(key('ArrowDown'), picking)).toBe('next');
    expect(composerAction(key('a'), picking)).toBe('type');
    expect(composerAction(key('Control', { ctrlKey: true }), picking)).toBeNull();
    expect(composerAction(key('Shift', { shiftKey: true }), picking)).toBeNull();
  }
  expect(composerAction(key('j'), state({ vim: 'normal', picking: true }))).toBe('next');
});

test('Esc cancels an edit, after vim has left its own modes', () => {
  const editing = state({ empty: false, editing: true });
  expect(composerAction(key('Escape'), editing)).toBe('leave');
  expect(composerAction(key('Escape'), { ...editing, vim: 'normal' })).toBe('leave');
  expect(composerAction(key('Escape'), { ...editing, vim: 'insert' })).toBeNull();
  expect(composerAction(key('Escape'), state())).toBeNull();
});

test('a selection starts at the last row and ends past it', () => {
  const rows = ['a', 'b', 'c'];
  expect(neighbour(rows, undefined, -1)).toBe('c');
  expect(neighbour(rows, 'c', -1)).toBe('b');
  expect(neighbour(rows, 'a', -1)).toBe('a');
  expect(neighbour(rows, 'b', 1)).toBe('c');
  expect(neighbour(rows, 'c', 1)).toBeNull();
  expect(neighbour([], undefined, -1)).toBeNull();
});

test('Tab takes a suggestion, with vim in any mode or without', () => {
  for (const vim of MODES) {
    expect(composerAction(key('Tab'), state({ vim, suggested: true }))).toBe('take');
    expect(
      composerAction(key('Tab', { shiftKey: true }), state({ vim, suggested: true })),
    ).toBeNull();
    expect(
      composerAction(key('Tab', { ctrlKey: true }), state({ vim, suggested: true })),
    ).toBeNull();
    expect(composerAction(key('Tab'), state({ vim }))).toBeNull();
    expect(composerAction(key('Enter'), state({ vim, suggested: true }))).toBe('submit');
  }
});
