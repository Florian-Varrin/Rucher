import { expect, test } from 'vite-plus/test';
import { nextTick, reactive } from 'vue';
import type { DeskState } from '../src/desk/store.ts';
import { followOpening } from '../src/shell/opening.ts';

function follow() {
  const pending: unknown[] = [];
  const state = reactive({
    opening: null,
    selected: null,
    connection: 'open',
    snapshot: null,
    unviewed: {},
    unviewedEntries: {},
    sessions: [] as unknown[],
  }) as unknown as DeskState;
  const shown = reactive({ modal: null as string | null, item: null as string | null });
  const calls: string[] = [];
  followOpening(state, {
    shown: [() => shown.modal, () => shown.item],
    close: () => {
      calls.push('close');
      shown.modal = null;
    },
    reveal: (session) => calls.push(`reveal ${session}`),
    open: (item) => calls.push(`open ${item}`),
  });
  const refresh = async () => {
    state.sessions = [{ id: 's1', waitingCount: 1, workspace: 'shop' }] as never;
    if (pending.length) state.unviewed = { s1: [...pending] } as never;
    await nextTick();
  };
  const notify = async () => {
    state.opening = { session: 's1', agent: 'api' };
    await refresh();
  };
  const arrive = () => pending.push({ id: 'question:1', agent: 'api' });
  return { state, shown, calls, refresh, notify, arrive };
}

test('a session is revealed once, and its item opens when the list arrives', async () => {
  const { calls, state, refresh, notify, arrive } = follow();
  await notify();
  await refresh();
  await refresh();
  expect(calls).toEqual(['close', 'reveal s1']);
  arrive();
  await refresh();
  expect(calls).toEqual(['close', 'reveal s1', 'open question:1']);
  expect(state.opening).toBeNull();
});

test.each(['modal', 'item'] as const)(
  'a late list opens nothing over the %s the supervisor opened',
  async (what) => {
    const { calls, shown, refresh, notify, arrive } = follow();
    shown.modal = 'before';
    await nextTick();
    await notify();
    shown[what] = 'mine';
    await nextTick();
    arrive();
    await refresh();
    expect(calls).toEqual(['close', 'reveal s1']);
  },
);
