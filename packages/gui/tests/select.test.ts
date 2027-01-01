// @vitest-environment happy-dom
import { createClient, handshake, memoryTransportPair, type PendingItem } from '@rucher/protocol';
import { createApp, h, nextTick, reactive } from 'vue';
import { afterEach, expect, test, vi } from 'vite-plus/test';
import { createChat } from '../src/chat/store.ts';
import { createDesk } from '../src/desk/store.ts';
import ItemDock from '../src/item/ItemDock.vue';
import { createSeries } from '../src/item/store.ts';
import LaunchProposal from '../src/launch/LaunchProposal.vue';
import { createLauncher } from '../src/launch/store.ts';
import { serveMock } from '../src/mock/server.ts';
import { isField } from '../src/settings/keys.ts';
import { isTyping } from '../src/shell/commands.ts';
import Select from '../src/ui/Select.vue';
import { choose, openSelect } from './select-helpers.ts';

const OPTIONS = [
  { value: '', label: 'default' },
  { value: 'haiku', label: 'Haiku' },
  { value: 'opus', label: 'Opus', disabled: true },
  { value: 'sonnet', label: 'Sonnet' },
  { value: 'scripted', label: 'Scripted' },
];

const cleanups: (() => void)[] = [];
afterEach(() => {
  cleanups.splice(0).forEach((cleanup) => cleanup());
  vi.restoreAllMocks();
});

function mount(value = '', parent: HTMLElement = document.body) {
  const state = reactive({ value, disabled: false });
  const changes: unknown[] = [];
  const host = parent.appendChild(document.createElement('div'));
  const app = createApp({
    render: () =>
      h(Select, {
        ...state,
        options: OPTIONS,
        'aria-label': 'Model',
        onChange: (next: unknown) => {
          changes.push(next);
          state.value = next as string;
        },
      }),
  });
  app.mount(host);
  cleanups.push(() => {
    app.unmount();
    host.remove();
  });
  const field = host.querySelector<HTMLButtonElement>('[role="combobox"]')!;
  const press = async (key: string, over: KeyboardEventInit = {}) => {
    const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...over });
    field.dispatchEvent(event);
    await nextTick();
    return event;
  };
  const list = () => document.querySelector<HTMLElement>('[role="listbox"]');
  const active = () => {
    const id = field.getAttribute('aria-activedescendant');
    return id ? document.getElementById(id)?.dataset.value : undefined;
  };
  return { state, changes, host, field, press, list, active };
}

test('the field shows the current choice and names its list', async () => {
  const { field, list } = mount('sonnet');
  expect(field.textContent.trim()).toBe('Sonnet');
  expect(field.getAttribute('aria-expanded')).toBe('false');
  expect(list()).toBeNull();

  const options = await openSelect(field);
  expect(field.getAttribute('aria-expanded')).toBe('true');
  expect(list()!.getAttribute('aria-label')).toBe('Model');
  expect(options.map((option) => option.getAttribute('aria-selected'))).toEqual([
    'false',
    'false',
    'false',
    'true',
    'false',
  ]);
  expect(options[2]!.getAttribute('aria-disabled')).toBe('true');
});

test('Enter, Space and the arrows open it on the current choice, with the focus on the field', async () => {
  const { field, press, list, active } = mount('sonnet');
  for (const key of ['Enter', ' ', 'ArrowDown', 'ArrowUp']) {
    const event = await press(key);
    expect(event.defaultPrevented).toBe(true);
    expect(active()).toBe('sonnet');
    expect(document.activeElement).toBe(field);
    await press('Escape');
    expect(list()).toBeNull();
  }
});

test('arrows, Home, End and first letters move, past a disabled choice, and Enter chooses', async () => {
  const { field, changes, press, list, active } = mount('');
  await press('Enter');
  await press('ArrowDown');
  await press('ArrowDown');
  expect(active()).toBe('sonnet');
  await press('ArrowUp');
  expect(active()).toBe('haiku');
  await press('End');
  expect(active()).toBe('scripted');
  await press('ArrowDown');
  expect(active()).toBe('scripted');
  await press('Home');
  expect(active()).toBe('');
  await press('s');
  expect(active()).toBe('sonnet');
  await press('s');
  expect(active()).toBe('scripted');
  await press('o');
  expect(active()).toBe('scripted');
  expect(changes).toEqual([]);

  await press('Enter');
  expect(changes).toEqual(['scripted']);
  expect(list()).toBeNull();
  expect(document.activeElement).toBe(field);
});

test('a first letter on the closed field opens the list there without choosing', async () => {
  const { changes, press, active } = mount('');
  await press('h');
  expect(active()).toBe('haiku');
  expect(changes).toEqual([]);
});

test('Escape and Tab close without a change, and only Tab goes on', async () => {
  const { changes, host, press, list } = mount('haiku');
  const heard: string[] = [];
  host.addEventListener('keydown', (event) => heard.push(event.key));

  await press('Enter');
  await press('End');
  const escape = await press('Escape');
  expect(escape.defaultPrevented).toBe(true);
  expect(list()).toBeNull();
  await press('Enter');
  const tab = await press('Tab');
  expect(tab.defaultPrevented).toBe(false);
  expect(list()).toBeNull();
  expect(heard).toEqual(['Tab']);
  expect(changes).toEqual([]);

  await press('Escape');
  expect(heard).toEqual(['Tab', 'Escape']);
});

test('a disabled choice is not taken, and the current one is no change', async () => {
  const { field, changes, list } = mount('haiku');
  (await openSelect(field))[2]!.click();
  await nextTick();
  expect(list()).not.toBeNull();
  (await openSelect(field))[1]!.click();
  await nextTick();
  expect(list()).toBeNull();
  expect(changes).toEqual([]);
});

test('a press outside closes the list, and a disabled field has none', async () => {
  const { state, field, changes, press, list } = mount('haiku');
  await openSelect(field);
  document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
  await nextTick();
  expect(list()).toBeNull();

  await openSelect(field);
  state.disabled = true;
  await nextTick();
  expect(list()).toBeNull();
  await press('Enter');
  expect(list()).toBeNull();
  expect(changes).toEqual([]);
});

test('in a dialog the list is inside it, and a press on the dimmed page closes the list only', async () => {
  const dialog = document.body.appendChild(document.createElement('dialog'));
  cleanups.push(() => dialog.remove());
  const { field, list } = mount('haiku', dialog);
  await openSelect(field);
  expect(list()!.parentElement).toBe(dialog);
  let reached = 0;
  dialog.addEventListener('mousedown', () => reached++);
  dialog.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
  await nextTick();
  expect(list()).toBeNull();
  expect(reached).toBe(0);
});

test.each([
  { at: 100, top: '134px' },
  { at: 700, top: '496px' },
])('a field at $at px has its list at $top', async ({ at, top }) => {
  vi.spyOn(window, 'innerHeight', 'get').mockReturnValue(768);
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(200);
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(
    new DOMRect(20, at, 100, 30),
  );
  const { field, list } = mount();
  await openSelect(field);
  await vi.waitFor(() => expect(list()!.style.top).toBe(top), { timeout: 1000 });
});

test('a focused field takes its keys like any field', () => {
  const { field } = mount();
  expect(isTyping(field)).toBe(true);
  expect(isField(field)).toBe(true);
});

test('a harness that cannot be taken is greyed in the proposal', async () => {
  const platform = {
    id: 'web' as const,
    connect() {
      const [client, server] = memoryTransportPair();
      serveMock(server);
      return Promise.resolve(client);
    },
    startServer: () => Promise.resolve(),
    notify: () => {},
  };
  const desk = createDesk(platform);
  await desk.start();
  cleanups.push(() => desk.stop());
  const [client, server] = memoryTransportPair();
  serveMock(server, undefined, 1, { second: 'offline' });
  const rpc = createClient(client);
  await handshake(rpc, { name: 'test' });
  const launcher = createLauncher();
  launcher.attach(rpc);
  const host = document.body.appendChild(document.createElement('div'));
  const app = createApp(LaunchProposal, { desk, chat: createChat(), launcher });
  app.mount(host);
  cleanups.push(() => {
    app.unmount();
    host.remove();
  });
  await launcher.open('0f8c1a2e-5b7d-4c3a-9e21-6d4f8a0b2c11', 'shop', {
    task: 'Audit the TTLs',
    pick: 'research',
  });
  await launcher.direct();
  launcher.state.editing = true;
  await nextTick();

  const options = await openSelect(
    host.querySelector<HTMLElement>('[data-testid="launch-harness"]')!,
  );
  const grok = options.find((option) => option.dataset.value === 'grok-build')!;
  expect(grok.getAttribute('aria-disabled')).toBe('true');
});

test('an item field with choices is picked in its list, by keyboard from the start', async () => {
  const item: PendingItem = {
    id: 'agent:1',
    type: 'report',
    author: 'agent',
    agent: 'csv',
    job: null,
    title: 'csv finished',
    text: 't',
    note: null,
    options: [
      {
        id: 'next:implement',
        label: 'Implement',
        recommended: true,
        role: 'act',
        turn: false,
        ask: [{ field: 'repo', label: 'Repo', choices: ['shop-api', 'shop-web'] }],
      },
    ],
    freeText: null,
    detail: null,
    at: '2026-12-02T00:00:00.000Z',
  };
  const series = createSeries({
    desk: { request: (async () => ({})) as never, refresh: () => Promise.resolve() },
    chat: { keepUnsent: async () => {} },
    items: () => [item],
  });
  series.open('s1');
  const host = document.body.appendChild(document.createElement('div'));
  const app = createApp(ItemDock, {
    desk: { state: { runners: [], snapshot: null } },
    chat: createChat(),
    series,
    session: 's1',
    item,
  });
  app.mount(host);
  cleanups.push(() => {
    app.unmount();
    host.remove();
  });

  host.querySelector<HTMLElement>('[data-testid="option-next:implement"]')!.click();
  await nextTick();
  const field = host.querySelector<HTMLElement>('[data-testid="ask-repo"]')!;
  await vi.waitFor(() => expect(document.activeElement).toBe(field), { timeout: 1000 });
  expect(field.textContent.trim()).toBe('Pick one');
  expect((await openSelect(field))[0]!.getAttribute('aria-disabled')).toBe('true');

  await choose(field, 'shop-web');
  expect(field.dataset.value).toBe('shop-web');
});

test('a scroll that moves the field closes the list, its own does not', async () => {
  const panel = document.body.appendChild(document.createElement('div'));
  cleanups.push(() => panel.remove());
  const { field, list } = mount('haiku', panel);
  await openSelect(field);
  list()!.dispatchEvent(new Event('scroll'));
  document.body.appendChild(document.createElement('div')).dispatchEvent(new Event('scroll'));
  await nextTick();
  expect(list()).not.toBeNull();
  panel.dispatchEvent(new Event('scroll'));
  await nextTick();
  expect(list()).toBeNull();
});

test('Page Up and Page Down move in the open list and go no further', async () => {
  const { host, press, active } = mount('haiku');
  const heard: string[] = [];
  host.addEventListener('keydown', (event) => heard.push(event.key));
  await press('Enter');
  expect((await press('PageDown')).defaultPrevented).toBe(true);
  expect(active()).toBe('scripted');
  await press('PageUp');
  expect(active()).toBe('');
  expect(heard).toEqual([]);
});

test.each([
  { around: '<span>Harness</span>', attrs: {}, name: 'Harness' },
  { around: '', attrs: { 'aria-label': 'Default effort' }, name: 'Default effort' },
])('the list is named $name, not by the value', async ({ around, attrs, name }) => {
  const label = document.body.appendChild(document.createElement('label'));
  label.innerHTML = around;
  const host = label.appendChild(document.createElement('span'));
  const app = createApp(Select, { ...attrs, value: 'haiku', options: OPTIONS });
  app.mount(host);
  cleanups.push(() => {
    app.unmount();
    label.remove();
  });
  await openSelect(host.querySelector<HTMLElement>('[role="combobox"]')!);
  const list = document.querySelector('[role="listbox"]')!;
  expect(list.getAttribute('aria-label')).toBe(name);
  expect(list.hasAttribute('aria-labelledby')).toBe(false);
});

test("a click on its label's text focuses the field and opens nothing", async () => {
  const label = document.body.appendChild(document.createElement('label'));
  const text = label.appendChild(document.createElement('span'));
  text.textContent = 'Effort';
  cleanups.push(() => label.remove());
  const { field, list } = mount('haiku', label);
  text.click();
  await nextTick();
  expect(document.activeElement).toBe(field);
  expect(list()).toBeNull();
  field.click();
  await nextTick();
  expect(list()).not.toBeNull();
});
