import { expect, test } from 'vite-plus/test';
import type { Client } from '@rucher/protocol';
import { createChat } from '../src/chat/store.ts';
import {
  COMMANDS,
  type CommandHost,
  dispatch,
  formatChord,
  isTyping,
  keepPage,
  keysOf,
  listed,
  matchKey,
  step,
} from '../src/shell/commands.ts';
import { slashCall, slashCommands } from '../src/shell/slash.ts';

function key(code: string, init: Partial<KeyboardEvent> = {}): KeyboardEvent {
  let prevented = false;
  return {
    code,
    key: code.startsWith('Key') ? code.slice(3).toLowerCase() : code === 'Slash' ? '/' : code,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    shiftKey: false,
    isComposing: false,
    get defaultPrevented() {
      return prevented;
    },
    preventDefault: () => {
      prevented = true;
    },
    ...init,
  } as unknown as KeyboardEvent;
}

function host(over: Partial<CommandHost> = {}): CommandHost & { calls: string[] } {
  const calls: string[] = [];
  const record =
    (name: string) =>
    (...args: unknown[]) =>
      void calls.push(`${name}${args.join(',')}`);
  return {
    calls,
    canLaunch: true,
    canMessage: true,
    composing: true,
    canOpenPending: true,
    canOpenDetail: false,
    canSelectLine: true,
    selectLine: record('line'),
    canModify: true,
    canStream: true,
    running: false,
    canCompact: false,
    canResume: false,
    canArchive: false,
    canCreateSession: true,
    canReference: true,
    references: (path) => Promise.resolve(record('ref')(path) ?? null),
    canPickImages: false,
    pickImages: record('image'),
    canTakeOver: false,
    takeOver: record('take-over'),
    togglePalette: record('palette'),
    cycleWorkspace: record('cycle'),
    launch: record('launch'),
    focusComposer: record('composer'),
    sendMessage: record('send'),
    focusTree: record('tree'),
    focusDesk: record('desk'),
    toggleSessions: record('sessions-panel'),
    toggleJobs: record('jobs-panel'),
    canCloseSession: false,
    closeSession: record('close'),
    openDetail: record('detail'),
    modalOpen: false,
    moveSession: record('session'),
    openPending: record('pending'),
    next: (args) => Promise.resolve(record('next')(args) ?? null),
    modify: (args) => Promise.resolve(record('modify')(args) ?? null),
    toggleStream: record('stream'),
    toggleVim: record('vim'),
    stop: record('stop'),
    compact: record('compact'),
    resume: record('resume'),
    archive: record('archive'),
    createSession: record('new'),
    ...over,
  };
}

const free = { typing: false, modal: false };

test('a chord matches the physical key and the exact modifiers', () => {
  const alt = { code: 'KeyL', alt: true };
  expect(matchKey(alt, key('KeyL', { altKey: true }))).toBe(true);
  expect(matchKey(alt, key('KeyL'))).toBe(false);
  expect(matchKey(alt, key('KeyL', { altKey: true, shiftKey: true }))).toBe(false);
  expect(matchKey(alt, key('KeyL', { altKey: true, ctrlKey: true }))).toBe(false);
  expect(matchKey({ code: 'KeyK', mod: true }, key('KeyK', { metaKey: true }))).toBe(true);
  expect(
    matchKey(
      { code: 'Tab', mod: true, shift: 'any' },
      key('Tab', { ctrlKey: true, shiftKey: true }),
    ),
  ).toBe(true);
});

test('chords read as keys in the palette', () => {
  expect(formatChord({ code: 'KeyL', alt: true })).toBe('Alt+L');
  expect(formatChord({ code: 'ArrowUp', alt: true, shift: true })).toBe('Alt+Shift+↑');
  expect(formatChord({ code: 'KeyK', mod: true })).toBe('Ctrl+K');
  expect(keysOf({})).toBeUndefined();
});

test('every key of the scheme runs its command', () => {
  const cases: [string, Partial<KeyboardEvent>, string][] = [
    ['KeyK', { ctrlKey: true }, 'palette'],
    ['Tab', { ctrlKey: true }, 'cycle1'],
    ['Tab', { ctrlKey: true, shiftKey: true }, 'cycle-1'],
    ['KeyL', { altKey: true }, 'launch'],
    ['KeyI', { altKey: true }, 'composer'],
    ['Enter', { ctrlKey: true }, 'send'],
    ['Enter', { metaKey: true }, 'send'],
    ['NumpadEnter', { ctrlKey: true }, 'send'],
    ['KeyT', { altKey: true }, 'tree'],
    ['KeyD', { altKey: true }, 'jobs-panel'],
    ['ArrowUp', { altKey: true, shiftKey: true }, 'session-1'],
    ['ArrowDown', { altKey: true, shiftKey: true }, 'session1'],
    ['KeyN', { altKey: true }, 'pending'],
    ['KeyS', { altKey: true }, 'sessions-panel'],
    ['KeyV', { altKey: true }, 'vim'],
  ];
  for (const [code, init, call] of cases) {
    const target = host();
    const event = key(code, init);
    dispatch(COMMANDS, event, target, free);
    expect(target.calls, `${code} ${JSON.stringify(init)}`).toEqual([call]);
    expect(event.defaultPrevented).toBe(true);
  }
});

test('i and / focus the message field only outside a field', () => {
  for (const code of ['KeyI', 'Slash']) {
    const outside = host();
    dispatch(COMMANDS, key(code), outside, free);
    expect(outside.calls).toEqual(['composer']);
    const inside = host();
    const event = key(code);
    dispatch(COMMANDS, event, inside, { typing: true, modal: false });
    expect(inside.calls).toEqual([]);
    expect(event.defaultPrevented).toBe(false);
  }
  const typing = host();
  dispatch(COMMANDS, key('KeyI', { altKey: true }), typing, { typing: true, modal: false });
  expect(typing.calls).toEqual(['composer']);
});

test('an event another handler took is left alone', () => {
  const target = host();
  const event = key('KeyL', { altKey: true });
  event.preventDefault();
  expect(dispatch(COMMANDS, event, target, free)).toBeNull();
  expect(target.calls).toEqual([]);
});

test('a dialog or the palette lets only the palette key through', () => {
  const target = host();
  dispatch(COMMANDS, key('KeyL', { altKey: true }), target, { typing: false, modal: true });
  dispatch(COMMANDS, key('KeyK', { ctrlKey: true }), target, { typing: false, modal: true });
  expect(target.calls).toEqual(['palette']);
});

test('a command whose condition fails does not take the key', () => {
  const target = host({ canLaunch: false });
  const event = key('KeyL', { altKey: true });
  expect(dispatch(COMMANDS, event, target, free)).toBeNull();
  expect(event.defaultPrevented).toBe(false);
});

test('Stop exists only while the target runs, on Alt+X and never on Esc', () => {
  const idle = host();
  expect(dispatch(COMMANDS, key('KeyX', { altKey: true }), idle, free)).toBeNull();
  expect(listed(COMMANDS, idle).map((command) => command.id)).not.toContain('stop');
  const running = host({ running: true });
  dispatch(COMMANDS, key('KeyX', { altKey: true }), running, free);
  expect(running.calls).toEqual(['stop']);
  expect(listed(COMMANDS, running).map((command) => command.id)).toContain('stop');
  dispatch(COMMANDS, key('Escape'), running, free);
  expect(running.calls).toEqual(['stop']);
});

test('the palette lists the available commands with their keys', () => {
  const rows = listed(COMMANDS, host({ canCompact: true }));
  const ids = rows.map((command) => command.id);
  expect(ids).not.toContain('palette');
  expect(ids).not.toContain('workspaces');
  expect(ids).toEqual(expect.arrayContaining(['launch', 'compact']));
  const keys = Object.fromEntries(rows.map((command) => [command.id, keysOf(command)]));
  expect(keys['launch']).toBe('Alt+L');
  expect(keys['session-next']).toBe('Alt+Shift+↓');
  expect(keys['compact']).toBeUndefined();
  expect(ids).not.toContain('archive');
});

test('Ctrl+Enter is a command of the message field only, and a bare Enter never is', () => {
  const inField = { typing: true, modal: false };
  const composing = host();
  dispatch(COMMANDS, key('Enter', { ctrlKey: true }), composing, inField);
  expect(composing.calls).toEqual(['send']);
  for (const init of [{}, { shiftKey: true }]) {
    const event = key('Enter', init);
    expect(dispatch(COMMANDS, event, composing, inField)).toBeNull();
    expect(event.defaultPrevented).toBe(false);
  }
  const elsewhere = host({ composing: false });
  const event = key('Enter', { ctrlKey: true });
  expect(dispatch(COMMANDS, event, elsewhere, inField)).toBeNull();
  expect(event.defaultPrevented).toBe(false);
  expect(listed(COMMANDS, host()).map((command) => command.id)).not.toContain('send');
});

test('a held Ctrl+Enter sends once, and its repeats stay taken', () => {
  const composing = host();
  const inField = { typing: true, modal: false };
  const repeat = key('Enter', { ctrlKey: true, repeat: true });
  dispatch(COMMANDS, repeat, composing, inField);
  expect(composing.calls).toEqual([]);
  expect(repeat.defaultPrevented).toBe(true);
});

test('every key of the scheme is unique', () => {
  const seen = new Map<string, string>();
  for (const command of COMMANDS) {
    for (const chord of command.keys ?? []) {
      const id = JSON.stringify([
        chord.code,
        chord.mod ?? false,
        chord.alt ?? false,
        chord.shift ?? false,
      ]);
      expect(seen.get(id), `${command.id} clashes with ${seen.get(id)}`).toBeUndefined();
      seen.set(id, command.id);
    }
  }
});

test('step cycles a list from the current item', () => {
  expect(step([null, 'a', 'b'], 'b', 1)).toBeNull();
  expect(step([null, 'a', 'b'], null, -1)).toBe('b');
  expect(step(['a', 'b'], undefined, 1)).toBe('a');
  expect(step(['a', 'b'], 'zzz', -1)).toBe('b');
  expect(step([], 'a', 1)).toBeUndefined();
});

test('fields are the targets that keep plain keys as text', () => {
  expect(isTyping({ tagName: 'INPUT' } as unknown as EventTarget)).toBe(true);
  expect(isTyping({ tagName: 'DIV', isContentEditable: true } as unknown as EventTarget)).toBe(
    true,
  );
  expect(isTyping({ tagName: 'BUTTON' } as unknown as EventTarget)).toBe(false);
  expect(isTyping(null)).toBe(false);
});

test('letters follow the typed character, so AZERTY and Option keep their shortcuts', () => {
  const alt = { code: 'KeyM', alt: true };
  expect(matchKey(alt, key('Semicolon', { key: 'm', altKey: true }))).toBe(true);
  expect(matchKey(alt, key('KeyM', { key: ',', altKey: true }))).toBe(false);
  expect(matchKey(alt, key('KeyM', { key: 'µ', altKey: true }))).toBe(true);
  const slash = { code: 'Slash' };
  expect(matchKey(slash, key('Period', { key: '/', shiftKey: true }))).toBe(true);
  expect(matchKey(slash, key('Slash', { key: '!' }))).toBe(false);
});

test('a modified key is left to the app shortcuts, not the tree rows', async () => {
  const { hasModifier } = await import('../src/tree/tree.ts');
  expect(hasModifier(key('KeyN', { altKey: true }))).toBe(true);
  expect(hasModifier(key('ArrowUp', { altKey: true }))).toBe(true);
  expect(hasModifier(key('KeyN'))).toBe(false);
  const target = host();
  dispatch(COMMANDS, key('KeyN', { altKey: true }), target, free);
  dispatch(COMMANDS, key('ArrowUp', { altKey: true, shiftKey: true }), target, free);
  expect(target.calls).toEqual(['pending', 'session-1']);
});

test('/compact [focus] asks the server to compact, and reaches no model as text', async () => {
  const requests: [string, unknown][] = [];
  const chat = createChat();
  chat.attach({
    on: () => () => {},
    request: (method: string, params: unknown) => {
      requests.push([method, params]);
      return Promise.resolve({ compacted: true });
    },
  } as unknown as Client);
  const target = { session: 's1', agent: null };
  const over = { compact: (focus?: string) => void chat.compact(target, focus) };
  const commands = slashCommands(COMMANDS, host({ ...over, canCompact: true }));
  for (const typed of ['/compact', '/compact the cache']) {
    const call = slashCall(typed, commands);
    if (call?.type !== 'run') throw new Error('not run');
    expect(call.command.routed).toBe(false);
    expect(await call.command.run(call.args)).toBeNull();
  }
  const main = { session: 's1', target: { to: 'main' } };
  expect(requests).toEqual([
    ['chat.compact', main],
    ['chat.compact', { ...main, focus: 'the cache' }],
  ]);
  expect(slashCall('/compact', slashCommands(COMMANDS, host(over)))?.type).toBe('notice');
});

test("the browser's save, open and reload keys are always kept from it", () => {
  for (const code of ['KeyS', 'KeyO', 'KeyR']) {
    const event = key(code, { ctrlKey: true });
    keepPage(event);
    expect(event.defaultPrevented).toBe(true);
  }
  for (const event of [key('KeyR'), key('KeyC', { ctrlKey: true })]) {
    keepPage(event);
    expect(event.defaultPrevented).toBe(false);
  }
});

test('references, images and taking over are commands of the palette and of `/`', async () => {
  const all = host({ canPickImages: true, canTakeOver: true });
  const ids = listed(COMMANDS, all).map((command) => command.id);
  expect(ids).toEqual(expect.arrayContaining(['references', 'image', 'take-over']));
  expect(listed(COMMANDS, host()).map((command) => command.id)).not.toContain('take-over');
  const typed = async (text: string) => {
    const call = slashCall(text, slashCommands(COMMANDS, all));
    if (call?.type === 'run') await call.command.run(call.args);
  };
  await typed('/ref /tmp/a spec.md');
  await typed('/image');
  expect(all.calls).toEqual(['ref/tmp/a spec.md', 'image']);
});
