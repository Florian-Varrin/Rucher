import { afterEach, expect, test, vi } from 'vite-plus/test';
import { fakeEarly } from './fake-early.ts';
import { createPlanView } from '../src/modal/plan.ts';
import { createRead } from '../src/modal/read.ts';
import { createModal } from '../src/modal/store.ts';

afterEach(() => void vi.useRealTimers());

// What a read of `value` answers, two changes late.
function slow() {
  const source = { value: 0, reads: 0, atOnce: 0, most: 0 };
  async function read(): Promise<number> {
    source.reads += 1;
    source.most = Math.max(source.most, ++source.atOnce);
    const { value } = source;
    await new Promise((resolve) => setTimeout(resolve, 200));
    source.atOnce -= 1;
    return value;
  }
  return { source, read };
}

async function changes(source: { value: number }, load: () => Promise<void>, seen: () => number) {
  const shown = new Set<number>();
  for (let change = 1; change <= 20; change++) {
    source.value = change;
    void load();
    await vi.advanceTimersByTimeAsync(100);
    shown.add(seen());
  }
  return shown;
}

test('reads slower than the changes still land, one at a time, the last change too', async () => {
  vi.useFakeTimers();
  const { source, read } = slow();
  const view = createRead(read);
  const shown = await changes(source, view.load, () => view.state.data ?? 0);
  expect(shown.size).toBeGreaterThan(5);
  await vi.advanceTimersByTimeAsync(400);
  expect(view.state.data).toBe(20);
  expect(source.most).toBe(1);
  expect(source.reads).toBeLessThanOrEqual(12);
});

test('a call is over once a read started after it is, though changes go on', async () => {
  vi.useFakeTimers();
  const { source, read } = slow();
  const view = createRead(read);
  void view.load();
  source.value = 1;
  let read1: number | null = null;
  void view.load().then(() => (read1 = view.state.data));
  await changes(source, view.load, () => 0);
  expect(read1).not.toBeNull();
});

test('the plan view keeps up with changes faster than its reads', async () => {
  vi.useFakeTimers();
  const { source, read } = slow();
  const desk = {
    early: fakeEarly(),
    request: (async (method: string) => {
      if (method === 'questions.list') return { questions: [] };
      const version = await read();
      return { version, author: 'agent', content: '', frozen: false, versions: [] };
    }) as never,
  };
  const view = createPlanView(desk, createModal(undefined, {}), 's1', 'cart');
  const shown = await changes(source, view.load, () => view.state.plan?.version ?? 0);
  expect(shown.size).toBeGreaterThan(5);
  await vi.advanceTimersByTimeAsync(400);
  expect(view.state.plan?.version).toBe(20);
  expect(source.most).toBe(1);
});
