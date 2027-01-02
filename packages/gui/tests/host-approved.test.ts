// @vitest-environment happy-dom
import { expect, test, vi } from 'vite-plus/test';
import { createHost, type HostContext } from '../src/shell/host.ts';

test('a typed command reaches the agent of an approved plan', async () => {
  const csv = { name: 'csv', kind: 'plan', status: 'review', planApproved: true };
  const item = { id: 'agent:1', agent: 'csv' };
  const open = vi.fn();
  const session = {
    id: 'cart',
    served: true,
    pending: [],
    view: { waiting: [], agents: [csv], aside: [item] },
  };
  const { host } = createHost({
    desk: { state: { selected: 'cart', connection: 'open' } },
    chat: { threads: {} },
    series: { open },
    session: () => session,
    chatView: () => null,
  } as unknown as HostContext);

  expect(host.waitingAgents().map(({ value }) => value)).toEqual(['csv']);
  expect(await host.next('csv')).toBeNull();
  expect(open).toHaveBeenCalledWith('cart', 'agent:1');
});

test('a request on its way out is no longer offered to dismiss', () => {
  const session = {
    id: 'cart',
    view: { proposals: [1, 2].map((id) => ({ id, status: 'requested', label: `${id}` })) },
  };
  const { host } = createHost({
    desk: { state: { early: { 'cart/proposal:1': { effect: { type: 'leaves' } } } } },
    chat: { threads: {} },
    session: () => session,
  } as unknown as HostContext);

  expect(host.requestedLaunches().map(({ value }) => value)).toEqual(['2']);
});
