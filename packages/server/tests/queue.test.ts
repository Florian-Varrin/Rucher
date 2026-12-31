import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test, vi } from 'vite-plus/test';
import { createWorkspace, openCarnet } from '@rucher/core';
import type { Client, MethodParams, RunnerInput, SendMoment } from '@rucher/protocol';
import { connectOrSpawn } from '@rucher/protocol/node';
import { startServer } from '../src/index.ts';
import { fakeHarness } from './fake-harness.ts';
import { roomy } from './roomy.ts';
import { LONG } from '../../system/tests/patience.ts';

const stops: (() => Promise<void>)[] = [];

afterEach(async () => {
  for (const stop of stops.splice(0)) await stop();
});

const SESSION = 'queue';

function home() {
  const root = mkdtempSync(join(tmpdir(), 'rucher-queue-'));
  const env: NodeJS.ProcessEnv = {
    RUCHER_HOME: root,
    HOME: root,
    CLAUDE_CONFIG_DIR: join(root, 'claude'),
  };
  const repo = join(root, 'repos', 'shop-api');
  mkdirSync(repo, { recursive: true });
  createWorkspace('shop', { repos: [repo], env });
  return { root, env };
}

// `transcript`: the ids the harness recorded.
async function serve({ root, env } = home(), transcript: string[] = []) {
  const harness = fakeHarness();
  const server = await startServer({
    env,
    version: '0.0.0-test',
    harness: () => harness,
    history: () =>
      Promise.resolve({
        messages: transcript.map((id) => ({ id, role: 'user' as const, text: id, context: [] })),
        start: 0,
        total: transcript.length,
      }),
    socketPath: join(root, 'run', 'server.sock'),
    pollMs: 20,
    idleMinutes: 0,
    decider: roomy,
  });
  let stopped: Promise<void> | undefined;
  const stop = () => (stopped ??= server.stop());
  stops.push(stop);
  const client = await connectOrSpawn({
    socketPath: server.socketPath,
    clientInfo: { name: 'test' },
  });
  stops.unshift(() => Promise.resolve(client.close()));
  const events: string[] = [];
  client.on('chat.queued', (event) => events.push(`${event.state} ${event.text}`));
  client.on('chat.withdrawn', (event) => events.push(`${event.reason} ${event.text}`));
  client.on('chat.message', (event) => {
    if (event.role === 'user') events.push(`user ${event.text}`);
  });
  return { client, harness, events, stop, home: { root, env } };
}

type Extra = Partial<MethodParams<'chat.send'>>;

function chat(client: Client) {
  const send = (text: string, extra: Extra = {}) =>
    client.request('chat.send', { session: SESSION, target: { to: 'main' }, text, ...extra });
  const waiting = async () =>
    (await client.request('chat.history', { session: SESSION })).queued?.map(
      (item) => `${item.state} ${item.text}`,
    );
  const activity = async () =>
    (await client.request('state.snapshot', {})).runners.find((item) => item.agent === null)
      ?.activity;
  const idle = () => vi.waitFor(async () => expect(await activity()).toBe('idle'), LONG);
  const stopTurn = () =>
    client.request('chat.interrupt', { session: SESSION, target: { to: 'main' } });
  return { send, waiting, activity, idle, stopTurn };
}

// A turn held open by a permission, during which the harness keeps what it is sent.
async function working(served: Awaited<ReturnType<typeof serve>>) {
  const actions = chat(served.client);
  await served.client.request('session.create', {
    workspace: 'shop',
    name: SESSION,
    kind: 'active',
  });
  await actions.send('ask go');
  const runner = served.harness.runners.at(-1)!;
  runner.holding = true;
  const sent = () => runner.sent.map((input) => input.text);
  const done = () => runner.report({ type: 'turn-end', reason: 'done' });
  return { ...served, ...actions, runner, sent, done };
}

test('a queued message waits for the turn to end, and one goes out per turn in order', async () => {
  const { send, waiting, runner, sent, done, idle } = await working(await serve());
  expect(await send('second')).toMatchObject({ state: 'queued' });
  await send('third');
  expect(sent()).toEqual(['ask go']);
  expect(await waiting()).toEqual(['queued second', 'queued third']);
  done();
  await vi.waitFor(() => expect(sent()).toEqual(['ask go', 'second']), LONG);
  expect(await waiting()).toEqual(['queued third']);
  await runner.read('prompt');
  await vi.waitFor(() => expect(sent()).toEqual(['ask go', 'second', 'third']), LONG);
  await runner.read('prompt');
  await idle();
  expect(await waiting()).toEqual([]);
});

test('the history says when a message that waited was sent', async () => {
  const messageId = randomUUID();
  const served = await serve(home(), [messageId, 'direct']);
  const { send } = await working(served);
  const before = new Date().toISOString();
  await send('second', { messageId });
  const after = new Date().toISOString();
  const { messages } = await served.client.request('chat.history', { session: SESSION });
  const sent = messages.find((message) => message.id === messageId)?.sentAt;
  expect(sent && sent >= before && sent <= after).toBe(true);
  expect(messages.find((message) => message.id === 'direct')).not.toHaveProperty('sentAt');
});

test('a queued message is edited, forced and withdrawn; a read one no longer is', async () => {
  const { client, send, waiting, runner, events } = await working(await serve());
  const messageId = randomUUID();
  await send('second', { messageId });
  await send('third');
  const edit = (text: string) => client.request('chat.edit', { session: SESSION, messageId, text });
  expect(await edit('second, edited')).toEqual({ edited: true });
  expect(await client.request('chat.force', { session: SESSION })).toEqual({ state: 'forced' });
  expect(runner.sent.at(-1)?.text).toBe('second, edited');
  expect(await edit('too late')).toEqual({ edited: false });
  expect(await waiting()).toEqual(['forced second, edited', 'queued third']);
  await runner.read('mid-turn');
  await vi.waitFor(() => expect(events.at(-1)).toBe('user second, edited'), LONG);
  expect(await client.request('chat.withdraw', { session: SESSION, messageId })).toEqual({
    withdrawn: false,
  });
  expect(await client.request('chat.force', { session: SESSION, messageId })).toEqual({
    state: 'none',
  });
});

test('forcing a forced message interrupts, and it opens the next turn alone', async () => {
  const { client, send, runner, sent, activity, events } = await working(await serve());
  const messageId = randomUUID();
  await send('now', { messageId, mode: 'steer' });
  await send('later');
  expect(await client.request('chat.force', { session: SESSION, messageId })).toEqual({
    state: 'interrupted',
  });
  expect(await activity()).not.toBe('idle');
  await vi.waitFor(() => expect(sent()).toEqual(['ask go', 'now', 'now']), LONG);
  await runner.read('prompt');
  await vi.waitFor(() => expect(sent()).toEqual(['ask go', 'now', 'now', 'later']), LONG);
  expect(events.filter((event) => event === 'user now')).toHaveLength(1);
});

test.each(['none', 'requeue'] as const)('a harness that cannot steer (%s)', async (how) => {
  const served = await serve();
  if (how === 'none') served.harness.capabilities = { ...served.harness.capabilities, steer: how };
  const { client, send, waiting, runner, sent } = await working(served);
  if (how === 'requeue') runner.steering = how;
  await send('first');
  expect(await send('now', { mode: 'steer' })).toMatchObject({ state: 'queued' });
  expect(await waiting()).toEqual(['queued now', 'queued first']);
  if (how === 'requeue') return;
  expect(await client.request('chat.force', { session: SESSION })).toEqual({
    state: 'interrupted',
  });
  await vi.waitFor(() => expect(sent()).toEqual(['ask go', 'now']), LONG);
});

test('a Stop holds the queue, forced messages back at its head, until the next message', async () => {
  const { send, waiting, sent, idle, stopTurn, runner } = await working(await serve());
  await send('queued one');
  await send('forced one', { mode: 'steer' });
  await stopTurn();
  await idle();
  expect(await waiting()).toEqual(['queued forced one', 'queued queued one']);
  expect(runner.unread).toEqual([]);
  runner.holding = false;
  expect(await send('go on')).toMatchObject({ state: 'sent' });
  await vi.waitFor(
    () => expect(sent()).toEqual(['ask go', 'forced one', 'go on', 'forced one', 'queued one']),
    LONG,
  );
});

test('a Stop too late for a forced message leaves it to open the next turn', async () => {
  const { send, waiting, sent, activity, idle, stopTurn, runner } = await working(await serve());
  await send('forced one', { mode: 'steer' });
  await send('queued one');
  runner.withdraw = () => Promise.resolve(false);
  await stopTurn();
  expect(await activity()).toBe('working');
  await runner.read('prompt');
  await idle();
  expect(sent()).toEqual(['ask go', 'forced one']);
  expect(await waiting()).toEqual(['queued queued one']);
});

test('a failed turn keeps the queue unsent', async () => {
  const { send, waiting, runner, sent, idle } = await working(await serve());
  await send('second');
  runner.report({ type: 'turn-end', reason: 'failed' });
  await idle();
  expect(await waiting()).toEqual(['queued second']);
  expect(sent()).toEqual(['ask go']);
});

test('a server text waits its turn under its label, and cannot be edited', async () => {
  const { client, harness, send, waiting, sent, done, activity, events } = await working(
    await serve(),
  );
  await send('second');
  await client.request('launch.request', { session: SESSION, instruction: 'Plan the cache' });
  const { queued } = await client.request('chat.history', { session: SESSION });
  const row = queued![1]!;
  expect(row.label).toBe('Launch request 1: Plan the cache');
  expect(
    await client.request('chat.edit', { session: SESSION, messageId: row.messageId, text: 'x' }),
  ).toEqual({ edited: false });
  done();
  await vi.waitFor(() => expect(sent()).toHaveLength(2), LONG);
  await harness.runners[0]!.read('prompt');
  await vi.waitFor(() => expect(sent()).toHaveLength(3), LONG);
  expect(await activity()).toBe('working');
  expect(await waiting()).toEqual([]);
  expect(events.at(-1)).toBe('user Launch request 1: Plan the cache');
});

test('withdrawing a launch request dismisses its proposal', async () => {
  const { client, waiting } = await working(await serve());
  await client.request('launch.request', { session: SESSION, instruction: 'Plan the cache' });
  const { queued } = await client.request('chat.history', { session: SESSION });
  await client.request('chat.withdraw', { session: SESSION, messageId: queued![0]!.messageId });
  expect(await waiting()).toEqual([]);
  await expect(
    client.request('launch.dismiss', { session: SESSION, proposal: 1 }),
  ).rejects.toMatchObject({ data: { code: 'LAUNCH_PROPOSAL_NOT_READY' } });
});

test.each([false, true])('a restart keeps the queue (forced message read: %s)', async (read) => {
  const first = await working(await serve());
  const forced = randomUUID();
  await first.send('queued one');
  await first.send('forced one', { mode: 'steer', messageId: forced });
  await first.stop();

  const again = await serve(first.home, read ? [forced] : []);
  const actions = chat(again.client);
  await again.client.request('session.resume', { session: SESSION });
  const left = read ? ['queued queued one'] : ['queued forced one', 'queued queued one'];
  await vi.waitFor(async () => expect(await actions.waiting()).toEqual(left), LONG);
  const runner = again.harness.runners.at(-1)!;
  expect(runner.sent).toEqual([]);
  await actions.send('go on');
  const out = ['go on', ...(read ? [] : ['forced one']), 'queued one'];
  await vi.waitFor(() => expect(runner.sent.map((input) => input.text)).toEqual(out), LONG);
});

test('an agent woken during its turn is not told as ended while the text waits', async () => {
  const { client, harness } = await serve();
  await client.request('session.create', { workspace: 'shop', name: SESSION, kind: 'active' });
  await chat(client).send('hi');
  await client.request('agent.create', {
    session: SESSION,
    name: 'look',
    task: 'Look',
    kind: 'research',
    mode: 'cold',
    mission: 'ask look',
  });
  const agent = harness.runners.find((runner) => runner.opts.agent !== undefined)!;
  agent.holding = true;
  const heard: string[] = [];
  client.on('chat.queued', (event) => heard.push(event.text));
  client.on('chat.message', (event) => {
    if (event.agent === 'look') heard.push(event.text);
  });
  await client.request('agent.modify', { session: SESSION, agent: 'look', text: 'Also the cron.' });
  await vi.waitFor(() => expect(agent.unread).toHaveLength(1), LONG);
  agent.report({ type: 'turn-end', reason: 'done' });
  await client.request('state.snapshot', {});
  expect(agent.closed).toBe(false);
  expect(heard).toEqual([]);
});

// Holds withdraw() open until the returned function is called.
function gateWithdraw(runner: Awaited<ReturnType<typeof working>>['runner']) {
  let open!: () => void;
  const gate = new Promise<void>((resolve) => (open = resolve));
  const withdraw = runner.withdraw.bind(runner);
  const asked = vi.fn();
  runner.withdraw = async (id) => {
    asked();
    await gate;
    return withdraw(id);
  };
  return { open, asked: () => vi.waitFor(() => expect(asked).toHaveBeenCalled(), LONG) };
}

test('a message sent after a Stop, before the turn ends, goes out ahead of the held ones', async () => {
  const { send, waiting, sent, stopTurn, runner } = await working(await serve());
  await send('held one');
  runner.interrupt = () => Promise.resolve();
  await stopTurn();
  await send('correction');
  expect(await waiting()).toEqual(['queued correction', 'queued held one']);
  runner.report({ type: 'turn-end', reason: 'interrupted' });
  await vi.waitFor(() => expect(sent()).toEqual(['ask go', 'correction']), LONG);
});

test('a message sent while a failed turn takes its forced ones back goes out', async () => {
  const { send, sent, runner } = await working(await serve());
  await send('forced one', { mode: 'steer' });
  const gate = gateWithdraw(runner);
  runner.report({ type: 'turn-end', reason: 'failed' });
  await gate.asked();
  await send('again');
  gate.open();
  await vi.waitFor(() => expect(sent()).toEqual(['ask go', 'forced one', 'again']), LONG);
});

test('a message sent while a Stop takes the forced ones back goes out, uninterrupted', async () => {
  const { client, send, sent, stopTurn, runner, done } = await working(await serve());
  await send('forced one', { mode: 'steer' });
  const gate = gateWithdraw(runner);
  const interrupted = vi.spyOn(runner, 'interrupt');
  done();
  await client.request('state.snapshot', {});
  const stopping = stopTurn();
  await gate.asked();
  await send('again');
  gate.open();
  expect(await stopping).toEqual({ interrupted: true });
  await vi.waitFor(() => expect(sent()).toEqual(['ask go', 'forced one', 'again']), LONG);
  expect(interrupted).not.toHaveBeenCalled();
});

test.each(['failed turn', 'Stop'])(
  'a message steered while a %s takes the forced ones back is sent once',
  async (during) => {
    const { send, sent, stopTurn, runner } = await working(await serve());
    await send('forced one', { mode: 'steer' });
    const gate = gateWithdraw(runner);
    const stopping = during === 'Stop' ? stopTurn() : undefined;
    if (!stopping) runner.report({ type: 'turn-end', reason: 'failed' });
    await gate.asked();
    expect(await send('correction', { mode: 'steer' })).toMatchObject({ state: 'forced' });
    gate.open();
    await stopping;
    await runner.read('prompt');
    await vi.waitFor(() => expect(sent()).toContain('forced one'), LONG);
    expect(sent().filter((text) => text === 'correction')).toHaveLength(1);
  },
);

test('a second force that comes just after the read leaves the queue going', async () => {
  const { client, send, sent, runner, done } = await working(await serve());
  const messageId = randomUUID();
  await send('now', { messageId, mode: 'steer' });
  await send('later');
  await runner.read('mid-turn');
  await client.request('chat.force', { session: SESSION, messageId });
  done();
  await vi.waitFor(() => expect(sent()).toEqual(['ask go', 'now', 'later']), LONG);
});

test('a compaction asked during a turn takes its place in the queue', async () => {
  const served = await working(await serve());
  const { client, send, waiting, sent, done, runner, events } = served;
  await send('first');
  await client.request('chat.compact', {
    session: SESSION,
    target: { to: 'main' },
    focus: 'the cart',
  });
  await send('second');
  expect(sent()).toEqual(['ask go']);
  expect(await waiting()).toEqual(['queued first', 'queued the cart', 'queued second']);
  runner.compactHeld = true;
  done();
  await vi.waitFor(() => expect(sent()).toEqual(['ask go', 'first']), LONG);
  await runner.read('prompt');
  await vi.waitFor(() => expect(runner.compactions).toBe(1), LONG);
  expect(events).toContain('user Compact');
  expect(sent()).toEqual(['ask go', 'first']);
  await runner.compactDone();
  await vi.waitFor(() => expect(sent()).toEqual(['ask go', 'first', 'second']), LONG);
});

test('a send the runner refuses leaves the session idle, its queue held', async () => {
  const { send, idle, runner } = await working(await serve());
  runner.report({ type: 'turn-end', reason: 'done' });
  await idle();
  runner.send = () => Promise.reject(new Error('gone'));
  await expect(send('lost')).rejects.toThrow('gone');
  await idle();
});

test('a queued message stays queued when the harness send fails', async () => {
  const { send, waiting, idle, runner, done } = await working(await serve());
  await send('later');
  expect(await waiting()).toEqual(['queued later']);
  runner.send = () => Promise.reject(new Error('gone'));
  done();
  await idle();
  expect(await waiting()).toEqual(['queued later']);
});

test.each([false, true])(
  'a forced message of a closed session is settled when withdrawn (read: %s)',
  async (read) => {
    const messageId = randomUUID();
    const first = await working(await serve(home(), read ? [messageId] : []));
    await first.send('forced one', { mode: 'steer', messageId });
    await first.client.request('session.close', { session: SESSION });
    expect(await first.client.request('chat.withdraw', { session: SESSION, messageId })).toEqual({
      withdrawn: !read,
    });
    expect(await first.waiting()).toEqual([]);
  },
);

test('a queued message says how many images it carries', async () => {
  const served = await working(await serve());
  served.harness.capabilities.images = true;
  const image = { mediaType: 'image/png' as const, data: 'AA==' };
  await served.send('look [Image #1]', { images: [image, image] });
  const { queued } = await served.client.request('chat.history', { session: SESSION });
  expect(queued).toMatchObject([{ text: 'look [Image #1]\n[image]', images: 2 }]);
});

const image = { mediaType: 'image/png' as const, data: 'AA==' };
const given = (input: RunnerInput) => [input.text, input.images?.map((each) => each.number)];

async function pictured() {
  const served = await working(await serve());
  served.harness.capabilities.images = true;
  const images = (count: number, first = 1) =>
    Array.from({ length: count }, (_, at) => ({ ...image, number: first + at }));
  const next = async () =>
    (await served.client.request('chat.history', { session: SESSION })).nextImage;
  return { ...served, images, next };
}

test('image numbers go on through the conversation, for a client that numbers from 1', async () => {
  const { send, next, client, runner, done, idle } = await pictured();
  done();
  await idle();
  runner.holding = false;
  const shown: [string, number | undefined][] = [];
  client.on('chat.message', (event) => {
    if (event.role === 'user') shown.push([event.text, event.firstImage]);
  });
  await send('[Image #1] and [Image #2]', { images: [image, image] });
  await idle();
  await send('not [Image #2], but [Image #1]', { images: [image] });
  await vi.waitFor(() => expect(shown).toHaveLength(2), LONG);
  expect(shown).toEqual([
    ['[Image #1] and [Image #2]', 1],
    ['not [Image #2], but [Image #3]', 3],
  ]);
  expect(given(runner.sent.at(-1)!)).toEqual(['not [Image #2], but [Image #3]', [3]]);
  expect(await next()).toBe(4);
});

test('a waiting message keeps its numbers when edited, and frees them when withdrawn', async () => {
  const { send, images, next, client, runner, done } = await pictured();
  const first = randomUUID();
  const second = randomUUID();
  await send('a [Image #1]', { images: images(1), messageId: first });
  // Numbered by a client that had not heard of the first; a number typed by hand stays.
  await send('as in [Image #1]: [Image #5]', { images: images(1, 5), messageId: second });
  const queued = async () =>
    (await client.request('chat.history', { session: SESSION })).queued?.map((each) => [
      each.text,
      each.firstImage,
    ]);
  expect(await queued()).toEqual([
    ['a [Image #1]', 1],
    ['as in [Image #1]: [Image #2]', 2],
  ]);
  const edit = (messageId: string, text: string, count: number, from: number) =>
    client.request('chat.edit', {
      session: SESSION,
      messageId,
      text,
      images: images(count, from),
    });
  await edit(second, '[Image #2] [Image #3]', 2, 2);
  expect((await queued())![1]).toEqual(['[Image #2] [Image #3]', 2]);
  // The first grows past the second's numbers: it moves after them, text and labels together.
  await edit(first, '[Image #1] [Image #2]', 2, 1);
  expect((await queued())![0]).toEqual(['[Image #4] [Image #5]', 4]);
  expect(await next()).toBe(6);
  await client.request('chat.withdraw', { session: SESSION, messageId: first });
  expect(await next()).toBe(4);
  await send('again [Image #1]', { images: images(1) });
  expect((await queued())!.at(-1)).toEqual(['again [Image #4]', 4]);
  done();
  await vi.waitFor(
    () => expect(given(runner.sent.at(-1)!)).toEqual(['[Image #2] [Image #3]', [2, 3]]),
    LONG,
  );
  await runner.read('prompt');
});

test('the numbers go on after a restart, from the record and from the queue', async () => {
  const first = await pictured();
  await first.send('[Image #1]', { images: first.images(1) });
  await first.stop();
  const served = await serve(first.home);
  served.harness.capabilities.images = true;
  const { nextImage } = await served.client.request('chat.history', { session: SESSION });
  expect(nextImage).toBe(2);
  const { sessions } = await served.client.request('session.list', {});
  served.harness.recordedImages = { [sessions[0]!.id]: 8 };
  expect((await served.client.request('chat.history', { session: SESSION })).nextImage).toBe(9);
});

async function choosing(served: Awaited<ReturnType<typeof working>>) {
  const add = async (text: string, extra: Extra = {}) => {
    const messageId = randomUUID();
    await served.send(text, { messageId, ...extra });
    return messageId;
  };
  const choose = (messageId: string, moment: SendMoment) =>
    served.client.request('chat.moment', { session: SESSION, messageId, moment });
  const timing = async (messageId: string) => {
    const { queued } = await served.client.request('chat.history', { session: SESSION });
    const found = queued!.find((item) => item.messageId === messageId)!.timing!;
    return {
      chosen: found.chosen,
      next: found.next,
      greyed: Object.fromEntries(
        found.options.flatMap((option) =>
          option.unavailable ? [[option.moment, option.unavailable]] : [],
        ),
      ),
    };
  };
  return { ...served, add, choose, timing };
}

test('a waiting message moves between after the turn and after the call, keeping its place', async () => {
  const { add, choose, timing, waiting, runner, sent } = await choosing(
    await working(await serve()),
  );
  await add('first');
  const second = await add('second');
  await add('third');
  expect(await timing(second)).toEqual({ chosen: 'turn', next: 'call', greyed: {} });

  expect(await choose(second, 'call')).toEqual({});
  expect(await timing(second)).toEqual({ chosen: 'call', next: 'now', greyed: {} });
  expect(await waiting()).toEqual(['queued first', 'forced second', 'queued third']);
  // Again: the same choice does nothing.
  expect(await choose(second, 'call')).toEqual({});
  expect(sent()).toEqual(['ask go', 'second']);

  expect(await choose(second, 'turn')).toEqual({});
  expect(runner.unread).toEqual([]);
  expect(await waiting()).toEqual(['queued first', 'queued second', 'queued third']);
});

test('now cuts the turn at once and sends its own message alone, the others in order', async () => {
  const { add, choose, waiting, runner, sent, events, activity } = await choosing(
    await working(await serve()),
  );
  await add('first');
  await add('slipped', { mode: 'steer' });
  const last = await add('last');
  expect(await choose(last, 'now')).toEqual({});
  await vi.waitFor(() => expect(sent()).toEqual(['ask go', 'slipped', 'last']), LONG);
  expect(runner.unread.map((input) => input.text)).toEqual(['last']);
  expect(await activity()).not.toBe('idle');
  expect(await waiting()).toEqual(['queued first', 'queued slipped']);
  await runner.read('prompt');
  await vi.waitFor(() => expect(sent()).toEqual(['ask go', 'slipped', 'last', 'first']), LONG);
  expect(events.filter((event) => event === 'user last')).toHaveLength(1);
});

test('a slipped message chosen now is taken back and opens the next turn, read once', async () => {
  const { add, choose, timing, waiting, runner, sent, events } = await choosing(
    await working(await serve()),
  );
  const slipped = await add('slipped', { mode: 'steer' });
  const other = await add('other', { mode: 'steer' });
  runner.interrupt = () => Promise.resolve();
  expect(await choose(slipped, 'now')).toEqual({});
  expect(await timing(slipped)).toMatchObject({ chosen: 'now' });
  expect(await choose(slipped, 'turn')).toEqual({ refused: 'It is being sent now' });
  expect(await waiting()).toEqual(['queued slipped', 'queued other']);
  expect(await timing(other)).toMatchObject({ chosen: 'turn' });
  expect(runner.unread).toEqual([]);
  runner.report({ type: 'turn-end', reason: 'interrupted' });
  await vi.waitFor(() => expect(sent()).toEqual(['ask go', 'slipped', 'other', 'slipped']), LONG);
  await runner.read('prompt');
  await vi.waitFor(
    () => expect(sent()).toEqual(['ask go', 'slipped', 'other', 'slipped', 'other']),
    LONG,
  );
  expect(events.filter((event) => event === 'user slipped')).toHaveLength(1);
});

// The harness has opened the next turn with the message, the server not told of the end yet.
test.each(['chat.moment', 'chat.force'] as const)(
  '%s does not cut a turn the harness opened with that message',
  async (method) => {
    const { client, add, choose, runner, sent, done, events } = await choosing(
      await working(await serve()),
    );
    const id = await add('slipped', { mode: 'steer' });
    runner.unread.length = 0;
    const interrupt = vi.spyOn(runner, 'interrupt');
    if (method === 'chat.moment') {
      expect(await choose(id, 'now')).toEqual({
        refused: 'Too late: the model has already read this message',
      });
    } else {
      expect(await client.request('chat.force', { session: SESSION, messageId: id })).toEqual({
        state: 'none',
      });
    }
    expect(interrupt).not.toHaveBeenCalled();
    done();
    runner.report({ type: 'delivered', id });
    await vi.waitFor(() => expect(events.at(-1)).toBe('user slipped'), LONG);
    expect(sent()).toEqual(['ask go', 'slipped']);
  },
);

test('now waits for a turn the harness opens with another message, then cuts it', async () => {
  const { add, choose, timing, runner, sent, done } = await choosing(await working(await serve()));
  const slipped = await add('slipped', { mode: 'steer' });
  const urgent = await add('urgent');
  runner.withdraw = () => Promise.resolve(false);
  const interrupt = vi.spyOn(runner, 'interrupt');
  done();
  expect(await choose(urgent, 'now')).toEqual({});
  expect(interrupt).not.toHaveBeenCalled();
  expect(await timing(urgent)).toMatchObject({ chosen: 'now' });
  runner.unread.length = 0;
  runner.report({ type: 'delivered', id: slipped });
  await vi.waitFor(() => expect(sent()).toEqual(['ask go', 'slipped', 'urgent']), LONG);
  expect(interrupt).toHaveBeenCalledTimes(1);
});

test('a message slipped in while now takes the others back is taken back too', async () => {
  const { add, choose, waiting, runner, sent } = await choosing(await working(await serve()));
  await add('slipped', { mode: 'steer' });
  const urgent = await add('urgent');
  const gate = gateWithdraw(runner);
  const now = choose(urgent, 'now');
  await gate.asked();
  await add('late', { mode: 'steer' });
  gate.open();
  expect(await now).toEqual({});
  await vi.waitFor(() => expect(sent().at(-1)).toBe('urgent'), LONG);
  expect(await waiting()).toEqual(['queued slipped', 'queued late']);
});

test('now can be chosen again once another message opened the turn', async () => {
  const { add, choose, timing, runner } = await choosing(await working(await serve()));
  const urgent = await add('urgent');
  const other = await add('other');
  runner.interrupt = () => Promise.resolve();
  await choose(urgent, 'now');
  runner.report({ type: 'delivered', id: other });
  await vi.waitFor(
    async () => expect(await timing(urgent)).toMatchObject({ chosen: 'turn' }),
    LONG,
  );
});

test('now drops a launch request whose proposal was dismissed', async () => {
  const { client, choose, stopTurn, idle, sent, waiting, home } = await choosing(
    await working(await serve()),
  );
  await client.request('launch.request', { session: SESSION, instruction: 'Plan the cache' });
  const { queued } = await client.request('chat.history', { session: SESSION });
  await stopTurn();
  await idle();
  const { runners } = await client.request('state.snapshot', {});
  const carnet = openCarnet({ cwd: join(home.root, 'repos', 'shop-api'), env: home.env });
  carnet.launchProposals.dismiss(runners[0]!.session, 1);
  carnet.close();
  expect(await choose(queued![0]!.messageId, 'now')).toEqual({
    refused: 'That message no longer waits in the queue',
  });
  expect(sent()).toEqual(['ask go']);
  expect(await waiting()).toEqual([]);
});

test('a client id that is not v4 is replaced by one of the server', async () => {
  const { send } = await working(await serve());
  const given = '00000000-0000-7000-8000-000000000001';
  const result = await send('second', { messageId: given });
  expect(result.messageId).not.toBe(given);
});

test('one of two slipped messages goes back alone', async () => {
  const { add, choose, waiting, runner } = await choosing(await working(await serve()));
  const one = await add('one', { mode: 'steer' });
  await add('two', { mode: 'steer' });
  expect(await choose(one, 'turn')).toEqual({});
  expect(await waiting()).toEqual(['queued one', 'forced two']);
  expect(runner.unread.map((input) => input.text)).toEqual(['two']);
});

test('going back is refused once the model has read the message', async () => {
  const { add, choose, waiting, runner, sent, events } = await choosing(
    await working(await serve()),
  );
  const id = await add('slipped', { mode: 'steer' });
  // Read, the server not told yet: the harness can no longer give it back.
  runner.withdraw = () => Promise.resolve(false);
  expect(await choose(id, 'turn')).toEqual({
    refused: 'Too late: the model has already read this message',
  });
  expect(await waiting()).toEqual(['forced slipped']);
  await runner.read('mid-turn');
  await vi.waitFor(() => expect(events.at(-1)).toBe('user slipped'), LONG);
  expect(await choose(id, 'turn')).toEqual({ refused: 'The model has already read this message' });
  expect(sent()).toEqual(['ask go', 'slipped']);
});

test('a message with images keeps them from one moment to the other', async () => {
  const served = await pictured();
  const { add, choose, done, sent, runner } = await choosing(served);
  const id = await add('look', { images: served.images(2) });
  await choose(id, 'call');
  await choose(id, 'turn');
  done();
  await vi.waitFor(() => expect(sent()).toHaveLength(3), LONG);
  expect(given(runner.sent.at(-1)!)).toEqual(['look', [1, 2]]);
});

test('two clients choosing at once are served one after the other', async () => {
  const served = await choosing(await working(await serve()));
  const { add, choose, waiting, runner, sent } = served;
  const id = await add('slipped', { mode: 'steer' });
  const gate = gateWithdraw(runner);
  const back = choose(id, 'turn');
  await gate.asked();
  const again = choose(id, 'call');
  gate.open();
  expect(await Promise.all([back, again])).toEqual([{}, {}]);
  expect(await waiting()).toEqual(['forced slipped']);
  expect(runner.unread.map((input) => input.text)).toEqual(['slipped']);
  expect(sent()).toEqual(['ask go', 'slipped', 'slipped']);
});

test('a turn that ends while now takes the others back is not cut again', async () => {
  const { add, choose, runner, sent, done, waiting } = await choosing(await working(await serve()));
  await add('slipped', { mode: 'steer' });
  const urgent = await add('urgent');
  const interrupt = vi.spyOn(runner, 'interrupt');
  const gate = gateWithdraw(runner);
  const now = choose(urgent, 'now');
  await gate.asked();
  done();
  await new Promise((resolve) => setTimeout(resolve, 20));
  gate.open();
  expect(await now).toEqual({});
  await vi.waitFor(() => expect(sent()).toEqual(['ask go', 'slipped', 'urgent']), LONG);
  expect(interrupt).not.toHaveBeenCalled();
  expect(await waiting()).toContain('queued slipped');
});

test('a harness that cannot take a message back says so', async () => {
  const { add, choose, timing, runner } = await choosing(await working(await serve()));
  Object.assign(runner, { withdraw: undefined });
  const id = await add('slipped', { mode: 'steer' });
  const other = await add('other');
  const refused = 'This harness cannot take back a message it holds';
  expect(await timing(id)).toEqual({
    chosen: 'call',
    next: undefined,
    greyed: { turn: refused, now: refused },
  });
  expect(await choose(id, 'turn')).toEqual({ refused });
  expect(await timing(other)).toMatchObject({
    greyed: { now: 'This harness cannot take back the other message slipped into the turn' },
  });
});

test('a harness that cannot add to a turn greys the middle moment', async () => {
  const served = await serve();
  served.harness.capabilities = { ...served.harness.capabilities, steer: 'none' };
  const { add, timing, stopTurn, idle } = await choosing(await working(served));
  const id = await add('next');
  expect(await timing(id)).toEqual({
    chosen: 'turn',
    next: 'now',
    greyed: { call: 'This harness cannot add a message to a running turn' },
  });
  await stopTurn();
  await idle();
  expect(await timing(id)).toMatchObject({ greyed: { call: 'No turn is running' } });
});

test('now sends a held message, the others staying behind it', async () => {
  const { add, choose, stopTurn, idle, runner, sent, waiting } = await choosing(
    await working(await serve()),
  );
  await add('first');
  const second = await add('second');
  await stopTurn();
  await idle();
  runner.holding = true;
  expect(await choose(second, 'now')).toEqual({});
  await vi.waitFor(() => expect(sent()).toEqual(['ask go', 'second']), LONG);
  expect(await waiting()).toContain('queued first');
});

test('a message moved between the moments still says when it was sent', async () => {
  const transcript: string[] = [];
  const { add, choose, client, runner } = await choosing(
    await working(await serve(home(), transcript)),
  );
  const id = await add('moved');
  const history = () => client.request('chat.history', { session: SESSION });
  const sent = (await history()).queued![0]!.at;
  await new Promise((resolve) => setTimeout(resolve, 5));
  await choose(id, 'call');
  await choose(id, 'turn');
  await choose(id, 'call');
  expect((await history()).queued![0]!.at).toBe(sent);
  await runner.read('mid-turn');
  transcript.push(id);
  await vi.waitFor(async () => expect((await history()).queued).toEqual([]), LONG);
  expect((await history()).messages).toMatchObject([{ id, sentAt: sent }]);
});
