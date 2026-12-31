import { rmSync } from 'node:fs';
import { chmodSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { Client as McpClient, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { afterEach, expect, test, vi } from 'vite-plus/test';
import type { ApplyEntry } from '@rucher/protocol';
import { connectOrSpawn } from '@rucher/protocol/node';
import {
  git,
  makeFixture,
  mark,
  put,
  read,
  SESSION,
  status,
} from '../../core/tests/apply-fixture.ts';
import { startServer } from '../src/index.ts';
import { fakeHarness } from './fake-harness.ts';
import { roomy, toggled } from './roomy.ts';
import { LONG } from '../../system/tests/patience.ts';

// Real repos and processes: slow beside the other suites.
vi.setConfig({ testTimeout: 30_000 });

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

const until = <T>(check: () => T) => vi.waitFor(check, LONG);

/** A served session whose agents each mark one line of `mod.txt`, handed in. */
function setup(...names: string[]) {
  const f = makeFixture(['api'], undefined, true);
  cleanups.push(() => f.dispose());
  const carnet = f.store.workspace('shop');
  const spaces = names.map((name, at) => {
    const space = f.agent(name);
    mark(space, 'mod.txt', 5 + at * 8, name.toUpperCase());
    f.handIn(name);
    carnet.agents.setHarnessRef(carnet.agents.get(SESSION, name)!.id, `ref-${name}`);
    return space;
  });
  const state = (name: string) =>
    carnet.applies.ofAgent(carnet.agents.get(SESSION, name)!.id).at(-1)?.state;
  return { f, carnet, spaces, state };
}

async function serve({ f }: ReturnType<typeof setup>, decider = roomy) {
  const socketPath = join(f.root, 'run', 'server.sock');
  const harness = fakeHarness();
  const server = await startServer({
    env: f.env,
    version: '0.0.0-test',
    harness: () => harness,
    history: () => Promise.resolve({ messages: [], start: 0, total: 0 }),
    socketPath,
    idleMinutes: 0,
    decider,
    log: { path: join(f.root, 'server.log'), write: () => undefined },
  });
  const client = await connectOrSpawn({ socketPath, clientInfo: { name: 'gui' } });
  cleanups.unshift(async () => {
    client.close();
    await server.stop();
  });
  const main = () => harness.runners.find((runner) => !runner.opts.agent);
  const say = (text: string) =>
    client.request('chat.send', { session: SESSION, target: { to: 'main' }, text });
  // What the main's tool call answered, over its runner's own MCP token.
  const call = async (tool: string, args: Record<string, unknown>, signal?: AbortSignal) => {
    // A call is made in a turn: outside one of the user's, it would wait on them.
    await say('open');
    await until(() => expect(main()).toBeDefined());
    const { url, token } = main()!.opts.mcp;
    const mcp = new McpClient({ name: 'main', version: '0.0.0' });
    await mcp.connect(
      new StreamableHTTPClientTransport(new URL(url), {
        requestInit: { headers: { Authorization: `Bearer ${token}` } },
      }),
    );
    let result;
    try {
      result = await mcp.callTool({ name: tool, arguments: args }, signal ? { signal } : {});
    } finally {
      await mcp.close();
      main()!.report({ type: 'turn-end', reason: 'done' });
    }
    return (result.content as { text: string }[])[0]!.text;
  };
  const pending = async () => (await client.request('pending.list', { session: SESSION })).items;
  // What the main reads with its next message.
  const told = async () => {
    const seen = main()?.sent.length ?? 0;
    await say('next');
    await until(() => expect(main()!.sent.length).toBeGreaterThan(seen));
    return main()!.sent.at(-1)!.text;
  };
  const stop = async () => {
    client.close();
    await server.stop();
  };
  return { client, harness, main, say, call, pending, told, stop };
}

test('one call applies four in order, and a conflict in the middle holds the rest', async () => {
  const made = setup('one', 'two', 'three', 'four');
  made.f.byHand();
  // The second agent's line, changed by the user.
  mark(made.f.repo, 'mod.txt', 13, 'USER');
  const served = await serve(made);

  const answer = await served.call('agent_apply', { agents: ['one', 'two', 'three', 'four'] });

  const lines = answer.split('\n');
  expect(lines[0]).toBe('one: applied, 1 file · no apply.check set');
  expect(lines[1]).toContain('two: blocked, a conflict · the human chooses: Send back');
  expect(answer).toContain('three: waiting, behind two');
  expect(answer).toContain('four: waiting, behind two');
  expect(read(made.f.repo, 'mod.txt')).toContain('line 5 ONE');
  expect(read(made.f.repo, 'mod.txt')).not.toContain('THREE');

  await served.client.request('apply.resolve', {
    session: SESSION,
    agent: 'two',
    choice: 'cancel',
  });
  await until(() => expect(made.state('four')).toBe('applied'));
  expect(read(made.f.repo, 'mod.txt')).toContain('line 29 FOUR');
});

test('a blocked apply says what it takes, to a client that reads and to one that listens', async () => {
  const made = setup('one');
  mark(made.f.repo, 'mod.txt', 5, 'USER');
  const served = await serve(made);
  const heard: (readonly string[] | undefined)[] = [];
  served.client.on('apply.changed', ({ repo }) => {
    for (const entry of repo.queue) heard.push(entry.choices);
  });

  await served.client.request('apply.enqueue', { session: SESSION, agents: ['one'] });
  await until(() => expect(made.state('one')).toBe('blocked'));

  const choices = ['send-back', 'apply-anyway', 'cancel'];
  const { repos } = await served.client.request('apply.status', { session: SESSION });
  expect(repos[0]!.queue[0]!.choices).toEqual(choices);
  await until(() => expect(heard.at(-1)).toEqual(choices));
});

test('a closed agent whose check failed is offered no send back', async () => {
  const made = setup('one');
  made.f.check('false');
  const served = await serve(made);
  await served.client.request('apply.enqueue', { session: SESSION, agents: ['one'] });
  await until(() => expect(made.state('one')).toBe('blocked'));

  made.carnet.agents.drop(SESSION, 'one', 'not wanted');

  const { repos } = await served.client.request('apply.status', { session: SESSION });
  expect(repos[0]!.queue[0]!.choices).toEqual(['apply-anyway', 'cancel']);
});

test('a failed check is answered with what it said', async () => {
  const made = setup('one', 'two');
  made.f.check('echo broken; false');
  const served = await serve(made);

  const answer = await served.call('agent_apply', { agents: ['one', 'two'] });

  expect(answer).toContain('one: blocked, a failed check');
  expect(answer).toContain('broken');
  expect(answer).toContain('two: waiting, behind one');
});

test('a list with a refused agent is not queued', async () => {
  const made = setup('one');
  const served = await serve(made);

  const answer = await served.call('agent_apply', { agents: ['one', 'ghost'] });

  expect(answer.split('\n')[0]).toBe('one: not queued, the list goes as one and ghost is refused');
  expect(answer).toContain('ghost: refused, ');
  expect(made.state('one')).toBeUndefined();
});

test("a client's Apply and Commit reach the engine with no turn of the main", async () => {
  const made = setup('one', 'two');
  const served = await serve(made);
  const item = (await served.pending()).find((entry) => entry.agent === 'one')!;
  expect(item.options.find((option) => option.id === 'next:apply')).toMatchObject({
    turn: false,
  });

  const { line } = await served.client.request('pending.reply', {
    session: SESSION,
    item: item.id,
    option: 'next:apply',
  });
  expect(line).toMatchObject({ text: 'one: queued to be applied.', state: 'done' });
  await served.client.request('apply.enqueue', { session: SESSION, agents: ['two'] });
  await until(() => expect(made.state('two')).toBe('applied'));
  expect(served.main()?.sent ?? []).toEqual([]);

  // The hook refuses: a sentence, and nothing moves.
  const hook = join(made.f.repo, '.git/hooks/pre-commit');
  put(made.f.repo, '.git/hooks/pre-commit', '#!/bin/sh\necho not today >&2\nexit 1\n');
  chmodSync(hook, 0o755);
  await expect(
    served.client.request('apply.commit', { session: SESSION, agents: ['one'] }),
  ).rejects.toMatchObject({ message: expect.stringContaining('not today') });
  expect(made.state('one')).toBe('applied');
  put(made.f.repo, '.git/hooks/pre-commit', '#!/bin/sh\nexit 0\n');

  const test = (await served.pending()).find((entry) => entry.agent === 'one')!;
  await served.client.request('pending.reply', {
    session: SESSION,
    item: test.id,
    option: 'next:commit',
  });
  expect(git(made.f.repo, 'log', '-1', '--format=%s').trim()).toBe('one work');
  expect(made.state('one')).toBe('committed');

  await served.client.request('apply.unapply', { session: SESSION, agent: 'two' });
  expect(made.state('two')).toBe('unapplied');
  expect(status(made.f.repo)).toBe('');
  expect(served.main()?.sent ?? []).toEqual([]);

  await served.say('hi');
  await until(() => expect(served.main()!.sent).toHaveLength(1));
  const told = served.main()!.sent[0]!.text;
  expect(told).toContain('agent one applied, to test; then committed by the human (gui)');
  expect(told).toContain('agent two applied, to test; then apply taken back by the human (gui)');
});

test('a commit takes the message the caller gives', async () => {
  const made = setup('one');
  const served = await serve(made);
  await served.client.request('apply.enqueue', { session: SESSION, agents: ['one'] });
  await until(() => expect(made.state('one')).toBe('applied'));

  await served.client.request('apply.commit', { session: SESSION, message: 'Mine' });

  expect(git(made.f.repo, 'log', '-1', '--format=%s').trim()).toBe('Mine');
});

test('a commit whose check waits for room says so, and goes on once there is some', async () => {
  const made = setup('one');
  made.f.check('true');
  const room = toggled();
  const served = await serve(made, (state) => room.decider(state));
  await served.client.request('apply.enqueue', { session: SESSION, agents: ['one'] });
  await until(() => expect(made.state('one')).toBe('applied'));
  put(made.f.repo, 'since.txt', 'changed since the check\n');
  room.full = true;
  const notes = async () =>
    (await served.client.request('apply.status', { session: SESSION })).repos.flatMap(({ stack }) =>
      stack.map(({ note }) => note),
    );

  const commit = served.client.request('apply.commit', { session: SESSION });
  await vi.waitFor(
    async () => expect(await notes()).toEqual([expect.stringContaining('commit waiting for room')]),
    LONG,
  );
  await expect(served.client.request('apply.commit', { session: SESSION })).rejects.toMatchObject({
    message: expect.stringContaining('Already under way'),
  });
  expect(made.state('one')).toBe('applied');

  room.full = false;
  await commit;
  expect(made.state('one')).toBe('committed');
  expect(status(made.f.repo)).toContain('since.txt');
});

test('a server started with two queued applies both in order', async () => {
  const made = setup('one', 'two');
  await made.f.engine.enqueue(SESSION, ['one', 'two']);

  await serve(made);

  await until(() => expect(made.state('two')).toBe('applied'));
  expect(made.state('one')).toBe('applied');
});

test('a server started after a send back was cut wakes the agent once', async () => {
  const made = setup('one');
  mark(made.f.repo, 'mod.txt', 5, 'USER');
  await made.f.engine.enqueue(SESSION, ['one']);
  await made.f.engine.advance();
  // Chosen, and the effects never carried out.
  const { effects } = await made.f.engine.resolve(SESSION, { agent: 'one', choice: 'send-back' });
  expect(effects).toMatchObject([{ type: 'wake' }]);

  const served = await serve(made);

  const woken = () =>
    served.harness.runners.flatMap((runner) =>
      runner.sent.filter((message) => message.text.includes('Your apply was sent back')),
    );
  await until(() => expect(woken()).toHaveLength(1));
  await until(() => expect(made.f.engine.owed()).toEqual([]));
  expect(existsSync(made.spaces[0]!)).toBe(true);
});

test('a commit the main made by hand takes the apply off the stack', async () => {
  const made = setup('one');
  const served = await serve(made);
  await served.call('agent_apply', { agents: ['one'] });

  await served.call('agent_step', { name: 'one', step: 'committed', commit: 'abc1234' });

  expect(made.state('one')).toBe('committed');
});

test('the main is not told twice what its call answered, and is told of a cut one', async () => {
  const made = setup('one', 'two');
  made.f.check('sleep 1');
  const served = await serve(made);
  await served.call('agent_apply', { agents: ['one'] });
  expect(await served.told()).toBe('next');

  const cut = new AbortController();
  const call = served.call('agent_apply', { agents: ['two'] }, cut.signal);
  await until(() => expect(made.state('two')).toBe('applying'));
  cut.abort();
  await expect(call).rejects.toThrow();
  await until(() => expect(made.state('two')).toBe('applied'));

  expect(await served.told()).toContain('agent two applied, to test');
});

test('the main is told of a check the server stopped during its call', async () => {
  const made = setup('one');
  made.f.check('sleep 30');
  const served = await serve(made);
  const call = served.call('agent_apply', { agents: ['one'] }).catch(() => undefined);
  await until(() => expect(made.state('one')).toBe('applying'));
  // Written, and the check under way.
  await until(() => expect(read(made.f.repo, 'mod.txt')).toContain('ONE'));
  await served.stop();
  await call;

  const next = await serve(made);

  expect(await next.told()).toContain('agent one apply blocked: a failed check');
});

test('the main is told of an apply the next server finds blocked', async () => {
  const made = setup('one');
  const [entry] = await made.f.engine.enqueue(SESSION, ['one']);
  const repos = [made.f.repo];
  made.carnet.applies.lock({ repos, operation: 'apply', applyId: entry!.id });
  made.carnet.applies.markWriting(made.f.repo, { phase: 'check' });

  const served = await serve(made);

  expect(await served.told()).toContain('agent one apply blocked: a failed check');
});

test('a blocked apply enters the waiting list its clients are told, with one notice', async () => {
  const made = setup('one');
  made.f.byHand();
  mark(made.f.repo, 'mod.txt', 5, 'USER');
  const served = await serve(made);
  await served.client.request('state.subscribe', {});
  const notices: (string | undefined)[] = [];
  served.client.on('attention', ({ agent }) => notices.push(agent));
  let waits: string[] = [];
  served.client.on('pending.changed', ({ items }) => {
    waits = items.map((item) => item.title);
  });

  await served.client.request('apply.enqueue', { session: SESSION, agents: ['one'] });

  await until(() => expect(waits).toEqual([expect.stringContaining('conflict')]));
  await until(() => expect(notices).toEqual(['one']));
  // A trigger that a read or the flush fed would never stop writing.
  const fed = () => made.f.store.workspace('shop').changes.lastSeq();
  const last = fed();
  await new Promise((resolve) => setTimeout(resolve, 600));
  expect(fed()).toBe(last);
  expect(notices).toEqual(['one']);
});

test('a blocked apply the human cancelled no longer reads as waiting', async () => {
  const made = setup('one');
  made.f.byHand();
  mark(made.f.repo, 'mod.txt', 5, 'USER');
  const served = await serve(made);
  await served.client.request('apply.enqueue', { session: SESSION, agents: ['one'] });
  await until(() => expect(made.state('one')).toBe('blocked'));

  await served.client.request('apply.resolve', {
    session: SESSION,
    agent: 'one',
    choice: 'cancel',
  });

  expect(await served.told()).toContain('apply blocked: a conflict; then apply cancelled\n');
});

test('the main is told of an apply sent back', async () => {
  const made = setup('one');
  made.f.byHand();
  mark(made.f.repo, 'mod.txt', 5, 'USER');
  const served = await serve(made);
  await served.client.request('apply.enqueue', { session: SESSION, agents: ['one'] });
  await until(() => expect(made.state('one')).toBe('blocked'));

  await served.client.request('apply.resolve', {
    session: SESSION,
    agent: 'one',
    choice: 'send-back',
  });

  expect(await served.told()).toContain('then apply sent back to it\n');
});

test('the main is told of an apply queued again', async () => {
  const made = setup('one');
  put(made.f.repo, '.git/MERGE_HEAD', git(made.f.repo, 'rev-parse', 'HEAD'));
  const served = await serve(made);
  await served.client.request('apply.enqueue', { session: SESSION, agents: ['one'] });
  await until(() => expect(made.state('one')).toBe('blocked'));
  await served.told();
  rmSync(join(made.f.repo, '.git/MERGE_HEAD'));

  await served.client.request('apply.resolve', { session: SESSION, agent: 'one', choice: 'retry' });
  await until(() => expect(made.state('one')).toBe('applied'));

  expect(await served.told()).toContain('agent one apply queued again');
});

test("a dropped agent's work is named, and left out of a commit of the whole stack", async () => {
  const made = setup('one', 'two');
  const served = await serve(made);
  await served.call('agent_apply', { agents: ['one', 'two'] });

  const answer = await served.call('agent_step', { name: 'two', step: 'dropped' });
  const { repos } = await served.client.request('apply.status', { session: SESSION });
  expect(repos[0]!.stack.map((entry) => [entry.agent, entry.commitsAll])).toEqual([
    ['one', true],
    ['two', false],
  ]);
  await served.client.request('apply.commit', { session: SESSION });

  expect(answer).toContain('still applied');
  expect(git(made.f.repo, 'log', '--format=%s').trim().split('\n')).toEqual(['one work', 'base']);
  expect(made.state('two')).toBe('applied');
});

test('a commit the main made by hand leaves the panel with no other call', async () => {
  const made = setup('one');
  const served = await serve(made);
  await served.client.request('apply.enqueue', { session: SESSION, agents: ['one'] });
  await until(() => expect(made.state('one')).toBe('applied'));
  const stacks: number[] = [];
  served.client.on('apply.changed', ({ repo }) => {
    stacks.push(repo.stack.length);
  });

  git(made.f.repo, 'commit', '-q', '-a', '-m', 'by hand');
  const commit = git(made.f.repo, 'rev-parse', 'HEAD').trim();
  await served.call('agent_step', { name: 'one', step: 'committed', commit, words: 'commit it' });
  await until(() => expect(stacks.at(-1)).toBe(0));
});

test('agent_commit waits for the work its hook needs, then the server makes it', async () => {
  const made = setup('one', 'two');
  const served = await serve(made);
  await served.client.request('apply.enqueue', { session: SESSION, agents: ['one', 'two'] });
  await until(() => expect(made.state('two')).toBe('applied'));
  // Refuses `two` until `one`'s line is committed.
  put(
    made.f.repo,
    '.git/hooks/pre-commit',
    '#!/bin/sh\ngit show :mod.txt | grep -q ONE || exit 1\n',
  );
  chmodSync(join(made.f.repo, '.git/hooks/pre-commit'), 0o755);
  const subjects = () => git(made.f.repo, 'log', '--format=%s').trim().split('\n');

  expect(await served.call('agent_commit', { name: 'two', words: 'commit it' })).toContain(
    'waits for one',
  );
  expect(await served.call('agent_commit', { name: 'one', words: 'commit it' })).toContain(
    'one: committed.',
  );
  await until(() => expect(made.state('two')).toBe('committed'));
  expect(subjects()).toEqual(['two work', 'one work', 'base']);
});

test('a sent back apply offers its choices only once nobody is on it, told as it happens', async () => {
  const made = setup('one');
  mark(made.f.repo, 'mod.txt', 5, 'USER');
  made.f.byHand();
  const served = await serve(made);
  let heard: ApplyEntry | undefined;
  served.client.on('apply.changed', ({ repo }) => (heard = repo.queue[0]));
  await served.client.request('apply.enqueue', { session: SESSION, agents: ['one'] });
  await until(() => expect(made.state('one')).toBe('blocked'));

  await served.client.request('apply.resolve', {
    session: SESSION,
    agent: 'one',
    choice: 'send-back',
  });
  await until(() => expect(heard?.state).toBe('sent-back'));
  expect(heard).not.toHaveProperty('choices');

  const { id } = made.carnet.agents.get(SESSION, 'one')!;
  made.carnet.agents.markStopped(id, { kind: 'down', cause: 'gone' });

  await until(() => expect(heard?.choices).toEqual(['send-back', 'cancel']));
});
