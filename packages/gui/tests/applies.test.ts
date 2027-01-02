// @vitest-environment happy-dom
import { createApp, h, nextTick, ref } from 'vue';
import { afterEach, expect, test, vi } from 'vite-plus/test';
import {
  type ApplyEntry,
  type ApplyRepo,
  encodeLine,
  ERROR_CODES,
  memoryTransportPair,
  notification,
} from '@rucher/protocol';
import { createChat } from '../src/chat/store.ts';
import ApplyPanel from '../src/desk/ApplyPanel.vue';
import ApplyReports from '../src/desk/ApplyReports.vue';
import { createHold } from '../src/desk/hold.ts';
import JobsPanel from '../src/desk/JobsPanel.vue';
import { createDesk, type Desk } from '../src/desk/store.ts';
import { serveMock } from '../src/mock/server.ts';
import type { Platform } from '../src/platform/index.ts';
import { treeOf } from '../src/tree/tree.ts';

interface Call {
  method: string;
  params: Record<string, unknown>;
}

const cleanups: (() => void)[] = [];
afterEach(() => cleanups.splice(0).forEach((cleanup) => cleanup()));

// The mock server, with the applies answered here.
function fakeServer() {
  const server = {
    repos: [] as ApplyRepo[],
    calls: [] as Call[],
    // Held back, `apply.status` answers once this resolves.
    status: Promise.resolve(),
    // As many `apply.status` fail.
    failing: 0,
    answer: (_call: Call): object | Error | Promise<object | Error> => ({}),
    emit: (_line: string) => {},
    drop: () => {},
  };
  const platform: Platform = {
    id: 'web',
    connect() {
      const [client, mock] = memoryTransportPair();
      serveMock(mock);
      let deliver: (line: string) => void = () => {};
      server.emit = (line) => deliver(line.trimEnd());
      server.drop = () => mock.close();
      return Promise.resolve({
        ...client,
        onLine(listener) {
          deliver = listener;
          client.onLine(listener);
        },
        send(line) {
          const { id, method, params } = JSON.parse(line) as Call & { id: number };
          if (!method?.startsWith('apply.')) return client.send(line);
          let reply: object | Error | Promise<object | Error> = { repos: server.repos };
          let turn = server.status;
          if (method === 'apply.status' && server.failing > 0) {
            server.failing--;
            reply = new Error('apply.status timed out');
          }
          if (method !== 'apply.status') {
            server.calls.push({ method, params });
            reply = server.answer({ method, params });
            turn = Promise.resolve();
          }
          void turn
            .then(() => reply)
            .then((answer) => {
              const body =
                answer instanceof Error
                  ? { error: { code: ERROR_CODES.NOT_SUPPORTED, message: answer.message } }
                  : { result: answer };
              deliver(JSON.stringify({ jsonrpc: '2.0', id, ...body }));
            });
          return true;
        },
      });
    },
    startServer: () => Promise.resolve(),
    notify: () => {},
  };
  return { server, platform };
}

const API = '/home/me/shop-api';

function entry(id: number, agent: string, more: Partial<ApplyEntry> = {}): ApplyEntry {
  return {
    id,
    request: id,
    session: 'cache',
    agent,
    state: 'applied',
    commitsAll: true,
    repos: [{ repo: API, files: ['src/cache.ts', 'package.json'] }],
    ...more,
  };
}

const repo = (more: Partial<ApplyRepo> = {}): ApplyRepo => ({
  repo: API,
  lock: null,
  queue: [],
  stack: [],
  ...more,
});

const blocked = (more: Partial<ApplyEntry> = {}) =>
  entry(4, 'ttl', {
    state: 'blocked',
    blocked: [{ repo: API, cause: 'conflict', files: ['src/ttl.ts'], lines: ['@@ -1 +1 @@'] }],
    choices: ['send-back', 'apply-anyway', 'cancel'],
    ...more,
  });

const settle = async () => {
  for (let at = 0; at < 5; at++) await new Promise((resolve) => setTimeout(resolve, 0));
  await nextTick();
};

async function mount(repos: ApplyRepo[], render?: (desk: Desk) => ReturnType<typeof h>) {
  const { server, platform } = fakeServer();
  server.repos = repos;
  const desk = createDesk(platform, { storage: undefined });
  await desk.start();
  desk.select({ session: 'cache', agent: null });
  await settle();
  const element = document.createElement('div');
  document.body.append(element);
  let lost = 0;
  const hold = createHold();
  const session = ref('cache');
  const app = createApp({
    render: () =>
      render?.(desk) ?? [
        h(ApplyPanel, {
          key: session.value,
          desk,
          hold,
          session: session.value,
          onLost: () => lost++,
        }),
        h(ApplyReports, { key: `reports ${session.value}`, desk, hold, session: session.value }),
      ],
  });
  app.mount(element);
  cleanups.push(() => {
    hold.release();
    app.unmount();
    element.remove();
    desk.stop();
  });
  const find = (testid: string) => element.querySelector<HTMLElement>(`[data-testid="${testid}"]`);
  const press = async (testid: string) => {
    find(testid)!.focus();
    find(testid)!.click();
    await settle();
  };
  // A mouse click, where `press` is the keyboard's.
  const click = async (testid: string, at: number) => {
    find(testid)!.dispatchEvent(
      new MouseEvent('click', { bubbles: true, detail: 1, clientX: 10, clientY: at }),
    );
    await settle();
  };
  const move = async (at: number) => {
    window.dispatchEvent(new MouseEvent('pointermove', { clientX: 10, clientY: at }));
    await settle();
  };
  const show = async (next: string) => {
    session.value = next;
    await settle();
  };
  const reports = () =>
    [...element.querySelectorAll('[data-testid="apply-report"]')].map((one) => one.textContent);
  const changed = async (next: ApplyRepo[]) => {
    server.repos = next;
    server.emit(
      encodeLine(notification('apply.changed', { session: 'other', repo: next[0] ?? repo() })),
    );
    await settle();
  };
  const gestures = { press, click, move, show, reports, changed };
  return { element, server, desk, find, ...gestures, lost: () => lost };
}

test('nothing is shown while no repo holds anything', async () => {
  const { find } = await mount([repo()]);
  expect(find('applies')).toBeNull();
});

test('the apply under way and the queue say who each one waits for', async () => {
  const { find } = await mount([
    repo({
      lock: { operation: 'apply', writing: true, since: '2026-01-01T00:00:00Z', apply: 2 },
      queue: [
        entry(2, 'ttl', { state: 'applying' }),
        entry(3, 'cart', { state: 'queued', waitsFor: 'ttl' }),
        entry(5, 'docs', { state: 'queued', session: 'elsewhere' }),
      ],
    }),
  ]);
  expect(find('apply-lock')!.textContent).toContain('Applying…');
  expect(find('queued-2')!.textContent).toContain('applying');
  expect(find('queued-3')!.textContent).toContain('waits for ttl');
  expect(find('queued-5')!.textContent).toContain('docs (elsewhere)');
  expect(find('queued-3')!.querySelector('button')).toBeNull();
});

test('the stack is oldest first, with its flags, the files left out and both gestures', async () => {
  const { element, find, press, server } = await mount([
    repo({
      stack: [
        entry(1, 'redis', {
          flags: ['conflicts'],
          repos: [{ repo: API, files: ['a.ts'], unwritten: ['b.png'] }],
        }),
        entry(2, 'ttl', { flags: ['check-failed'] }),
      ],
    }),
  ]);
  const rows = [...element.querySelectorAll('ol > li')];
  expect(rows.map((row) => row.getAttribute('data-testid'))).toEqual(['stacked-1', 'stacked-2']);
  expect(find('stacked-1')!.textContent).toContain('conflict markers');
  expect(find('stacked-1')!.textContent).toContain('Left out: b.png');
  expect(find('stacked-2')!.textContent).toContain('check failed');

  await press('commit-2');
  await press('commit-all');
  expect(server.calls).toEqual([
    { method: 'apply.commit', params: { session: 'cache', id: 2 } },
    { method: 'apply.commit', params: { session: 'cache' } },
  ]);
});

test('Unapply asks first, names the files, and gives the focus back on cancel', async () => {
  const { find, press, server } = await mount([repo({ stack: [entry(1, 'redis')] })]);
  await press('unapply-1');
  const row = find('stacked-1')!;
  expect(row.textContent).toContain('src/cache.ts');
  expect(row.textContent).toContain('package.json');
  expect(server.calls).toEqual([]);
  const cancel = row.querySelector<HTMLElement>('[data-cancel]')!;
  expect(document.activeElement).toBe(cancel);
  cancel.click();
  await settle();
  expect(document.activeElement).toBe(find('unapply-1'));

  server.answer = () => ({ entry: entry(1, 'redis', { state: 'unapplied' }) });
  await press('unapply-1');
  await press('unapply-confirm-1');
  expect(server.calls).toEqual([
    { method: 'apply.unapply', params: { session: 'cache', agent: 'redis', id: 1 } },
  ]);
});

test('a refusal shows the sentence of the server', async () => {
  const { find, press, server } = await mount([repo({ stack: [entry(1, 'redis')] })]);
  server.answer = () => new Error('redis has no such apply to take back');
  await press('unapply-1');
  await press('unapply-confirm-1');
  expect(find('apply-report')!.textContent).toContain('redis has no such apply to take back');
});

test('what a commit left open stays said once the stack is empty', async () => {
  const { find, press, server } = await mount([repo({ stack: [entry(1, 'redis')] })]);
  server.answer = () => {
    server.repos = [];
    return { entries: [], kept: ['redis stays open: notes.md is in no commit'] };
  };
  await press('commit-1');
  expect(find('stacked-1')).toBeNull();
  expect(find('apply-report')!.textContent).toContain('notes.md is in no commit');
});

test('a blocked apply shows why and takes only the choices given', async () => {
  const { find, press, server } = await mount([repo({ queue: [blocked()] })]);
  const text = find('queued-4')!.textContent;
  expect(text).toContain('Conflict in shop-api');
  expect(text).toContain('src/ttl.ts');
  expect(text).toContain('@@ -1 +1 @@');
  expect(find('send-back-4')).not.toBeNull();
  expect(find('retry-4')).toBeNull();
  server.answer = () => ({ entry: blocked() });
  await press('apply-anyway-4');
  expect(server.calls).toEqual([
    {
      method: 'apply.resolve',
      params: { session: 'cache', agent: 'ttl', id: 4, choice: 'apply-anyway' },
    },
  ]);
});

test('an entry sent back says so, and a blocked one with no choice offers none', async () => {
  const { find } = await mount([
    repo({
      queue: [
        entry(6, 'gone', { state: 'sent-back', choices: ['cancel'] }),
        blocked({ choices: undefined }),
      ],
    }),
  ]);
  expect(find('queued-6')!.textContent).toContain('sent back');
  expect(find('cancel-6')).not.toBeNull();
  expect(find('queued-4')!.querySelector('button')).toBeNull();
  expect(find('queued-4')!.textContent).toContain('ttl works on it');
});

test('a sent back apply says who works on it, with no button', async () => {
  const { find, desk, changed } = await mount([repo()]);
  const session = desk.state.snapshot!.workspaces[0]!.sessions[0]!;
  session.agents.push(
    { name: 'ttl', status: 'apply', blockedOn: 'apply-ttl' } as (typeof session.agents)[number],
    { name: 'apply-ttl', status: 'running' } as (typeof session.agents)[number],
  );
  const sent = entry(4, 'ttl', { session: session.id, state: 'sent-back' });
  await changed([repo({ queue: [sent] })]);
  expect(find('queued-4')!.querySelector('button')).toBeNull();
  expect(find('queued-4')!.textContent).toContain('apply-ttl works on it');
  await changed([repo({ queue: [{ ...sent, choices: ['send-back', 'cancel'] }] })]);
  expect(find('queued-4')!.textContent).not.toContain('works on it');
  expect(find('send-back-4')).not.toBeNull();
});

test('a stopped agent is named beside the choices, and a put off one is not another', async () => {
  const { find, desk, changed } = await mount([repo()]);
  const session = desk.state.snapshot!.workspaces[0]!.sessions[0]!;
  session.agents.push(
    { name: 'ttl', status: 'answer', blockedOn: 'other' } as (typeof session.agents)[number],
    { name: 'other', status: 'running' } as (typeof session.agents)[number],
    {
      name: 'redis',
      status: 'running',
      stopped: true,
      state: 'paused',
    } as unknown as (typeof session.agents)[number],
  );
  const sent = { session: session.id, state: 'sent-back' as const };
  await changed([
    repo({
      queue: [entry(4, 'ttl', sent), entry(5, 'redis', { ...sent, choices: ['cancel'] })],
    }),
  ]);
  expect(find('queued-4')!.textContent).toContain('ttl waits for an answer');
  expect(find('queued-5')!.textContent).toContain('redis is paused');
  expect(find('cancel-5')).not.toBeNull();
});

test('a blocked apply its agent takes up says so and takes no late choice', async () => {
  const { find, click, move, changed, server } = await mount([repo({ queue: [blocked()] })]);
  expect(find('queued-4')!.textContent).not.toContain('works on it');
  // The pointer keeps the buttons on screen after their choices are gone.
  server.answer = () => ({ entry: blocked() });
  await click('apply-anyway-4', 100);
  await changed([repo({ queue: [blocked({ choices: undefined })] })]);
  expect(find('send-back-4')!.getAttribute('aria-disabled')).toBe('true');
  await click('send-back-4', 100);
  expect(server.calls).toHaveLength(1);
  await move(300);
  expect(find('queued-4')!.querySelector('button')).toBeNull();
  expect(find('queued-4')!.textContent).toContain('ttl works on it');
});

test('a choice on a block that gave way to another is not sent again', async () => {
  const { find, click, move, changed, server } = await mount([repo({ queue: [blocked()] })]);
  server.answer = () => ({ entry: blocked() });
  await click('apply-anyway-4', 100);
  const failed = [{ repo: API, cause: 'check' as const, files: [], lines: ['1 test failed'] }];
  await changed([repo({ queue: [blocked({ blocked: failed })] })]);
  expect(find('apply-anyway-4')!.getAttribute('aria-disabled')).toBe('true');
  await click('apply-anyway-4', 100);
  expect(server.calls).toHaveLength(1);
  await move(300);
  expect(find('queued-4')!.textContent).toContain('Check failed');
  await click('apply-anyway-4', 300);
  expect(server.calls).toHaveLength(2);
});

test('an agent that asks on a blocked apply is not said to work on it', async () => {
  const { find, desk, changed } = await mount([repo()]);
  const session = desk.state.snapshot!.workspaces[0]!.sessions[0]!;
  session.agents.push({ name: 'ttl', status: 'answer' } as (typeof session.agents)[number]);
  await changed([repo({ queue: [blocked({ session: session.id, choices: undefined })] })]);
  expect(find('queued-4')!.textContent).toContain('ttl waits for an answer');
  expect(find('queued-4')!.textContent).not.toContain('works on it');
});

test('what another window did shows, and the focus does not fall out', async () => {
  const stacked = repo({ stack: [entry(1, 'redis'), entry(2, 'ttl')] });
  const { find, changed, lost } = await mount([stacked]);
  find('commit-2')!.focus();
  await changed([repo({ stack: [entry(1, 'redis')] })]);
  expect(find('stacked-2')).toBeNull();
  expect(document.activeElement).toBe(find('applies'));
  await changed([repo()]);
  expect(find('applies')).toBeNull();
  expect(lost()).toBe(1);
});

test('a choice that moves its entry leaves the focus on the entry, not on a button', async () => {
  const { find, press, server } = await mount([repo({ queue: [blocked()] })]);
  server.answer = () => {
    server.repos = [repo({ stack: [entry(4, 'ttl', { flags: ['conflicts'] })] })];
    return { entry: blocked() };
  };
  await press('apply-anyway-4');
  expect(document.activeElement).toBe(find('stacked-4'));
});

test('a row that leaves keeps its room until the pointer moves, and takes no second click', async () => {
  const stack = [entry(1, 'redis'), entry(2, 'ttl'), entry(3, 'docs')];
  const { find, click, move, server } = await mount([repo({ stack })]);
  server.answer = () => {
    server.repos = [repo({ stack: [stack[0]!, stack[2]!] })];
    return { entries: [] };
  };
  await click('commit-2', 100);
  expect(find('stacked-2')!.classList).toContain('gone');
  await click('commit-2', 101);
  await click('commit-3', 102);
  expect(server.calls).toHaveLength(1);

  await move(104);
  expect(find('stacked-2')).not.toBeNull();
  await move(200);
  expect(find('stacked-2')).toBeNull();
  await click('commit-3', 200);
  expect(server.calls).toHaveLength(2);
});

test('a refusal is kept for its session, and another gesture does not wipe it', async () => {
  const stack = [entry(1, 'redis'), entry(2, 'ttl')];
  const { press, show, reports, server } = await mount([repo({ stack })]);
  server.answer = ({ params }) => (params.id === 1 ? new Error('a hook refused') : { entries: [] });
  await press('commit-1');
  await press('commit-2');
  expect(reports()).toEqual([expect.stringContaining('a hook refused')]);
  await show('elsewhere');
  expect(reports()).toEqual([]);
  await show('cache');
  expect(reports()).toEqual([expect.stringContaining('Commit redis')]);

  server.answer = () => ({ entries: [] });
  await press('commit-1');
  expect(reports()).toEqual([]);
});

test('Commit all is offered for what it takes, and the rest is marked', async () => {
  const dropped = entry(1, 'redis', { commitsAll: false });
  const { find, changed } = await mount([repo({ stack: [dropped] })]);
  expect(find('commit-all')!.classList).toContain('hidden');
  expect(find('stacked-1')!.textContent).toContain('not in Commit all');
  await changed([repo({ stack: [dropped, entry(2, 'ttl')] })]);
  expect(find('commit-all')!.classList).not.toContain('hidden');
  expect(find('stacked-2')!.textContent).not.toContain('not in Commit all');
});

test('a Commit all that goes away under the focus leaves it in the block', async () => {
  const dropped = entry(1, 'redis', { commitsAll: false });
  const { find, changed } = await mount([repo({ stack: [dropped, entry(2, 'ttl')] })]);
  find('commit-all')!.focus();
  await changed([repo({ stack: [dropped] })]);
  expect(find('commit-all')!.hasAttribute('disabled')).toBe(true);
  expect(document.activeElement).toBe(find('applies'));
});

test('the arrows pass a hidden Commit all and reach Dismiss, which keeps the focus in', async () => {
  const session = (desk: Desk) =>
    treeOf(desk.state)
      .flatMap((workspace) => workspace.sessions)
      .find((one) => one.name === 'cache')!;
  const { element, find, desk } = await mount([repo({ queue: [blocked()] })], (desk) =>
    h(JobsPanel, { desk, chat: createChat(), session: session(desk) }),
  );
  desk.select({ session: session(desk).id, agent: null });
  await settle();
  desk.state.applies.reports[session(desk).id] = [{ key: 'k', title: 'Commit ttl', lines: ['no'] }];
  await settle();
  const walked = [...element.querySelectorAll<HTMLElement>('button')];
  const before = walked[walked.indexOf(find('commit-all')!) - 1]!;
  const arrow = () =>
    document.activeElement!.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }),
    );
  before.focus();
  arrow();
  expect(document.activeElement).toBe(find('send-back-4'));
  const dismiss = element.querySelector<HTMLElement>('.reports button')!;
  for (let at = 0; at < 20 && document.activeElement !== dismiss; at++) arrow();
  expect(document.activeElement).toBe(dismiss);
  dismiss.click();
  await settle();
  expect(document.activeElement).toBe(find('jobs'));
});

test('the block is read again after a reconnect', async () => {
  const { find, server } = await mount([repo({ stack: [entry(1, 'redis')] })]);
  server.repos = [repo({ stack: [entry(7, 'late')] })];
  server.drop();
  await vi.waitFor(() => expect(find('stacked-7')).not.toBeNull(), { timeout: 5000 });
  expect(find('stacked-1')).toBeNull();
});

test('the arrows of the panel reach the applies', async () => {
  const session = (desk: Desk) =>
    treeOf(desk.state)
      .flatMap((workspace) => workspace.sessions)
      .find((one) => one.name === 'cache')!;
  const { element, find, desk } = await mount([repo({ stack: [entry(1, 'redis')] })], (desk) =>
    h(JobsPanel, { desk, chat: createChat(), session: session(desk) }),
  );
  desk.select({ session: session(desk).id, agent: null });
  await settle();
  const arrow = (key: string) =>
    document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
  find('commit-1')!.focus();
  arrow('ArrowDown');
  expect(document.activeElement).toBe(find('unapply-1'));
  find('stacked-1')!.focus();
  arrow('ArrowDown');
  expect(document.activeElement).toBe(find('commit-1'));
  find('stacked-1')!.focus();
  arrow('ArrowUp');
  expect(document.activeElement!.closest('.applies')).toBeNull();
  expect(document.activeElement!.matches('button.row')).toBe(true);
  expect(element.querySelector('[aria-label="Applies in shop-api"]')).not.toBeNull();
});

test('an agent applied twice shows once, with the files of both and one Commit', async () => {
  const { element, find, press, server } = await mount([
    repo({
      stack: [
        entry(20, 'redis', { owner: 7, repos: [{ repo: API, files: ['a.ts'] }] }),
        entry(21, 'redis', {
          owner: 7,
          repos: [{ repo: API, files: ['b.ts'] }],
          onItsOwn: 'after ttl',
        }),
      ],
    }),
  ]);
  expect(element.querySelectorAll('ol > li')).toHaveLength(1);
  expect(find('stacked-21')!.textContent).toContain('Commits by itself after ttl');

  await press('commit-21');
  await press('unapply-21');
  expect(find('unapply-question-21')).not.toBeNull();
  expect(find('stacked-21')!.textContent).toContain('a.ts');
  expect(find('stacked-21')!.textContent).toContain('b.ts');
  await press('unapply-confirm-21');
  expect(server.calls).toEqual([
    { method: 'apply.commit', params: { session: 'cache', id: 21 } },
    { method: 'apply.unapply', params: { session: 'cache', agent: 'redis' } },
  ]);
});

test("a repo goes by the server's label, in its title and in what blocks an apply", async () => {
  const { element, find } = await mount([
    repo({ label: 'shop-api on feature/carts', queue: [blocked()] }),
  ]);
  expect(element.querySelector('h3')!.textContent).toBe('shop-api on feature/carts');
  expect(find('queued-4')!.textContent).toContain('Conflict in shop-api on feature/carts');
});

function holding(server: ReturnType<typeof fakeServer>['server']) {
  let release!: (reply: object | Error) => void;
  server.answer = () => new Promise((resolve) => (release = resolve));
  return (reply: object | Error) => release(reply);
}

// With what opens the button, and the words of the gesture.
const HELD = [
  ['commit-1', 'stacked-1', 'Committing…', []],
  ['commit-all', 'commit-all-doing', 'Committing…', []],
  ['unapply-confirm-1', 'stacked-1', 'Unapplying…', ['unapply-1']],
  ['apply-anyway-4', 'queued-4', 'Applying…', []],
] as const;

const holdable = () => [repo({ stack: [entry(1, 'redis')], queue: [blocked()] })];

test.each(HELD)(
  '%s says it is on its way until the state is read after the answer',
  async (button, place, words, before) => {
    const { find, press, server } = await mount(holdable());
    for (const one of before) await press(one);
    const release = holding(server);
    find(button)!.click();
    await nextTick();
    expect(find(place)!.textContent).toContain(words);
    server.repos = [];
    release({ entries: [], kept: [] });
    await vi.waitFor(() => expect(find('applies')).toBeNull(), { timeout: 5000 });
  },
);

test.each(HELD)(
  '%s takes its words off a refusal and reports it',
  async (button, place, words, before) => {
    const { find, press, reports, server } = await mount(holdable());
    for (const one of before) await press(one);
    const release = holding(server);
    await press(button);
    expect(find(place)!.textContent).toContain(words);
    release(new Error('a hook refused'));
    await settle();
    expect(find(place)!.textContent).not.toContain(words);
    expect(reports()).toEqual([expect.stringContaining('a hook refused')]);
  },
);

test.each(HELD)(
  '%s cut off says it is checking until the state is read again',
  async (button, place, words, before) => {
    const { find, press, reports, server } = await mount(holdable());
    for (const one of before) await press(one);
    holding(server);
    await press(button);
    server.drop();
    await settle();
    expect(find(place)!.textContent).toContain('Checking…');
    expect(find(place)!.textContent).not.toContain(words);
    expect(server.calls).toHaveLength(1);
    await vi.waitFor(() => expect(find(place)!.textContent).not.toContain('Checking…'), {
      timeout: 5000,
    });
    expect(server.calls).toHaveLength(1);
    expect(reports()).toHaveLength(1);
  },
);

test('a mark stays until the applies are read again', async () => {
  const { find, press, server } = await mount([repo({ stack: [entry(1, 'redis')] })]);
  let release!: () => void;
  server.status = new Promise((resolve) => (release = resolve));
  server.answer = () => {
    server.repos = [];
    return { entries: [] };
  };
  await press('commit-1');
  expect(find('stacked-1')!.textContent).toContain('Committing…');
  release();
  await vi.waitFor(() => expect(find('applies')).toBeNull(), { timeout: 5000 });
});

test('a read that fails is asked again, and the mark stays until one is in', async () => {
  const { find, press, server } = await mount([repo({ stack: [entry(1, 'redis')] })]);
  server.answer = () => {
    server.repos = [];
    server.failing = 1;
    return { entries: [] };
  };
  await press('commit-1');
  expect(find('stacked-1')!.textContent).toContain('Checking…');
  expect(find('commit-1')!.getAttribute('aria-disabled')).toBe('true');
  await vi.waitFor(() => expect(find('applies')).toBeNull(), { timeout: 10_000 });
});

test('cut off after the answer and before the read, it says it is checking', async () => {
  const { find, press, server } = await mount([repo({ stack: [entry(1, 'redis')] })]);
  server.status = new Promise(() => {});
  server.answer = () => ({ entries: [] });
  await press('commit-1');
  expect(find('stacked-1')!.textContent).toContain('Committing…');
  server.drop();
  server.status = Promise.resolve();
  await settle();
  expect(find('stacked-1')!.textContent).toContain('Checking…');
});

test.each([
  ['done', [repo()], 'Committed. The answer was lost: whether a push followed'],
  ['not done', [repo({ stack: [entry(1, 'redis')] })], 'the list shows what was done'],
])(
  'cut off while the server commits, it checks until the lock is gone: %s',
  async (_, after, said) => {
    const { find, press, reports, changed, server } = await mount([
      repo({ stack: [entry(1, 'redis')] }),
    ]);
    holding(server);
    await press('commit-1');
    const lock = { operation: 'commit' as const, writing: true, since: '2026-01-01T00:00:00Z' };
    server.repos = [repo({ lock, stack: [entry(1, 'redis')] })];
    server.drop();
    await vi.waitFor(() => expect(reports()).toHaveLength(1), { timeout: 5000 });
    expect(reports()[0]).toContain('The answer was lost');
    expect(find('stacked-1')!.textContent).toContain('Checking…');
    await press('commit-1');
    expect(server.calls).toHaveLength(1);

    await changed(after);
    expect(find('stacked-1')?.textContent ?? '').not.toContain('Checking…');
    expect(reports()).toEqual([expect.stringContaining(said)]);
  },
);

test('pressed while reconnecting, nothing is sent nor said under way', async () => {
  const { find, press, reports, server, desk } = await mount([
    repo({ stack: [entry(1, 'redis')] }),
  ]);
  server.drop();
  await settle();
  expect(desk.state.connection).toBe('reconnecting');
  await press('commit-1');
  expect(server.calls).toEqual([]);
  expect(find('stacked-1')!.textContent).not.toContain('Committing…');
  expect(reports()).toEqual([expect.stringContaining('Not connected')]);
});

test('a commit whose row is gone at the first read keeps saying what was lost', async () => {
  const { press, reports, server } = await mount([repo({ stack: [entry(1, 'redis')] })]);
  holding(server);
  await press('commit-1');
  server.repos = [repo()];
  server.drop();
  await vi.waitFor(() => expect(reports()).toEqual([expect.stringContaining('Committed.')]), {
    timeout: 5000,
  });
});

test('a cut unapply whose row is gone reports nothing', async () => {
  const { find, press, reports, server } = await mount([repo({ stack: [entry(1, 'redis')] })]);
  holding(server);
  await press('unapply-1');
  await press('unapply-confirm-1');
  server.repos = [repo()];
  server.drop();
  await vi.waitFor(() => expect(find('applies')).toBeNull(), { timeout: 5000 });
  await settle();
  expect(reports()).toEqual([]);
});

test.each(['commit-1', 'commit-all'])(
  '%s still says it is on its way once the rows have left, until the answer',
  async (button) => {
    const { find, press, changed, server } = await mount([repo({ stack: [entry(1, 'redis')] })]);
    const release = holding(server);
    await press(button);
    expect(find('apply-under-way')).toBeNull();
    await changed([repo()]);
    expect(find('applies')).toBeNull();
    expect(find('apply-under-way')!.textContent).toContain('Committing…');
    release({ entries: [], kept: [] });
    await vi.waitFor(() => expect(find('apply-under-way')).toBeNull(), { timeout: 5000 });
  },
);
