import { type Component, createSSRApp, getCurrentInstance } from 'vue';
import { renderToString } from 'vue/server-renderer';
import { afterEach, expect, test, vi } from 'vite-plus/test';
import { memoryTransportPair } from '@rucher/protocol';
import CenterView from '../src/center/CenterView.vue';
import { createGestures } from '../src/center/gestures.ts';
import {
  centerCard,
  closesCenter,
  closesPanel,
  createCenter,
  isHeldPick,
} from '../src/center/center.ts';
import { createLauncher } from '../src/launch/store.ts';
import { serveMock } from '../src/mock/server.ts';
import ReportCard from '../src/report/ReportCard.vue';
import TriageCard from '../src/triage/TriageCard.vue';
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

async function render(view: { type: 'report' | 'triage'; agent: string } | { type: 'chat' }) {
  const desk = createDesk(mockPlatform());
  await desk.start();
  const center = createCenter();
  const session = desk.state.sessions.find((item) => item.name === 'cache')!.id;
  center.open(view.type === 'chat' ? view : { ...view, session });
  const html = await renderToString(
    createSSRApp(CenterView, { desk, launcher: createLauncher(), center }),
  );
  desk.stop();
  return html;
}

test.each([
  [{ type: 'report', agent: 'redis-plan' }, 'report-card', 'report'],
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

test('Discuss on the findings hands the thread back to the item at the bottom', async () => {
  const desk = createDesk(mockPlatform());
  await desk.start();
  const session = desk.state.snapshot!.workspaces[0]!.sessions[0]!.id;
  desk.select({ session, agent: null });
  const center = createCenter();
  center.open({ type: 'triage', session, agent: 'redis-review' });
  const asked: unknown[] = [];
  let card: { load: () => Promise<void>; discuss: () => Promise<void> } | undefined;
  const app = createSSRApp(CenterView, {
    desk,
    launcher: createLauncher(),
    center,
    onItems: (...args: unknown[]) => asked.push(args),
  });
  app.mixin({
    created() {
      const instance = getCurrentInstance() as unknown as { setupState: object } | null;
      if (instance && 'discuss' in instance.setupState) card = instance.setupState as typeof card;
    },
  });
  await renderToString(app);

  await card!.load();
  await card!.discuss();
  const { threads } = await desk.request('discussion.list', { session, agent: 'redis-review' });
  desk.stop();
  expect(asked).toEqual([[session, 'redis-review', threads[0]!.id]]);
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

test('a selection change closes what is read, the session selected again keeps it', () => {
  const report = { type: 'report', session: 's1', agent: 'plan' } as const;
  const triage = { type: 'triage', session: 's1', agent: 'plan' } as const;
  expect(closesCenter({ type: 'chat' }, { session: 's2', agent: null })).toBe(false);
  expect(closesCenter(triage, { session: 's1', agent: null })).toBe(false);
  expect(closesCenter(report, { session: 's1', agent: null })).toBe(false);
  expect(closesCenter(report, { session: 's1', agent: 'plan' })).toBe(true);
  expect(closesCenter(report, { session: 's2', agent: null })).toBe(true);
  expect(closesCenter(report, null)).toBe(true);
});

test('a report switches to the findings inside the center and back to the chat', () => {
  const center = createCenter();
  center.open({ type: 'report', session: 's1', agent: 'plan' });
  center.open({ type: 'triage', session: 's1', agent: 'review' });
  expect(centerCard(center.state.view)?.type).toBe('triage');
  center.close();
  expect(centerCard(center.state.view)).toBeNull();
});

test('a clicked finding becomes the current one while it is still to decide', () => {
  const findings = [{ n: 1 }, { n: 2 }, { n: 3 }] as never;
  expect(currentFinding(findings, null)?.n).toBe(1);
  expect(currentFinding(findings, 3)?.n).toBe(3);
  expect(currentFinding(findings, 9)?.n).toBe(1);
  expect(currentFinding([], 3)).toBeUndefined();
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

test('a held key picks nothing, a held arrow still moves', () => {
  const held = (key: string, repeat = true) => isHeldPick({ key, repeat } as KeyboardEvent);
  expect(['Enter', '1', 'a'].map((key) => held(key))).toEqual([true, true, true]);
  expect(held('ArrowDown')).toBe(false);
  expect(held('Enter', false)).toBe(false);
});

test.each([
  ['report', ReportCard],
  ['triage', TriageCard],
] as const)('a key held down does nothing on the %s card', async (_, component) => {
  const desk = createDesk(mockPlatform());
  await desk.start();
  const session = desk.state.snapshot!.workspaces[0]!.sessions[0]!.id;
  const agent = component === TriageCard ? 'redis-review' : 'redis-plan';
  let card: { load: () => Promise<void>; shortcut: (event: KeyboardEvent) => void } | undefined;
  const app = createSSRApp(component as Component, { desk, session, agent });
  app.mixin({
    created() {
      const instance = getCurrentInstance() as unknown as { setupState: object } | null;
      if (instance && 'shortcut' in instance.setupState) card = instance.setupState as typeof card;
    },
  });
  await renderToString(app);
  await card!.load();
  const request = vi.spyOn(desk, 'request');
  for (const key of ['Enter', '1']) {
    const preventDefault = vi.fn();
    card!.shortcut({ key, repeat: true, target: null, preventDefault } as never);
    expect(preventDefault).toHaveBeenCalledTimes(1);
  }
  expect(request).not.toHaveBeenCalled();
  desk.stop();
});
