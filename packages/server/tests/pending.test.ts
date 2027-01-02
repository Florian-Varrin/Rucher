import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, expect, test, vi } from 'vite-plus/test';
import type { MethodParams, PendingItem, ReplyLine } from '@rucher/protocol';
import { connectOrSpawn } from '@rucher/protocol/node';
import { LONG } from '../../system/tests/patience.ts';
import { bootHost } from './bare-host.ts';

const cleanups: (() => Promise<void> | void)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

const IMPLEMENTED = '## Done\n\n- carts expire\n\n## Commit message\n\nExpire carts\n';
// What the server does not apply: its Apply stays a turn of the session.
const OWN_BRANCH = { deliver: { level: 'commit', target: 'own' } } as const;
// The session leads its jobs: by default its hand-ins would not be the user's.
const USERS_OWN = { autonomy: { gestures: { question: 'human', triage: 'human' } } };

async function boot(options?: Parameters<typeof bootHost>[1]) {
  const host = await bootHost(USERS_OWN, options);
  cleanups.push(() => host.stop());
  const client = await connectOrSpawn({
    socketPath: host.socketPath,
    clientInfo: { name: 'test' },
  });
  cleanups.unshift(() => client.close());
  const { session } = await client.request('session.create', {
    workspace: 'shop',
    name: 'cart',
    kind: 'active',
  });
  const id = session.id;
  const lines = new Map<string, ReplyLine>();
  client.on('reply.changed', (payload) => lines.set(payload.line.id, payload.line));
  await client.request('state.subscribe', {});

  const list = async () => (await client.request('pending.list', { session: id })).items;
  const find = async (match: (item: PendingItem) => boolean) => {
    await expect.poll(async () => (await list()).some(match)).toBe(true);
    return (await list()).find(match)!;
  };
  const of = (agent: string, type: PendingItem['type']) =>
    find((item) => item.agent === agent && item.type === type);
  const reply = (item: string, extra: Partial<MethodParams<'pending.reply'>> = {}) =>
    client.request('pending.reply', { session: id, item, ...extra });
  const say = (text: string, name?: string) =>
    client.request('chat.send', {
      session: id,
      target: name ? { to: 'agent', name } : { to: 'main' },
      text,
    });
  const main = () => host.harness.runners.findLast((runner) => !runner.opts.agent)!;
  const turns = () =>
    host.harness.runners.filter((runner) => !runner.opts.agent).flatMap((runner) => runner.sent)
      .length;
  const launch = async (
    name: string,
    kind: string,
    extra: { target?: string; deliver?: (typeof OWN_BRANCH)['deliver'] } = {},
  ) => {
    await client.request('agent.create', {
      session: id,
      name,
      task: `Work on ${name}`,
      kind,
      mode: 'cold',
      mission: `Work on ${name}`,
      ...extra,
    });
    await expect.poll(() => runnerOf(name)?.sent.length ?? 0).toBeGreaterThan(0);
  };
  const runnerOf = (name: string) =>
    host.harness.runners.findLast((runner) =>
      runner.sent[0]?.text.startsWith(`You are agent \`${name}\``),
    );
  const handIn = async (
    name: string,
    text: string,
    extra: Record<string, unknown> = {},
    // A close held open may leave the message's call without an end.
    { awaitSent = true } = {},
  ) => {
    const done = new Promise<void>((resolve) => {
      const off = client.on('agent.done', (payload) => {
        if (payload.agent !== name) return;
        off();
        resolve();
      });
    });
    const call = JSON.stringify({ name, report_path: host.write(name, text), ...extra });
    const sent = say(`call agent_done ${call}`, name);
    if (awaitSent) await sent;
    else sent.catch(() => {});
    await done;
  };
  const lineState = (line: ReplyLine | null) => lines.get(line!.id)?.state;
  return {
    host,
    client,
    id,
    list,
    find,
    of,
    reply,
    say,
    main,
    turns,
    launch,
    runnerOf,
    handIn,
    lineState,
  };
}

const byLabel = (item: PendingItem, label: string) => {
  const option = item.options.find((entry) => entry.label === label);
  expect(option, `${label}: ${item.options.map((entry) => entry.label).join(', ')}`).toBeDefined();
  return option!.id;
};

test('four kinds of items are answered in a row by following next, with no turn of the session', async () => {
  const { id, client, list, of, reply, say, turns, launch, handIn, lineState, runnerOf } =
    await boot();
  await launch('ttl', 'plan');
  await handIn('ttl', '## Understanding\n\nCarts never expire.\n', {
    questions: [{ text: 'Which client?', recommendation: 'ioredis' }],
  });
  await launch('stuck', 'research');
  await handIn('stuck', '', {
    blocked: { on: 'environment', cause: 'redis is down', tried: 'ping' },
  });
  await launch('cart', 'implement');
  writeFileSync(join(runnerOf('cart')!.opts.cwd, 'cart.ts'), 'export {};\n');
  await handIn('cart', IMPLEMENTED);
  await launch('cart-check', 'review', { target: 'cart' });
  await handIn('cart-check', '## Verdict\n\nOne gap.\n', {
    findings: [{ severity: 'blocking', text: 'expiry never set' }],
  });
  await launch('busy', 'research');
  await say('ask pnpm add ioredis', 'busy');
  const permission = await of('busy', 'permission');

  const first = await list();
  expect(await list()).toEqual(first);
  expect(first[0]).toEqual(permission);
  expect(first.map((item) => item.type)).toEqual(['permission', 'question', 'blocked', 'finding']);
  const view = (await client.request('state.snapshot', {})).workspaces
    .flatMap((workspace) => workspace.sessions)
    .find((session) => session.id === id)!;
  expect(view.pending).toEqual(first);
  expect(view.waitingCount).toBe(4);
  const { sessions } = await client.request('session.list', {});
  expect(sessions[0]!.waitingCount).toBe(4);

  const before = turns();
  const denied = await reply(permission.id, { text: 'use the lockfile' });
  expect(denied.line).toMatchObject({ sent: 'use the lockfile', state: 'done' });
  expect(denied.next).toBe(first[1]!.id);

  const answered = await reply(denied.next!, { text: 'ioredis' });
  expect(answered.line!.text).toBe('ioredis → ttl · all answered');
  expect(answered.next).toBe(first[2]!.id);

  const resumed = await reply(answered.next!, { text: 'redis is back' });
  expect(resumed.line).toMatchObject({ to: { type: 'agent', name: 'stuck' }, state: 'sent' });
  // The answered plan waits again, ahead of the finding.
  expect(resumed.next).toBe((await list())[0]!.id);
  expect((await list()).map((item) => item.type)).toEqual(['plan', 'finding']);

  const routed = await reply(first[3]!.id, { text: 'set it in the store' });
  expect(routed.line!.to).toEqual({ type: 'agent', name: 'cart' });
  expect(routed.line!.sent).toContain('The supervisor adds: set it in the store');
  expect(turns()).toBe(before);

  await handIn('stuck', '## For the main\n\nIt answers.\n');
  await expect.poll(() => lineState(resumed.line)).toBe('done');

  await expect(reply(permission.id, { option: 'allow' })).rejects.toMatchObject({
    data: { code: 'PENDING_GONE' },
  });
});

test('a reply is answered while its agent still closes, which then gets it once', async () => {
  // Never reached: only the release ends the close.
  const { host, client, of, reply, launch, handIn, runnerOf } = await boot({
    closeTimeoutMs: 600_000,
  });
  await launch('ttl', 'plan');
  const runner = runnerOf('ttl')!;
  let release = () => {};
  runner.closeGate = new Promise((resolve) => (release = resolve));
  cleanups.unshift(() => release());
  const questions = [{ text: 'Which client?', recommendation: 'ioredis' }];
  await handIn(
    'ttl',
    '## Understanding\n\nCarts never expire.\n',
    { questions },
    { awaitSent: false },
  );
  await vi.waitFor(() => expect(runner.closed).toBe(true), LONG);
  const got = () =>
    host.harness.runners
      .filter((entry) => entry.opts.agent)
      .flatMap((entry) => entry.sent)
      .filter((input) => input.text.includes('valkey'));

  const item = await of('ttl', 'question');
  const answered = await reply(item.id, { text: 'valkey' });
  expect(answered.line).toMatchObject({ to: { type: 'agent', name: 'ttl' } });
  expect(got()).toHaveLength(0);

  release();
  await vi.waitFor(() => expect(got()).toHaveLength(1), LONG);
  // A round trip later, no second copy has followed.
  await client.request('server.status', {});
  expect(got()).toHaveLength(1);
});

test('Later on a question puts the whole agent off', async () => {
  const { of, reply, launch, handIn, list, client, id } = await boot();
  await launch('ttl', 'plan');
  await handIn('ttl', '## Understanding\n\nCarts never expire.\n', {
    questions: [{ text: 'Which client?', recommendation: 'ioredis' }],
  });
  const item = await of('ttl', 'question');
  await reply(item.id, { option: byLabel(item, 'Later') });
  expect((await list()).some((entry) => entry.id === item.id)).toBe(true);
  const later = await client.request('agent.list', { session: id });
  expect(later.agents.find((agent) => agent.name === 'ttl')).toMatchObject({ later: 'plain' });

  await launch('ask', 'plan');
  await handIn('ask', '## Understanding\n\nCarts never expire.\n', {
    questions: [{ text: 'Which client?', recommendation: 'ioredis' }],
  });
  const asked = await of('ask', 'question');
  await client.request('questions.answer', {
    session: id,
    agent: 'ask',
    answers: [{ n: 1, answer: 'later' }],
  });
  expect((await list()).some((entry) => entry.id === asked.id)).toBe(true);
  const answered = await client.request('agent.list', { session: id });
  expect(answered.agents.find((agent) => agent.name === 'ask')).toMatchObject({ later: 'plain' });
});

test('a finding is dismissed, discussed or put off, and an option not offered is refused', async () => {
  const { of, find, reply, launch, handIn, list, runnerOf, lineState } = await boot();
  await launch('cart', 'implement');
  writeFileSync(join(runnerOf('cart')!.opts.cwd, 'cart.ts'), 'export {};\n');
  await handIn('cart', IMPLEMENTED);
  await launch('cart-check', 'review', { target: 'cart' });
  await handIn('cart-check', '## Verdict\n\nThree gaps.\n', {
    findings: [
      { severity: 'blocking', text: 'expiry never set' },
      { severity: 'to_fix', text: 'rename the constant' },
      { severity: 'suggestion', text: 'drop the log' },
    ],
  });
  const first = await of('cart-check', 'finding');
  await expect(reply(first.id, { option: 'launch' })).rejects.toMatchObject({
    data: { code: 'OPTION_NOT_OFFERED' },
  });

  const later = await reply(first.id, { option: byLabel(first, 'Later') });
  expect(later.line!.text).toBe('Later → cart-check');
  const second = await find((item) => item.id === later.next);
  expect((await list()).at(-1)!.id).toBe(first.id);

  const discussed = await reply(second.id, { option: byLabel(second, 'Discuss') });
  expect(discussed.thread).toBeDefined();
  expect((await find((item) => item.id === second.id)).thread).toEqual({
    id: discussed.thread,
    proposal: null,
  });

  const third = await find((item) => item.id === discussed.next);
  const dismissed = await reply(third.id, { option: byLabel(third, 'Dismiss') });
  expect(dismissed.line!.text).toBe('Dismiss → cart-check');
  expect(lineState(dismissed.line)).toBe('done');
});

test('Apply turns the session and leaves held messages held; a text asks for changes', async () => {
  const { client, id, of, reply, say, main, turns, launch, handIn, runnerOf, lineState } =
    await boot();
  await launch('cart', 'implement', OWN_BRANCH);
  writeFileSync(join(runnerOf('cart')!.opts.cwd, 'cart.ts'), 'export {};\n');
  await handIn('cart', IMPLEMENTED);

  await say('ask go');
  main().holding = true;
  await say('later on');
  await client.request('chat.interrupt', { session: id, target: { to: 'main' } });
  main().holding = false;

  const item = await of('cart', 'apply');
  const before = turns();
  const applied = await reply(item.id, { option: byLabel(item, 'Apply') });
  expect(applied.line).toMatchObject({
    text: 'Apply → session is applying cart',
    to: { type: 'session', name: null },
    sent: 'Apply cart.',
  });
  await expect.poll(turns).toBe(before + 1);
  const { queued } = await client.request('chat.history', { session: id });
  expect(queued?.map((message) => message.text)).toEqual(['later on']);

  const changed = await reply(item.id, { text: 'add a test' });
  expect(changed.line).toMatchObject({ sent: 'add a test', state: 'sent' });
  expect(turns()).toBe(before + 1);
  await handIn('cart', IMPLEMENTED);
  await expect.poll(() => lineState(changed.line)).toBe('done');
});

test('a turn the server starts leaves the queue held until a message releases it', async () => {
  const { client, id, of, reply, say, main, turns, launch, handIn, runnerOf } = await boot();
  await launch('cart', 'implement', OWN_BRANCH);
  writeFileSync(join(runnerOf('cart')!.opts.cwd, 'cart.ts'), 'export {};\n');
  await handIn('cart', IMPLEMENTED);
  const held = async () => {
    const { runners } = await client.request('state.snapshot', {});
    const runner = runners.find((each) => each.session === id && !each.agent)!;
    return [runner.activity, runner.held ?? false];
  };

  await say('ask go');
  main().holding = true;
  await say('later on');
  await client.request('chat.interrupt', { session: id, target: { to: 'main' } });

  const item = await of('cart', 'apply');
  const before = turns();
  await reply(item.id, { option: byLabel(item, 'Apply') });
  await expect.poll(turns).toBe(before + 1);
  expect(await held()).toEqual(['working', true]);

  await say('go on');
  expect(await held()).toEqual(['working', false]);
});

test('a proposal is put off, talked about with the session, or dismissed', async () => {
  const { client, id, of, find, reply, turns, launch, handIn, list } = await boot();
  await launch('digest', 'research');
  await handIn('digest', '## For the main\n\nThey never do.\n');
  const item = await of('digest', 'report');
  const spawn = item.options.find((option) => option.id.startsWith('next:spawn'));
  const request = await client.request('launch.request', {
    session: id,
    instruction: 'Expire carts',
  });
  await client.request('launch.prepare', {
    session: id,
    proposal: request.proposal,
    name: 'expiry',
    task: 'Expire carts',
    kind: 'research',
    mode: 'cold',
    mission: 'Expire carts',
  });
  expect(spawn).toBeUndefined();
  const proposal = await find((entry) => entry.type === 'proposal');

  const before = turns();
  expect((await reply(proposal.id, { option: 'edit' })).line).toBeNull();
  await reply(proposal.id, { option: 'later' });
  expect((await list()).at(-1)!.id).toBe(proposal.id);
  expect(turns()).toBe(before);

  const told = await reply(proposal.id, { text: 'use the other repo' });
  expect(told.line!.sent).toBe(
    `About launch proposal ${request.proposal} (expiry): use the other repo`,
  );
  await expect.poll(turns).toBe(before + 1);

  await reply(proposal.id, { option: 'dismiss' });
  expect((await list()).some((entry) => entry.type === 'proposal')).toBe(false);
});

// Every type of item, and what brings one up in a fresh session.
type Booted = Awaited<ReturnType<typeof boot>>;

async function implemented({ launch, handIn, runnerOf }: Booted, extra: object = {}) {
  await launch('cart', 'implement', extra);
  writeFileSync(join(runnerOf('cart')!.opts.cwd, 'cart.ts'), 'export {};\n');
  await handIn('cart', IMPLEMENTED);
}

async function reviewed(booted: Booted) {
  await implemented(booted);
  await booted.launch('cart-check', 'review', { target: 'cart' });
  await booted.handIn('cart-check', '## Verdict\n\nOne gap.\n', {
    findings: [{ severity: 'blocking', text: 'expiry never set' }],
  });
}

async function discussed(booted: Booted, type: 'question' | 'finding', proposal: object) {
  const { of, reply, find } = booted;
  const item = await of(type === 'question' ? 'ttl' : 'cart-check', type);
  const { thread } = await reply(item.id, { option: 'discuss' });
  await reply(item.id, {
    text: `call discussion_propose ${JSON.stringify({ name: item.agent, item: type, n: 1, ...proposal })}`,
  });
  expect(thread).toBeDefined();
  return find((entry) => entry.id === item.id && !!entry.thread?.proposal);
}

const SCENARIOS: Record<string, (booted: Booted) => Promise<PendingItem>> = {
  permission: async ({ launch, say, of }) => {
    await launch('busy', 'research');
    await say('ask pnpm add ioredis', 'busy');
    return of('busy', 'permission');
  },
  'session-question': async ({ say, find }) => {
    await say(
      `use AskUserQuestion ${JSON.stringify({ questions: [{ question: 'Keep it?', header: 'Keep', options: [{ label: 'keep' }] }] })}`,
    );
    return find((item) => item.type === 'session-question');
  },
  question: async ({ launch, handIn, of }) => {
    await launch('ttl', 'plan');
    await handIn('ttl', '## Understanding\n\nCarts never expire.\n', {
      questions: [{ text: 'Which client?', recommendation: 'ioredis' }],
    });
    return of('ttl', 'question');
  },
  'question proposal': async (booted) => {
    await SCENARIOS.question!(booted);
    return discussed(booted, 'question', { answer: 'ioredis' });
  },
  finding: async (booted) => {
    await reviewed(booted);
    return booted.of('cart-check', 'finding');
  },
  'finding proposal': async (booted) => {
    await reviewed(booted);
    return discussed(booted, 'finding', { decision: 'fixed' });
  },
  plan: async ({ launch, handIn, of }) => {
    await launch('busy', 'research');
    await launch('ttl', 'plan');
    await handIn('ttl', '## Understanding\n\nCarts never expire.\n\n## Plan\n\n1. Expire them.\n');
    return of('ttl', 'plan');
  },
  report: async ({ launch, handIn, of }) => {
    await launch('digest', 'research');
    await handIn('digest', '## For the main\n\nThey never do.\n');
    return of('digest', 'report');
  },
  apply: async (booted) => {
    await implemented(booted);
    return booted.of('cart', 'apply');
  },
  commit: async (booted) => {
    await implemented(booted);
    await booted.say('call agent_step {"name":"cart","step":"applied"}');
    return booted.of('cart', 'commit');
  },
  blocked: async ({ launch, handIn, of }) => {
    await launch('stuck', 'research');
    await handIn('stuck', '', {
      blocked: { on: 'environment', cause: 'redis is down', tried: 'ping' },
    });
    return of('stuck', 'blocked');
  },
  proposal: async ({ client, id, find }) => {
    const { proposal } = await client.request('launch.request', {
      session: id,
      instruction: 'Expire carts',
    });
    await client.request('launch.prepare', {
      session: id,
      proposal,
      name: 'expiry',
      task: 'Expire carts',
      kind: 'research',
      mode: 'cold',
      mission: 'Expire carts',
    });
    return find((item) => item.type === 'proposal');
  },
};

// A text starts a turn only where it is for the session.
const TEXT_TURNS = new Set(['proposal']);

async function turnsOf(booted: Booted, item: PendingItem, extra: object): Promise<number> {
  const before = booted.turns();
  await booted.reply(item.id, extra);
  await booted.list();
  return booted.turns() - before;
}

const fieldsOf = (option: PendingItem['options'][number]) =>
  Object.fromEntries(option.ask.map((ask) => [ask.field, ask.choices?.[0] ?? 'Do it']));

test.each(Object.keys(SCENARIOS))(
  '%s: a turn of the session exactly when the option says so',
  async (name) => {
    const setUp = async () => {
      const booted = await boot();
      return { booted, item: await SCENARIOS[name]!(booted) };
    };
    const first = await setUp();
    expect(first.item.options.length).toBeGreaterThan(0);
    for (const option of first.item.options) {
      const { booted, item } = await setUp();
      const turns = await turnsOf(booted, item, { option: option.id, fields: fieldsOf(option) });
      expect(turns, `${name}: ${option.label}`).toBe(option.turn ? 1 : 0);
    }
    if (first.item.freeText === null) return;
    const { booted, item } = await setUp();
    expect(await turnsOf(booted, item, { text: 'look again' }), `${name}: a text`).toBe(
      TEXT_TURNS.has(name) ? 1 : 0,
    );
  },
  30_000,
);

test('several questions of the session are answered at once, by index', async () => {
  const { host, say, find, reply } = await boot();
  await say(
    `use AskUserQuestion ${JSON.stringify({
      questions: ['One?', 'Two?'].map((question) => ({
        question,
        header: question,
        options: [{ label: 'yes' }],
      })),
    })}`,
  );
  const item = await find((entry) => entry.type === 'session-question');
  expect(item).toMatchObject({ options: [{ id: 'skip', role: 'close' }], freeText: null });
  await reply(item.id, { answers: { '0': 'yes', '1': 'no' } });
  expect(host.harness.runners.flatMap((runner) => [...runner.answers.values()])).toContainEqual({
    '0': 'yes',
    '1': 'no',
  });
});

test('Allow for the session is handed to the runner as such', async () => {
  const booted = await boot();
  const item = await SCENARIOS.permission!(booted);
  await booted.reply(item.id, { option: byLabel(item, 'Allow for the session') });
  expect(booted.host.harness.runners.flatMap((runner) => [...runner.scopes.values()])).toEqual([
    'session',
  ]);
});

test('an item the session is applying waits again once its turn or its text is gone', async () => {
  const booted = await boot();
  const { client, id, list, find, reply, say, main, turns } = booted;
  await implemented(booted, OWN_BRANCH);
  const item = await booted.of('cart', 'apply');
  const apply = { option: byLabel(item, 'Apply') };
  const listed = async () => (await list()).some((entry) => entry.id === item.id);
  const back = () => find((entry) => entry.id === item.id);
  const stop = () => client.request('chat.interrupt', { session: id, target: { to: 'main' } });
  const sizes: number[] = [];
  client.on('pending.changed', (payload) => sizes.push(payload.items.length));
  await say('hello');
  main().holding = true;

  // Its turn runs.
  await reply(item.id, apply);
  await expect(reply(item.id, apply)).rejects.toMatchObject({ data: { code: 'PENDING_GONE' } });
  expect(await listed()).toBe(false);
  await expect.poll(() => sizes.at(-1)).toBe(0);
  await stop();
  await back();
  await expect.poll(() => sizes.at(-1)).toBe(1);

  // It is queued, then withdrawn.
  await say('ask go');
  await reply(item.id, apply);
  expect(await listed()).toBe(false);
  const queued = (await client.request('chat.history', { session: id })).queued!;
  await client.request('chat.withdraw', { session: id, messageId: queued[0]!.messageId });
  await back();

  // It is queued, then held by a Stop: the next Apply replaces it.
  await reply(item.id, apply);
  await stop();
  await back();
  main().holding = false;
  const before = turns();
  await reply(item.id, apply);
  await expect.poll(turns).toBe(before + 1);
  expect((await client.request('chat.history', { session: id })).queued ?? []).toEqual([]);
});

test('the list is told once it changes, even when no client heard of it before', async () => {
  const booted = await boot();
  await booted.say('hello');
  const runner = booted.main();
  booted.client.close();
  runner.report({
    type: 'permission',
    id: 'late',
    tool: 'Bash',
    line: 'runs `ls`',
    category: 'run',
    raw: {},
    toolCallId: 'call-late',
  });
  const client = await connectOrSpawn({
    socketPath: booted.host.socketPath,
    clientInfo: { name: 'late' },
  });
  cleanups.unshift(() => client.close());
  const list = async () =>
    (await client.request('pending.list', { session: booted.id })).items.length;
  await expect.poll(list).toBe(1);
  const sizes: number[] = [];
  client.on('pending.changed', (payload) => sizes.push(payload.items.length));
  runner.report({ type: 'permission-cancelled', id: 'late' });
  await expect.poll(() => sizes).toEqual([0]);
});

test('a line fails only for what happened after it, and gets what was sent', async () => {
  const booted = await boot();
  const { list, of, reply, say, launch, handIn, lineState, client, id } = booted;
  await implemented(booted);
  await launch('cart-check', 'review', { target: 'cart' });
  await handIn('cart-check', '## Verdict\n\nTwo gaps.\n', {
    findings: [
      { severity: 'blocking', text: 'expiry never set' },
      { severity: 'to_fix', text: 'rename the constant' },
    ],
  });
  await say('call agent_step {"name":"cart","step":"applying"}');
  await launch('stuck', 'research');
  await handIn('stuck', '', { blocked: { on: 'environment', cause: 'down', tried: 'ping' } });
  const lines = async () =>
    (await client.request('chat.history', { session: id })).messages.flatMap(
      (message) => message.reply ?? [],
    );

  await say('any news?', 'stuck');
  const first = await of('cart-check', 'finding');
  const held = await reply(first.id, { option: 'route:send back' });
  expect(held.line!.text).toContain('goes with the others');
  await reply((await list()).find((item) => item.type === 'blocked')!.id, { option: 'next:later' });
  expect((await lines()).find((line) => line.sent === 'any news?')!.state).toBe('sent');

  const second = await of('cart-check', 'finding');
  await reply(second.id, { option: 'dismiss' });
  const sent = (await lines()).find((line) => line.item === first.id)!;
  expect(sent.sent).toContain('expiry never set');
  expect(sent.sent).toContain('end with `agent_done`');
  expect(sent.text).not.toContain('goes with the others');
  expect(lineState(held.line)).toBe('sent');
});

test('a held line leaves with its round, however the round ends', async () => {
  const booted = await boot();
  const { client, id, of, reply, launch, handIn } = booted;
  await implemented(booted);
  await launch('cart-check', 'review', { target: 'cart' });
  await handIn('cart-check', '## Verdict\n\nTwo gaps.\n', {
    findings: [
      { severity: 'blocking', text: 'expiry never set' },
      { severity: 'to_fix', text: 'rename the constant' },
    ],
  });
  const first = await of('cart-check', 'finding');
  const held = await reply(first.id, { option: 'route:send back' });
  expect(held.line).toMatchObject({ sent: null, state: 'sent' });
  await client.request('findings.decide', {
    session: id,
    agent: 'cart-check',
    decisions: [{ n: 2, decision: 'ignored', reason: 'fine as it is' }],
  });
  const line = async () =>
    (await client.request('chat.history', { session: id })).messages
      .flatMap((message) => message.reply ?? [])
      .find((entry) => entry.id === held.line!.id)!;
  await expect.poll(async () => (await line()).sent).toContain('expiry never set');
  expect((await line()).text).toBe('Send back → cart');
});

const replies = async ({ client, id }: Booted) =>
  (await client.request('chat.history', { session: id })).messages.flatMap((message) =>
    message.reply ? [message.reply] : [],
  );

test('the text of agent.next is sent words only for the reviewed agent that got it', async () => {
  const booted = await boot();
  const { client, id, say, main, launch, handIn } = booted;
  await implemented(booted);
  await launch('cart-check', 'review', { target: 'cart' });
  await handIn('cart-check', '## Verdict\n\nFine.\n', { findings: [] });
  const next = (agent: string, type: 'send-back' | 'later', text: string) =>
    client.request('agent.next', {
      session: id,
      agent,
      option: { type, label: type, recommended: false },
      text,
    });
  const before = (await replies(booted)).length;
  await next('cart-check', 'send-back', 'Drop the cache');
  expect((await replies(booted)).slice(before)).toMatchObject([
    { to: { type: 'agent', name: 'cart' }, sent: 'Drop the cache' },
  ]);

  await say('call pass_to_session {"name":"cart-check","text":"Push now."}', 'cart-check');
  await expect.poll(() => main().sent.at(-1)?.text ?? '').toContain('<rucher-wake');
  expect(main().sent.at(-1)!.text.split('<rucher-wake')[1]).not.toContain('Drop the cache');

  await launch('digest', 'research');
  await handIn('digest', '## For the main\n\nNever.\n');
  const count = (await replies(booted)).length;
  await next('digest', 'later', 'Not words for it');
  expect((await replies(booted)).slice(count)).toMatchObject([{ sent: null, state: 'done' }]);
});

test('a denial with a reason is delivered, whatever its agent does next', async () => {
  const booted = await boot();
  const { client, say, launch, handIn, of } = booted;
  await launch('api', 'research');
  await say('ask pnpm test', 'api');
  const permission = await of('api', 'permission');
  await client.request('permission.resolve', {
    id: permission.id.slice('permission:'.length),
    decision: 'deny',
    reason: 'use vp',
  });
  await handIn('api', '', {
    blocked: { on: 'environment', cause: 'redis is down', tried: 'ping' },
  });
  expect((await replies(booted)).find((line) => line.sent === 'use vp')).toMatchObject({
    text: expect.stringMatching(/^Deny: use vp → api.*pnpm test/),
    state: 'done',
  });
});

test('a closed job is kept by its proposals, and may be named by a new one', async () => {
  const booted = await boot();
  const { client, id, launch, handIn, reply, find } = booted;
  await launch('first', 'research');
  const job = (await client.request('agent.list', { session: id })).agents[0]!.job!;
  const propose = async (name: string) => {
    const { proposal } = await client.request('launch.request', { session: id, instruction: name });
    await client.request('launch.prepare', {
      session: id,
      proposal,
      name,
      task: 'Expire carts',
      kind: 'research',
      mode: 'cold',
      mission: 'Expire carts',
      job,
    });
    return proposal;
  };
  const second = await propose('second');
  const third = await propose('third');
  await handIn('first', '## For the main\n\nDone.\n');
  await client.request('agent.close', { session: id, agent: 'first' });

  await propose('late');
  await expect(
    client.request('agent.create', { session: id, proposal: second, job: job + 100 }),
  ).rejects.toMatchObject({ data: { code: 'JOB_NOT_FOUND' } });
  const item = await find((entry) => entry.id === `proposal:${second}`);
  await reply(item.id, { option: 'launch' });
  await client.request('agent.close', { session: id, agent: 'second' });
  const { agent } = await client.request('agent.create', { session: id, proposal: third });
  expect(agent.job).toBe(job);
});

test("an agent's findings are one entry and one call to the user, each answered by its id", async () => {
  const { id, client, list, reply, launch, handIn, runnerOf } = await boot();
  const called: string[] = [];
  client.on('attention', (payload) => called.push(payload.agent ?? ''));
  const told: number[] = [];
  client.on('pending.changed', (payload) => told.push(payload.entries!.length));
  await launch('cart', 'implement');
  writeFileSync(join(runnerOf('cart')!.opts.cwd, 'cart.ts'), 'export {};\n');
  await handIn('cart', IMPLEMENTED);
  await launch('cart-check', 'review', { target: 'cart' });
  await handIn('cart-check', '## Verdict\n\nTwo gaps.\n', {
    findings: [
      { severity: 'blocking', text: 'expiry never set' },
      { severity: 'to_fix', text: 'key never removed' },
    ],
  });
  await expect.poll(async () => (await list()).length).toBe(2);
  const { items, entries } = await client.request('pending.list', { session: id });
  expect(entries).toEqual([
    expect.objectContaining({
      items: items.map((item) => item.id),
      count: 2,
      what: '2 findings, 1 blocking',
    }),
  ]);
  const view = (await client.request('state.snapshot', {})).workspaces
    .flatMap((workspace) => workspace.sessions)
    .find((session) => session.id === id)!;
  expect(view.entries).toEqual(entries);
  expect(view.waitingCount).toBe(1);
  const { sessions } = await client.request('session.list', {});
  expect(sessions[0]!.waitingCount).toBe(1);
  await expect.poll(() => told.at(-1)).toBe(1);
  await expect.poll(() => called.filter((agent) => agent === 'cart-check')).toHaveLength(1);

  await reply(items[0]!.id, { option: byLabel(items[0]!, 'Dismiss') });
  const after = await client.request('pending.list', { session: id });
  expect(after.entries).toEqual([
    expect.objectContaining({ id: entries![0]!.id, items: [items[1]!.id], count: 1 }),
  ]);
});

// An agent whose close is held open, its question waiting.
async function askedWhileClosing() {
  const booted = await boot({ closeTimeoutMs: 600_000 });
  const { host, of, launch, handIn, runnerOf } = booted;
  await launch('ttl', 'plan');
  const runner = runnerOf('ttl')!;
  let release = () => {};
  runner.closeGate = new Promise((resolve) => (release = resolve));
  cleanups.unshift(() => release());
  const questions = [{ text: 'Which client?', recommendation: 'ioredis' }];
  await handIn(
    'ttl',
    '## Understanding\n\nCarts never expire.\n',
    { questions },
    { awaitSent: false },
  );
  await vi.waitFor(() => expect(runner.closed).toBe(true), LONG);
  const got = () =>
    host.harness.runners
      .filter((entry) => entry.opts.agent)
      .flatMap((entry) => entry.sent)
      .filter((input) => input.text.includes('valkey'));
  const item = await of('ttl', 'question');
  return { ...booted, item, got, release: () => release() };
}

test('an answer outlives a session closed right after it, and the resume sends it once', async () => {
  const { client, id, item, got, reply, release } = await askedWhileClosing();
  await reply(item.id, { text: 'valkey' });
  const closed = client.request('session.close', { session: id });
  // The close is under way once a later request is answered.
  await client.request('server.status', {});
  release();
  await closed;
  await client.request('session.resume', { session: id });
  expect(got()).toHaveLength(0);

  await client.request('agent.resume', { session: id, agents: ['ttl'] });
  await vi.waitFor(() => expect(got()).toHaveLength(1), LONG);
  await client.request('server.status', {});
  expect(got()).toHaveLength(1);
});

test('a pause made right after an answer holds, and the answer waits for the resume', async () => {
  const { client, id, item, got, reply, release } = await askedWhileClosing();
  await reply(item.id, { text: 'valkey' });
  const paused = client.request('agent.pause', { session: id, agents: ['ttl'] });
  await vi.waitFor(async () => {
    const { agents } = await client.request('agent.list', { session: id });
    expect(agents.find((agent) => agent.name === 'ttl')!.note).toMatch(/^paused/i);
  }, LONG);
  release();
  expect((await paused).paused).toEqual(['ttl']);
  await client.request('server.status', {});
  expect(got()).toHaveLength(0);

  await client.request('agent.resume', { session: id, agents: ['ttl'] });
  await vi.waitFor(() => expect(got()).toHaveLength(1), LONG);
});

test('a text in a thread is answered while its agent still closes', async () => {
  const { client, id, item, got, reply, release } = await askedWhileClosing();
  await client.request('discussion.open', { session: id, agent: 'ttl', item: 'question', n: 1 });
  const discussed = (await client.request('pending.list', { session: id })).items.find(
    (entry) => entry.id === item.id,
  )!;
  expect(discussed.thread).toBeDefined();
  await reply(item.id, { text: 'valkey' });
  expect(got()).toHaveLength(0);
  release();
  await vi.waitFor(() => expect(got()).toHaveLength(1), LONG);
});

test('a finding fixed in the session is answered while its reviewer still closes', async () => {
  const { of, reply, launch, handIn, runnerOf, turns } = await boot({
    closeTimeoutMs: 600_000,
  });
  await launch('cart', 'implement');
  writeFileSync(join(runnerOf('cart')!.opts.cwd, 'cart.ts'), 'export {};\n');
  await handIn('cart', IMPLEMENTED);
  await launch('cart-check', 'review', { target: 'cart' });
  const reviewer = runnerOf('cart-check')!;
  let release = () => {};
  reviewer.closeGate = new Promise((resolve) => (release = resolve));
  cleanups.unshift(() => release());
  await handIn(
    'cart-check',
    '## Verdict\n\nOne gap.\n',
    { findings: [{ severity: 'blocking', text: 'expiry never set' }] },
    { awaitSent: false },
  );
  await vi.waitFor(() => expect(reviewer.closed).toBe(true), LONG);
  const item = await of('cart-check', 'finding');
  const before = turns();
  const fix = item.options.find((option) => option.turn)!;
  await reply(item.id, { option: fix.id });
  await vi.waitFor(() => expect(turns()).toBeGreaterThan(before), LONG);
});

test('an answer whose send outlasts the close of its session reaches the agent once', async () => {
  const { client, id, item, got, reply, release } = await askedWhileClosing();
  await reply(item.id, { text: 'valkey' });
  const paused = client.request('agent.pause', { session: id, agents: ['ttl'] });
  const closed = client.request('session.close', { session: id });
  await client.request('server.status', {});
  release();
  await Promise.all([paused, closed]);
  await client.request('session.resume', { session: id });
  await client.request('agent.resume', { session: id, agents: ['ttl'] });
  await vi.waitFor(() => expect(got()).toHaveLength(1), LONG);
  await client.request('server.status', {});
  expect(got()).toHaveLength(1);
});

test('two messages sent together follow the answer set aside, in order', async () => {
  const { host, client, id, item, reply, say, release } = await askedWhileClosing();
  await reply(item.id, { text: 'valkey' });
  const closed = client.request('session.close', { session: id });
  await client.request('server.status', {});
  release();
  await closed;
  await client.request('session.resume', { session: id });
  await Promise.all([say('first', 'ttl'), say('second', 'ttl')]);
  const read = () =>
    host.harness.runners
      .filter((entry) => entry.opts.agent)
      .flatMap((entry) => entry.sent)
      .flatMap((input) => input.text.match(/valkey|^first$|^second$/m) ?? []);
  await vi.waitFor(() => expect(read()).toEqual(['valkey', 'first', 'second']), LONG);
});

test('a fix agent launched by a reply does not start in a session closed meanwhile', async () => {
  const { host, client, id, of, list, reply, launch, handIn, runnerOf } = await boot({
    closeTimeoutMs: 600_000,
  });
  await launch('cart', 'implement');
  const target = runnerOf('cart')!;
  writeFileSync(join(target.opts.cwd, 'cart.ts'), 'export {};\n');
  let release = () => {};
  target.closeGate = new Promise((resolve) => (release = resolve));
  cleanups.unshift(() => release());
  await handIn('cart', IMPLEMENTED, {}, { awaitSent: false });
  await vi.waitFor(() => expect(target.closed).toBe(true), LONG);
  await launch('cart-check', 'review', { target: 'cart' });
  await handIn('cart-check', '## Verdict\n\nTwo gaps.\n', {
    findings: [
      { severity: 'blocking', text: 'expiry never set' },
      { severity: 'to_fix', text: 'no test' },
    ],
  });
  await of('cart-check', 'finding');
  const [first, second] = (await list()).filter((entry) => entry.type === 'finding');
  const labelled = (item: PendingItem, label: string) =>
    item.options.find((option) => option.label.startsWith(label))!.id;
  await reply(first!.id, { option: labelled(first!, 'Send back') });
  await reply(second!.id, { option: labelled(second!, 'Implement') });
  const started = host.harness.runners.length;
  const closed = client.request('session.close', { session: id });
  await client.request('server.status', {});
  release();
  await closed;
  await client.request('server.status', {});
  expect(
    host.harness.runners
      .slice(started)
      .filter((entry) => entry.opts.agent)
      .map((entry) => entry.sent[0]?.text.slice(0, 300)),
  ).toEqual([]);
});

test('a thread text whose send outlasts the close of its session starts nothing in it', async () => {
  const { host, client, id, item, got, reply, release } = await askedWhileClosing();
  await client.request('discussion.open', { session: id, agent: 'ttl', item: 'question', n: 1 });
  release();
  await client.request('server.status', {});
  // Holds the read of the transcript the thread's turn starts after.
  let read = () => {};
  const gate = new Promise<void>((resolve) => (read = resolve));
  cleanups.unshift(() => read());
  let reading = false;
  host.harness.history = async () => {
    reading = true;
    await gate;
    return { messages: [], start: 0, total: 0 };
  };
  await reply(item.id, { text: 'valkey' });
  await vi.waitFor(() => expect(reading).toBe(true), LONG);
  await client.request('session.close', { session: id });
  const started = host.harness.runners.length;
  read();
  await client.request('server.status', {});
  expect(host.harness.runners).toHaveLength(started);
  expect(got()).toHaveLength(0);

  await client.request('session.resume', { session: id });
  await vi.waitFor(() => expect(got()).toHaveLength(1), LONG);
  await client.request('server.status', {});
  expect(got()).toHaveLength(1);
});

// A thread text kept by a close, its session opened again with the transcript read held.
async function threadTextKept() {
  const booted = await askedWhileClosing();
  const { host, client, id, item, reply, release } = booted;
  await client.request('discussion.open', { session: id, agent: 'ttl', item: 'question', n: 1 });
  release();
  await client.request('server.status', {});
  const hold = () => {
    let open = () => {};
    const gate = new Promise<void>((resolve) => (open = resolve));
    cleanups.unshift(() => open());
    const held = { reading: false, open };
    host.harness.history = async () => {
      held.reading = true;
      await gate;
      return { messages: [], start: 0, total: 0 };
    };
    return held;
  };
  const first = hold();
  await reply(item.id, { text: 'valkey' });
  await vi.waitFor(() => expect(first.reading).toBe(true), LONG);
  await client.request('session.close', { session: id });
  first.open();
  await client.request('server.status', {});
  const recovery = hold();
  await client.request('session.resume', { session: id });
  await vi.waitFor(() => expect(recovery.reading).toBe(true), LONG);
  return { ...booted, recovery };
}

test('a close while a kept text is being recovered starts nothing', async () => {
  const { host, client, id, got, recovery } = await threadTextKept();
  await client.request('session.close', { session: id });
  const started = host.harness.runners.length;
  recovery.open();
  await client.request('server.status', {});
  expect(host.harness.runners).toHaveLength(started);
  expect(got()).toHaveLength(0);
});

test('a session opened again before a stale recovery ends sends the kept text once', async () => {
  const { client, id, got, recovery } = await threadTextKept();
  await client.request('session.close', { session: id });
  await client.request('session.resume', { session: id });
  recovery.open();
  await vi.waitFor(() => expect(got()).toHaveLength(1), LONG);
  await client.request('server.status', {});
  expect(got()).toHaveLength(1);
});
