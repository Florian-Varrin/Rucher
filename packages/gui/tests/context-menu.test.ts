// @vitest-environment happy-dom
import { EditorView } from '@codemirror/view';
import { getCM, Vim } from '@replit/codemirror-vim';
import { encodeLine, memoryTransportPair, notification, type SessionCan } from '@rucher/protocol';
import { createApp, h, nextTick } from 'vue';
import { afterEach, expect, test, vi } from 'vite-plus/test';
import Composer from '../src/chat/Composer.vue';
import { createChat } from '../src/chat/store.ts';
import { createDesk } from '../src/desk/store.ts';
import { serveMock } from '../src/mock/server.ts';
import type { Platform } from '../src/platform/index.ts';
import { actionsOf } from '../src/shell/actions.ts';
import { COMMANDS, listed } from '../src/shell/commands.ts';
import Tree from '../src/tree/Tree.vue';
import { sessionActions, treeOf } from '../src/tree/tree.ts';
import ContextMenu from '../src/ui/ContextMenu.vue';
import { menu } from '../src/ui/menu.ts';
import { host as commandHost } from './command-host.ts';

const clipboardText = vi.fn(() => Promise.resolve<string | null>('pasted'));
const writeText = vi.fn<(text: string) => Promise<void>>(() => Promise.resolve());

const platform: Platform = {
  id: 'web',
  connect() {
    const [client, server] = memoryTransportPair();
    serveMock(server);
    return Promise.resolve(client);
  },
  startServer: () => Promise.resolve(),
  notify: () => {},
  clipboardText,
};

const cleanups: (() => void)[] = [];
afterEach(() => {
  cleanups.splice(0).forEach((cleanup) => cleanup());
  menu.close();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

async function until(check: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 500; attempt++) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error('timed out');
}

function mount(component: Parameters<typeof createApp>[0]): HTMLElement {
  const element = document.createElement('div');
  document.body.append(element);
  const app = createApp(component);
  app.mount(element);
  cleanups.push(() => {
    app.unmount();
    element.remove();
  });
  return element;
}

function mountMenu(): void {
  vi.stubGlobal('navigator', { clipboard: { writeText, readText: () => Promise.resolve('') } });
  mount({ render: () => h(ContextMenu, { platform }) });
}

async function app(on: Platform = platform) {
  mountMenu();
  const desk = createDesk(on);
  await desk.start();
  const element = mount({
    render: () => h(Tree, { desk, chat: createChat(), workspace: 'shop' }),
  });
  cleanups.push(() => desk.stop());
  await nextTick();
  const sessions = () => treeOf(desk.state).find((item) => item.name === 'shop')!.sessions;
  const session = (name: string) => sessions().find((item) => item.name === name)!;
  const row = (name: string) =>
    element.querySelector<HTMLElement>(`[data-testid="tree-session-${name}"]`)!;
  return { desk, element, session, row };
}

async function rightClick(target: Element, at: MouseEventInit = { clientX: 5, clientY: 5 }) {
  const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, ...at });
  target.dispatchEvent(event);
  await nextTick();
  return event;
}

const shown = () => [...document.querySelectorAll('[role="menu"] [role="menuitem"]')];
const labels = () => shown().map((item) => item.textContent!.trim());
const enabled = () =>
  shown()
    .filter((item) => !(item as HTMLButtonElement).disabled)
    .map((item) => item.textContent!.trim());

async function pick(id: string) {
  document.querySelector<HTMLElement>(`[data-testid="menu-${id}"]`)!.click();
  await nextTick();
}

async function press(key: string) {
  const target = document.activeElement ?? document.body;
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
  target.dispatchEvent(event);
  await nextTick();
  return event;
}

test('the session actions are those the server allows, in menu order', () => {
  const none: SessionCan = {
    resume: true,
    takeOver: true,
    close: true,
    archive: false,
    message: true,
    compact: true,
  };
  for (const done of [undefined, false, true]) {
    for (const hide of [undefined, false, true]) {
      for (const rename of [undefined, false, true]) {
        for (const archive of [false, true]) {
          const can = {
            ...none,
            archive,
            ...(done === undefined ? {} : { done }),
            ...(hide === undefined ? {} : { hide }),
            ...(rename === undefined ? {} : { rename }),
          };
          expect(sessionActions(can)).toEqual(
            [done && 'done', hide && 'hide', rename && 'rename', archive && 'archive'].filter(
              Boolean,
            ),
          );
        }
      }
    }
  }
});

test('/session:done and /session:hide are offered only when allowed', () => {
  const offered = (over: Parameters<typeof commandHost>[0]) =>
    actionsOf(listed(COMMANDS, commandHost(over)))
      .map((action) => `${action.namespace}:${action.name}`)
      .filter((name) => name === 'session:done' || name === 'session:hide');
  expect(offered({})).toEqual([]);
  expect(offered({ canDone: true })).toEqual(['session:done']);
  expect(offered({ canHide: true })).toEqual(['session:hide']);
});

test('the webview menu is cancelled everywhere, and no menu shows over nothing', async () => {
  const { element } = await app();
  for (const target of [document.body, element.querySelector('h2')!]) {
    expect((await rightClick(target)).defaultPrevented).toBe(true);
    expect(labels()).toEqual([]);
  }
});

// The fold is kept from one tree to the next.
const unfold = async () => {
  const past = document.querySelector<HTMLElement>('[data-testid="tree-group-past"]')!;
  if (past.getAttribute('aria-expanded') === 'false') past.querySelector('div')!.click();
  await nextTick();
};

test('a right-click and the "…" button open the same menu of a session', async () => {
  const { element, row } = await app();
  await unfold();
  await rightClick(row('old-search'));
  expect(labels()).toEqual(['Hide', 'Pin', 'Rename', 'Archive']);
  await press('Escape');
  expect(labels()).toEqual([]);
  element.querySelector<HTMLElement>('[data-testid="tree-more-old-search"]')!.click();
  await nextTick();
  expect(labels()).toEqual(['Hide', 'Pin', 'Rename', 'Archive']);
});

test('the menu moves with the arrows, keeps them from the row and closes on a press outside', async () => {
  const { row, session } = await app();
  await unfold();
  row('old-search').focus();
  await rightClick(row('old-search'), { clientX: 0, clientY: 0 });
  const active = () => document.querySelector('[role="menu"] .active')?.textContent?.trim();
  expect(active()).toBe('Hide');
  expect((await press('ArrowDown')).defaultPrevented).toBe(true);
  expect(active()).toBe('Pin');
  expect(document.activeElement).toBe(row('old-search'));
  await press('End');
  await press('ArrowDown');
  expect(active()).toBe('Hide');
  document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
  await nextTick();
  expect(labels()).toEqual([]);
  expect(session('old-search').age).toBe('past');
});

test('Done makes a recent session past, then Hide takes it out and shows another', async () => {
  const { desk, session, row, element } = await app();
  const { id } = session('old-search');
  await desk.resumeSession(id);
  desk.select({ session: id, agent: null });
  await nextTick();
  await rightClick(row('old-search'));
  expect(labels()).toContain('Done');
  expect(labels()).not.toContain('Hide');
  await pick('done');
  await until(() => session('old-search').age === 'past');
  await unfold();
  await rightClick(row('old-search'));
  expect(labels()).toContain('Hide');
  expect(labels()).not.toContain('Done');
  await pick('hide');
  await until(() => session('old-search').age === 'dormant');
  expect(desk.state.selected).not.toBeNull();
  expect(desk.state.selected!.session).not.toBe(id);
  await nextTick();
  expect(element.querySelector('[data-testid="tree-session-old-search"]')).toBeNull();
});

test('Pin brings a past session to the top of the list, and Unpin lets it go', async () => {
  const { element, session, row } = await app();
  await unfold();
  await rightClick(row('old-search'));
  await pick('pin');
  await until(() => session('old-search').age === 'recent');
  await nextTick();
  expect(element.querySelector('[data-testid^="tree-session-"]')).toBe(row('old-search'));
  expect(row('old-search').querySelector('[data-testid="tree-pinned"]')).not.toBeNull();
  await rightClick(row('old-search'));
  expect(labels()).toContain('Unpin');
  expect(labels()).not.toContain('Pin');
  await pick('unpin');
  await until(() => session('old-search').pinned === false);
  await nextTick();
  expect(element.querySelector('[data-testid="tree-pinned"]')).toBeNull();
});

test('the reason of a refused gesture leaves with the next one', async () => {
  const { desk, session, row } = await app();
  await unfold();
  vi.spyOn(desk, 'pinSession').mockRejectedValueOnce(new Error('Refused'));
  await rightClick(row('old-search'));
  await pick('pin');
  await until(() => desk.state.error === 'Refused');
  await rightClick(row('old-search'));
  await pick('pin');
  await until(() => session('old-search').pinned);
  expect(desk.state.error).toBeNull();
});

test('Hide shows the row above on screen, pinned sessions first', async () => {
  const { desk, session } = await app();
  await desk.pinSession(session('old-search').id);
  await desk.hideSession(session('term-open').id);
  const { id } = session('term-free');
  desk.select({ session: id, agent: null });
  await desk.hideSession(id);
  expect(desk.state.selected?.session).toBe(session('cache').id);
});

test('Archive asks for a second pick', async () => {
  const { session, row } = await app();
  await unfold();
  await rightClick(row('old-search'));
  await pick('archive');
  expect(labels()).toContain('Confirm: archive and clean its worktrees');
  expect(session('old-search').age).toBe('past');
  await pick('archive');
  expect(labels()).toEqual([]);
  await until(() => session('old-search')?.age !== 'past');
});

test('Rename edits the name in the row', async () => {
  const { element, session, row } = await app();
  await unfold();
  const { id } = session('old-search');
  await rightClick(row('old-search'));
  await pick('rename');
  const field = () => element.querySelector<HTMLInputElement>('[data-testid="tree-rename"]');
  await until(() => document.activeElement === field());
  // The field keeps its own menu.
  await rightClick(field()!);
  expect(labels()).toEqual(['Cut', 'Copy', 'Paste']);
  await press('Escape');
  field()!.value = 'renamed';
  field()!.dispatchEvent(new Event('input'));
  await press('Enter');
  await until(() => field() === null);
  await until(() => session('renamed')?.id === id);
});

test('selected text gives Copy, only where it is', async () => {
  mountMenu();
  const element = mount({ render: () => h('p', 'some words') });
  const text = element.querySelector('p')!;
  const range = document.createRange();
  range.selectNodeContents(text);
  range.getClientRects = () => [{ left: 0, right: 50, top: 0, bottom: 20 }] as never;
  vi.spyOn(document, 'getSelection').mockReturnValue({
    isCollapsed: false,
    rangeCount: 1,
    getRangeAt: () => range,
    toString: () => 'some words',
  } as never);
  await rightClick(text, { clientX: 200, clientY: 200 });
  expect(labels()).toEqual([]);
  await rightClick(text);
  expect(labels()).toEqual(['Copy']);
  await pick('copy');
  expect(writeText).toHaveBeenCalledWith('some words');
  vi.restoreAllMocks();
});

test('a field gives Cut, Copy and Paste, a checkbox nothing', async () => {
  mountMenu();
  const element = mount({
    render: () => [
      h('input', { type: 'text' }),
      h('textarea'),
      h('input', { type: 'checkbox' }),
      h('dialog', [h('input', { type: 'search' })]),
    ],
  });
  const [input, textarea] = [element.querySelector('input')!, element.querySelector('textarea')!];
  for (const field of [input, textarea]) {
    const typed = vi.fn();
    field.addEventListener('input', typed);
    field.value = 'hello world';
    field.focus();
    field.setSelectionRange(0, 5);
    await rightClick(field);
    expect(enabled()).toEqual(['Cut', 'Copy', 'Paste']);
    await pick('cut');
    await until(() => field.value === ' world');
    expect(writeText).toHaveBeenLastCalledWith('hello');
    // The DOM of the tests leaves the caret at the end.
    field.setSelectionRange(0, 0);
    await rightClick(field);
    expect(enabled()).toEqual(['Paste']);
    await pick('paste');
    await until(() => field.value === 'pasted world');
    expect(typed).toHaveBeenCalledTimes(2);
  }
  await rightClick(element.querySelector('[type="checkbox"]')!);
  expect(labels()).toEqual([]);
  await rightClick(element.querySelector('[type="search"]')!);
  expect(document.querySelector('[role="menu"]')!.closest('dialog')).not.toBeNull();
});

test('a cut the clipboard refuses removes nothing', async () => {
  mountMenu();
  const errors = vi.fn();
  mount({ render: () => h(ContextMenu, { platform, onError: errors }) });
  const field = mount({ render: () => h('input') }).querySelector('input')!;
  writeText.mockRejectedValue(new Error('denied'));
  field.value = 'kept';
  field.setSelectionRange(0, 4);
  await rightClick(field);
  await pick('cut');
  await until(() => writeText.mock.calls.length > 0);
  await new Promise((resolve) => setTimeout(resolve, 10));
  expect(field.value).toBe('kept');
  writeText.mockResolvedValue(undefined);
});

// The DOM of the tests tells of a selection change at once, inside the editor's own update.
function hushSelection(): void {
  const hush = (event: Event) => event.stopImmediatePropagation();
  for (const target of [window, document]) {
    target.addEventListener('selectionchange', hush, true);
    cleanups.push(() => target.removeEventListener('selectionchange', hush, true));
  }
}

test.each([false, true])('the composer, vim %s, gives Cut, Copy and Paste', async (vim) => {
  hushSelection();
  mountMenu();
  let text = 'hello world';
  const element = mount({
    render: () =>
      h(Composer, {
        modelValue: text,
        images: [],
        vim,
        placeholder: '',
        label: 'Message',
        claim: () => null,
        'onUpdate:modelValue': (value: string) => (text = value),
      }),
  });
  const content = element.querySelector<HTMLElement>('[data-testid="composer"]')!;
  const view = EditorView.findFromDOM(content)!;
  view.focus();
  if (vim) for (const key of ['<Esc>', '0', 'v', 'e']) Vim.handleKey(getCM(view)!, key, 'user');
  else view.dispatch({ selection: { anchor: 0, head: 5 } });
  await rightClick(content);
  expect(enabled()).toEqual(['Cut', 'Copy', 'Paste']);
  // Neither the text nor the mode moved.
  if (vim) expect(getCM(view)!.state.vim?.visualMode).toBe(true);
  await pick('copy');
  expect(writeText).toHaveBeenLastCalledWith('hello');
  await rightClick(content);
  await pick('cut');
  await until(() => text === ' world');
  await rightClick(content);
  await pick('paste');
  await until(() => text === 'pasted world');
});

test('a rename goes on when a refresh moves its row or the window loses the focus', async () => {
  const { desk, element, row } = await app();
  await unfold();
  const rows = () =>
    [...element.querySelectorAll<HTMLElement>('[role="treeitem"][aria-level="2"]')].map(
      (item) => item.dataset.session!,
    );
  const before = rows();
  expect(before.length).toBeGreaterThan(1);
  const last = element.querySelector<HTMLElement>(`[data-session="${before.at(-1)}"]`)!;
  const name = last.dataset.testid!.slice('tree-session-'.length);
  await rightClick(row(name));
  await pick('rename');
  const field = () => element.querySelector<HTMLInputElement>('[data-testid="tree-rename"]');
  await until(() => document.activeElement === field());
  field()!.value = 'half';
  field()!.dispatchEvent(new Event('input'));
  field()!.setSelectionRange(2, 2);
  desk.state.sessions = [...desk.state.sessions].reverse();
  await nextTick();
  expect(rows()).toEqual([...before].reverse());
  expect(document.activeElement).toBe(field());
  expect([field()!.value, field()!.selectionStart]).toEqual(['half', 2]);

  const away = vi.spyOn(document, 'hasFocus').mockReturnValue(false);
  field()!.dispatchEvent(new FocusEvent('blur'));
  await nextTick();
  expect(field()?.value).toBe('half');
  away.mockRestore();
  element.querySelector<HTMLElement>('[data-testid="tree-filter"]')!.focus();
  await nextTick();
  expect(field()).toBeNull();
});

test('a paste or a cut that comes late spares a field that is gone or changed', async () => {
  mountMenu();
  const element = mount({ render: () => [h('input'), h('input')] });
  const [field, other] = [...element.querySelectorAll('input')] as HTMLInputElement[];
  let answer: (text: string) => void = () => {};
  clipboardText.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)));
  field!.focus();
  await rightClick(field!);
  await pick('paste');
  field!.remove();
  other!.focus();
  answer('late');
  await new Promise((resolve) => setTimeout(resolve, 10));
  expect(other!.value).toBe('');

  let written = () => {};
  writeText.mockImplementationOnce(() => new Promise((resolve) => (written = resolve)));
  other!.value = 'first';
  other!.setSelectionRange(0, 5);
  await rightClick(other!);
  await pick('cut');
  other!.value = 'second';
  other!.setSelectionRange(0, 6);
  written();
  await new Promise((resolve) => setTimeout(resolve, 10));
  expect(other!.value).toBe('second');
});

test('a menu gone with its dialog takes no key', async () => {
  mountMenu();
  const element = mount({ render: () => h('dialog', [h('input')]) });
  await rightClick(element.querySelector('input')!);
  expect(labels()).not.toEqual([]);
  element.querySelector('dialog')!.remove();
  expect((await press('Enter')).defaultPrevented).toBe(false);
  expect(menu.state.items).toEqual([]);
  expect(clipboardText).not.toHaveBeenCalled();
});

test('cut, copy and paste from the menu keep the images of the composer', async () => {
  hushSelection();
  mountMenu();
  let copied = '';
  writeText.mockImplementation((value) => {
    copied = value;
    return Promise.resolve();
  });
  clipboardText.mockImplementation(() => Promise.resolve(copied));
  const image = { id: 'one', mediaType: 'image/png' as const, data: 'aGk=', bytes: 2 };
  let text = 'see [Image #1]';
  let images: unknown[] = [image];
  const element = mount({
    render: () =>
      h(Composer, {
        modelValue: text,
        images: [image],
        vim: false,
        placeholder: '',
        label: 'Message',
        claim: () => null,
        'onUpdate:modelValue': (value: string) => (text = value),
        'onUpdate:images': (value: unknown[]) => (images = value),
      }),
  });
  const content = element.querySelector<HTMLElement>('[data-testid="composer"]')!;
  const view = EditorView.findFromDOM(content)!;
  view.focus();
  for (const anchor of [0, view.state.doc.length - 1]) {
    view.dispatch({ selection: { anchor, head: view.state.doc.length } });
    await rightClick(content);
    expect(enabled()).toEqual(['Cut', 'Copy', 'Paste']);
    await pick('cut');
    await until(() => images.length === 0);
    expect(copied).toBe(anchor === 0 ? 'see [Image #1]' : '[Image #1]');
    await rightClick(content);
    await pick('paste');
    await until(() => images.length === 1);
    expect(text).toBe('see [Image #1]');
  }
  writeText.mockImplementation(() => Promise.resolve());
  clipboardText.mockImplementation(() => Promise.resolve('pasted'));
});

test('Done stays in the menu, greyed with the reason, and follows the session', async () => {
  const { row, session } = await app();
  const can = () => session('old-search').can;
  Object.assign(can(), { done: false, doneBlocked: '2 agents are working' });
  await nextTick();
  await rightClick(row('old-search'));
  const done = () => document.querySelector<HTMLButtonElement>('[data-testid="menu-done"]')!;
  const text = () => done().textContent!.replace(/\s+/g, ' ').trim();
  expect(done().disabled).toBe(true);
  expect(text()).toBe('Done 2 agents are working');
  expect(done().querySelector('.reason')!.getAttribute('title')).toBe('2 agents are working');
  expect(menu.state.active).toBeGreaterThan(0);

  Object.assign(can(), { done: true, doneBlocked: undefined });
  await nextTick();
  expect(done().disabled).toBe(false);
  expect(text()).toBe('Done');
  expect(done().children).toHaveLength(0);

  Object.assign(can(), { done: false, doneBlocked: 'the session is working' });
  await nextTick();
  expect(done().disabled).toBe(true);
  expect(text()).toBe('Done the session is working');
});

test('an older server, which gives no reason, leaves Done out', () => {
  const can: SessionCan = {
    resume: false,
    takeOver: false,
    close: true,
    archive: false,
    done: false,
    message: true,
    compact: false,
  };
  expect(sessionActions(can)).toEqual([]);
  expect(sessionActions({ ...can, doneBlocked: 'the session is working' })).toEqual(['done']);
});

test('an agent status alone brings the new reason into an open menu', async () => {
  let reason = '1 agent has not finished';
  let tell = (): void => {};
  const { row, session } = await app({
    ...platform,
    connect() {
      const [client, server] = memoryTransportPair();
      const send = server.send.bind(server);
      server.send = (line) => {
        const message = JSON.parse(line) as { result?: { sessions?: { can: SessionCan }[] } };
        for (const { can } of message.result?.sessions ?? []) {
          Object.assign(can, { done: false, doneBlocked: reason });
        }
        return send(encodeLine(message));
      };
      serveMock(server);
      tell = () =>
        send(
          encodeLine(
            notification('agent.status', {
              session: session('old-search').id,
              agent: 'look',
              activity: 'working',
              since: new Date().toISOString(),
            }),
          ),
        );
      return Promise.resolve(client);
    },
  });
  await rightClick(row('old-search'));
  const text = () =>
    document.querySelector('[data-testid="menu-done"]')!.textContent!.replace(/\s+/g, ' ').trim();
  expect(text()).toBe('Done 1 agent has not finished');

  reason = '1 agent is working';
  tell();
  await until(() => text() === 'Done 1 agent is working');
});
