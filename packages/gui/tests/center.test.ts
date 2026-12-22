import { createSSRApp, getCurrentInstance } from 'vue';
import { renderToString } from 'vue/server-renderer';
import { afterEach, expect, test, vi } from 'vite-plus/test';
import { memoryTransportPair } from '@rucher/protocol';
import CenterView from '../src/center/CenterView.vue';
import ReportDock from '../src/center/ReportDock.vue';
import { createGestures } from '../src/center/gestures.ts';
import {
  centerCard,
  closesCenter,
  closesPanel,
  createCenter,
  dockedReport,
} from '../src/center/center.ts';
import { createChat } from '../src/chat/store.ts';
import { createLauncher } from '../src/launch/store.ts';
import { serveMock } from '../src/mock/server.ts';
import { optionForKey } from '../src/questions/questions.ts';
import { currentFinding } from '../src/triage/triage.ts';
import { createDesk } from '../src/desk/store.ts';
import type { Platform } from '../src/platform/index.ts';

afterEach(() => vi.useRealTimers());

function mockPlatform(): Platform {
  return {
    id: 'web',
    connect() {
      const [client, server] = memoryTransportPair();
      serveMock(server);
      return Promise.resolve(client);
    },
    startServer: () => Promise.resolve(),
    notify: () => {},
    editText: () => Promise.resolve(null),
  };
}

async function render(view: { type: 'questions' | 'triage'; agent: string } | { type: 'chat' }) {
  const desk = createDesk(mockPlatform());
  await desk.start();
  const center = createCenter();
  const session = desk.state.sessions.find((item) => item.name === 'cache')!.id;
  center.open(view.type === 'chat' ? view : { ...view, session });
  const html = await renderToString(
    createSSRApp(CenterView, { desk, chat: createChat(), launcher: createLauncher(), center }),
  );
  desk.stop();
  return html;
}

test.each([
  [{ type: 'questions', agent: 'redis-plan' }, 'questions-card', 'questions'],
  [{ type: 'triage', agent: 'redis-review' }, 'triage-card', 'triage'],
] as const)(
  'the center renders %# inline, with no dialog, under a way back',
  async (view, card, title) => {
    const html = await render(view);
    expect(html).toContain(`data-testid="${card}"`);
    expect(html).toContain('data-testid="center-back"');
    expect(html).toContain('← cache');
    expect(html).toMatch(new RegExp(`data-testid="center-title"[^>]*>\\s*${title}`));
    expect(html).not.toContain('<dialog');
  },
);

test.each([
  ['questions', 'redis-plan', 'question'],
  ['triage', 'redis-review', 'finding'],
] as const)(
  'Discuss on the %s card opens the discussion with its agent, and nothing sends it back',
  async (type, agent, item) => {
    const chat = createChat();
    const desk = createDesk(mockPlatform(), { attach: chat.attach });
    await desk.start();
    const session = desk.state.snapshot!.workspaces[0]!.sessions[0]!.id;
    desk.select({ session, agent: null });
    const center = createCenter();
    center.open({ type, session, agent });
    let card: { load: () => Promise<void>; discuss: () => Promise<void> } | undefined;
    const view = () => createSSRApp(CenterView, { desk, chat, launcher: createLauncher(), center });
    const app = view();
    app.mixin({
      created() {
        const instance = getCurrentInstance() as unknown as { setupState: object } | null;
        if (instance && 'discuss' in instance.setupState) card = instance.setupState as typeof card;
      },
    });
    await renderToString(app);

    await card!.load();
    await card!.discuss();
    const opened = { type: 'thread', session, agent, thread: expect.any(Number) };
    expect(center.state.view).toEqual(opened);
    expect(centerCard(center.state.view)).toEqual(opened);
    const { threads } = await desk.request('discussion.list', { session, agent });
    expect(threads.map((thread) => [thread.id, thread.item])).toEqual([
      [(center.state.view as { thread: number }).thread, item],
    ]);

    await card!.load();
    await desk.refresh();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(center.state.view).toEqual(opened);
    expect(desk.state.selected).toEqual({ session, agent: null });
    const html = await renderToString(view());
    desk.stop();
    expect(html).toContain('data-testid="thread-view"');
    expect(html).toContain(`Discussion with ${agent}`);
  },
);

test('only the cards and a discussion take the place of the chat', () => {
  const at = { session: 's1', agent: 'plan' };
  expect(centerCard({ type: 'chat' })).toBeNull();
  expect(centerCard({ type: 'report', ...at })).toBeNull();
  expect(centerCard({ type: 'thread', ...at, thread: 1 })).not.toBeNull();
});

test('the center renders nothing while it shows the chat', async () => {
  expect(await render({ type: 'chat' })).not.toContain('center-view');
});

test('a finished gesture goes back to the chat and keeps its line for a while', () => {
  vi.useFakeTimers();
  const center = createCenter();
  center.open({ type: 'report', session: 's1', agent: null });
  center.finish('redis-bench closed.');
  expect(center.state.view).toEqual({ type: 'chat' });
  expect(center.state.notice).toBe('redis-bench closed.');
  vi.advanceTimersByTime(6000);
  expect(center.state.notice).toBeNull();
});

test('the report renders as a dock under the chat, folded until asked', async () => {
  const desk = createDesk(mockPlatform());
  await desk.start();
  const center = createCenter();
  const html = await renderToString(
    createSSRApp(ReportDock, {
      desk,
      chat: createChat(),
      launcher: createLauncher(),
      center,
      session: 's1',
      agent: 'redis-bench',
    }),
  );
  desk.stop();
  expect(html).toContain('data-testid="report-card"');
  expect(html).toContain('Report read? Next:');
  expect(html).not.toContain('<dialog');
});

test('Escape closes a panel, any other key does not', () => {
  expect(closesPanel({ key: 'Escape', target: null } as KeyboardEvent)).toBe(true);
  expect(closesPanel({ key: 'a', target: null } as KeyboardEvent)).toBe(false);
  expect(
    closesPanel({ key: 'Escape', target: { tagName: 'TEXTAREA' } } as unknown as KeyboardEvent),
  ).toBe(false);
  expect(
    closesPanel({ key: 'Escape', target: { tagName: 'INPUT' } } as unknown as KeyboardEvent),
  ).toBe(false);
  expect(
    closesPanel({
      key: 'Escape',
      target: { tagName: 'INPUT', type: 'radio' },
    } as unknown as KeyboardEvent),
  ).toBe(true);
});

test('a selection change closes the panels, but a report stays under the main', () => {
  const report = { type: 'report', session: 's1', agent: 'plan' } as const;
  const first = { type: 'report', session: 's1', agent: null } as const;
  expect(closesCenter({ type: 'chat' }, { session: 's2', agent: null })).toBe(false);
  expect(closesCenter({ type: 'questions', session: 's1', agent: 'plan' }, null)).toBe(true);
  expect(
    closesCenter(
      { type: 'triage', session: 's1', agent: 'plan' },
      { session: 's1', agent: 'plan' },
    ),
  ).toBe(true);
  expect(closesCenter(report, { session: 's1', agent: null })).toBe(false);
  expect(closesCenter(first, { session: 's1', agent: null })).toBe(false);
  expect(closesCenter(report, { session: 's1', agent: 'plan' })).toBe(true);
  expect(closesCenter(report, { session: 's2', agent: null })).toBe(true);
  expect(closesCenter(report, null)).toBe(true);
});

test('a report switches to questions or triage inside the center and back to the chat', () => {
  const center = createCenter();
  center.open({ type: 'report', session: 's1', agent: 'plan' });
  center.open({ type: 'questions', session: 's1', agent: 'plan' });
  expect(center.state.view).toEqual({ type: 'questions', session: 's1', agent: 'plan' });
  center.open({ type: 'triage', session: 's1', agent: 'review' });
  expect(center.state.view.type).toBe('triage');
  center.close();
  expect(center.state.view.type).toBe('chat');
});

test('a takes the recommended answer, digits pick by position', () => {
  const options = [
    { label: 'ioredis', answer: 'ioredis', recommended: true },
    { label: 'node-redis', answer: 'node-redis', recommended: false },
    { label: 'Later', answer: 'later', recommended: false },
  ];
  expect(optionForKey('a', options)?.recommended).toBe(true);
  expect(optionForKey('2', options)?.label).toBe(options[1]!.label);
  expect(optionForKey('x', options)).toBeUndefined();
  expect(optionForKey('a', [{ label: 'x', answer: 'x', recommended: false }])).toBeUndefined();
});

test('a clicked finding becomes the current one while it is still to decide', () => {
  const findings = [{ n: 1 }, { n: 2 }, { n: 3 }] as never;
  expect(currentFinding(findings, null)?.n).toBe(1);
  expect(currentFinding(findings, 3)?.n).toBe(3);
  expect(currentFinding(findings, 9)?.n).toBe(1);
  expect(currentFinding([], 3)).toBeUndefined();
});

test('the report docks only under the main of its session', () => {
  const report = { type: 'report', session: 's1', agent: 'plan' } as const;
  expect(dockedReport(report, { session: 's1', agent: null })).toBe(report);
  expect(dockedReport(report, { session: 's1', agent: 'plan' })).toBeNull();
  expect(dockedReport(report, { session: 's2', agent: null })).toBeNull();
  expect(dockedReport({ type: 'chat' }, { session: 's1', agent: null })).toBeNull();
  expect(dockedReport(report, null)).toBeNull();
});

test('a launch proposal the state does not hold is read once more, then said missing', async () => {
  const refresh = vi.fn(() => Promise.resolve());
  const center = createCenter();
  const gestures = createGestures(
    { state: { snapshot: null }, refresh } as never,
    createLauncher(),
    center,
  );
  await gestures.openProposal('s1', 4);
  expect(refresh).toHaveBeenCalledTimes(1);
  expect(center.state.notice).toContain('launch proposal 4');
});
