import { createSSRApp } from 'vue';
import { renderToString } from 'vue/server-renderer';
import { expect, test } from 'vite-plus/test';
import { memoryTransportPair } from '@rucher/protocol';
import { createChat } from '../src/chat/store.ts';
import { createDesk } from '../src/desk/store.ts';
import { droppedEdit, lineDiff } from '../src/modal/diff.ts';
import Modal from '../src/modal/Modal.vue';
import { fakeEarly } from './fake-early.ts';
import { coveredRun, createPlanView } from '../src/modal/plan.ts';
import { createModal } from '../src/modal/store.ts';
import { serveMock } from '../src/mock/server.ts';
import type { Platform } from '../src/platform/index.ts';

function storage() {
  const data = new Map<string, string>();
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => void data.set(key, value),
    removeItem: (key: string) => void data.delete(key),
    key: (index: number) => [...data.keys()][index] ?? null,
    get length() {
      return data.size;
    },
  };
}

type Author = 'agent' | 'supervisor' | 'session';

// A server holding a plan's versions, refusing a save over an old one.
function planServer(first: string) {
  const versions = [{ n: 1, author: 'agent' as Author, content: first }];
  let failure: Error | null = null;
  let during: (() => void) | null = null;
  const add = (author: Author, content: string) =>
    versions.push({ n: versions.length + 1, author, content });
  const desk = {
    request: (async (method: string, params: Record<string, unknown>) => {
      if (method === 'questions.list') return { questions: [] };
      if (method === 'plan.show') {
        const shown = versions[((params.version as number) ?? versions.length) - 1]!;
        return {
          version: shown.n,
          author: shown.author,
          content: shown.content,
          frozen: false,
          versions: versions.map(({ n, author }) => ({ n, author, at: '' })),
        };
      }
      if (failure) throw failure;
      during?.();
      const latest = versions.at(-1)!;
      if (params.base !== latest.n) {
        throw Object.assign(new Error('The plan changed'), {
          data: { code: 'PLAN_CHANGED', version: latest.n, content: latest.content },
        });
      }
      add('supervisor', params.content as string);
      return { version: versions.length };
    }) as never,
  };
  return {
    desk: { ...desk, early: fakeEarly() },
    versions,
    add,
    fail: (error: Error | null) => (failure = error),
    during: (action: (() => void) | null) => (during = action),
  };
}

async function editing(first = 'one\ntwo') {
  const server = planServer(first);
  const kept = storage();
  const modal = createModal(kept);
  const view = createPlanView(server.desk, modal, 's1', 'cart');
  await view.load();
  view.start();
  return { server, modal, view, kept };
}

test('a diff names the lines added and removed', () => {
  expect(lineDiff('a\nb\nc', 'a\nc\nd')).toEqual({ added: ['d'], removed: ['b'] });
  expect(lineDiff('a\n', 'a')).toEqual({ added: [], removed: [] });
});

test('an edit is dropped where its lines are gone, or what it removed is back', () => {
  expect(droppedEdit('a\nold\nb', 'a\nb\nmine', 'a\nold\nb\nmore')).toEqual({
    added: ['mine'],
    removed: ['old'],
  });
  expect(droppedEdit('a\nb', 'a\nb\nmine', 'mine\na\nb')).toEqual({ added: [], removed: [] });
});

test('only a version of the agent over an edit can have covered it', () => {
  const versions = (...authors: Author[]) =>
    authors.map((author, index) => ({ n: index + 1, author, at: '' }));
  expect(coveredRun(versions('agent'))).toBeNull();
  expect(coveredRun(versions('agent', 'supervisor'))).toBeNull();
  expect(coveredRun(versions('agent', 'session', 'supervisor', 'agent'))).toEqual({
    from: 1,
    edit: 3,
  });
});

test('a refused save keeps the text, shows the newer version, then saves over it', async () => {
  const { server, view } = await editing();
  view.write('one\ntwo\nmine');
  server.add('agent', 'one\nredone');
  await view.save();
  expect(view.edit()).toMatchObject({
    text: 'one\ntwo\nmine',
    base: 2,
    refused: { version: 2, content: 'one\nredone' },
  });
  expect(view.state.saveError).toBe('The plan changed');
  await view.save();
  expect(view.edit()).toBeUndefined();
  expect(server.versions.at(-1)!.content).toBe('one\ntwo\nmine');
});

test('a text is kept when the connection is cut, the modal closes or the app reloads', async () => {
  const { server, modal, view, kept } = await editing();
  view.write('mine');
  server.fail(new Error('Not connected to a Rucher server'));
  await view.save();
  expect(view.edit()?.text).toBe('mine');
  expect(view.state.saveError).toBe('Not connected to a Rucher server');
  server.fail(null);
  await view.load();
  expect(view.state.saveError).toBe('Not connected to a Rucher server');

  modal.open({ type: 'plan', session: 's1', agent: 'cart' });
  modal.close();
  expect(modal.unsaved('s1')?.agent).toBe('cart');
  expect(modal.unsaved('s2')).toBeUndefined();
  expect(createModal(kept).state.edits['s1/cart']?.text).toBe('mine');
});

test('what is typed during a save stays in the editor', async () => {
  const { server, view } = await editing();
  view.write('first');
  server.during(() => view.write('first and more'));
  await view.save();
  expect(view.edit()).toMatchObject({ text: 'first and more', original: 'first', base: 2 });
});

test('Esc warns on a changed text, then discards it, one layer at a time', async () => {
  const { view } = await editing();
  view.write('mine');
  expect([view.escape(), view.state.leaving, view.edit()?.text]).toEqual([true, true, 'mine']);
  view.write('mine!');
  expect(view.state.leaving).toBe(false);
  view.escape();
  expect(view.escape()).toBe(true);
  expect(view.edit()).toBeUndefined();
  expect(view.escape()).toBe(false);
});

test('a window writes only the edit it changed, so another window keeps its own', async () => {
  const kept = storage();
  const planFor = async (agent: string) => {
    const modal = createModal(kept);
    const view = createPlanView(planServer('one').desk, modal, 's1', agent);
    await view.load();
    view.start();
    return view;
  };
  const first = await planFor('cart');
  const second = await planFor('stock');
  first.write('mine');
  second.write('other');
  second.discard();
  expect(createModal(kept).state.edits).toMatchObject({ 's1/cart': { text: 'mine' } });
  first.write('mine!');
  expect(Object.keys(createModal(kept).state.edits)).toEqual(['s1/cart']);
});

// Two windows on one storage: each hears what the other stores, as browsers do.
function windows() {
  const data = storage();
  const listeners: ((event: StorageEvent) => void)[] = [];
  return () => {
    const own = listeners.length;
    const tell = (key: string, newValue: string | null) =>
      listeners.forEach((listener, at) => {
        if (at !== own) listener({ key, newValue } as StorageEvent);
      });
    return createModal(
      {
        getItem: data.getItem,
        key: data.key,
        get length() {
          return data.length;
        },
        setItem: (key, value) => {
          data.setItem(key, value);
          tell(key, value);
        },
        removeItem: (key) => {
          data.removeItem(key);
          tell(key, null);
        },
      },
      { addEventListener: (_, listener) => void listeners.push(listener) },
    );
  };
}

const edit = (text: string) => ({
  session: 's1',
  agent: 'cart',
  text,
  base: 1,
  original: 'one',
});

test("another window's unsaved edit holds the approval until it is saved or discarded", () => {
  const open = windows();
  const [first, second] = [open(), open()];
  second.state.edits['s1/cart'] = edit('one');
  first.state.edits['s1/cart'] = edit('theirs');
  expect(second.pending('s1', 'cart')).toBe('elsewhere');
  expect(second.state.edits['s1/cart']?.text).toBe('one');
  delete first.state.edits['s1/cart'];
  expect(second.pending('s1', 'cart')).toBeUndefined();
});

test('an edit a closed window left is opened and discarded here', () => {
  const open = windows();
  const [first, second] = [open(), open()];
  first.state.edits['s1/cart'] = edit('left');
  second.takeOver('s1', 'cart');
  expect(second.pending('s1', 'cart')).toBe('here');
  expect(second.state.edits['s1/cart']?.text).toBe('left');
  delete second.state.edits['s1/cart'];
  expect(open().state.edits).toEqual({});

  first.state.edits['s1/cart'] = edit('left again');
  const later = open();
  expect(later.pending('s1', 'cart')).toBe('here');
  delete first.state.edits['s1/cart'];
  expect([later.pending('s1', 'cart'), later.state.edits['s1/cart']]).toEqual([
    undefined,
    undefined,
  ]);
});

test('a hand-in over an edit is said with what it dropped, which opens beside the rework', async () => {
  const { server, view } = await editing();
  view.write('one\ntwo\nexpire after a day');
  await view.save();
  expect(view.state.edited).toMatchObject({
    author: 'supervisor',
    lines: { added: ['expire after a day'], removed: [] },
  });
  server.add('agent', 'one\nredone');
  await view.load();
  expect(view.state.dropped).toMatchObject({
    version: 2,
    lines: { added: ['expire after a day'], removed: [] },
  });
  view.restore();
  expect(view.edit()).toMatchObject({
    text: 'one\ntwo\nexpire after a day',
    base: 3,
    refused: { version: 3, content: 'one\nredone' },
    restored: true,
  });
});

test("an agent's thread opens read-only, with no field to write to it", async () => {
  const platform: Platform = {
    id: 'web',
    connect() {
      const [client, server] = memoryTransportPair();
      serveMock(server);
      return Promise.resolve(client);
    },
    startServer: () => Promise.resolve(),
    notify: () => {},
  };
  const chat = createChat();
  const desk = createDesk(platform, { attach: chat.attach });
  await desk.start();
  const session = desk.state.snapshot!.workspaces[0]!.sessions[0]!.id;
  const modal = createModal(storage());
  modal.open({ type: 'thread', session, agent: 'redis-plan' });
  const html = await renderToString(createSSRApp(Modal, { desk, chat, modal }));
  desk.stop();
  expect(html).toContain('Agent redis-plan · read-only');
  expect(html).toContain('To write to it: @redis-plan in the session');
  expect(html).not.toContain('data-testid="composer"');
  expect(desk.state.selected?.agent).toBeNull();
});
