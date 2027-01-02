// @vitest-environment happy-dom
import {
  type Client,
  ERROR_CODES,
  memoryTransportPair,
  type PendingItem,
  ProtocolError,
  type Transport,
} from '@rucher/protocol';
import settingsListGlobal from '@rucher/protocol/fixtures/settings.list.global.json' with { type: 'json' };
import { createApp, h, nextTick, reactive } from 'vue';
import { afterEach, describe, expect, test, vi } from 'vite-plus/test';
import { LONG } from '../../system/tests/patience.ts';
import { createChat } from '../src/chat/store.ts';
import { queueOf } from '../src/chat/thread.ts';
import { createEarly, type EarlyState } from '../src/desk/early.ts';
import { createJobDone, emptyJobDone, jobKey } from '../src/desk/job-done.ts';
import Permissions from '../src/desk/Permissions.vue';
import { createDesk } from '../src/desk/store.ts';
import ItemDock from '../src/item/ItemDock.vue';
import { createSeries } from '../src/item/store.ts';
import { serveMock } from '../src/mock/server.ts';
import { createPlanView } from '../src/modal/plan.ts';
import { createModal } from '../src/modal/store.ts';
import type { Platform } from '../src/platform/index.ts';
import { createSettings } from '../src/settings/store.ts';
import Tree from '../src/tree/Tree.vue';
import { treeOf } from '../src/tree/tree.ts';
import { menu } from '../src/ui/menu.ts';
import { createVim } from '../src/ui/vim.ts';
import { createLayout } from '../src/layout/layout.ts';
import { createTimes } from '../src/chat/times.ts';
import { fakeEarly } from './fake-early.ts';

// Whether the server had the request when the connection was lost.
const CUTS = [
  ['before the server had it', false],
  ['after the server had it', true],
] as const;

const cut = () => new ProtocolError(ERROR_CODES.SERVER_UNAVAILABLE, 'Connection closed');

const cleanups: (() => void)[] = [];
afterEach(() => {
  cleanups.splice(0).forEach((cleanup) => cleanup());
  menu.close();
});

function mount(component: Parameters<typeof createApp>[0], props?: Record<string, unknown>) {
  const element = document.body.appendChild(document.createElement('div'));
  const app = createApp(component, props);
  app.mount(element);
  cleanups.push(() => {
    app.unmount();
    element.remove();
  });
  return element;
}

function held() {
  let resolve!: () => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<void>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

// One mock server behind connections that can be cut.
function cuttable(options?: Parameters<typeof serveMock>[3]) {
  const [server, mock] = memoryTransportPair();
  serveMock(mock, undefined, undefined, options);
  let deliver: (line: string) => void = () => {};
  let closed: () => void = () => {};
  const muted = new Set<number>();
  server.onLine((line) => {
    const { id } = JSON.parse(line) as { id?: number };
    if (id === undefined || !muted.delete(id)) deliver(line);
  });
  const holding = new Set<string>();
  const waiting: { id: number; line: string }[] = [];
  const platform: Platform = {
    id: 'web',
    connect() {
      const transport: Transport = {
        send(line) {
          const { id, method } = JSON.parse(line) as { id: number; method: string };
          if (holding.has(method)) waiting.push({ id, line });
          else server.send(line);
          return true;
        },
        onLine: (listener) => void (deliver = listener),
        onClose: (listener) => void (closed = () => listener()),
        close: () => {},
      };
      return Promise.resolve(transport);
    },
    startServer: () => Promise.resolve(),
    notify: () => {},
  };
  return {
    platform,
    holding,
    lose: async (had: boolean): Promise<void> => {
      await vi.waitFor(() => expect(waiting.length).toBeGreaterThan(0), LONG);
      for (const { id, line } of waiting.splice(0)) {
        if (!had) continue;
        muted.add(id);
        server.send(line);
      }
      await new Promise((resolve) => setTimeout(resolve, 20));
      holding.clear();
      deliver = () => {};
      closed();
    },
  };
}

async function sessionsApp(options?: Parameters<typeof serveMock>[3]) {
  const world = cuttable(options);
  const desk = createDesk(world.platform, { storage: undefined });
  await desk.start();
  cleanups.push(() => desk.stop());
  const element = mount({
    render: () => h(Tree, { desk, chat: createChat(), workspace: 'shop' }),
  });
  await nextTick();
  const session = (name: string) =>
    treeOf(desk.state)
      .find((item) => item.name === 'shop')!
      .sessions.find((item) => item.name === name)!;
  const row = (name: string) =>
    element.querySelector<HTMLElement>(`[data-testid="tree-session-${name}"]`)!;
  const items = (name: string) => {
    row(name).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true }));
    return menu.state.items;
  };
  const run = (name: string, id: string) => items(name).find((one) => one.id === id)!.run!();
  const past = element.querySelector<HTMLElement>('[data-testid="tree-group-past"]')!;
  if (past.getAttribute('aria-expanded') === 'false') past.querySelector('div')!.click();
  await nextTick();
  const back = () => vi.waitFor(() => expect(desk.state.connection).toBe('open'), LONG);
  return { ...world, desk, element, session, row, items, run, back };
}

test('the desk says a job is not done while the state read offers it', async () => {
  const { desk, holding, lose, back } = await sessionsApp({ liveJob: true });
  const offered = () =>
    desk.state
      .snapshot!.workspaces.flatMap((workspace) => workspace.sessions)
      .flatMap((session) => session.jobs.map((job) => ({ session: session.id, job })))
      .find((one) => one.job.can?.done);
  await vi.waitFor(() => expect(offered()).toBeDefined(), LONG);
  const ref = { session: offered()!.session, job: offered()!.job.id };
  holding.add('job.done');
  const declared = desk.jobDone.declare(ref, { busy: 'Marking as done…' });
  await lose(false);
  await back();
  expect(await declared).toBe('lost');
  expect(desk.state.jobDone.missing[jobKey(ref)]?.points).toEqual([
    { text: 'Connection lost: the job is not marked done' },
  ]);
});

describe.each(CUTS)('a connection lost %s', (_, had) => {
  test.each([
    ['pin', 'old-search', 'session.pin', 'not pinned'],
    ['unpin', 'old-search', 'session.unpin', 'not unpinned'],
    ['done', 'old-search', 'session.done', 'not marked done'],
    ['hide', 'old-search', 'session.hide', 'not hidden'],
  ])('says of a %s only what did not happen', async (action, name, method, words) => {
    const { desk, session, run, holding, lose, back } = await sessionsApp();
    const { id } = session(name);
    if (action === 'unpin') await desk.pinSession(id);
    if (action === 'done') await desk.resumeSession(id);
    await vi.waitFor(() => {
      expect(session(name).can[action as 'pin']).toBe(true);
    }, LONG);
    await nextTick();
    holding.add(method);
    run(name, action);
    await lose(had);
    await back();
    await vi.waitFor(() => expect(desk.state.early).toEqual({}), LONG);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(desk.state.error).toBe(had ? null : `Connection lost: ${words}`);
  });

  test('keeps the typed name of a rename that did not go', async () => {
    const { desk, element, session, run, holding, lose, back } = await sessionsApp();
    const field = () => element.querySelector<HTMLInputElement>('[data-testid="tree-rename"]')!;
    const press = (key: string) =>
      field().dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
    holding.add('session.rename');
    run('old-search', 'rename');
    await nextTick();
    field().value = 'basket';
    field().dispatchEvent(new Event('input'));
    press('Enter');
    await lose(had);
    await back();
    await vi.waitFor(() => expect(desk.state.early).toEqual({}), LONG);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(desk.state.error).toBe(had ? null : 'Connection lost: not renamed');
    expect(session(had ? 'basket' : 'old-search')).toBeDefined();
    if (had) return;
    run('old-search', 'rename');
    await nextTick();
    expect(field().value).toBe('basket');
    press('Escape');
    run('old-search', 'rename');
    await nextTick();
    expect(field().value).toBe('old-search');
  });

  test('offers in the menu what the pin shown allows', async () => {
    const { session, items, holding, lose, back, desk } = await sessionsApp();
    const pins = () =>
      items('old-search')
        .map((one) => one.id)
        .filter((id) => id === 'pin' || id === 'unpin');
    holding.add('session.pin');
    const pinned = desk.pinSession(session('old-search').id).catch(() => undefined);
    await nextTick();
    expect(pins()).toEqual(['unpin']);
    await lose(had);
    await back();
    await pinned;
    await nextTick();
    expect(pins()).toEqual([had ? 'unpin' : 'pin']);
  });

  test('says a job is not done while it is still offered', async () => {
    let offered = true;
    const state = reactive(emptyJobDone());
    const early = fakeEarly();
    const ref = { session: 's', job: 1 };
    const jobDone = createJobDone(
      state,
      async () => {
        offered = !had;
        throw cut();
      },
      early,
      () => offered,
    );
    jobDone.start(ref);
    expect(await jobDone.declare(ref, { busy: 'Marking as done…' })).toBe('lost');
    expect(state.open).toBeNull();
    expect(state.missing[jobKey(ref)]?.points).toEqual(
      had ? undefined : [{ text: 'Connection lost: the job is not marked done' }],
    );
    expect(early.state).toEqual({});
  });

  function plan() {
    const write = held();
    let model: string | null = null;
    let version = 1;
    let connected = true;
    const sent: string[] = [];
    const early = fakeEarly();
    const request = (async (method: string, params: { value: string | null }) => {
      if (!connected) throw new Error('Not connected to a Rucher server');
      sent.push(method);
      if (method === 'questions.list') return { questions: [] };
      if (method === 'plan.stepChoices') {
        return { fields: [{ field: 'model', label: 'Model', value: model, choices: [] }] };
      }
      if (method === 'plan.show') {
        return {
          version,
          author: version === 1 ? 'agent' : 'human',
          content: `text ${version}`,
          frozen: false,
          stepEdit: {},
          versions: [{ n: version, author: 'agent', at: '' }],
        };
      }
      if (method === 'plan.setStep') {
        await write.promise.catch((error) => {
          connected = false;
          setTimeout(() => (connected = true));
          if (had) {
            model = params.value;
            version = 2;
          }
          throw error;
        });
      }
      return {};
    }) as never;
    const desk = { early: { ...early }, request };
    // Reads are over once the connection is back.
    const slow = createEarly({
      state: early.state,
      online: () => connected,
      read: () =>
        void setTimeout(() => {
          slow.reading('state')();
          slow.reading('sessions')();
        }, 5),
    });
    desk.early = slow;
    const view = createPlanView(desk, createModal(undefined, {}), 's', 'cart');
    return { view, write, sent };
  }

  test('holds an approval only when the step change is not there', async () => {
    const { view, write, sent } = plan();
    await view.load();
    await view.choose('s1');
    const changed = view.setStep('s1', 'model', 'opus');
    const approved = view.answer('item', 'approve');
    write.reject(cut());
    await Promise.all([changed, approved]);
    expect(sent.includes('pending.reply')).toBe(had);
    expect(view.state.saveError).toBe(
      had ? null : 'Connection lost: the step change was not saved',
    );
    expect([view.state.error, view.state.updated]).toEqual([null, null]);
  });

  test('says one sentence of two step changes cut together', async () => {
    const { view, write } = plan();
    await view.load();
    await view.choose('s1');
    const first = view.setStep('s1', 'model', 'opus');
    const second = view.setStep('s1', 'model', 'haiku');
    const taken = view.settled()!;
    write.reject(cut());
    await Promise.all([first, second]);
    expect(await taken).toBe(false);
    expect(view.state.saveError).toBe('Connection lost: the step change was not saved');
    expect(view.state.error).toBeNull();
  });

  test('says of a setting only that it was not saved', async () => {
    const page = structuredClone(settingsListGlobal.response.result) as unknown as {
      settings: { key: string; value: unknown; typed: string | null }[];
    };
    const row = page.settings.find((one) => one.key === 'apply.check')!;
    const write = held();
    const client = () => {
      const one = {
        isClosed: false,
        on: () => () => {},
        async request(method: string, params: { value: string }) {
          if (method === 'settings.list') return structuredClone(page);
          if (method !== 'settings.set') return { files: [], kinds: [], presets: [] };
          await write.promise.catch((error) => {
            one.isClosed = true;
            if (had) row.value = row.typed = params.value;
            throw error;
          });
          return {};
        },
      };
      return one as unknown as Client;
    };
    const storage = { getItem: () => null, setItem: () => {} } as unknown as Storage;
    const settings = createSettings({
      vim: createVim(storage),
      layout: createLayout(storage),
      times: createTimes(storage),
    });
    settings.attach(client());
    await settings.show();
    await settings.setCategory('general');
    const saved = settings.change('apply.check', 'typed');
    write.reject(cut());
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(settings.refusal('apply.check')).toBeUndefined();
    settings.attach(client());
    expect(await saved).toBe(had);
    const words = had ? undefined : 'Connection lost: not saved';
    expect(settings.refusal('apply.check')).toBe(words);
    expect(settings.state.error).toBe(words ?? null);
    expect(settings.state.message).toBe('');
  });

  test('says on a queued row that it was not removed', async () => {
    const chat = createChat();
    const main = { session: 's', agent: null };
    const row = { messageId: 'q1', text: 'first', at: '', state: 'queued' };
    let listed = true;
    const withdrawal = held();
    const connect = () => {
      const listeners = new Map<string, (payload: unknown) => void>();
      const client = {
        isClosed: false,
        on: (event: string, listener: (payload: unknown) => void) => listeners.set(event, listener),
        async request(method: string) {
          if (method === 'chat.history') {
            return { messages: [], start: 0, total: 0, queued: listed ? [{ ...row }] : [] };
          }
          await withdrawal.promise.catch((error) => {
            client.isClosed = true;
            listed = !had;
            throw error;
          });
          return {};
        },
      };
      chat.attach(client as unknown as Client);
      return listeners;
    };
    const queue = () => queueOf(chat.thread(main)).map((one) => [one.text, one.words]);
    const listeners = connect();
    await chat.open(main);
    listeners.get('chat.queued')!({ session: 's', ...row });
    const withdrawn = chat.withdraw(main, 'q1');
    withdrawal.reject(cut());
    expect(await withdrawn).toBe('unanswered');
    expect(queue()).toEqual([['first', 'Checking…']]);
    connect();
    await vi.waitFor(
      () => expect(queue()).toEqual(had ? [] : [['first', 'Connection lost: not removed']]),
      LONG,
    );
    expect(chat.thread(main).items).toEqual([]);
  });

  test('keeps the focus by the permission cancelled', async () => {
    const permissions = reactive([
      { id: 1, acts: ['commit'], words: 'go' },
      { id: 2, acts: ['push'], words: 'go' },
    ]);
    const request = held();
    const state = reactive<EarlyState>({});
    const early = createEarly({
      state,
      online: () => true,
      read: () =>
        queueMicrotask(() => {
          early.reading('state')();
          early.reading('sessions')();
        }),
    });
    const desk = {
      state: { early: state },
      cancelPermission: (session: string, id: number) =>
        early.sendOrSay(
          `${session}/grant:${id}`,
          { type: 'leaves' },
          () => request.promise,
          () => permissions.some((one) => one.id === id),
        ),
    };
    const element = mount(Permissions, { desk, session: 's', permissions });
    const button = (id: number) =>
      element.querySelector<HTMLElement>(`[data-testid="permission-${id}"] button`);
    button(1)!.focus();
    button(1)!.click();
    await vi.waitFor(() => expect(document.activeElement).toBe(button(2)), LONG);
    if (had) permissions.shift();
    request.reject(cut());
    await vi.waitFor(() => expect(state).toEqual(had ? {} : expect.anything()), LONG);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(document.activeElement).toBe(button(had ? 2 : 1));
  });

  test('says a discussion is opening, then only whether it did not', async () => {
    const discuss = {
      id: 'discuss',
      label: 'Discuss',
      recommended: true,
      role: 'discuss' as const,
      turn: false,
      ask: [],
      effect: { type: 'stays' as const },
    };
    const item: PendingItem = {
      id: 'a',
      type: 'question',
      author: 'agent',
      agent: 'cart',
      job: null,
      title: 'cart asks',
      text: 'a',
      note: null,
      options: [discuss],
      freeText: null,
      detail: null,
      at: '2026-12-02T00:00:00.000Z',
    };
    let listed = item;
    const request = held();
    const early = fakeEarly();
    const series = createSeries({
      desk: {
        request: (async () => {
          await request.promise;
          return {};
        }) as never,
        refresh: () => Promise.resolve(),
        early,
      },
      chat: { keepUnsent: async () => {} },
      items: () => [listed],
    });
    series.open('s');
    const element = mount(
      {
        render: () =>
          h(ItemDock, {
            desk: { state: { runners: [], snapshot: null, early: early.state } } as never,
            chat: createChat(),
            series,
            session: 's',
            item: series.state.item!,
          }),
      },
      {},
    );
    await nextTick();
    series.state.armedAt = 0;
    const doing = () => element.querySelector('[data-testid="item-doing"]')?.textContent;
    element.querySelector<HTMLElement>('[data-testid="option-discuss"]')!.click();
    await nextTick();
    expect(doing()).toBe('Opening…');
    if (had) listed = { ...item, thread: { id: 't' } } as unknown as PendingItem;
    request.reject(cut());
    await vi.waitFor(() => expect(series.state.busy).toBe(false), LONG);
    await nextTick();
    expect(doing()).toBeUndefined();
    expect(series.state.error).toBe(had ? null : 'Connection lost: the discussion did not open');
  });
});
