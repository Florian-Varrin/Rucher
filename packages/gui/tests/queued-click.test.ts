// @vitest-environment happy-dom
import { createApp, h, nextTick, type ShallowRef, shallowRef } from 'vue';
import { afterEach, expect, test, vi } from 'vite-plus/test';
import { memoryTransportPair } from '@rucher/protocol';
import ComposerPane from '../src/chat/ComposerPane.vue';
import { COMMANDS, type CommandHost } from '../src/shell/commands.ts';
import type { Registry } from '../src/shell/actions.ts';
import { host as commandHost } from './command-host.ts';
import { createChat, threadKey } from '../src/chat/store.ts';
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
async function busy(
  actions?: Registry<CommandHost>,
  on: Platform = platform,
  shown?: ShallowRef<{ session: string; agent: string | null } | undefined>,
) {
  const chat = createChat();
  const desk = createDesk(on, { attach: chat.attach });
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
        target: shown?.value ?? target,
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
  return { chat, target, thread, host, button, pressed, field, waiting, click };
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
  thread.queued[1]!.imageCount = 1;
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
  const { thread, button, field } = await busy();
  thread.queued[0]!.imageCount = 1;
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
  thread.queued[1]!.imageCount = 1;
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

function keys(field: () => HTMLElement) {
  return async (key: string) => {
    field().dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
    await nextTick();
  };
}

const image = { mediaType: 'image/png', data: 'aGk=' } as const;

test('with several, the up arrow selects and Enter takes the selected message back', async () => {
  const { chat, thread, field, waiting } = await busy();
  const press = keys(field);
  await press('ArrowUp');
  await press('ArrowUp');
  expect(chat.field.text).toBe('');
  await press('Enter');
  await until(() => chat.field.text === 'first');
  await until(() => thread.queued.length === 1);
  expect(waiting()).toEqual([['second', 'queued']]);
});

test('with one, the up arrow takes it back at once, images included', async () => {
  const { chat, thread, field, target } = await busy();
  await chat.withdraw(target, thread.queued[1]!.id);
  await until(() => thread.queued.length === 1);
  thread.queued[0]!.images = [image];
  thread.queued[0]!.imageCount = 1;
  await keys(field)('ArrowUp');
  await until(() => thread.queued.length === 0);
  await until(() => chat.field.images.length === 1);
  expect(chat.field.text).toContain('first');
  expect(chat.field.images[0]).toMatchObject(image);
});

test('a message taken back over a text written meanwhile goes to the drafts', async () => {
  const { chat, thread, field } = await busy();
  const press = keys(field);
  await press('ArrowUp');
  await press('Enter');
  chat.field.text = 'half written';
  await until(() => Object.values(chat.drafts.stacks).some((stack) => stack.length === 1));
  expect(chat.field.text).toBe('half written');
  expect(thread.queued).toHaveLength(1);
});

test('a message already read is not written in the field, and it says so', async () => {
  const { chat, field, host } = await busy();
  const withdraw = vi.spyOn(chat, 'withdraw').mockResolvedValue('kept');
  const press = keys(field);
  await press('ArrowUp');
  await press('Enter');
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(withdraw).toHaveBeenCalledTimes(1);
  expect(chat.field.text).toBe('');
  expect(host.textContent).toContain('could not be taken back');
});

test('a withdraw left unanswered keeps the message in the drafts, images included', async () => {
  let cut = () => {};
  const { chat, target, thread, host, field } = await busy(undefined, {
    ...platform,
    connect() {
      const [client, server] = memoryTransportPair();
      serveMock(server, undefined, 200);
      cut = () => server.close();
      return Promise.resolve(client);
    },
  });
  await chat.withdraw(target, thread.queued[1]!.id);
  await until(() => thread.queued.length === 1);
  thread.queued[0]!.images = [image];
  thread.queued[0]!.imageCount = 1;
  // Cut before the server reads the request, so that no answer comes back.
  const pressed = keys(field)('ArrowUp');
  cut();
  await pressed;
  const drafts = () => Object.values(chat.drafts.stacks).flat();
  await until(() => drafts().length === 1);
  expect(drafts()[0]!.text).toContain('first');
  expect(drafts()[0]!.images[0]).toMatchObject(image);
  expect(chat.field.text).toBe('');
  await until(() => host.textContent!.includes('may still be queued'));
});

// Holds the answer of the next withdraw until it is let through.
function holdWithdraw(chat: ReturnType<typeof createChat>) {
  const real = chat.withdraw.bind(chat);
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  const spy = vi.spyOn(chat, 'withdraw').mockImplementation(async (...args) => {
    const outcome = await real(...args);
    await held;
    return outcome;
  });
  return { spy, release: () => release() };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));
const save = (field: () => HTMLElement) =>
  field().dispatchEvent(new KeyboardEvent('keydown', { key: 's', ctrlKey: true, bubbles: true }));

test('a draft is not reopened while a message is being taken back', async () => {
  const { chat, target, field } = await busy();
  const key = threadKey(target);
  await chat.drafts.push(key, { text: 'a draft', images: [] });
  const withdraw = holdWithdraw(chat);
  const press = keys(field);
  await press('ArrowUp');
  await press('Enter');
  save(field);
  await settle();
  expect(chat.field.text).toBe('');
  withdraw.release();
  await until(() => chat.field.text === 'second');
  await settle();
  expect(chat.field.text).toBe('second');
  expect(chat.drafts.stacks[key]!.map((draft) => draft.text)).toEqual(['a draft']);
});

test('no message is taken back while a draft is being reopened', async () => {
  const { chat, target, thread, field } = await busy();
  await chat.drafts.push(threadKey(target), { text: 'a draft', images: [] });
  const withdraw = vi.spyOn(chat, 'withdraw');
  save(field);
  await keys(field)('ArrowUp');
  await keys(field)('Enter');
  await until(() => chat.field.text === 'a draft');
  expect(withdraw).not.toHaveBeenCalled();
  expect(thread.queued).toHaveLength(2);
});

test('a reopened draft does not overwrite what was written meanwhile', async () => {
  const { chat, target, field } = await busy();
  const key = threadKey(target);
  await chat.drafts.push(key, { text: 'a draft', images: [] });
  save(field);
  chat.field.text = 'half written';
  await settle();
  expect(chat.field.text).toBe('half written');
  expect(chat.drafts.stacks[key]!.map((draft) => draft.text)).toEqual(['a draft']);
});

test('a message taken back after leaving its conversation says where it is', async () => {
  const shown = shallowRef<{ session: string; agent: string | null }>();
  const { chat, target, host, field } = await busy(undefined, platform, shown);
  const withdraw = holdWithdraw(chat);
  const press = keys(field);
  await press('ArrowUp');
  await press('Enter');
  shown.value = { session: target.session, agent: 'other' };
  await nextTick();
  withdraw.release();
  await until(() => host.textContent!.includes('drafts of the conversation you left'));
  expect(chat.drafts.stacks[threadKey(target)]!.map((draft) => draft.text)).toEqual(['second']);
});
