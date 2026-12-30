// @vitest-environment happy-dom
import { createApp, type Component, h, nextTick, reactive } from 'vue';
import { afterEach, expect, test, vi } from 'vite-plus/test';
import { memoryTransportPair } from '@rucher/protocol';
import { createChat } from '../src/chat/store.ts';
import { createDesk } from '../src/desk/store.ts';
import LaunchProposal from '../src/launch/LaunchProposal.vue';
import { createLauncher } from '../src/launch/store.ts';
import Modal from '../src/modal/Modal.vue';
import { createModal, type ModalView } from '../src/modal/store.ts';
import { serveMock } from '../src/mock/server.ts';
import Palette from '../src/palette/Palette.vue';
import type { Platform } from '../src/platform/index.ts';
import References from '../src/references/References.vue';
import { createReferences } from '../src/references/store.ts';
import { treeOf } from '../src/tree/tree.ts';

const platform: Platform = {
  id: 'web',
  connect() {
    const [client, server] = memoryTransportPair();
    serveMock(server, undefined, 1);
    return Promise.resolve(client);
  },
  startServer: () => Promise.resolve(),
  notify: () => {},
};

const cleanups: (() => void)[] = [];
afterEach(() => cleanups.splice(0).forEach((cleanup) => cleanup()));

function mount(component: Component, props: () => Record<string, unknown>): HTMLElement {
  const host = document.body.appendChild(document.createElement('div'));
  const app = createApp({ render: () => h(component, props()) });
  app.mount(host);
  cleanups.push(() => {
    app.unmount();
    host.remove();
  });
  return host;
}

async function connected() {
  const chat = createChat();
  const launcher = createLauncher();
  const references = createReferences();
  const desk = createDesk(platform, {
    attach: (client) => {
      chat.attach(client);
      launcher.attach(client);
      references.attach(client);
    },
  });
  await desk.start();
  cleanups.push(() => desk.stop());
  const sessions = treeOf(desk.state)[0]!.sessions;
  const session = sessions.find((item) => item.id === desk.state.selected!.session)!;
  const other = sessions.find((item) => item.id !== session.id)!;
  return { chat, desk, launcher, references, session: session.id, other: other.id };
}

const find = (host: HTMLElement, id: string) =>
  host.querySelector<HTMLElement>(`[data-testid="${id}"]`);

const OUT = { clientX: 10, clientY: 10 };
const IN = { clientX: 200, clientY: 200 };

// As the browser places a window: its backdrop is the window itself, anywhere out of its box.
function box(element: HTMLElement): HTMLElement {
  element.getBoundingClientRect = () => new DOMRect(100, 100, 400, 300);
  return element;
}

interface Gesture {
  from?: HTMLElement;
  to?: HTMLElement;
  at?: typeof OUT;
  until?: typeof OUT;
  button?: number;
  detail?: number;
}

function click(window: HTMLElement, gesture: Gesture = {}): MouseEvent {
  const { from = window, to = window, at = OUT, until = at, button = 0, detail = 1 } = gesture;
  const press = new MouseEvent('mousedown', { bubbles: true, cancelable: true, button, ...at });
  from.dispatchEvent(press);
  to.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, button, detail, ...until }));
  return press;
}

async function windowOf(type: ModalView['type'], agent: string) {
  const { chat, desk, session } = await connected();
  const modal = createModal(undefined);
  const view = { type, session, agent };
  modal.open(view);
  const host = mount(Modal, () => ({ desk, chat, modal }));
  await nextTick();
  const dialog = () => box(find(host, 'modal')!);
  return { host, modal, dialog, view };
}

test.each([
  ['thread', 'redis-plan'],
  ['report', 'redis-review'],
  ['triage', 'redis-review'],
  ['plan', 'redis-plan'],
] as const)('a click outside closes the %s window', async (type, agent) => {
  const { modal, dialog } = await windowOf(type, agent);
  click(dialog());
  expect(modal.state.view).toBeNull();
});

test('a click that is not wholly outside, or not of the main button, does nothing', async () => {
  const { host, modal, dialog, view } = await windowOf('report', 'redis-review');
  const inner = find(host, 'modal-title')!;
  click(dialog(), { from: inner, at: IN, until: OUT });
  click(dialog(), { to: inner, at: OUT, until: IN });
  click(dialog(), { at: IN });
  click(dialog(), { from: inner, to: inner, at: OUT });
  click(dialog(), { button: 2 });
  click(dialog(), { button: 1 });
  expect(modal.state.view).toEqual(view);
});

test('a press outside leaves the focus in the window', async () => {
  const { dialog } = await windowOf('report', 'redis-review');
  expect(click(dialog(), { button: 2 }).defaultPrevented).toBe(true);
});

test('the focus returns where it was', async () => {
  const opener = document.body.appendChild(document.createElement('button'));
  cleanups.push(() => opener.remove());
  const { chat, desk, session } = await connected();
  const modal = createModal(undefined);
  const host = mount(Modal, () => ({ desk, chat, modal }));
  opener.focus();
  modal.open({ type: 'report', session, agent: 'redis-review' });
  await nextTick();
  await nextTick();
  click(box(find(host, 'modal')!));
  await nextTick();
  await nextTick();
  expect(document.activeElement).toBe(opener);
});

test("a click outside closes an agent's brief first, then the window", async () => {
  const { host, modal, dialog, view } = await windowOf('thread', 'redis-plan');
  find(host, 'agent-brief')!.click();
  await nextTick();
  expect(find(host, 'agent-mission')).not.toBeNull();
  click(dialog());
  await nextTick();
  expect([find(host, 'agent-mission'), modal.state.view]).toEqual([null, view]);
  click(dialog());
  expect(modal.state.view).toBeNull();
});

async function editing() {
  const opened = await windowOf('plan', 'redis-plan');
  const { dialog, host, modal, view } = opened;
  await vi.waitFor(() => {
    dialog().dispatchEvent(new KeyboardEvent('keydown', { key: 'e', bubbles: true }));
    expect(find(host, 'plan-editor')).not.toBeNull();
  });
  const edit = () => modal.state.edits[`${view.session}/${view.agent}`];
  return { ...opened, edit };
}

test('a click outside an untouched edit leaves it, and the window stays', async () => {
  const { host, modal, dialog, view, edit } = await editing();
  click(dialog());
  await nextTick();
  expect([edit(), find(host, 'plan-editor'), modal.state.view]).toEqual([undefined, null, view]);
});

test('a double click on unsaved text only warns, a later click discards it', async () => {
  const { host, dialog, edit } = await editing();
  edit()!.text += '\nmine';
  click(dialog(), { detail: 1 });
  click(dialog(), { detail: 2 });
  await nextTick();
  expect(edit()?.text).toContain('mine');
  expect(find(host, 'plan-leaving')?.textContent).toContain('Esc or another click outside');
  click(dialog());
  await nextTick();
  expect(edit()).toBeUndefined();
});

test('a click outside closes the references, not a selection ending outside', async () => {
  const { desk, launcher, references } = await connected();
  const host = mount(References, () => ({ desk, launcher, references }));
  references.state.asked++;
  await nextTick();
  const dialog = box(find(host, 'references-window')!) as HTMLDialogElement;
  expect(dialog.open).toBe(true);
  click(dialog, { from: find(host, 'references-path')!, at: IN, until: OUT });
  expect(dialog.open).toBe(true);
  click(dialog);
  expect(dialog.open).toBe(false);
});

test('a click outside takes the palette back one step, then closes it', async () => {
  const closed = vi.fn();
  const props = reactive({
    open: true,
    registry: { commands: [], host: {} },
    goto: [],
    recents: [],
  });
  const host = mount(Palette, () => ({ ...props, onClose: closed }));
  await nextTick();
  const field = find(host, 'palette-query') as HTMLInputElement;
  field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  await nextTick();
  expect(field.value).toBe('/');
  const backdrop = find(host, 'palette')!;
  click(backdrop, { from: field, at: IN, until: OUT });
  click(backdrop, { from: backdrop, to: field, at: OUT, until: IN });
  expect(closed).not.toHaveBeenCalled();
  click(backdrop);
  await nextTick();
  expect([field.value, closed.mock.calls.length]).toEqual(['', 0]);
  click(backdrop);
  expect(closed).toHaveBeenCalledOnce();
});

async function launching() {
  const all = await connected();
  const { desk, chat, launcher, session } = all;
  const host = mount(LaunchProposal, () => ({ desk, chat, launcher }));
  const dialog = () => box(find(host, 'launch-proposal')!) as HTMLDialogElement;
  const open = async (id = session, preset = {}) => {
    await launcher.open(id, 'shop', preset);
    await nextTick();
  };
  const closed = () => vi.waitFor(() => expect(launcher.state.session).toBeNull());
  return { ...all, host, dialog, open, closed };
}

const GESTURES = {
  // What the browser does on Esc in a modal dialog.
  Esc: (dialog: HTMLDialogElement) => dialog.close(),
  'a click outside': (dialog: HTMLDialogElement) => void click(dialog),
};

test.each(Object.entries(GESTURES))(
  'the composer takes the focus after %s when what opened the launch window is gone',
  async (_, leave) => {
    const composer = document.body.appendChild(document.createElement('textarea'));
    composer.dataset.testid = 'composer';
    cleanups.push(() => composer.remove());
    const { dialog, open, closed } = await launching();
    await open();
    leave(dialog());
    await closed();
    await vi.waitFor(() => expect(document.activeElement).toBe(composer));
  },
);

test.each(Object.entries(GESTURES))(
  'the instruction survives %s, in its session only',
  async (_, leave) => {
    const { launcher, other, dialog, open, closed } = await launching();
    await open();
    launcher.state.form.task = 'Audit the TTLs';
    leave(dialog());
    await closed();
    await open(other);
    expect(launcher.state.form.task).toBe('');
    leave(dialog());
    await closed();
    await open();
    expect(launcher.state.form.task).toBe('Audit the TTLs');
  },
);

test('sending the instruction clears it', async () => {
  const { launcher, open } = await launching();
  await open();
  launcher.state.form.task = 'Audit the TTLs';
  expect(await launcher.ask()).toBeGreaterThan(0);
  await open();
  expect(launcher.state.form.task).toBe('');
});

test('launching direct clears the instruction', async () => {
  const { launcher, open, session } = await launching();
  await open(session, { pick: 'research' });
  launcher.state.form.task = 'Audit the TTLs';
  await launcher.direct();
  expect(await launcher.launch()).not.toBeNull();
  await open();
  expect(launcher.state.form.task).toBe('');
});

test('a proposal made elsewhere neither shows nor replaces the unsent instruction', async () => {
  const { launcher, dialog, open, closed, session } = await launching();
  await open();
  launcher.state.form.task = 'Audit the TTLs';
  await open(session, { spawn: true, task: 'Fix the findings' });
  expect(launcher.state.form.task).toBe('Fix the findings');
  dialog().close();
  await closed();
  await open();
  expect(launcher.state.form.task).toBe('Audit the TTLs');
});

test('an instruction given with the command replaces the unsent one', async () => {
  const { launcher, open, session } = await launching();
  await open();
  launcher.state.form.task = 'Audit the TTLs';
  launcher.close();
  await open(session, { task: 'Check the keys' });
  launcher.close();
  await open();
  expect(launcher.state.form.task).toBe('Check the keys');
});
