import { createClient, handshake, memoryTransportPair } from '@rucher/protocol';
import { afterEach, expect, test, vi } from 'vite-plus/test';
import { LIVE_PLAN } from '../src/mock/live-job.ts';
import { serveMock } from '../src/mock/server.ts';

afterEach(() => void vi.useRealTimers());

test('the mock plays a job through its states', async () => {
  vi.useFakeTimers();
  const [client, server] = memoryTransportPair();
  serveMock(server, undefined, 1, { liveJob: true });
  const rpc = createClient(client);
  await handshake(rpc, { name: 'test' });
  const session = 'cache';
  const read = async () => (await rpc.request('plan.show', { session, agent: LIVE_PLAN })).steps!;
  const seen = new Set<string>();
  const note = async () => {
    for (const { live } of await read()) seen.add(live!.text);
  };
  const snapshot = await rpc.request('state.snapshot', {});
  const listed = snapshot.workspaces[0]!.sessions[0]!.jobs.find((job) => job.progress);
  expect(listed!.progress).toEqual({ text: '0 of 10 steps', plan: LIVE_PLAN });
  await note();
  const answer = (item: string, option: string) =>
    rpc.request('pending.reply', { session, item, option });
  for (let frame = 0; frame < 5; frame++) {
    await vi.advanceTimersByTimeAsync(20);
    await note();
  }
  await expect(answer('step:90:m4', 'step:start')).rejects.toThrow('cannot start again');
  await answer('step:90:m4', 'step:skip');
  await note();

  for (const text of [
    'ready · waits for your yes',
    'held by the machine',
    'at work',
    'handed in · waits on you',
    'sent back · round 2 of 3',
    'applied',
    'accepted',
    'blocked',
    'skipped',
  ]) {
    expect(seen).toContain(text);
  }
});

test('a job without a plan is read by its number', async () => {
  const [client, server] = memoryTransportPair();
  serveMock(server, undefined, 1, { liveJob: true });
  const rpc = createClient(client);
  await handshake(rpc, { name: 'test' });
  const { title, steps } = await rpc.request('job.show', { session: 'cache', job: 90 });
  expect(title).toBe('Cache layer');
  expect(steps).toHaveLength(10);
});
