// @vitest-environment happy-dom
import { createApp, h, nextTick, reactive } from 'vue';
import { afterEach, expect, test, vi } from 'vite-plus/test';
import { encodeLine, memoryTransportPair, type MethodResult, notification } from '@rucher/protocol';
import snapshotFixture from '@rucher/protocol/fixtures/state.snapshot.json' with { type: 'json' };
import ComposerPane from '../src/chat/ComposerPane.vue';
import { createChat } from '../src/chat/store.ts';
import { createDesk } from '../src/desk/store.ts';
import { createLauncher } from '../src/launch/store.ts';
import { serveMock } from '../src/mock/server.ts';
import { createReferences } from '../src/references/store.ts';
import { treeOf } from '../src/tree/tree.ts';
import { vimStore } from '../src/ui/vim.ts';

const TEXT = 'Run the tests again';
const SESSION = snapshotFixture.response.result.runners[0]!.session;

const cleanups: (() => void)[] = [];
afterEach(() => cleanups.splice(0).forEach((cleanup) => cleanup()));

async function show({ agent = null as string | null, vim = false } = {}) {
  const snapshot = structuredClone(
    snapshotFixture.response.result,
  ) as MethodResult<'state.snapshot'>;
  // The session's own runner, idle: the fixtures only have runners that ask something.
  const { agent: _, ...other } = snapshot.runners[0]!;
  const main: (typeof snapshot.runners)[number] = { ...other, session: SESSION, permissions: [] };
  snapshot.runners = [main];
  const [client, server] = memoryTransportPair();
  serveMock(server, snapshot);
  const desk = createDesk({
    id: 'web',
    connect: () => Promise.resolve(client),
    startServer: () => Promise.resolve(),
    notify: () => {},
  });
  const chat = createChat();
  const sent = vi.spyOn(chat, 'submit').mockResolvedValue('sent');
  await desk.start();
  if (vimStore.on !== vim) vimStore.toggle();
  const session = treeOf(desk.state)
    .flatMap((workspace) => workspace.sessions)
    .find((item) => item.id === SESSION)!;
  const props = reactive({
    itemOpen: false,
    guarded: () => false as boolean,
    target: { session: SESSION, agent },
  });
  const host = document.body.appendChild(document.createElement('div'));
  const app = createApp({
    render: () =>
      h(ComposerPane, {
        desk,
        chat,
        launcher: createLauncher(),
        references: createReferences(),
        session: { ...session, can: { ...session.can, message: true, takeOver: false } },
        thread: undefined,
        targetName: 'cache',
        recipient: 'cache',
        interactive: false,
        served: true,
        running: false,
        attach: () => Promise.resolve(),
        ...props,
      }),
  });
  app.mount(host);
  cleanups.push(() => {
    app.unmount();
    host.remove();
    desk.stop();
    if (vimStore.on) vimStore.toggle();
  });

  const find = (id: string) => host.querySelector<HTMLElement>(`[data-testid="${id}"]`);
  const field = () => find('composer')!;
  const settle = async () => {
    await new Promise((resolve) => setTimeout(resolve, 20));
    await nextTick();
  };
  // What the server says, both as an event and in the next snapshot.
  const propose = async (text: string | null) => {
    if (text === null) delete main.suggestion;
    else main.suggestion = text;
    server.send(encodeLine(notification('prompt.suggestion', { session: SESSION, text })));
    await settle();
  };
  const press = async (key: string, over: KeyboardEventInit = {}) => {
    const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...over });
    field().dispatchEvent(event);
    await settle();
    return event;
  };
  await settle();
  return {
    props,
    chat,
    sent,
    propose,
    press,
    settle,
    field,
    find,
    grey: () => host.querySelector('.cm-placeholder')?.textContent,
    announced: () => find('suggestion-announced')!.textContent!.trim(),
  };
}

test('a suggestion shows in grey in the empty field and is told once to a screen reader', async () => {
  const view = await show();
  await view.propose(TEXT);
  expect(view.grey()).toBe(TEXT);
  expect(view.chat.field.text).toBe('');
  expect(view.announced()).toBe(`Suggested message: ${TEXT} Tab takes it.`);
});

test('Enter and Ctrl+Enter send nothing while it is grey', async () => {
  const view = await show();
  await view.propose(TEXT);
  await view.press('Enter');
  view.field().closest('form')!.dispatchEvent(new CustomEvent('steer'));
  await view.settle();
  expect(view.sent.mock.calls.map(([, input]) => input).filter(Boolean)).toEqual([]);
  expect(view.grey()).toBe(TEXT);
});

test('Tab writes it in the field as normal text, then Enter sends it', async () => {
  for (const vim of [false, true]) {
    const view = await show({ vim });
    await view.propose(TEXT);
    const tab = await view.press('Tab');
    expect(tab.defaultPrevented).toBe(true);
    expect(view.chat.field.text).toBe(TEXT);
    expect(view.field().textContent).toBe(TEXT);
    expect(view.sent).not.toHaveBeenCalled();
    await view.press('Enter');
    expect(view.sent.mock.calls.map(([, input]) => input)).toEqual([TEXT]);
    cleanups.splice(0).forEach((cleanup) => cleanup());
  }
});

test('in vim normal mode Tab takes it too', async () => {
  const view = await show({ vim: true });
  await view.propose(TEXT);
  await view.press('Escape', { keyCode: 27 });
  // Normal mode: a letter is a command, not text.
  await view.press('x', { keyCode: 88 });
  await view.press('Tab');
  expect(view.chat.field.text).toBe(TEXT);
});

test('the hint takes it by mouse', async () => {
  const view = await show();
  await view.propose(TEXT);
  view.find('take-suggestion')!.click();
  await view.settle();
  expect(view.chat.field.text).toBe(TEXT);
  expect(view.find('take-suggestion')).toBeNull();
});

test('Tab keeps its meaning without a suggestion, and with Shift', async () => {
  const view = await show();
  expect((await view.press('Tab')).defaultPrevented).toBe(false);
  await view.propose(TEXT);
  expect((await view.press('Tab', { shiftKey: true })).defaultPrevented).toBe(false);
  expect(view.chat.field.text).toBe('');
});

test('typing clears it for good, until the server proposes again', async () => {
  const view = await show();
  await view.propose(TEXT);
  view.chat.field.text = 'n';
  await view.settle();
  expect(view.grey()).toBeUndefined();
  view.chat.field.text = '';
  await view.settle();
  expect(view.grey()).not.toBe(TEXT);
  expect((await view.press('Tab')).defaultPrevented).toBe(false);
  await view.propose(null);
  await view.propose(TEXT);
  expect(view.grey()).toBe(TEXT);
});

test('it goes away when the server withdraws it', async () => {
  const view = await show();
  await view.propose(TEXT);
  await view.propose(null);
  expect(view.grey()).not.toBe(TEXT);
  expect(view.announced()).toBe('');
});

test('an open item takes it away, Tab included', async () => {
  const view = await show();
  await view.propose(TEXT);
  view.props.itemOpen = true;
  await view.settle();
  expect(view.grey()).not.toBe(TEXT);
  expect(view.announced()).toBe('');
  await view.press('Tab');
  expect(view.chat.field.text).toBe('');
});

test('another session does not show it', async () => {
  const view = await show();
  await view.propose(TEXT);
  view.props.target = { session: 'docs', agent: null };
  await view.settle();
  expect(view.grey()).not.toBe(TEXT);
  view.props.target = { session: SESSION, agent: null };
  await view.settle();
  expect(view.grey()).toBe(TEXT);
});

test("an agent's thread never shows it", async () => {
  const view = await show({ agent: 'redis' });
  await view.propose(TEXT);
  expect(view.grey()).not.toBe(TEXT);
  expect(view.find('take-suggestion')).toBeNull();
});

test('one that came while typing does not show once the message leaves', async () => {
  const view = await show();
  view.sent.mockImplementation((_from, _input, submission) => {
    submission.beforeSend?.();
    return Promise.resolve('sent');
  });
  view.chat.field.text = 'My own words';
  await view.settle();
  await view.propose(TEXT);
  await view.press('Enter');
  expect(view.sent).toHaveBeenCalled();
  expect(view.chat.field.text).toBe('');
  expect(view.grey()).not.toBe(TEXT);
});

test('a second press right after the last answer neither sends nor types', async () => {
  for (const vim of [false, true]) {
    const view = await show({ vim });
    await view.propose(TEXT);
    await view.press('Tab');
    let guarded = true;
    view.props.guarded = () => guarded;
    await view.settle();
    const sent = () => view.sent.mock.calls.map(([, input]) => input).filter(Boolean);
    const presses = [await view.press('Enter'), await view.press('Enter'), await view.press('2')];
    view.field().closest('form')!.dispatchEvent(new CustomEvent('steer'));
    await view.settle();
    expect(presses.map((event) => event.defaultPrevented)).toEqual([true, true, true]);
    expect([sent(), view.chat.field.text]).toEqual([[], TEXT]);
    guarded = false;
    await view.press('Enter');
    expect(sent()).toEqual([TEXT]);
  }
});
