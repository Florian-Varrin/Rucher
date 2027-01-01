import { expect, test } from 'vite-plus/test';
import type { Client } from '@rucher/protocol';
import { createChat } from '../src/chat/store.ts';
import {
  type Command,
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
import {
  actionCall,
  actionsOf,
  fullName,
  matchActions,
  missingParam,
  parseAction,
  runAction,
} from '../src/shell/actions.ts';
import { createPalette } from '../src/palette/results.ts';
import { suggest } from '../src/chat/complete.ts';
import { host } from './command-host.ts';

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
    ['Comma', { ctrlKey: true }, 'settings'],
    ['Tab', { ctrlKey: true }, 'cycle1'],
    ['Tab', { ctrlKey: true, shiftKey: true }, 'cycle-1'],
    ['KeyL', { altKey: true }, 'launch'],
    ['KeyI', { altKey: true }, 'composer'],
    ['Enter', { ctrlKey: true }, 'send'],
    ['Enter', { metaKey: true }, 'send'],
    ['NumpadEnter', { ctrlKey: true }, 'send'],
    ['KeyT', { altKey: true }, 'tree'],
    ['KeyF', { ctrlKey: true }, 'search'],
    ['KeyF', { metaKey: true }, 'search'],
    ['KeyD', { altKey: true }, 'jobs-panel'],
    ['ArrowUp', { altKey: true, shiftKey: true }, 'session-1'],
    ['ArrowDown', { altKey: true, shiftKey: true }, 'session1'],
    ['KeyN', { altKey: true }, 'pending'],
    ['KeyS', { altKey: true }, 'sessions-panel'],
    ['KeyV', { altKey: true }, 'vim'],
    ['KeyH', { altKey: true }, 'times'],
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
  expect(listed(COMMANDS, idle).map((command) => command.id)).not.toContain('session-stop');
  const running = host({ running: true });
  dispatch(COMMANDS, key('KeyX', { altKey: true }), running, free);
  expect(running.calls).toEqual(['stop']);
  expect(listed(COMMANDS, running).map((command) => command.id)).toContain('session-stop');
  dispatch(COMMANDS, key('Escape'), running, free);
  expect(running.calls).toEqual(['stop']);
});

test('the palette lists the available commands with their keys', () => {
  const rows = listed(COMMANDS, host({ canCompact: true }));
  const ids = rows.map((command) => command.id);
  expect(ids).not.toContain('palette');
  expect(ids).not.toContain('workspaces');
  expect(ids).toEqual(expect.arrayContaining(['agent-launch', 'session-compact', 'settings']));
  const keys = Object.fromEntries(rows.map((command) => [command.id, keysOf(command)]));
  expect(keys['agent-launch']).toBe('Alt+L');
  expect(keys['session-compact']).toBeUndefined();
  expect(ids).not.toContain('session-next');
  expect(ids).not.toContain('session-archive');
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
  const compacting = host({ ...over, canCompact: true });
  for (const typed of ['/compact', '/session:compact the cache']) {
    const call = actionCall(typed, COMMANDS, compacting);
    if (call?.type !== 'run') throw new Error('not run');
    expect(await runAction(call.action, compacting, call.args)).toBeNull();
  }
  const main = { session: 's1', target: { to: 'main' } };
  expect(requests).toEqual([
    ['chat.compact', main],
    ['chat.compact', { ...main, focus: 'the cache' }],
  ]);
  for (const typed of ['/compact', '/session:compact']) {
    expect(actionCall(typed, COMMANDS, host(over))?.type).toBe('notice');
  }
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

const ACTIONS = actionsOf(COMMANDS);
const offered = (over: Partial<CommandHost> = {}) =>
  host({ running: true, canCompact: true, canPickImages: true, canTakeOver: true, ...over });
const everything = () => offered({ canResume: true, canArchive: true, canCloseSession: true });
const rowsOf = async (text: string, target = everything()) =>
  (await matchActions(text, COMMANDS, target)).map((row) => row.label);
function paletteOf(text: string, target: CommandHost, commands = COMMANDS) {
  const palette = createPalette(
    () => ({ registry: { commands, host: target }, goto: [], recents: [] }),
    {
      close: () => {},
      open: () => {},
      resume: () => {},
      refused: () => {},
      unlaunched: () => {},
    },
  );
  palette.reset(text);
  return {
    labels: () => palette.groups.value.flatMap((group) => group.rows.map((row) => row.label)),
    notes: () => palette.groups.value.flatMap((group) => group.note ?? []),
    enter: () => palette.key({ key: 'Enter', preventDefault: () => {} }),
  };
}
const popupOf = async (text: string, target: CommandHost, commands = COMMANDS) =>
  (await suggest(text, { commands, host: target, agents: [] }))?.rows.map((row) => row.label);

test('every action has one of the five namespaces and a name of its own', async () => {
  const names = ACTIONS.map(fullName);
  expect(new Set(ACTIONS.map((action) => action.namespace))).toEqual(
    new Set(['gui', 'session', 'agent', 'job', 'ref']),
  );
  expect(new Set(names).size).toBe(names.length);
  const target = everything();
  for (const namespace of ['gui', 'session', 'agent', 'job', 'ref']) {
    expect(paletteOf(`/${namespace} `, target).labels()).toEqual(
      await rowsOf(`${namespace} `, target),
    );
  }
});

test('one entry added to the registry shows in the palette and after `/`, and runs from both', async () => {
  const calls: string[] = [];
  const probe: Command<CommandHost> = {
    id: 'gui-probe',
    namespace: 'gui',
    name: 'probe',
    explain: 'a test',
    run: () => void calls.push('probe'),
  };
  const commands = [...COMMANDS, probe];
  const target = host();
  expect(await popupOf('/probe', target, commands)).toEqual(['/gui:probe']);
  const palette = paletteOf('probe', target, commands);
  expect(palette.labels()).toEqual(['gui:probe']);
  palette.enter();
  const call = actionCall('/gui:probe', commands, target);
  if (call?.type !== 'run') throw new Error('not run');
  await runAction(call.action, target, call.args);
  expect(calls).toEqual(['probe', 'probe']);
});

test('a name is found without its namespace, and a launch by the kind alone', async () => {
  expect((await rowsOf('vim'))[0]).toBe('gui:vim');
  expect(await popupOf('/vim', everything())).toContain('/gui:vim');
  expect((await rowsOf('stop')).slice(0, 3)).toEqual(['session:stop', 'session:close']);
  expect(await rowsOf('review')).toContain('agent:launch review');
  expect(await rowsOf('')).toEqual(['gui:', 'session:', 'agent:', 'job:', 'ref:']);
  expect((await rowsOf('gui')).slice(0, 2)).toEqual(['gui:vim', 'gui:stream']);
});

test('what is not possible now is in neither list', async () => {
  const target = host({ pausableJobs: () => [], doableJobs: () => [], canStream: false });
  expect(await rowsOf('job ', target)).toEqual(['job:rename']);
  expect(await rowsOf('gui ', target)).not.toContain('gui:stream');
  expect(paletteOf('job ', target).labels()).toEqual(['job:rename']);
  expect(paletteOf('gui ', target).labels()).not.toContain('gui:stream');
  expect(actionCall('/job:pause 7', COMMANDS, target)).toEqual({
    type: 'notice',
    text: 'No job has an agent to pause.',
  });
});

test('an action named whole that is not possible gives its reason, never another row', async () => {
  const target = host({ running: false, canCompact: false });
  for (const [typed, reason] of [
    ['session:stop', '/session:stop is not available now.'],
    ['compact', '/session:compact is not available now.'],
  ] as const) {
    expect(await rowsOf(typed, target)).toEqual([]);
    expect(await popupOf(`/${typed}`, target)).toBeUndefined();
    expect(actionCall(`/${typed}`, COMMANDS, target)).toEqual({ type: 'notice', text: reason });
    const palette = paletteOf(`/${typed}`, target);
    expect(palette.labels()).toEqual([]);
    expect(palette.notes()).toEqual([reason]);
  }
});

test('a line is an action, a namespace alone, or nothing', () => {
  expect(parseAction('/agent:pause cache', COMMANDS)).toMatchObject({
    type: 'action',
    action: { id: 'agent-pause' },
    args: 'cache',
  });
  expect(parseAction('compact the cache', COMMANDS)).toMatchObject({
    action: { id: 'session-compact' },
    args: 'the cache',
  });
  expect(parseAction('/rucher:next cache', COMMANDS)).toMatchObject({
    action: { id: 'agent-next' },
  });
  expect(parseAction('/agent:plan cache', COMMANDS)).toEqual({
    type: 'namespace',
    namespace: 'agent',
    word: 'agent:plan',
  });
  expect(parseAction('/srv/shop', COMMANDS)).toBeNull();
  expect(parseAction('/review the diff', COMMANDS)).toBeNull();
});

test('a call runs, asks for what misses, or says why not', () => {
  const target = everything();
  const call = (text: string) => actionCall(text, COMMANDS, target);
  expect(call('add /stop')).toBeNull();
  expect(call('/usage')).toBeNull();
  expect(call('/stop')).toEqual({
    type: 'replaced',
    name: 'stop',
    text: '/stop is now /session:stop.',
  });
  expect(call('/stream')).toMatchObject({ text: '/stream is now /gui:stream.' });
  expect(call('/agent:plan cache')).toMatchObject({ type: 'replaced' });
  expect((call('/agent:plan') as { text: string }).text).toContain(
    '/agent:launch, /agent:next, /agent:modify',
  );
  expect(call('/gui:vim on')).toEqual({ type: 'notice', text: '/gui:vim takes no argument.' });
  expect(call('/agent:pause')).toMatchObject({ type: 'missing', param: { name: 'agent' } });
  expect(call('/agent:modify cache')).toMatchObject({
    type: 'missing',
    param: { name: 'changes' },
  });
  expect(call('/session:close')).toMatchObject({ type: 'run' });
  const rename = ACTIONS.find((action) => action.id === 'job-rename')!;
  expect(missingParam(rename, '7')?.name).toBe('name');
  expect(missingParam(rename, '7 other')).toBeUndefined();
});

test('arguments are completed from what is possible', async () => {
  const target = everything();
  expect(await matchActions('agent:pause ', COMMANDS, target)).toMatchObject([
    { label: 'redis', text: 'agent:pause redis', value: 'redis', word: 'redis' },
  ]);
  expect(await matchActions('agent:next @c', COMMANDS, target)).toMatchObject([
    { label: '@cache', word: '@cache ', text: 'agent:next @cache ' },
  ]);
  expect(await rowsOf('agent:next cache ', target)).toEqual(['apply']);
  expect(await rowsOf('agent:launch rev', target)).toEqual(['review']);
  expect(await rowsOf('ref:remove ', target)).toEqual(['spec']);
  expect(await rowsOf('agent:launch review fix', target)).toEqual([]);
  // Only what has to be read comes later.
  expect(Array.isArray(matchActions('agent:pause ', COMMANDS, target))).toBe(true);
  expect(Array.isArray(matchActions('review', COMMANDS, target))).toBe(true);
});

test('every function of before is an action, a place or a key', () => {
  const before: Record<string, string | null> = {
    palette: 'palette',
    workspaces: 'workspaces',
    launch: 'agent-launch',
    message: 'message',
    send: 'send',
    tree: 'tree',
    desk: 'desk',
    'toggle-sessions': 'gui-sessions',
    'toggle-jobs': 'gui-jobs',
    // Out of the palette: Go to lists the sessions, the keys stay.
    'session-previous': 'session-previous',
    'session-next': 'session-next',
    pending: 'agent-next',
    detail: 'detail',
    'line-previous': 'line-previous',
    'line-next': 'line-next',
    modify: 'agent-modify',
    stream: 'gui-stream',
    references: 'ref-list',
    image: 'ref-image',
    'take-over': 'session-attach',
    vim: 'gui-vim',
    stop: 'session-stop',
    compact: 'session-compact',
    'new-session': 'session-new',
    resume: 'session-resume',
    'close-session': 'session-close',
    archive: 'session-archive',
    'dismiss-request': 'agent-dismiss',
  };
  const ids = COMMANDS.map((command) => command.id);
  for (const id of Object.values(before)) expect(ids).toContain(id);
});

test('the palette names a job by its title and sends its number', () => {
  const target = everything();
  const palette = paletteOf('job:pause ', target);
  expect(palette.labels()).toEqual(['job:pause cache layer']);
  palette.enter();
  expect(target.calls).toEqual(['pause-job7']);
});

test('the spaced form, sent, only gives the new one, and typed still finds the row', async () => {
  const target = everything();
  const call = (text: string) => actionCall(text, COMMANDS, target);
  expect(call('/gui vim')).toEqual({
    type: 'replaced',
    name: 'gui',
    text: '/gui vim is now /gui:vim.',
  });
  expect(call('/agent next cache apply')).toMatchObject({
    type: 'replaced',
    name: 'agent',
    text: '/agent next is now /agent:next.',
  });
  expect(call('/agent:next cache apply')).toMatchObject({ type: 'run', args: 'cache apply' });
  expect(call('/agent:other now')).toMatchObject({ type: 'replaced', name: 'agent:other' });
  expect(await matchActions('gui vim', COMMANDS, target)).toMatchObject([{ text: 'gui:vim' }]);
  expect(await matchActions('agent next cache ', COMMANDS, target)).toMatchObject([
    { text: 'agent:next cache apply' },
  ]);
  expect(call('/session:stop')).toEqual({
    type: 'run',
    action: expect.objectContaining({ id: 'session-stop' }),
    args: '',
  });
  const idle = host({ running: false });
  expect(actionCall('/session stop', COMMANDS, idle)).toMatchObject({
    text: '/session stop is now /session:stop.',
  });
  expect(actionCall('/session:stop', COMMANDS, idle)).toEqual({
    type: 'notice',
    text: '/session:stop is not available now.',
  });
});

test('/session:tmp runs with or without a name', async () => {
  const target = everything();
  const call = async (text: string) => {
    const found = actionCall(text, COMMANDS, target);
    if (found?.type !== 'run') throw new Error(`${text} does not run`);
    await found.action.run(target, found.args);
  };
  await call('/session:tmp');
  await call('/session:tmp spike');
  expect(target.calls).toEqual(['tmp', 'tmpspike']);
});
