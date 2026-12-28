import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test, vi } from 'vite-plus/test';
import { createWorkspace, openCarnetStore } from '@rucher/core';
import type { Client, EventName, EventPayload } from '@rucher/protocol';
import { connectOrSpawn } from '@rucher/protocol/node';
import type { HistoryPage } from '../src/history.ts';
import { startServer } from '../src/index.ts';
import { fakeHarness, FakeRunner } from './fake-harness.ts';
import { roomy, toggled } from './roomy.ts';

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

async function boot(entries: string[], decider = roomy) {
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
    decider,
    aliveMs: 30,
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
  return { harness, client, session, report, env, root };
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
    chat.push(payload);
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
    queued: [],
    nextImage: 1,
  });

  const progress: unknown[] = [];
  client.on('chat.progress', (payload) => progress.push(payload));
  const send = Reflect.get(FakeRunner.prototype, 'send') as FakeRunner['send'];
  vi.spyOn(FakeRunner.prototype, 'send').mockImplementationOnce(function (this: FakeRunner, input) {
    this.report({ type: 'progress', doing: 'writing' });
    return send.call(this, input);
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

  const told = { session: session.id, agent: 'look', thread: thread.id };
  await until(() => progress.length === 2, 'the progress to end');
  expect(progress).toEqual([
    { ...told, doing: 'writing' },
    { ...told, doing: null },
  ]);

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
  await expect(
    client.request('chat.send', { session: session.id, target: { to: 'all' }, text: 'hello all' }),
  ).rejects.toMatchObject({ data: { code: 'THREAD_BUSY' } });
  expect(
    ctx.harness.runners.flatMap((runner) => runner.sent).map((message) => message.text),
  ).not.toContainEqual(expect.stringContaining('hello all'));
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

// A plan agent whose thread turn is held open on a permission.
async function inThreadTurn(entries: string[] = ['e1']) {
  const ctx = await boot(entries);
  const { client, session, harness } = ctx;
  const id = await agentWith(ctx, 'plan', QUESTIONS);
  const { thread } = await client.request('discussion.open', {
    session: session.id,
    agent: 'look',
    item: 'question',
    n: 1,
  });
  const asked = () => next(client, 'permission.requested', (payload) => payload.agent === 'look');
  const say = (text: string) =>
    client.request('chat.send', {
      session: session.id,
      target: { to: 'thread', id: thread.id },
      text,
    });
  const permission = asked();
  await say('ask go');
  const held = await permission;
  const runner = lastRunner(harness, id);
  const modify = (text: string) =>
    client.request('agent.modify', { session: session.id, agent: 'look', text });
  const sent = () =>
    harness.runners.filter((item) => item.opts.agent?.id === id).flatMap((item) => item.sent);
  const delivered = () => sent().filter((message) => message.text.includes('the fix'));
  const history = async () =>
    (await client.request('chat.history', { session: session.id, thread: thread.id })).messages.map(
      (message) => message.id,
    );
  const allow = () => client.request('permission.resolve', { id: held.id, decision: 'allow' });
  return { ...ctx, thread, runner, say, asked, modify, sent, delivered, history, allow };
}

test('wakes during a thread turn are held, then delivered in order outside the thread', async () => {
  const entries = ['e1'];
  const ctx = await inThreadTurn(entries);
  const { client, modify, delivered, history, allow } = ctx;
  times.clear();
  entries.push('e2');
  times.set('e2', new Date().toISOString());
  await modify('the fix, first');
  await modify('the fix, second');
  expect(delivered()).toEqual([]);
  const reply = next(client, 'chat.message', (payload) => payload.text.includes('the fix'));
  await allow();
  expect(await reply).not.toHaveProperty('thread');
  expect(delivered().map((message) => message.text)).toEqual(['the fix, first\n\nthe fix, second']);
  entries.push('e3');
  times.set('e3', new Date(Date.now() + 60_000).toISOString());
  expect(await history()).toEqual(['e2']);
  times.clear();
});

test.each(['interrupted', 'failed', 'died'] as const)(
  'a held wake is delivered when the thread turn is %s',
  async (how) => {
    const { client, session, thread, runner, modify, delivered } = await inThreadTurn();
    await modify('the fix');
    expect(delivered()).toEqual([]);
    if (how === 'interrupted') {
      await client.request('chat.interrupt', {
        session: session.id,
        target: { to: 'thread', id: thread.id },
      });
    } else if (how === 'failed') runner.report({ type: 'turn-end', reason: 'failed' });
    else await runner.close();
    await until(() => delivered().length === 1, 'the held message');
    expect(delivered()[0]!.text).toBe('the fix');
  },
);

test('a held wake is discarded when its agent is closed', async () => {
  const { client, session, runner, modify, delivered } = await inThreadTurn();
  await modify('the fix');
  await client.request('agent.close', { session: session.id, agent: 'look' });
  await until(() => runner.closed, 'the runner to stop');
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect(delivered()).toEqual([]);
});

test('a thread message does not overtake the held wakes', async () => {
  const { say, asked, modify, sent, allow, client } = await inThreadTurn();
  await modify('ask the fix');
  const wake = asked();
  await allow();
  const held = await wake;
  await expect(say('and why?')).rejects.toMatchObject({ data: { code: 'THREAD_BUSY' } });
  await client.request('permission.resolve', { id: held.id, decision: 'allow' });
  await expect
    .poll(() =>
      say('and why?').then(
        () => true,
        () => false,
      ),
    )
    .toBe(true);
  const texts = sent().map((message) => message.text);
  expect(texts.findIndex((text) => text.includes('and why?'))).toBeGreaterThan(
    texts.indexOf('ask the fix'),
  );
});

test('a reply taken while the previous runner closes keeps its turn to itself', async () => {
  const entries = ['e1'];
  const ctx = await inThreadTurn(entries);
  const { client, runner, say, asked, modify, delivered, history, allow } = ctx;
  let release!: () => void;
  runner.closeGate = new Promise((resolve) => (release = resolve));
  await allow();
  await until(() => runner.closed, 'the first runner to start closing');
  const permission = asked();
  const replied = say('ask again');
  await modify('the fix');
  release();
  await replied;
  const held = await permission;
  expect(delivered()).toEqual([]);
  await new Promise((resolve) => setTimeout(resolve, 20));
  times.clear();
  entries.push('e2');
  times.set('e2', new Date().toISOString());
  const reply = next(client, 'chat.message', (payload) => payload.text === 'allowed');
  await client.request('permission.resolve', { id: held.id, decision: 'allow' });
  expect(await reply).toHaveProperty('thread');
  await until(() => delivered().length === 1, 'the held message');
  expect(await history()).toContain('e2');
  times.clear();
});

// A plan agent's thread turn has ended and its runner is still closing.
async function closingRunner() {
  const ctx = await inThreadTurn();
  const { client, session, harness, runner, allow } = ctx;
  let release!: () => void;
  runner.closeGate = new Promise((resolve) => (release = resolve));
  await allow();
  await until(() => runner.closed, 'the runner to start closing');
  const id = runner.opts.agent!.id;
  const runners = () => harness.runners.filter((item) => item.opts.agent?.id === id);
  const before = runners().length;
  return {
    ...ctx,
    // Once the server has read what was sent before it.
    releaseOnceRead: async () => {
      await client.request('agent.list', { session: session.id });
      release();
    },
    started: () => runners().slice(before),
  };
}

test('two replies to a thread while the runner closes join one turn on one new runner', async () => {
  const { say, releaseOnceRead, started } = await closingRunner();
  const replies = [say('ask one'), say('ask two')];
  await releaseOnceRead();
  await Promise.all(replies);
  expect(started()).toHaveLength(1);
  expect(started()[0]!.sent.map((message) => message.text.split('\n\n').at(-1))).toEqual([
    'ask one',
    'ask two',
  ]);
});

test('closing the session while a message waits on a closing runner opens no other', async () => {
  const { client, session, harness, modify, sent, releaseOnceRead, started } =
    await closingRunner();
  const modified = modify('the fix');
  const closed = client.request('session.close', { session: session.id });
  await releaseOnceRead();
  await Promise.all([modified, closed]);
  expect(started()).toHaveLength(0);
  expect(harness.runners.filter((runner) => !runner.closed)).toEqual([]);
  expect(sent().filter((message) => message.text.includes('the fix'))).toEqual([]);
  await client.request('session.resume', { session: session.id });
  await modify('the fix, again');
  await until(() => started().length === 1, 'the resumed agent');
  expect(started()[0]!.sent.map((message) => message.text)).toEqual(['the fix, again']);
});

// A cold agent whose start waits on its usage read, with two messages sent meanwhile.
async function heldStart() {
  const ctx = await boot([]);
  const { client, session, harness } = ctx;
  let release!: () => void;
  harness.usageGate = new Promise((resolve) => (release = resolve));
  // Its reply waits for the start.
  const created = client.request('agent.create', {
    session: session.id,
    name: 'look',
    task: 'Look',
    kind: 'research',
    mode: 'cold',
    mission: 'Look.',
  });
  const own = () => harness.runners.filter((runner) => runner.opts.agent);
  await until(() => own().length === 1, 'the runner');
  delete harness.usageGate;
  const runner = own()[0]!;
  const say = (text: string) =>
    client.request('chat.send', {
      session: session.id,
      target: { to: 'agent', name: 'look' },
      text,
    });
  const replies = [say('first'), say('second')];
  // Once the server has read what was sent before it.
  await client.request('agent.list', { session: session.id });
  return { ...ctx, runner, own, created, replies, release };
}

test('messages sent while an agent starts arrive after its brief, in order', async () => {
  const { runner, own, created, replies, release } = await heldStart();
  expect(runner.sent).toEqual([]);
  release();
  await Promise.all([created, ...replies]);
  expect(own()).toHaveLength(1);
  expect(runner.sent).toHaveLength(3);
  expect(runner.sent.slice(1).map((message) => message.text)).toEqual(['first', 'second']);
});

test('messages waiting on a failed start get a new one, brief first', async () => {
  const { runner, own, created, replies, release } = await heldStart();
  vi.spyOn(runner, 'send').mockRejectedValueOnce(new Error('brief refused'));
  release();
  await Promise.all([created, ...replies]);
  expect(runner.sent).toEqual([]);
  expect(runner.closed).toBe(true);
  expect(own()).toHaveLength(2);
  const texts = own()[1]!.sent.map((message) => message.text);
  expect(own()[1]!.resumed).toBeUndefined();
  expect(texts[0]).toContain('Look.');
  expect(texts.slice(1)).toEqual(['first', 'second']);
});

test.each(['agent.close', 'session.close'] as const)(
  '%s while messages wait for the brief refuses them',
  async (method) => {
    const { client, session, runner, own, created, replies, release } = await heldStart();
    const refused = Promise.all(
      replies.map((reply) =>
        expect(reply).rejects.toThrow(method === 'agent.close' ? /is closed/ : /is closing/),
      ),
    );
    if (method === 'agent.close') {
      await client.request(method, { session: session.id, agent: 'look' });
    } else await client.request(method, { session: session.id });
    await refused;
    expect(runner.closed).toBe(true);
    expect(runner.sent).toEqual([]);
    expect(own()).toHaveLength(1);
    release();
    await created;
  },
);

test('two modifies while the runner closes start one runner and arrive in order', async () => {
  const { modify, releaseOnceRead, started } = await closingRunner();
  const modified = [modify('the fix, first'), modify('the fix, second')];
  await releaseOnceRead();
  await Promise.all(modified);
  expect(started()).toHaveLength(1);
  expect(started()[0]!.sent.map((message) => message.text)).toEqual([
    'the fix, first',
    'the fix, second',
  ]);
});

// An agent with two questions, and a thread open on the first.
async function discussed() {
  const room = toggled();
  const ctx = await boot([], room.decider);
  const { client, session } = ctx;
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
  const say = (thread: number, text: string, messageId: string = randomUUID()) =>
    client.request('chat.send', {
      session: session.id,
      target: { to: 'thread', id: thread },
      text,
      messageId,
    });
  const look = async () => {
    const snapshot = await client.request('state.snapshot', {});
    return snapshot.workspaces[0]!.sessions[0]!.agents.find((agent) => agent.name === 'look')!;
  };
  const read = (text: string) =>
    ctx.harness.runners.some(
      (runner) =>
        runner.opts.agent?.id === id && runner.sent.some((sent) => sent.text.includes(text)),
    );
  await until(
    () => !ctx.harness.runners.some((runner) => runner.opts.agent && !runner.closed),
    'its end',
  );
  // Whether that message reached it headed by the opening of its thread.
  const opened = (text: string) =>
    ctx.harness.runners.some((runner) =>
      runner.sent.some(
        (sent) => sent.text.includes(text) && sent.text.includes('Discuss only: change no file'),
      ),
    );
  return { ...ctx, room, open, say, look, read, opened };
}

test('a thread message that waits for room shows it, is queued and can be withdrawn', async () => {
  const { client, session, room, open, say, look, read, opened } = await discussed();
  const first = await open(1);
  room.full = true;
  const messageId = randomUUID();
  expect(await say(first, 'why ioredis?', messageId)).toMatchObject({ state: 'queued' });
  expect(await look()).toMatchObject({
    status: 'discussing',
    note: 'waiting for room: the room is full',
    waitingForRoom: { since: expect.any(String) },
  });
  expect(
    await client.request('chat.withdraw', {
      session: session.id,
      agent: 'look',
      messageId,
    }),
  ).toMatchObject({ withdrawn: true });
  expect((await look()).waitingForRoom).toBeUndefined();
  room.full = false;
  // It never reached the agent: the thread is still to be opened.
  await say(first, 'then why?');
  await until(() => read('then why?'), 'the same thread');
  expect(opened('then why?')).toBe(true);
});

test('a thread message is refused while the agent waits for room to do other work', async () => {
  const { client, session, room, open, say, read } = await discussed();
  const first = await open(1);
  room.full = true;
  await client.request('agent.modify', { session: session.id, agent: 'look', text: 'use redis' });
  await expect(say(first, 'why ioredis?')).rejects.toThrow('outside any thread');
  room.full = false;
  await until(() => read('use redis'), 'the rework');
});

test('the opening of a thread passes on when the message carrying it is withdrawn', async () => {
  const { client, session, room, open, say, read, opened } = await discussed();
  const first = await open(1);
  room.full = true;
  const messageId = randomUUID();
  await say(first, 'never mind', messageId);
  await say(first, 'rather this');
  await client.request('chat.withdraw', { session: session.id, agent: 'look', messageId });
  room.full = false;
  await until(() => read('rather this'), 'the second message');
  expect(opened('rather this')).toBe(true);
});

test('a thread message that leaves the queue with no runner frees its agent', async () => {
  const { client, session, harness, room, open, say, read, opened } = await discussed();
  const first = await open(1);
  const second = await open(2);
  const idle = () =>
    until(() => !harness.runners.some((runner) => runner.opts.agent && !runner.closed), 'its end');

  room.full = true;
  await say(first, 'lost to the close');
  await client.request('session.close', { session: session.id });
  await client.request('session.resume', { session: session.id });
  room.full = false;
  await say(first, 'after the close');
  await until(() => read('after the close'), 'the message after the close');
  expect(opened('after the close')).toBe(true);
  await idle();

  room.full = true;
  await say(second, 'lost to a failed start');
  harness.startError = new Error('no process');
  room.full = false;
  await new Promise((resolve) => setTimeout(resolve, 150));
  harness.startError = undefined;
  await say(second, 'after the failure');
  await until(() => read('after the failure'), 'the message after the failure');
  expect(opened('after the failure')).toBe(true);
});

test('a spec change goes inside the block a thread message opens with', async () => {
  const ctx = await boot(['e1']);
  const { client, session, harness, env, root } = ctx;
  const id = await agentWith(ctx, 'plan', QUESTIONS);
  const folder = join(root, 'specs');
  mkdirSync(folder);
  const cart = (rules: string) => writeFileSync(join(folder, 'cart.md'), `# Cart\n\n${rules}\n`);
  cart('Rules.');
  writeFileSync(
    join(folder, 'rucher-index.yaml'),
    'version: 1\nentries:\n  - path: cart.md\n    description: "Cart"\n    type: feature\n',
  );
  const store = openCarnetStore({ env });
  try {
    const carnet = store.workspace('shop');
    carnet.specs.add(session.id, { path: folder });
    carnet.specs.piece(session.id, 'cart', { agent: 'look' });
  } finally {
    store.close();
  }
  cart('New rules.');

  const { thread } = await client.request('discussion.open', {
    session: session.id,
    agent: 'look',
    item: 'question',
    n: 1,
  });
  await client.request('chat.send', {
    session: session.id,
    target: { to: 'thread', id: thread.id },
    text: 'why?',
  });
  await until(() => lastRunner(harness, id).sent.at(-1)!.text.includes('why?'), 'the message');
  const { text } = lastRunner(harness, id).sent.at(-1)!;
  expect(text.match(/<rucher-context>/g)).toHaveLength(1);
  expect(text).toContain('what your work relies on.\n</rucher-context>\n\nwhy?');
});
