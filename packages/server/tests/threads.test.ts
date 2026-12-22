import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test } from 'vite-plus/test';
import { createWorkspace } from '@rucher/core';
import type { Client, EventName, EventPayload } from '@rucher/protocol';
import { connectOrSpawn } from '@rucher/protocol/node';
import type { HistoryPage } from '../src/history.ts';
import { startServer } from '../src/index.ts';
import { fakeHarness, type FakeRunner } from './fake-harness.ts';

const cleanups: (() => Promise<void> | void)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

// When the transcript recorded an entry, for the ones a test dates.
const times = new Map<string, string>();
const entry = (id: string) => ({
  id,
  role: 'assistant' as const,
  text: id,
  context: [],
  ...(times.has(id) ? { at: times.get(id)! } : {}),
});

// The agent's transcript, paged like the harness pages it.
function transcript(entries: string[]) {
  return (
    _ref: string,
    _cwd: string,
    query: { limit: number; afterMax?: number; before?: string; after?: string },
  ): Promise<HistoryPage> => {
    const all = entries.map(entry);
    const total = all.length;
    if (query.after !== undefined) {
      const index = entries.indexOf(query.after);
      if (index < 0) {
        const start = Math.max(0, total - query.limit);
        return Promise.resolve({ messages: all.slice(start), start, total, restarted: true });
      }
      return Promise.resolve({
        messages: all.slice(index + 1, index + 1 + (query.afterMax ?? query.limit)),
        start: index + 1,
        total,
      });
    }
    const start = Math.max(0, total - query.limit);
    return Promise.resolve({ messages: all.slice(start), start, total });
  };
}

async function boot(entries: string[]) {
  const root = mkdtempSync(join(tmpdir(), 'rucher-threads-'));
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  const env: NodeJS.ProcessEnv = {
    RUCHER_HOME: root,
    HOME: root,
    CLAUDE_CONFIG_DIR: join(root, 'claude'),
  };
  const repo = join(root, 'repos', 'shop-api');
  mkdirSync(repo, { recursive: true });
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], {
      cwd: repo,
      stdio: 'ignore',
    });
  git('init', '-q', '-b', 'develop');
  writeFileSync(join(repo, 'README.md'), 'shop\n');
  git('add', '.');
  git('commit', '-q', '-m', 'first');
  createWorkspace('shop', { repos: [repo], env });
  const harness = fakeHarness();
  const server = await startServer({
    env,
    version: '0.0.0-test',
    harness: () => harness,
    history: transcript(entries),
    socketPath: join(root, 'run', 'server.sock'),
    pollMs: 20,
    idleMinutes: 0,
    closeTimeoutMs: 1_000,
    log: { path: join(root, 'server.log'), write: () => undefined },
  });
  cleanups.unshift(() => server.stop());
  const client = await connectOrSpawn({
    socketPath: server.socketPath,
    clientInfo: { name: 'test' },
  });
  cleanups.unshift(() => client.close());
  const { session } = await client.request('session.create', {
    workspace: 'shop',
    name: 'cart',
    kind: 'active',
  });
  const report = (name: string) => {
    const path = join(root, `${name}.md`);
    writeFileSync(path, '## For the main\n\n- done\n');
    return path;
  };
  return { harness, client, session, report };
}

function next<E extends EventName>(
  client: Client,
  event: E,
  match: (payload: EventPayload<E>) => boolean = () => true,
): Promise<EventPayload<E>> {
  return new Promise((resolve) => {
    const off = client.on(event, (payload) => {
      if (!match(payload)) return;
      off();
      resolve(payload);
    });
  });
}

async function until(check: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 300; i++) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`timed out waiting for ${what}`);
}

// The proposal of the session's only thread, once its agent has written it.
async function proposed(client: Client, session: string) {
  for (let i = 0; i < 300; i++) {
    const { threads } = await client.request('discussion.list', { session });
    if (threads[0]?.proposal) return threads[0].proposal;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('timed out waiting for the proposal');
}

const call = (tool: string, args: Record<string, unknown>) =>
  `call ${tool} ${JSON.stringify(args)}`;

const lastRunner = (harness: ReturnType<typeof fakeHarness>, agent: number): FakeRunner =>
  harness.runners.findLast((runner) => runner.opts.agent?.id === agent)!;

async function agentWith(
  ctx: Awaited<ReturnType<typeof boot>>,
  kind: 'plan' | 'review',
  extra: Record<string, unknown>,
) {
  const { client, session, report } = ctx;
  const created = await client.request('agent.create', {
    session: session.id,
    name: kind === 'plan' ? 'look' : 'check',
    task: kind,
    kind,
    mode: 'cold',
    mission: `${kind}.`,
    ...(kind === 'review' ? { target: 'main' } : {}),
  });
  const name = created.agent.name;
  const done = next(client, 'agent.done', (payload) => payload.agent === name);
  await until(() => lastRunner(ctx.harness, created.agent.id)?.sent.length === 1, 'the brief');
  await client.request('chat.send', {
    session: session.id,
    target: { to: 'agent', name },
    text: call('agent_done', { name, report_path: report(name), ...extra }),
  });
  await done;
  return created.agent.id;
}

const QUESTIONS = {
  questions: [
    { text: 'Which client?', recommendation: 'ioredis', alternatives: ['node-redis'] },
    { text: 'Which TTL?', recommendation: '300 seconds' },
  ],
};

test('a thread resumes its agent, which stays discussing until the answer settles it', async () => {
  const entries = ['e1', 'e2'];
  const ctx = await boot(entries);
  const { client, session, harness } = ctx;
  const id = await agentWith(ctx, 'plan', QUESTIONS);
  const ended: string[] = [];
  client.on('agent.done', (payload) => ended.push(payload.agent));
  const chat: { agent?: string | undefined; thread?: number | undefined }[] = [];
  client.on('chat.message', (payload) => {
    if (payload.kind !== 'agent') chat.push(payload);
  });

  const { thread } = await client.request('discussion.open', {
    session: session.id,
    agent: 'look',
    item: 'question',
    n: 1,
  });
  expect(thread).toMatchObject({ agent: 'look', item: 'question', n: 1, total: 2, proposal: null });
  expect(
    (
      await client.request('discussion.open', {
        session: session.id,
        agent: 'look',
        item: 'question',
        n: 1,
      })
    ).thread.id,
  ).toBe(thread.id);
  expect(
    (await client.request('agent.list', { session: session.id })).agents.find(
      (agent) => agent.name === 'look',
    )?.status,
  ).toBe('discussing');
  expect(await client.request('discussion.list', { session: session.id })).toEqual({
    threads: [thread],
  });
  expect(await client.request('chat.history', { session: session.id, thread: thread.id })).toEqual({
    messages: [],
    start: 0,
    total: 0,
  });

  await client.request('chat.send', {
    session: session.id,
    target: { to: 'thread', id: thread.id },
    text: 'why ioredis?',
  });
  const runner = lastRunner(harness, id);
  await until(() => runner.sent.length > 0, 'the thread message');
  expect(runner.resumed).toBeDefined();
  expect(runner.sent[0]!.text).toMatch(
    /^<rucher-context>\nThe supervisor opens a discussion with you on question Q 1\/2/,
  );
  expect(runner.sent[0]!.text).toContain('</rucher-context>\n\nwhy ioredis?');
  expect(runner.sent[0]!.text).toContain('Which client?');
  expect(runner.sent[0]!.text).toContain('discussion_propose');
  expect(runner.sent[0]!.text).toContain('why ioredis?');
  await until(() => chat.some((message) => message.thread === thread.id), 'the tagged reply');
  expect(chat.find((message) => message.thread === thread.id)).toMatchObject({
    agent: 'look',
    thread: thread.id,
  });

  // The turn ended on a discussing agent: no end is published, its status holds.
  await until(() => runner.closed, 'the idle runner to stop');
  expect(ended).toEqual([]);
  expect(
    (await client.request('agent.list', { session: session.id })).agents.find(
      (agent) => agent.name === 'look',
    )?.status,
  ).toBe('discussing');

  entries.push('e3', 'e4');
  expect(
    (await client.request('chat.history', { session: session.id, thread: thread.id })).messages.map(
      (message) => message.id,
    ),
  ).toEqual(['e3', 'e4']);

  await client.request('chat.send', {
    session: session.id,
    target: { to: 'thread', id: thread.id },
    text: `agreed\n${call('discussion_propose', { name: 'look', item: 'question', n: 1, answer: 'ioredis' })}`,
  });
  const again = lastRunner(harness, id);
  await until(() => again.sent.length > 0, 'the second message');
  expect(again.sent[0]!.text).toMatch(/^<rucher-context>\nRe Q 1\/2\n<\/rucher-context>\n\nagreed/);
  expect(await proposed(client, session.id)).toEqual({ answer: 'ioredis' });

  const answered = await client.request('questions.answer', {
    session: session.id,
    agent: 'look',
    answers: [{ n: 1, answer: 'ioredis' }],
  });
  expect(answered.agent.status).toBe('answer');
  expect(await client.request('discussion.list', { session: session.id })).toEqual({ threads: [] });
  await expect(
    client.request('chat.send', {
      session: session.id,
      target: { to: 'thread', id: thread.id },
      text: 'one more thing',
    }),
  ).rejects.toMatchObject({ data: { code: 'DISCUSSION_NOT_FOUND' } });
  // A settled thread keeps its entries.
  expect(
    (await client.request('chat.history', { session: session.id, thread: thread.id })).messages
      .length,
  ).toBeGreaterThan(0);
});

test('a finding is discussed, then decided, and the review goes back to its triage', async () => {
  const ctx = await boot(['e1']);
  const { client, session, harness } = ctx;
  const id = await agentWith(ctx, 'review', {
    findings: [
      { severity: 'to_fix', location: 'cart.ts:3', text: 'never expires' },
      { severity: 'suggestion', text: 'name the constant' },
    ],
  });
  const { thread } = await client.request('discussion.open', {
    session: session.id,
    agent: 'check',
    item: 'finding',
    n: 1,
  });
  await expect(
    client.request('discussion.open', {
      session: session.id,
      agent: 'check',
      item: 'finding',
      n: 9,
    }),
  ).rejects.toMatchObject({ data: { code: 'FINDING_NOT_FOUND' } });
  await client.request('chat.send', {
    session: session.id,
    target: { to: 'thread', id: thread.id },
    text: call('discussion_propose', {
      name: 'check',
      item: 'finding',
      n: 1,
      decision: 'ignored',
      reason: 'fine as is',
    }),
  });
  const runner = lastRunner(harness, id);
  await until(() => runner.sent.length > 0, 'the thread message');
  expect(await proposed(client, session.id)).toEqual({ decision: 'ignored', reason: 'fine as is' });
  const decided = await client.request('findings.decide', {
    session: session.id,
    agent: 'check',
    decisions: [{ n: 1, decision: 'ignored', reason: 'fine as is' }],
  });
  expect(decided.agent.status).toBe('review');
  expect(await client.request('discussion.list', { session: session.id })).toEqual({ threads: [] });
  // An item already decided has nothing to discuss.
  await expect(
    client.request('discussion.open', {
      session: session.id,
      agent: 'check',
      item: 'finding',
      n: 1,
    }),
  ).rejects.toMatchObject({ data: { code: 'FINDING_DECIDED' } });
});

test('discussion.settle accepts what the agent proposed, or puts the item off', async () => {
  const ctx = await boot(['e1']);
  const { client, session } = ctx;
  await agentWith(ctx, 'plan', QUESTIONS);
  const open = async (agent: string, item: 'question' | 'finding', n: number) =>
    (await client.request('discussion.open', { session: session.id, agent, item, n })).thread.id;
  const settle = (thread: number, how: 'accept' | 'later') =>
    client.request('discussion.settle', { session: session.id, thread, settle: how });

  const first = await open('look', 'question', 1);
  await expect(settle(first, 'accept')).rejects.toMatchObject({
    data: { code: 'INVALID_PROPOSAL' },
  });
  await client.request('chat.send', {
    session: session.id,
    target: { to: 'thread', id: first },
    text: call('discussion_propose', { name: 'look', item: 'question', n: 1, answer: 'ioredis' }),
  });
  await proposed(client, session.id);
  expect(await settle(first, 'accept')).toMatchObject({ askedMain: false, launched: [] });
  const second = await open('look', 'question', 2);
  await settle(second, 'later');
  const { questions } = await client.request('questions.list', {
    session: session.id,
    agent: 'look',
    all: true,
  });
  expect(questions.map((question) => question.answer)).toEqual(['ioredis', null]);
  await expect(settle(second, 'later')).rejects.toMatchObject({
    data: { code: 'DISCUSSION_NOT_FOUND' },
  });

  await agentWith(ctx, 'review', {
    findings: [{ severity: 'to_fix', text: 'never expires' }],
  });
  await settle(await open('check', 'finding', 1), 'later');
  const { findings } = await client.request('findings.list', {
    session: session.id,
    agent: 'check',
  });
  expect(findings).toMatchObject([{ decision: 'deferred' }]);
  expect(await client.request('discussion.list', { session: session.id })).toEqual({ threads: [] });
});

test('a thread of a closed agent, or of an unknown id, is refused, and a thread is never compacted', async () => {
  const ctx = await boot([]);
  const { client, session } = ctx;
  await agentWith(ctx, 'plan', QUESTIONS);
  const { thread } = await client.request('discussion.open', {
    session: session.id,
    agent: 'look',
    item: 'question',
    n: 2,
  });
  await expect(
    client.request('chat.compact', {
      session: session.id,
      target: { to: 'thread', id: thread.id },
    }),
  ).rejects.toMatchObject({ code: -32003 });
  await expect(
    client.request('chat.interrupt', { session: session.id, target: { to: 'thread', id: 99 } }),
  ).rejects.toMatchObject({ data: { code: 'DISCUSSION_NOT_FOUND' } });
  expect(
    await client.request('chat.interrupt', {
      session: session.id,
      target: { to: 'thread', id: thread.id },
    }),
  ).toEqual({ interrupted: false });
  await client.request('agent.close', { session: session.id, agent: 'look' });
  await expect(
    client.request('chat.send', {
      session: session.id,
      target: { to: 'thread', id: thread.id },
      text: 'still there?',
    }),
  ).rejects.toMatchObject({ data: { code: 'DISCUSSION_NOT_FOUND' } });
});

test('a thread message is refused while the agent answers another thread', async () => {
  const ctx = await boot(['e1']);
  const { client, session } = ctx;
  await agentWith(ctx, 'plan', QUESTIONS);
  const open = async (n: number) =>
    (
      await client.request('discussion.open', {
        session: session.id,
        agent: 'look',
        item: 'question',
        n,
      })
    ).thread.id;
  const first = await open(1);
  const second = await open(2);
  const asked = next(client, 'permission.requested', (payload) => payload.agent === 'look');
  await client.request('chat.send', {
    session: session.id,
    target: { to: 'thread', id: first },
    text: 'ask go',
  });
  await asked;
  await expect(
    client.request('chat.send', {
      session: session.id,
      target: { to: 'thread', id: second },
      text: 'and the TTL?',
    }),
  ).rejects.toMatchObject({ data: { code: 'THREAD_BUSY' } });
});

test('two threads of one agent keep their own turns, and a settled one stops where it settled', async () => {
  times.clear();
  const entries = ['e1'];
  const ctx = await boot(entries);
  const { client, session, harness } = ctx;
  const id = await agentWith(ctx, 'plan', QUESTIONS);
  const open = async (n: number) =>
    (
      await client.request('discussion.open', {
        session: session.id,
        agent: 'look',
        item: 'question',
        n,
      })
    ).thread.id;
  const first = await open(1);
  const second = await open(2);
  const say = async (thread: number, text: string) => {
    const before = harness.runners.length;
    await client.request('chat.send', {
      session: session.id,
      target: { to: 'thread', id: thread },
      text,
    });
    await until(() => harness.runners.length > before, 'the runner');
    const runner = lastRunner(harness, id);
    await until(() => runner.closed, 'the turn to end');
  };
  const ids = async (thread: number) =>
    (await client.request('chat.history', { session: session.id, thread })).messages.map(
      (message) => message.id,
    );

  await say(first, 'one');
  entries.push('e2');
  await say(second, 'two');
  entries.push('e3');
  await say(first, 'one again');
  entries.push('e4');
  expect(await ids(first)).toEqual(['e2', 'e4']);
  expect(await ids(second)).toEqual(['e3']);

  times.set('e2', '2026-12-21T10:00:00.000Z');
  times.set('e4', '2026-12-21T10:10:00.000Z');
  await client.request('questions.answer', {
    session: session.id,
    agent: 'look',
    answers: [{ n: 1, answer: 'ioredis' }],
  });
  const settledAt = new Date().toISOString();
  times.set('e4', new Date(Date.parse(settledAt) + 60_000).toISOString());
  entries.push('e5');
  times.set('e5', new Date(Date.parse(settledAt) + 120_000).toISOString());
  expect(await ids(first)).toEqual(['e2']);
});

const sentTo = (harness: ReturnType<typeof fakeHarness>, agent: number) =>
  harness.runners
    .filter((runner) => runner.opts.agent?.id === agent)
    .flatMap((runner) => runner.sent.map((input) => input.text));

test('a first message that fails to send leaves no turn: the retry renders the opening again', async () => {
  const ctx = await boot(['e1']);
  const { client, session, harness } = ctx;
  const id = await agentWith(ctx, 'plan', QUESTIONS);
  const { thread } = await client.request('discussion.open', {
    session: session.id,
    agent: 'look',
    item: 'question',
    n: 1,
  });
  const target = { to: 'thread' as const, id: thread.id };
  harness.startError = new Error('no resume');
  await expect(
    client.request('chat.send', { session: session.id, target, text: 'why?' }),
  ).rejects.toThrow();
  delete harness.startError;
  await client.request('chat.send', { session: session.id, target, text: 'why?' });
  await until(() => sentTo(harness, id).some((text) => text.includes('why?')), 'the message');
  const opening = sentTo(harness, id).filter((text) => text.includes('discussion_propose'));
  expect(opening).toHaveLength(1);
});

test('a message outside any thread and a thread message are refused while the other kind of turn runs', async () => {
  const ctx = await boot(['e1']);
  const { client, session } = ctx;
  await agentWith(ctx, 'plan', QUESTIONS);
  const { thread } = await client.request('discussion.open', {
    session: session.id,
    agent: 'look',
    item: 'question',
    n: 1,
  });
  const target = { to: 'thread' as const, id: thread.id };
  const asked = next(client, 'permission.requested', (payload) => payload.agent === 'look');
  await client.request('chat.send', { session: session.id, target, text: 'ask go' });
  await asked;
  await expect(
    client.request('chat.send', {
      session: session.id,
      target: { to: 'agent', name: 'look' },
      text: 'hello',
    }),
  ).rejects.toMatchObject({ data: { code: 'THREAD_BUSY' } });
});

test('a thread message is refused while the agent is in an untagged turn', async () => {
  const ctx = await boot(['e1']);
  const { client, session } = ctx;
  await agentWith(ctx, 'plan', QUESTIONS);
  const { thread } = await client.request('discussion.open', {
    session: session.id,
    agent: 'look',
    item: 'question',
    n: 1,
  });
  const asked = next(client, 'permission.requested', (payload) => payload.agent === 'look');
  await client.request('chat.send', {
    session: session.id,
    target: { to: 'agent', name: 'look' },
    text: 'ask go',
  });
  await asked;
  await expect(
    client.request('chat.send', {
      session: session.id,
      target: { to: 'thread', id: thread.id },
      text: 'why?',
    }),
  ).rejects.toMatchObject({ data: { code: 'THREAD_BUSY' } });
});

test('two messages sent together to a new thread render the opening once and both stay in its history', async () => {
  const ctx = await boot(['e1']);
  const { client, session, harness } = ctx;
  const id = await agentWith(ctx, 'plan', QUESTIONS);
  const { thread } = await client.request('discussion.open', {
    session: session.id,
    agent: 'look',
    item: 'question',
    n: 1,
  });
  const target = { to: 'thread' as const, id: thread.id };
  await Promise.all([
    client.request('chat.send', { session: session.id, target, text: 'first' }),
    client.request('chat.send', { session: session.id, target, text: 'second' }),
  ]);
  await until(
    () => sentTo(harness, id).filter((t) => /\n(first|second)$/.test(t)).length === 2,
    'both',
  );
  const texts = sentTo(harness, id);
  expect(texts.filter((text) => text.includes('discussion_propose'))).toHaveLength(1);
  expect(texts.findIndex((t) => t.endsWith('\nfirst'))).toBeLessThan(
    texts.findIndex((t) => t.endsWith('\nsecond')),
  );
  expect(await client.request('discussion.list', { session: session.id })).toMatchObject({
    threads: [{ id: thread.id }],
  });
});
