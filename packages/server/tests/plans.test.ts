import { DatabaseSync } from 'node:sqlite';
import { afterEach, expect, test } from 'vite-plus/test';
import { connectOrSpawn } from '@rucher/protocol/node';
import { databasePath } from '@rucher/system';
import { bootHost } from './bare-host.ts';

const cleanups: (() => Promise<void> | void)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

const plan = (...steps: string[]) =>
  `## Understanding\n\nCarts never expire.\n\n## Plan\n\n${steps.join('\n')}\n`;
const planOf = (agent: string) => [{ type: 'deliverable', agent, section: 'plan' }];
const FIRST = plan('1. add a ttl', '2. test it');
const EDITED = plan('1. add a ttl of one day', '2. test it');

async function boot() {
  const host = await bootHost();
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
  await client.request('state.subscribe', {});

  const say = (text: string, name?: string) =>
    client.request('chat.send', {
      session: id,
      target: name ? { to: 'agent', name } : { to: 'main' },
      text,
    });
  const runnerOf = (name: string) =>
    host.harness.runners.findLast((runner) =>
      runner.sent[0]?.text.startsWith(`You are agent \`${name}\``),
    )!;
  // Every message the agent read, its brief first, across the runners that resumed it.
  const read = (name: string) => {
    const agent = runnerOf(name)?.opts.agent!.id;
    return host.harness.runners
      .filter((runner) => agent !== undefined && runner.opts.agent?.id === agent)
      .flatMap((runner) => runner.sent.map((input) => input.text));
  };
  const launch = async (
    name: string,
    kind: string,
    extra: { target?: string; attachments?: unknown[] } = {},
  ) => {
    await client.request('agent.create', {
      session: id,
      name,
      task: `Work on ${name}`,
      kind,
      mode: 'cold',
      mission: `Work on ${name}`,
      ...(extra as object),
    });
    await expect.poll(() => runnerOf(name)?.sent.length ?? 0).toBeGreaterThan(0);
  };
  const handIn = async (name: string, text: string) => {
    const done = new Promise<void>((resolve) => {
      const off = client.on('agent.done', (payload) => {
        if (payload.agent !== name) return;
        off();
        resolve();
      });
    });
    const call = JSON.stringify({ name, report_path: host.write(name, text) });
    await say(`call agent_done ${call}`, name);
    await done;
  };
  const show = (agent = 'ttl') => client.request('plan.show', { session: id, agent });
  const save = (content: string, base: number, agent = 'ttl') =>
    client.request('plan.save', { session: id, agent, content, base });
  const modify = async (text: string, agent = 'ttl') => {
    const before = read(agent).length;
    await client.request('agent.modify', { session: id, agent, text });
    await expect.poll(() => read(agent).length).toBeGreaterThan(before);
    return read(agent).at(-1)!;
  };
  const planned = async () => {
    await launch('ttl', 'plan');
    await handIn('ttl', FIRST);
  };
  const liveRunner = (name: string) => {
    const agent = runnerOf(name).opts.agent!.id;
    return host.harness.runners.findLast((runner) => runner.opts.agent?.id === agent)!;
  };
  // A save is refused until the turn and its messages are over.
  const saveWhenIdle = (content: string, base: number) =>
    expect.poll(() => save(content, base).catch(() => undefined)).toEqual({ version: base + 1 });
  const withPlanEdit = (name: string) =>
    read(name).filter((text) => text.includes('Your plan was edited'));
  const inject = () => client.request('agent.inject', { session: id, agent: 'ttl' });
  return {
    client,
    id,
    say,
    read,
    launch,
    handIn,
    show,
    save,
    modify,
    planned,
    host,
    liveRunner,
    saveWhenIdle,
    withPlanEdit,
    inject,
  };
}

test('a redo during an edit, and a second editor, never overwrite a version silently', async () => {
  const { planned, show, save, modify, handIn } = await boot();
  await planned();
  const shown = await show();
  expect(shown).toMatchObject({ version: 1, author: 'agent', frozen: false });
  expect(shown.content).toContain('1. add a ttl');

  await modify('ask pnpm test');
  await expect(save(EDITED, 1)).rejects.toMatchObject({ data: { code: 'INVALID_STATUS' } });
  await handIn('ttl', plan('1. add a ttl', '2. test it', '3. expire guest carts'));
  await expect(save(EDITED, 1)).rejects.toMatchObject({
    data: { code: 'PLAN_CHANGED', version: 2, content: expect.stringContaining('3. expire') },
  });
  expect(await save(EDITED, 2)).toEqual({ version: 3 });
  await expect(save(FIRST, 2)).rejects.toMatchObject({ data: { code: 'PLAN_CHANGED' } });
  expect(await save((await show()).content, 3)).toEqual({ version: 3 });
  expect((await show()).versions.map(({ n, author }) => [n, author])).toEqual([
    [1, 'agent'],
    [2, 'agent'],
    [3, 'supervisor'],
  ]);
});

test('an agent going on gets the changes once, and its unchanged report covers no edit', async () => {
  const { planned, show, save, modify, handIn } = await boot();
  await planned();
  await save(EDITED, 1);

  const first = await modify('go on');
  expect(first).toContain('Your plan was edited by the supervisor.');
  expect(first).toContain('-1. add a ttl\n+1. add a ttl of one day');
  expect(first.endsWith('go on')).toBe(true);
  expect(await modify('and again')).toBe('and again');

  await handIn('ttl', FIRST);
  expect(await show()).toMatchObject({ version: 2, author: 'supervisor' });
  await save(plan('1. add a ttl of one day', '2. test it twice'), 2);
  const second = await modify('go on');
  expect(second).toContain('-2. test it\n+2. test it twice');
  expect(second).not.toContain('-1. add a ttl');
});

test('approving freezes the plan, and a cold agent reads the approved version', async () => {
  const { planned, show, save, launch, read } = await boot();
  await planned();
  await save(EDITED, 1);
  await launch('ttl-check', 'review', { target: 'main', attachments: planOf('ttl') });
  expect((await show()).frozen).toBe(false);
  expect(read('ttl-check')[0]).toContain('1. add a ttl of one day');
  expect(read('ttl-check')[0]).not.toContain('\nreport: ');

  await launch('cart', 'implement', { attachments: planOf('ttl') });
  expect(await show()).toMatchObject({ version: 2, frozen: true });
  await expect(save(FIRST, 2)).rejects.toMatchObject({ data: { code: 'PLAN_FROZEN' } });
  const brief = read('cart')[0]!;
  expect(brief).toContain('## Plan of ttl');
  expect(brief).toContain('1. add a ttl of one day');
  expect(brief).not.toMatch(/## Plan of ttl\nfile:/);
});

test('a redo after approval is a new version, and the approved one stays the one acted on', async () => {
  const { planned, show, save, launch, read, modify, handIn } = await boot();
  await planned();
  await launch('cart', 'implement', { attachments: planOf('ttl') });
  await modify('think again');
  await handIn('ttl', plan('1. drop the carts'));
  expect(await show()).toMatchObject({ version: 2, frozen: false });
  await launch('ttl-check', 'review', { target: 'main', attachments: planOf('ttl') });
  expect(read('ttl-check')[0]).toContain('1. drop the carts');
  expect(await save(EDITED, 2)).toEqual({ version: 3 });
});

test('a fork promoted on its plan gets the edit with its promotion, or nothing', async () => {
  const { client, id, say, handIn, save, read, host } = await boot();
  await say('hello');
  for (const name of ['ttl', 'quiet']) {
    await client.request('agent.create', {
      session: id,
      name,
      task: `Work on ${name}`,
      kind: 'plan',
      mode: 'fork',
    });
    await expect.poll(() => read(name)?.length ?? 0).toBeGreaterThan(0);
    await handIn(name, FIRST);
  }
  await save(EDITED, 1);
  const promoted = async (name: string) => {
    const before = host.harness.runners.flatMap((runner) => runner.sent).length;
    const item = (await client.request('pending.list', { session: id })).items.find(
      (entry) => entry.agent === name,
    )!;
    const approve = item.options.find((option) => option.id === 'next:promote:implement')!;
    await client.request('pending.reply', { session: id, item: item.id, option: approve.id });
    await expect
      .poll(() => host.harness.runners.flatMap((runner) => runner.sent).length)
      .toBeGreaterThan(before);
    return host.harness.runners.flatMap((runner) => runner.sent).at(-1)!.text;
  };
  const edited = await promoted('ttl');
  expect(edited).toContain('+1. add a ttl of one day');
  expect(edited).toContain('You are now an implement agent');
  expect(await promoted('quiet')).not.toContain('Your plan was edited');
  expect((await client.request('plan.show', { session: id, agent: 'quiet' })).frozen).toBe(true);
});

test('the session saves its own edit with plan_save, never as the supervisor', async () => {
  const { planned, show, say, modify, host } = await boot();
  await planned();
  const main = () => host.harness.runners.find((runner) => !runner.opts.agent)!;
  await say(`call plan_save ${JSON.stringify({ name: 'ttl', content: EDITED, base: 1 })}`);
  await expect.poll(async () => (await show()).version).toBe(2);
  expect(await show()).toMatchObject({ author: 'session' });
  expect(main().sent.at(-1)!.text).not.toContain('plan edited');
  expect(await modify('go on')).toContain('Your plan was edited by the session.');
});

test('a no-op save of a plan with no stored version tells the session nothing', async () => {
  const { planned, show, save, say, host } = await boot();
  await planned();
  const db = new DatabaseSync(databasePath(host.env));
  db.exec('DELETE FROM plan_versions');
  db.close();
  expect((await show()).version).toBe(0);
  expect(await save(FIRST, 0)).toEqual({ version: 1 });
  await say('what now');
  const main = host.harness.runners.findLast((runner) => !runner.opts.agent)!;
  expect(main.sent.at(-1)?.text ?? '').not.toContain('plan edited');
});

test('the session is told of an edit with its next turn', async () => {
  const { planned, save, say, host } = await boot();
  await planned();
  await save(EDITED, 1);
  await say('what now');
  const main = host.harness.runners.findLast((runner) => !runner.opts.agent)!;
  await expect
    .poll(() => main.sent.at(-1)?.text)
    .toContain('plan edited by the human (test) · version 2');
});

test('a turn opened by a direct message takes no edit, and a stuck agent does', async () => {
  const { planned, save, say, modify, saveWhenIdle, client } = await boot();
  await planned();
  await say('ask pnpm test', 'ttl');
  await expect(save(EDITED, 1)).rejects.toMatchObject({ data: { code: 'INVALID_STATUS' } });
  const asked = async () =>
    (await client.request('state.snapshot', {})).runners.flatMap((runner) => runner.permissions);
  await expect.poll(async () => (await asked()).length).toBe(1);
  await client.request('permission.resolve', { id: (await asked())[0]!.id, decision: 'allow' });
  await modify('go on');
  // Still running, with no turn of its own.
  await saveWhenIdle(EDITED, 1);
});

const doneCall = (report: string) =>
  `call agent_done ${JSON.stringify({ name: 'ttl', report_path: report })}`;
const REDONE = plan('1. add a ttl', '2. test it', '3. log it');

test.each(['command', 'thread'])(
  'a hand-in in a turn that skipped the edit (%s) answers with it, once',
  async (way) => {
    const { client, id, launch, handIn, save, show, say, host } = await boot();
    await launch('ttl', 'plan');
    await handIn('ttl', FIRST);
    if (way === 'thread') {
      await say(
        `call agent_done ${JSON.stringify({ name: 'ttl', report_path: host.write('ttl', FIRST), questions: [{ text: 'Which client?', recommendation: 'ioredis' }] })}`,
        'ttl',
      );
      await expect
        .poll(async () => (await client.request('pending.list', { session: id })).items[0]?.type)
        .toBe('question');
    }
    await save(EDITED, 1);
    const report = host.write('ttl', REDONE);
    const send = async () => {
      if (way === 'command') return say(`/go\n${doneCall(report)}`, 'ttl');
      const { thread } = await client.request('discussion.open', {
        session: id,
        agent: 'ttl',
        item: 'question',
        n: 1,
      });
      return client.request('chat.send', {
        session: id,
        target: { to: 'thread', id: thread.id },
        text: doneCall(report),
      });
    };
    const answers: string[] = [];
    client.on('chat.delta', (payload) => answers.push(payload.text));
    await send();
    await expect.poll(() => answers.join('')).toContain('Not handed in yet.');
    expect(answers.join('')).toContain('+1. add a ttl of one day');
    expect((await show()).version).toBe(2);
    answers.length = 0;
    await send();
    await expect.poll(() => answers.join('')).toContain('Not handed in yet.');
    expect(answers.join('')).toContain('The same plan is refused again');
    expect((await show()).version).toBe(2);
    const db = new DatabaseSync(databasePath(host.env));
    expect(db.prepare("SELECT 1 FROM events WHERE type = 'plan_refused'").all()).toHaveLength(1);
    db.close();
    const taken = host.write(
      'ttl',
      plan('1. read the cart', '2. add a ttl of one day', '3. test it'),
    );
    await expect
      .poll(async () => {
        if (way === 'command') await say(`/go\n${doneCall(taken)}`, 'ttl').catch(() => undefined);
        else {
          const { thread } = await client.request('discussion.open', {
            session: id,
            agent: 'ttl',
            item: 'question',
            n: 1,
          });
          await client
            .request('chat.send', {
              session: id,
              target: { to: 'thread', id: thread.id },
              text: doneCall(taken),
            })
            .catch(() => undefined);
        }
        return (await show()).version;
      })
      .toBe(3);
  },
);

test('changes are read once delivered: a withdrawn or unread message gives them back', async () => {
  const { planned, saveWhenIdle, say, modify, liveRunner, client, id, withPlanEdit } = await boot();
  await planned();
  await modify('go on');
  liveRunner('ttl').holding = true;
  await saveWhenIdle(EDITED, 1);
  await say('/noop', 'ttl');
  const queued = await say('two', 'ttl');
  expect(withPlanEdit('ttl')).toHaveLength(1);
  await client.request('chat.withdraw', {
    session: id,
    agent: 'ttl',
    messageId: queued.messageId!,
  });
  await say('three', 'ttl');
  expect(withPlanEdit('ttl')).toHaveLength(2);
  // Its process dies with that message unread.
  await liveRunner('ttl').close();
  await expect
    .poll(async () => (await client.request('state.snapshot', {})).runners.filter((r) => r.agent))
    .toHaveLength(0);
  await say('four', 'ttl');
  await expect.poll(() => withPlanEdit('ttl').length).toBe(3);
  // Read this time: the next edit is told alone.
  await saveWhenIdle(plan('1. add a ttl of one day', '2. test it twice'), 2);
  await say('five', 'ttl');
  await expect.poll(() => withPlanEdit('ttl').length).toBe(4);
  expect(withPlanEdit('ttl').at(-1)).not.toContain('-1. add a ttl');
});

test('the edited plan is what inject, the report and the waiting item read', async () => {
  const { planned, save, inject, client, id } = await boot();
  await planned();
  await save('## Understanding\n\nCarts live forever.\n\n## Plan\n\n1. add a ttl of one day\n', 1);
  expect((await inject()).text).toContain('1. add a ttl of one day');
  const full = await client.request('agent.inject', { session: id, agent: 'ttl', full: true });
  expect(full.text).toContain('Carts live forever.');
  expect(full.text).not.toContain('2. test it');
  const { summary } = await client.request('agent.report', { session: id, agent: 'ttl' });
  expect(summary!.plan).toMatchObject({ steps: ['1. add a ttl of one day'] });
  expect(summary!.plan!.document).toContain('Carts live forever.');
  const { items } = await client.request('pending.list', { session: id });
  expect(items[0]!.note).toContain('Carts live forever.');
});

test('reading a plan approves nothing', async () => {
  const { planned, launch, show, save } = await boot();
  await planned();
  await launch('why', 'research', { attachments: planOf('ttl') });
  await launch('ask', 'free', { attachments: planOf('ttl') });
  expect((await show()).frozen).toBe(false);
  expect(await save(EDITED, 1)).toEqual({ version: 2 });
});

test('an older version is read by its number', async () => {
  const { planned, save, client, id } = await boot();
  await planned();
  await save(EDITED, 1);
  const older = await client.request('plan.show', { session: id, agent: 'ttl', version: 1 });
  expect(older).toMatchObject({ version: 1, author: 'agent' });
  expect(older.content).toContain('1. add a ttl\n');
  await expect(
    client.request('plan.show', { session: id, agent: 'ttl', version: 9 }),
  ).rejects.toMatchObject({ data: { code: 'INVALID_INPUT' } });
});

test('a message sent while the runner closes carries the changes once', async () => {
  const { launch, handIn, save, say, read, liveRunner, withPlanEdit, client } = await boot();
  await launch('ttl', 'plan');
  const runner = liveRunner('ttl');
  let release!: () => void;
  runner.closeGate = new Promise((resolve) => (release = resolve));
  await handIn('ttl', FIRST);
  await expect.poll(() => runner.closed).toBe(true);
  await save(EDITED, 1);
  const first = say('one', 'ttl');
  // Answered once the server has taken the message before it.
  await client.request('server.status', {});
  release();
  await first;
  await expect.poll(() => withPlanEdit('ttl').length).toBe(1);
  // Its turn over, the runner stops again: the next message has nothing left to carry.
  await expect
    .poll(async () => (await client.request('state.snapshot', {})).runners.filter((r) => r.agent))
    .toHaveLength(0);
  await say('two', 'ttl');
  await expect.poll(() => read('ttl').at(-1)).toBe('two');
  expect(withPlanEdit('ttl')).toHaveLength(1);
});

test('a saved version reaches clients, from a client or from the session', async () => {
  const { client, id, planned, save, say, show } = await boot();
  await planned();
  const moved: string[] = [];
  client.on('changes', ({ changes }) =>
    moved.push(...changes.filter((change) => change.entity === 'agent').map((each) => each.op)),
  );
  const version = async () => {
    const { items } = await client.request('pending.list', { session: id });
    return items.find((item) => item.agent === 'ttl')?.version;
  };
  expect(await version()).toBe(1);
  moved.length = 0;
  await save(EDITED, 1);
  await expect.poll(() => moved).toContain('update');
  expect(await version()).toBe(2);

  await say(`call plan_save ${JSON.stringify({ name: 'ttl', content: FIRST, base: 2 })}`);
  await expect.poll(async () => (await show()).version).toBe(3);
  await expect.poll(version).toBe(3);
  const { summary } = await client.request('agent.report', { session: id, agent: 'ttl' });
  expect(summary?.document).toContain('1. add a ttl');
});

test('plan.save and plan.show give the errors of a steps block with their line', async () => {
  const { planned, saveWhenIdle, show, save } = await boot();
  await planned();
  await saveWhenIdle(EDITED, 1);
  const content = [
    '## Plan',
    '',
    '```yaml',
    'steps:',
    '  - { id: s1, title: t, kind: implement, deps: [s9], brief: { goal: g, why: w, done: d } }',
    '```',
  ].join('\n');
  const problem = { step: 's1', field: 'deps.0', line: 5 };
  expect(await save(content, 2)).toMatchObject({ version: 3, problems: [problem] });
  expect(await show()).toMatchObject({ content, problems: [problem] });
});

const stepsPlan = (run: string) =>
  `## Plan\n\n\`\`\`yaml\nsteps:\n  - id: s1\n    title: Add a ttl   # keep\n    kind: implement${run}\n    brief: { goal: g, why: w, done: d }\n\`\`\`\n`;

test('a change on an older version is given back with its loads in words too', async () => {
  const { client, id, launch, handIn } = await boot();
  await launch('ttl', 'plan');
  await handIn('ttl', stepsPlan('\n    level: 3'));
  const set = () =>
    client.request('plan.setStep', {
      session: id,
      agent: 'ttl',
      step: 's1',
      base: 1,
      field: 'harness',
      value: 'claude-code',
    });
  await expect.poll(() => set().catch(() => undefined)).toEqual({ version: 2 });
  await expect(set()).rejects.toMatchObject({
    data: { code: 'PLAN_CHANGED', yours: expect.stringContaining('load: heavy') },
  });
});

test('a step is changed from its choices, never over a newer version nor once approved', async () => {
  const { client, id, launch, handIn, show, saveWhenIdle } = await boot();
  await launch('ttl', 'plan');
  await handIn('ttl', stepsPlan(''));
  const of = { session: id, agent: 'ttl', step: 's1' };
  expect((await show()).stepEdit).toEqual({});

  const { fields } = await client.request('plan.stepChoices', of);
  expect(fields.map(({ field }) => field)).toEqual(['harness', 'model', 'effort']);
  const [harness, model, effort] = fields;
  expect(harness!.choices.map(({ value }) => value)).toEqual([null, 'claude-code']);
  expect(model!.choices[0]!.label).toMatch(/^Default · /);
  expect(effort!.value).toBeNull();

  const set = (base: number, value: string | null) =>
    client.request('plan.setStep', { ...of, base, field: 'harness', value });
  await expect.poll(() => set(1, 'claude-code').catch(() => undefined)).toEqual({ version: 2 });
  const written = await show();
  expect(written).toMatchObject({ author: 'supervisor' });
  expect(written.content.trimEnd()).toContain(
    '    kind: implement\n    run: { harness: claude-code }\n    brief:',
  );

  await expect(set(1, null)).rejects.toMatchObject({
    data: {
      code: 'PLAN_CHANGED',
      version: 2,
      content: written.content,
      yours: expect.not.stringContaining('run:'),
    },
  });

  await saveWhenIdle(stepsPlan(''), 2);
  const { items } = await client.request('pending.list', { session: id });
  const item = items.find(({ type }) => type === 'plan')!.id;
  await client.request('pending.reply', { session: id, item, option: 'approve:3' });
  const approved = await show();
  expect(approved.stepEdit?.refused).toMatch(/^Approved at version 3: .* by ttl\.$/);
  await expect(set(3, 'claude-code')).rejects.toMatchObject({ data: { code: 'PLAN_FROZEN' } });
});
