// @vitest-environment happy-dom
import { createApp, h, nextTick } from 'vue';
import { afterEach, expect, test, vi } from 'vite-plus/test';
import { memoryTransportPair } from '@rucher/protocol';
import ComposerPane from '../src/chat/ComposerPane.vue';
import { COMMANDS, type CommandHost } from '../src/shell/commands.ts';
import type { Registry } from '../src/shell/actions.ts';
import { host as commandHost } from './command-host.ts';
import { createChat } from '../src/chat/store.ts';
import { createDesk } from '../src/desk/store.ts';
import { createLauncher } from '../src/launch/store.ts';
import { serveMock } from '../src/mock/server.ts';
import type { Platform } from '../src/platform/index.ts';
import { createReferences } from '../src/references/store.ts';
import { treeOf } from '../src/tree/tree.ts';

const platform: Platform = {
  id: 'web',
  connect() {
    const [client, server] = memoryTransportPair();
    // Slow enough for the clicks to land within the turn.
    serveMock(server, undefined, 200);
    return Promise.resolve(client);
  },
  startServer: () => Promise.resolve(),
  notify: () => {},
};

async function until(check: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 1000; attempt++) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error('timed out');
}

const cleanups: (() => void)[] = [];
afterEach(() => cleanups.splice(0).forEach((cleanup) => cleanup()));

// The composer of a session in the middle of a turn, with two messages waiting.
async function busy(actions?: Registry<CommandHost>) {
  const chat = createChat();
  const desk = createDesk(platform, { attach: chat.attach });
  await desk.start();
  const session = treeOf(desk.state)[0]!.sessions.find(
    (item) => item.id === desk.state.selected!.session,
  )!;
  const target = { session: session.id, agent: null };
  await chat.open(target);
  const thread = chat.thread(target);
  const say = (text: string) => chat.send(target, { to: 'main' }, text, { working: [] });
  await say('add a test');
  await say('first');
  await say('second');

  const host = document.body.appendChild(document.createElement('div'));
  const app = createApp({
    render: () =>
      h(ComposerPane, {
        desk,
        chat,
        actions,
        launcher: createLauncher(),
        references: createReferences(),
        session,
        target,
        thread,
        targetName: session.name,
        recipient: session.name,
        interactive: false,
        served: true,
        running: true,
        attach: () => Promise.resolve(),
      }),
  });
  app.mount(host);
  cleanups.push(() => {
    app.unmount();
    host.remove();
    desk.stop();
  });
  await nextTick();

  const rows = () => [...host.querySelectorAll('[data-testid="queued-message"]')];
  const button = (moment: 'turn' | 'call' | 'now', row = 0) =>
    rows()[row]!.querySelector<HTMLButtonElement>(`[data-testid="queued-${moment}"]`)!;
  const pressed = (row = 0) =>
    [...rows()[row]!.querySelectorAll('[aria-pressed="true"]')].map((node) =>
      node.textContent?.trim(),
    );
  const field = () => host.querySelector<HTMLElement>('[data-testid="composer"]')!;
  const waiting = () => thread.queued.map((item) => [item.text, item.state]);
  const click = async (moment: 'turn' | 'call' | 'now' = 'call', detail = 1, row = 0) => {
    button(moment, row).dispatchEvent(new MouseEvent('click', { bubbles: true, detail }));
    await nextTick();
  };
  return { chat, thread, host, button, pressed, field, waiting, click };
}

test('each queued message shows the three moments, the chosen one pressed', async () => {
  const { thread, host, button, pressed, waiting, click } = await busy();
  expect(host.querySelectorAll('[role="group"]')).toHaveLength(2);
  expect(button('turn').parentElement?.getAttribute('aria-label')).toBe('When to send: first');
  expect([pressed(0), pressed(1)]).toEqual([['After turn'], ['After turn']]);
  await click('call');
  await until(() => thread.queued[0]?.state === 'forced');
  await nextTick();
  expect(pressed(0)).toEqual(['After this call']);
  expect(host.querySelector('[data-testid="queued-moved"]')?.textContent).toBe(
    'After this call: first',
  );
  await click('turn');
  await until(() => thread.queued[0]?.state === 'queued');
  expect(waiting()).toEqual([
    ['first', 'queued'],
    ['second', 'queued'],
  ]);
});

test('now sends that message at once, the other stays', async () => {
  const { thread, field, waiting, click } = await busy();
  await click('now', 1, 1);
  expect(document.activeElement).toBe(field());
  await until(() => thread.items.some((item) => item.kind === 'message' && item.text === 'second'));
  expect(waiting()).toEqual([['first', 'queued']]);
  expect(thread.items).not.toContainEqual(
    expect.objectContaining({ text: 'Mocked reply to: add a test' }),
  );
});

test('the second click of a double click does nothing', async () => {
  const { waiting, click } = await busy();
  await click('now', 2);
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(waiting()).toEqual([
    ['first', 'queued'],
    ['second', 'queued'],
  ]);
});

test('Ctrl+Enter from the field moves the first message to its next moment', async () => {
  const { thread, field, pressed } = await busy();
  const steer = () => field().closest('form')!.dispatchEvent(new CustomEvent('steer'));
  steer();
  await until(() => thread.queued[0]?.state === 'forced');
  await nextTick();
  expect(pressed(0)).toEqual(['After this call']);
  steer();
  await until(() => thread.items.some((item) => item.kind === 'message' && item.text === 'first'));
});

test('a click leaves the text being written in the field, unsent', async () => {
  const { chat, thread, field, waiting, click } = await busy();
  chat.field.text = 'half written';
  await nextTick();
  await click();
  await until(() => thread.queued[0]?.state === 'forced');
  expect(waiting()).toEqual([
    ['first', 'forced'],
    ['second', 'queued'],
  ]);
  expect(chat.field.text).toBe('half written');
  expect(field().textContent).toBe('half written');
});

test('a click while another message is rewritten leaves the edit open and unsaved', async () => {
  const { thread, host, field, waiting, click } = await busy();
  const press = async (key: string) => {
    field().dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
    await nextTick();
  };
  await press('ArrowUp');
  await press('Enter');
  expect(field().textContent).toBe('second');
  await click();
  await until(() => thread.queued[0]?.state === 'forced');
  expect(waiting()).toEqual([
    ['first', 'forced'],
    ['second', 'queued'],
  ]);
  expect(field().textContent).toBe('second');
  expect(host.querySelector('[data-testid="editing"]')).not.toBeNull();
});

test('the message being rewritten has no buttons until the edit is left', async () => {
  const { button, field } = await busy();
  const press = async (key: string) => {
    field().dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
    await nextTick();
  };
  await press('ArrowUp');
  await press('ArrowUp');
  await press('Enter');
  expect(field().textContent).toBe('first');
  expect(button('call')).toBeNull();
  await press('Escape');
  expect(button('call')).not.toBeNull();
});

test('rewriting a queued message into a harness line waits for the list without losing text', async () => {
  const { chat, thread, field, waiting } = await busy({ commands: COMMANDS, host: commandHost() });
  const press = async (key: string) => {
    field().dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
    await nextTick();
  };
  const listed = [{ name: 'agent:other', description: '' }];
  let answer = () => {};
  chat.commands = () => new Promise((resolve) => (answer = () => resolve(listed)));
  const edit = vi.spyOn(chat, 'edit');
  await press('ArrowUp');
  await press('Enter');

  chat.field.text = '/agent:other now';
  await nextTick();
  await press('Enter');
  chat.field.text = '/agent:other now and more';
  await nextTick();
  answer();
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(edit).not.toHaveBeenCalled();
  expect(field().textContent).toBe('/agent:other now and more');

  await press('Enter');
  await press('Enter');
  answer();
  await until(() => thread.queued[1]?.text === '/agent:other now and more');
  expect(edit).toHaveBeenCalledTimes(1);
  expect(waiting()[0]).toEqual(['first', 'queued']);
});

test('a message moved between the moments still shows when it was sent', async () => {
  const { thread, click } = await busy();
  const sent = thread.queued[0]!.at;
  expect(sent).toBeDefined();
  await new Promise((resolve) => setTimeout(resolve, 5));
  await click('call');
  await until(() => thread.queued[0]?.state === 'forced');
  await click('turn');
  await until(() => thread.queued[0]?.state === 'queued');
  await click('now');
  const read = () => thread.items.find((item) => item.kind === 'message' && item.text === 'first');
  await until(() => read() !== undefined);
  expect(read()).toMatchObject({ sentAt: sent });
});
