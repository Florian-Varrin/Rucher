import { expect, test, vi } from 'vite-plus/test';
import { composerAction, type KeyState, neighbour } from '../src/chat/composer.ts';
import { lineKey } from '../src/chat/folds.ts';
import { cardKey, isTextField } from '../src/item/keys.ts';
import { direction, stepOf } from '../src/shell/commands.ts';

const press = (key: string, over: Partial<KeyboardEvent> = {}) =>
  ({
    key,
    code: /^[a-z]$/i.test(key) ? `Key${key.toUpperCase()}` : key,
    keyCode: 0,
    isComposing: false,
    shiftKey: false,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    repeat: false,
    ...over,
  }) as KeyboardEvent;

test('hjkl and the arrows give one direction, by the character typed', () => {
  expect(['k', 'j', 'h', 'l', 'J'].map((key) => direction(press(key)))).toEqual([
    'up',
    'down',
    'left',
    'right',
    'down',
  ]);
  expect(direction(press('ArrowUp'))).toBe('up');
  // Another layout: the character counts, not the place of the key.
  expect(direction(press('j', { code: 'KeyC' }))).toBe('down');
  expect(direction(press('т', { code: 'KeyJ' }))).toBeNull();
  for (const held of ['ctrlKey', 'metaKey', 'altKey', 'shiftKey', 'isComposing']) {
    expect(direction(press('j', { [held]: true }))).toBeNull();
  }
  expect(['up', 'left', 'down', 'right'].map((way) => stepOf(way as never))).toEqual([
    -1, -1, 1, 1,
  ]);
});

const card = { button: false, option: false, free: true, onFree: false };

test('on the card, j and k move, i and Tab write, and no other letter does', () => {
  expect(cardKey(press('j'), card)).toEqual({ step: 1 });
  expect(cardKey(press('k'), card)).toEqual({ step: -1 });
  expect(cardKey(press('ArrowDown'), card)).toEqual({ step: 1 });
  expect(cardKey(press('2'), card)).toEqual({ row: 1 });
  expect(cardKey(press('i'), card)).toBe('write');
  expect(cardKey(press('Tab'), card)).toBe('write');
  expect(cardKey(press('Tab', { shiftKey: true }), card)).toBeNull();
  for (const key of ['a', 'h', 'l', 'w', ' ']) expect(cardKey(press(key), card)).toBeNull();
  expect(cardKey(press('i'), { ...card, free: false })).toBeNull();
});

test('Enter chooses an option, and enters the free row', () => {
  expect(cardKey(press('Enter'), card)).toBe('choose');
  expect(cardKey(press('Enter'), { ...card, onFree: true })).toBe('write');
  expect(cardKey(press('Enter'), { ...card, button: true })).toBeNull();
});

test('Backspace goes back a question only when that is offered', () => {
  expect(cardKey(press('Backspace'), card)).toBeNull();
  expect(cardKey(press('Backspace'), { ...card, back: true })).toBe('back');
  expect(cardKey(press('Backspace', { repeat: true }), { ...card, back: true })).toBeNull();
});

// The card as the keys drive it: two options and the free row, Enter and Space clicking a button
// whose press was not taken.
function typed(sentence: string): { answered: boolean; written: string } {
  let row = 0;
  // The card itself has the focus until a row is selected.
  let button = false;
  let answered = false;
  for (const [at, key] of sentence.split('').entries()) {
    const onFree = row === 2;
    const does = cardKey(press(key), { button, option: button && !onFree, free: true, onFree });
    if (does === 'write') return { answered, written: sentence.slice(at + 1) };
    if (does === null) answered ||= button && !onFree && key === ' ';
    else if (does === 'choose') answered = true;
    else if (does !== 'ignore' && does !== 'back') {
      if ('step' in does) row = (row + does.step + 3) % 3;
      else if (does.row < 2) row = does.row;
      button = true;
    }
  }
  return { answered, written: '' };
}

test.each([
  'just do that',
  'j k 1 2 and the rest',
  'keep 2 of them, then ask',
  'jj  kk  12 ',
  'no, not that one',
])('the sentence "%s" typed on the card answers nothing', (sentence) => {
  expect(typed(sentence).answered).toBe(false);
});

test('an i in a sentence enters the field, which takes the rest without sending it', () => {
  expect(typed('do it now')).toEqual({ answered: false, written: 't now' });
});

test('a letter stays on the last row of a list, an arrow leaves it', () => {
  expect(neighbour([1, 2], 2, 1, true)).toBe(2);
  expect(neighbour([1, 2], 2, 1)).toBeNull();
  expect(neighbour([1, 2], 1, 1, true)).toBe(2);
});

test('a text field is where letters are text', () => {
  const element = (tagName: string, more: object = {}) =>
    ({ tagName, ...more }) as never as Element;
  expect(isTextField(element('TEXTAREA'))).toBe(true);
  expect(isTextField(element('DIV', { isContentEditable: true }))).toBe(true);
  expect(isTextField(element('INPUT', { type: 'text' }))).toBe(true);
  for (const type of ['radio', 'checkbox']) {
    expect(isTextField(element('INPUT', { type }))).toBe(false);
  }
  expect(isTextField(element('BUTTON'))).toBe(false);
});

const composer = (over: Partial<KeyState>): KeyState => ({
  vim: null,
  empty: true,
  queued: 1,
  picking: false,
  editing: false,
  ...over,
});

test('in a selected queue row or the drafts list, j and k move while nothing is written', () => {
  for (const vim of [null, 'insert', 'normal'] as const) {
    const picking = composer({ vim, picking: true });
    expect(composerAction(press('k'), picking)).toBe('previous');
    expect(composerAction(press('j'), picking)).toBe('next');
    expect(composerAction(press('h'), picking)).toBe('type');
  }
});

test('where the composer takes text, hjkl are written', () => {
  for (const key of ['h', 'j', 'k', 'l']) {
    for (const vim of [null, 'insert'] as const) {
      expect(composerAction(press(key), composer({ vim }))).toBeNull();
      expect(composerAction(press(key), composer({ vim, empty: false }))).toBeNull();
      // The drafts list open over a written field.
      const drafts = composer({ vim, empty: false, picking: true });
      expect(composerAction(press(key), drafts)).toBe('type');
    }
  }
});

test('on a selected thread line, h closes, l opens and j moves on', () => {
  vi.stubGlobal('document', { querySelector: () => null, querySelectorAll: () => [] });
  let open = false;
  const line = {
    closest: () => ({}),
    getAttribute: () => String(open),
    click: vi.fn(() => (open = !open)),
  };
  const send = (key: string) => {
    const event = Object.assign(press(key), {
      currentTarget: line,
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
    });
    lineKey(event);
    return event;
  };
  send('h');
  expect(line.click).not.toHaveBeenCalled();
  send('l');
  send('l');
  expect([open, line.click.mock.calls.length]).toEqual([true, 1]);
  send('h');
  expect(open).toBe(false);
  expect(send('j').stopPropagation).toHaveBeenCalled();
  vi.unstubAllGlobals();
});
