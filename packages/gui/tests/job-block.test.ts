import { createSSRApp } from 'vue';
import { renderToString } from 'vue/server-renderer';
import { expect, test } from 'vite-plus/test';
import type { JobLine } from '@rucher/protocol';
import { createClient, handshake, memoryTransportPair } from '@rucher/protocol';
import { type AgentChoice, suggest } from '../src/chat/complete.ts';
import JobEvents from '../src/chat/JobEvents.vue';
import { createFolds, FOLDS } from '../src/chat/folds.ts';
import { applyJob, type JobItem, newThread } from '../src/chat/thread.ts';
import { jobGroups } from '../src/desk/jobs.ts';
import { LIVE_LEAD } from '../src/mock/live-job.ts';
import { serveMock } from '../src/mock/server.ts';

const line = (head: string, at = '2026-01-01T10:00:00.000Z'): JobLine => ({
  id: 'job-1',
  job: 1,
  title: 'Cache',
  text: head,
  at: '2026-01-01T09:00:00.000Z',
  events: [
    {
      id: 'e1',
      agent: 'cache-s1',
      text: 'told',
      at: '2026-01-01T09:00:00.000Z',
      received: { at, text: 'read by the session' },
    },
  ],
  block: {
    head,
    groups: [
      { key: 's1', title: 's1 · Schema', lines: [{ id: 'move-1', text: 'round 1', at }] },
      { key: 'r1', title: 'r1 · Review', lines: [{ id: 'move-2', text: 'round 2', at }] },
    ],
    summary: 'All in.',
  },
});

async function render(shown: JobLine, open: boolean): Promise<string> {
  const item: JobItem = { kind: 'job', id: shown.id, at: shown.at, line: shown };
  const folds = createFolds();
  if (open) folds.add(`job:${item.id}`);
  const app = createSSRApp(JobEvents, {
    item,
    receivedOf: (one: { received?: unknown }) => one.received,
  });
  app.provide(FOLDS, () => folds);
  return renderToString(app);
}

test('a block folds on its head, which alone is announced', async () => {
  const html = await render(line('review ended · 1 of 2 steps'), false);
  expect(html).toContain('aria-live="off"');
  expect(html.match(/role="status"/g)).toHaveLength(1);
  expect(html).toContain('Cache: review ended · 1 of 2 steps');
  expect(html).not.toContain('s1 · Schema');
});

test('unfolded, it lists the steps in order, the summary and what the session read', async () => {
  const html = await render(line('ended · 2 of 2 steps'), true);
  expect(html.indexOf('s1 · Schema')).toBeLessThan(html.indexOf('r1 · Review'));
  expect(html).toContain('All in.');
  expect(html).toContain('read by the session');
});

test('a block is updated in place, at the place its job was launched', () => {
  const thread = newThread('messages');
  applyJob(thread, line('0 of 2 steps'));
  applyJob(thread, line('1 of 2 steps'));
  expect(thread.items).toHaveLength(1);
  expect(thread.items[0]).toMatchObject({
    at: '2026-01-01T09:00:00.000Z',
    line: { block: { head: '1 of 2 steps' } },
  });
});

test('a job an orchestrator leads keeps what the server says of it', () => {
  const [group] = jobGroups({
    agents: [],
    jobs: [
      {
        id: 3,
        title: 'Cache',
        owner: 'session',
        lead: 'orchestrator',
        leader: { state: 'nobody leads' },
        state: 'open',
        agents: [],
        finished: [],
      },
    ],
  });
  expect(group).toMatchObject({ id: 3, leader: { state: 'nobody leads' } });
});

test('@ completes orchestrators first, each with its job', async () => {
  const agent = (name: string, leads?: string): AgentChoice => ({
    name,
    kind: leads ? 'orchestrator' : 'implement',
    status: 'running',
    actionText: null,
    leads,
  });
  const agents = [agent('alpha'), agent('lead-1', 'Cache'), agent('lead-2', 'Export')];
  const data = { commands: [], host: {}, agents };
  const all = (await suggest('@', data))!.rows;
  expect(all.slice(0, 2).map((row) => [row.label, row.detail.split(' · ')[0]])).toEqual([
    ['@lead-1', 'orchestrator of Cache'],
    ['@lead-2', 'orchestrator of Export'],
  ]);
  expect((await suggest('@Expo', data))!.rows[0]!.label).toBe('@lead-2');
});

test('the mock plays a job with two loops, its block told live and read again', async () => {
  const [client, server] = memoryTransportPair();
  serveMock(server, undefined, 1, { liveJob: true });
  const rpc = createClient(client);
  await handshake(rpc, { name: 'test' });
  const session = (await rpc.request('state.snapshot', {})).workspaces[0]!.sessions[0]!.id;
  const told: JobLine[] = [];
  rpc.on('job.changed', (event) => told.push(event.line));
  await rpc.request('plan.show', { session, agent: 'cache-planner' });
  await expect.poll(() => told.length, { timeout: 5_000 }).toBe(4);
  const last = told.at(-1)!;
  expect(last.block!.head).toContain('of 10 steps');
  expect(last.block!.groups.map((group) => group.key)).toEqual(['s1', 'r1', 'r2', 'm4']);
  const history = await rpc.request('chat.history', { session });
  expect(history.jobs).toEqual([last]);
  const snapshot = await rpc.request('state.snapshot', {});
  const job = snapshot.workspaces[0]!.sessions[0]!.jobs.find((one) => one.leader)!;
  expect(job.agents[0]).toBe(LIVE_LEAD);
});
