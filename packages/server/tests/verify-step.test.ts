import { execFileSync } from 'node:child_process';
import { existsSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, expect, test, vi } from 'vite-plus/test';
import type { EventPayload } from '@rucher/protocol';
import { connectOrSpawn } from '@rucher/protocol/node';
import { databasePath, rucherPaths } from '@rucher/system';
import { bootHost } from './bare-host.ts';

// Real repos and processes: slow beside the other suites.
vi.setConfig({ testTimeout: 90_000 });

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

const soon = { timeout: 15_000 };
const WORDS = 'apply and commit at the end';

const implement = (id: string, title: string, deps: string[] = []) => ({
  id,
  title,
  kind: 'implement',
  deps,
  brief: { goal: 'g', why: 'w', done: 'd' },
});
const verify = (id: string, deps: string[]) => ({
  ...implement(id, 'check', deps),
  kind: 'verify',
});
const after = (deps: string[]) => ({ ...implement('z', 'omega', deps), kind: 'research' });

const report = (title: string) => `## Done\n\n- ${title}\n\n## Commit message\n\n${title}\n`;
const big = (route: string, text = 'broken') => ({ severity: 'blocking', text, route });

async function boot(global: object = {}) {
  const host = await bootHost(
    { waves: { launch: 'auto' }, ...global },
    { wakeDelayMs: 100, closeTimeoutMs: 1_000 },
  );
  cleanups.push(() => host.stop());
  // The built-in one, not the host's own.
  rmSync(join(rucherPaths(host.env).config, 'kinds', 'verify.md'));
  host.harness.capabilities.fork = true;
  const repo = join(host.root, 'repos', 'shop-api');
  const git = (...args: string[]) =>
    String(execFileSync('git', args, { cwd: repo, stdio: ['ignore', 'pipe', 'ignore'] })).trim();
  git('config', 'user.name', 't');
  git('config', 'user.email', 't@t');
  const commits = () => git('log', '--format=%s').split('\n').reverse().slice(1);

  let client: Awaited<ReturnType<typeof connectOrSpawn>>;
  const notices: EventPayload<'attention'>[] = [];
  const connect = async () => {
    client = await connectOrSpawn({ socketPath: host.socketPath, clientInfo: { name: 'test' } });
    client.on('attention', (notice) => {
      if (notice.title === 'Job done') notices.push(notice);
    });
    await client.request('state.subscribe', {});
  };
  await connect();
  cleanups.unshift(() => client.close());
  const { session } = await client!.request('session.create', {
    workspace: 'shop',
    name: 'cart',
    kind: 'active',
  });
  const id = session.id;
  const rows = <T>(sql: string) => {
    const db = new DatabaseSync(databasePath(host.env), { timeout: 5_000 });
    try {
      return db.prepare(sql).all() as unknown as T[];
    } finally {
      db.close();
    }
  };
  interface Row {
    id: number;
    name: string;
    status: string;
    isolated_space: string;
  }
  const agent = (name: string) =>
    rows<Row>(`SELECT * FROM agents WHERE name = '${name}' ORDER BY id`).at(-1)!;
  const lead = () => rows<Row>("SELECT * FROM agents WHERE role = 'orchestrator'").at(-1)!;
  const stepStates = () =>
    rows<{ status: string }>('SELECT status FROM job_steps ORDER BY position').map(
      (row) => row.status,
    );
  const ends = () => rows("SELECT * FROM events WHERE type = 'job_done'").length;
  const runnersOf = (name: string) =>
    host.harness.runners.filter((runner) => runner.opts.agent?.id === agent(name)?.id);
  const sent = (name: string) =>
    runnersOf(name).flatMap((runner) => runner.sent.map((input) => input.text));
  const main = () => host.harness.runners.findLast((runner) => !runner.opts.agent)!;
  const say = (text: string, name?: string) =>
    client.request('chat.send', {
      session: id,
      target: name ? { to: 'agent', name } : { to: 'main' },
      text,
    });
  const pending = async () => (await client.request('pending.list', { session: id })).items;
  const failedLines = async () =>
    (await client.request('chat.history', { session: id })).actions!.filter((line) => line.failed);

  // Runs a tool as the orchestrator, or as the session, and answers what it read.
  const call = async (name: string, args: object, caller: 'lead' | 'main' = 'lead') => {
    const replies: string[] = [];
    const who = caller === 'lead' ? lead().name : undefined;
    const off = client.on('chat.message', (message) => {
      if (message.agent === who && message.role === 'assistant') replies.push(message.text);
    });
    await say(`call ${name} ${JSON.stringify(args)}`, who);
    await expect.poll(() => replies.length, soon).toBeGreaterThan(0);
    off();
    return replies.join('\n');
  };

  const start = async (steps: object[], title = 'Carts') => {
    const leads = () => rows("SELECT id FROM agents WHERE role = 'orchestrator'").length;
    const before = leads();
    await say(`call job_start ${JSON.stringify({ title, steps, words: WORDS })}`);
    await expect.poll(leads, soon).toBeGreaterThan(before);
    await expect.poll(() => runnersOf(lead().name)[0]?.closed, soon).toBe(true);
  };
  const atWork = async (name: string) => {
    await expect.poll(() => agent(name)?.status, soon).toBe('running');
    await expect.poll(() => runnersOf(name).length, soon).toBeGreaterThan(0);
  };
  const handIn = async (name: string, extra: object = {}) => {
    const path = host.write(name, report(`Add ${name}`));
    await say(`call agent_done ${JSON.stringify({ name, report_path: path, ...extra })}`, name);
    await expect.poll(() => agent(name).status, soon).not.toBe('running');
  };
  const change = async (name: string, text = name) => {
    await atWork(name);
    writeFileSync(join(agent(name).isolated_space, `${name}.txt`), `${text}\n`);
    await handIn(name);
  };
  const applied = async (...names: string[]) => {
    await call('agent_apply', { agents: names, words: WORDS });
    for (const name of names) await expect.poll(() => agent(name).status, soon).toBe('test');
  };
  const restart = async () => {
    client.close();
    await host.restart();
    await connect();
    await client.request('session.resume', { session: id });
  };
  return {
    client: () => client,
    connect,
    host,
    id,
    repo,
    git,
    commits,
    rows,
    agent,
    lead,
    stepStates,
    ends,
    runnersOf,
    sent,
    main,
    say,
    pending,
    failedLines,
    call,
    start,
    atWork,
    handIn,
    change,
    applied,
    restart,
    notices,
  };
}

async function verified(steps: object[], implementations: string[], global: object = {}) {
  const s = await boot(global);
  await s.start(steps);
  for (const name of implementations) await s.change(name);
  await s.applied(...implementations);
  await s.atWork('check');
  const state = (id: string) =>
    s.rows<{ status: string }>(`SELECT status FROM job_steps WHERE id = '${id}'`)[0]!.status;
  const checks = () => s.rows("SELECT id FROM agents WHERE name LIKE 'check%'").length;
  const latest = () =>
    s.rows<{ name: string }>("SELECT name FROM agents WHERE name LIKE 'check%' ORDER BY id").at(-1)!
      .name;
  const told = (name: string) => s.sent(name).filter((text) => text.includes('findings of'));
  // Hands in a rework of the step an implement was sent back for, and applies it.
  const rework = async (name: string, text: string) => {
    await s.change(name, text);
    await s.applied(name);
  };
  const again = async (count: number) => {
    await expect.poll(checks, soon).toBe(count);
    await s.atWork(latest());
    return latest();
  };
  const held = () =>
    s
      .rows<{ data: string }>("SELECT data FROM main_context WHERE kind = 'verify.held'")
      .map((row) => (JSON.parse(row.data) as { text: string }).text);
  return { ...s, state, checks, latest, told, rework, again, held };
}

test('a clean verify passes and what follows it starts', async () => {
  const s = await verified(
    [implement('s1', 'alpha'), verify('v', ['s1']), after(['v'])],
    ['alpha'],
  );
  await s.handIn('check');
  await s.atWork('omega');
  expect(s.agent('check').status).toBe('closed');
});

test('a small fix holds what follows until it is applied', async () => {
  const s = await verified(
    [implement('s1', 'alpha'), verify('v', ['s1']), after(['v'])],
    ['alpha'],
  );
  await s.change('check', 'fix');
  expect(s.agent('omega')).toBeUndefined();
  await s.applied('check');
  await s.atWork('omega');
  expect(existsSync(join(s.repo, 'check.txt'))).toBe(true);
});

test('a big finding goes back to its implement, then verify runs again', async () => {
  const s = await verified(
    [implement('s1', 'alpha'), verify('v', ['s1']), after(['v'])],
    ['alpha'],
  );
  await s.handIn('check', { findings: [big('send back s1')] });
  await expect.poll(() => s.told('alpha').length, soon).toBe(1);
  expect(s.agent('omega')).toBeUndefined();
  await s.rework('alpha', 'fixed');
  const second = await s.again(2);
  expect(s.rows("SELECT status FROM agents WHERE name LIKE 'check%' ORDER BY id")[0]).toEqual({
    status: 'closed',
  });
  expect(s.agent('omega')).toBeUndefined();
  await s.handIn(second);
  await s.atWork('omega');
  expect(s.told('alpha')).toHaveLength(1);
});

test('the fixes of a verify are applied before its round goes out', async () => {
  const s = await verified([implement('s1', 'alpha'), verify('v', ['s1'])], ['alpha']);
  writeFileSync(join(s.agent('check').isolated_space, 'small.txt'), 'small\n');
  await s.handIn('check', { findings: [big('send back alpha')] });
  await expect.poll(() => s.agent('check').status, soon).toBe('apply');
  expect(s.told('alpha')).toHaveLength(0);
  await s.applied('check');
  await expect.poll(() => s.told('alpha').length, soon).toBe(1);
});

test('two implements get one round, and verify runs once both are applied', async () => {
  const s = await verified(
    [implement('s1', 'alpha'), implement('s2', 'bravo'), verify('v', ['s1', 's2'])],
    ['alpha', 'bravo'],
  );
  await s.handIn('check', { findings: [big('send back s1'), big('send back s2', 'other')] });
  await expect.poll(() => s.told('alpha').length + s.told('bravo').length, soon).toBe(2);
  await s.rework('alpha', 'one');
  expect(s.checks()).toBe(1);
  await s.rework('bravo', 'two');
  await s.again(2);
});

test('a finding for a closed implement goes to a new agent', async () => {
  const s = await verified([implement('s1', 'alpha'), verify('v', ['s1'])], ['alpha']);
  await s.client().request('apply.commit', { session: s.id, agents: ['alpha'] });
  await expect.poll(() => s.agent('alpha').status, soon).toBe('closed');
  await s.handIn('check', { findings: [big('send back s1')] });
  const count = () => s.rows("SELECT id FROM agents WHERE name LIKE 'alpha%'").length;
  await expect.poll(count, soon).toBe(2);
  const next = s
    .rows<{ name: string }>("SELECT name FROM agents WHERE name LIKE 'alpha%' ORDER BY id")
    .at(-1)!.name;
  await s.atWork(next);
  const replies: string[] = [];
  s.client().on('chat.message', (message) => {
    if (message.agent === next && message.role === 'assistant') replies.push(message.text);
  });
  await s.say(`call agent_brief ${JSON.stringify({ name: next })}`, next);
  await expect.poll(() => replies.join('\n'), soon).toContain('Fix what the verify found');
  await s.rework(next, 'again');
  await s.again(2);
});

test('after two rounds what is left stays with whoever leads the job', async () => {
  const s = await verified(
    [implement('s1', 'alpha'), verify('v', ['s1']), after(['v'])],
    ['alpha'],
  );
  let name = 'check';
  for (const round of [1, 2]) {
    await s.handIn(name, { findings: [big('send back s1')] });
    await expect.poll(() => s.told('alpha').length, soon).toBe(round);
    await s.rework('alpha', `round ${round}`);
    name = await s.again(round + 1);
  }
  await s.handIn(name, { findings: [big('send back s1')] });
  const refused = await s.call('review_decide', {
    name,
    decisions: [{ n: 1, decision: 'sent' }],
  });
  expect(refused).toContain('has sent work back 2 times');
  expect(s.told('alpha')).toHaveLength(2);
  expect(s.agent('omega')).toBeUndefined();
  await s.call('review_decide', {
    name,
    decisions: [{ n: 1, decision: 'ignored', reason: 'later' }],
  });
  await s.atWork('omega');
});

test('a finding that names no implement waits for whoever leads the job', async () => {
  const s = await verified([implement('s1', 'alpha'), verify('v', ['s1'])], ['alpha']);
  await s.handIn('check', { findings: [big('send back')] });
  const decide = (extra: object) =>
    s.call('review_decide', { name: 'check', decisions: [{ n: 1, decision: 'sent', ...extra }] });
  expect(await decide({})).toContain('names no implement');
  expect(await decide({ agent: 'nobody' })).toContain('No work of step or agent nobody');
  await decide({ agent: 'alpha' });
  await expect.poll(() => s.told('alpha').length, soon).toBe(1);
});

test('a server stopped in the middle of a round goes on with it, sending nothing twice', async () => {
  const s = await verified([implement('s1', 'alpha'), verify('v', ['s1'])], ['alpha']);
  await s.handIn('check', { findings: [big('send back s1')] });
  await expect.poll(() => s.told('alpha').length, soon).toBe(1);
  await s.restart();
  expect(s.told('alpha')).toHaveLength(1);
  expect(s.rows("SELECT * FROM events WHERE type = 'round_sent'")).toHaveLength(1);
  await s.client().request('agent.resume', { session: s.id, agents: ['alpha'] });
  await s.rework('alpha', 'fixed');
  await s.again(2);
  expect(s.rows("SELECT * FROM events WHERE type = 'round_sent'")).toHaveLength(1);
});

// What the implement is told, taken by its conversation or not.
const booting = (s: Awaited<ReturnType<typeof verified>>) =>
  s.runnersOf('alpha').filter((runner) => runner.booting).length;

test('a server stopped before the implement took its round sends it again, once', async () => {
  const s = await verified([implement('s1', 'alpha'), verify('v', ['s1'])], ['alpha']);
  s.host.harness.slowBoot = true;
  for (const runner of s.runnersOf('alpha')) runner.booting = [];
  await s.handIn('check', { findings: [big('send back s1')] });
  await expect.poll(() => s.told('alpha').length, soon).toBe(1);
  expect(booting(s)).toBeGreaterThan(0);
  expect(s.rows("SELECT * FROM events WHERE type = 'told'")).toHaveLength(0);
  s.host.harness.slowBoot = false;
  await s.restart();
  await expect.poll(() => s.told('alpha').length, soon).toBe(2);
  await expect.poll(() => s.rows("SELECT * FROM events WHERE type = 'told'").length, soon).toBe(1);
  await s.restart();
  expect(s.told('alpha')).toHaveLength(2);
  expect(s.rows("SELECT * FROM events WHERE type = 'round_sent'")).toHaveLength(1);
});

test('a server stopped in the turn that took the round does not send it again', async () => {
  const s = await verified([implement('s1', 'alpha'), verify('v', ['s1'])], ['alpha']);
  const endless = (runner: ReturnType<typeof s.runnersOf>[number]) => {
    (runner as unknown as { reply: () => void }).reply = () => undefined;
    return runner;
  };
  s.runnersOf('alpha').forEach(endless);
  const resume = s.host.harness.resume.bind(s.host.harness);
  s.host.harness.resume = (id, opts) => endless(resume(id, opts) as never);
  await s.handIn('check', { findings: [big('send back s1')] });
  await expect.poll(() => s.rows("SELECT * FROM events WHERE type = 'told'").length, soon).toBe(1);
  await s.restart();
  expect(s.told('alpha')).toHaveLength(1);
});

test('an implement closed without its rework is told to the lead, once', async () => {
  const s = await verified([implement('s1', 'alpha'), verify('v', ['s1'])], ['alpha']);
  await s.handIn('check', { findings: [big('send back s1')] });
  await expect.poll(() => s.told('alpha').length, soon).toBe(1);
  await s.call('agent_drop', { name: 'alpha' }, 'main');
  await expect.poll(s.held, soon).toHaveLength(1);
  expect(s.held()[0]).toContain('alpha closed without its rework for finding 1 applied.');
  expect(s.held()[0]).toContain('review_decide and override');
  await s.say('hello');
  expect(s.held()).toHaveLength(1);
  await s.call('review_decide', {
    name: 'check',
    decisions: [{ n: 1, decision: 'ignored', reason: 'given up' }],
    override: true,
  });
  await expect.poll(() => s.state('v'), soon).not.toBe('running');
});

test('a spawned finding whose work is applied is told to the lead, once', async () => {
  const s = await verified(
    [implement('s1', 'alpha'), verify('v', ['s1']), after(['v'])],
    ['alpha'],
  );
  await s.handIn('check', { findings: [big('implement')] });
  await s.call('review_decide', {
    name: 'check',
    decisions: [{ n: 1, decision: 'spawned', agent: 'mender', kind: 'implement' }],
  });
  await s.call(
    'agent_create',
    {
      name: 'mender',
      kind: 'implement',
      job: 1,
      mission: 'Mend it',
      task: 'Mend it',
      attachments: [{ type: 'findings', review: 'check', n: [1] }],
    },
    'main',
  );
  await s.change('mender');
  const done = () => s.held().filter((text) => text.includes('The work of'));
  expect(done()).toHaveLength(0);
  await s.applied('mender');
  await expect.poll(done, soon).toHaveLength(1);
  expect(done()[0]).toContain('The work of mender, spawned for finding 1, is in.');
  expect(s.agent('omega')).toBeUndefined();
  await s.call('review_decide', {
    name: 'check',
    decisions: [{ n: 1, decision: 'fixed' }],
    override: true,
  });
  await s.atWork('omega');
});

test('a round that is refused leaves those of the other verifies', async () => {
  const s = await verified(
    [
      implement('s1', 'alpha'),
      implement('s2', 'bravo'),
      verify('v', ['s1']),
      { ...verify('w', ['s2']), title: 'other' },
    ],
    ['alpha', 'bravo'],
  );
  await s.atWork('other');
  writeFileSync(join(s.agent('check').isolated_space, 'small.txt'), 'small\n');
  await s.handIn('check', { findings: [big('send back s1')] });
  await expect.poll(() => s.agent('check').status, soon).toBe('apply');
  s.rows("UPDATE review_findings SET spawn_name = 'nowhere' WHERE spawn_name = 's1'");
  await s.applied('check');
  await s.handIn('other', { findings: [big('send back s2')] });
  await expect.poll(() => s.told('bravo').length, soon).toBe(1);
  expect(s.told('alpha')).toHaveLength(0);
  await s.say('hello');
  expect(s.held()).toHaveLength(1);
});

type Verified = Awaited<ReturnType<typeof verified>>;

const heldSteps = [implement('s1', 'alpha'), verify('v', ['s1']), after(['v'])];
const decide = (s: Verified, decision: string, extra: object = {}) =>
  s.call('review_decide', {
    name: 'check',
    decisions: [{ n: 1, decision, ...extra }],
    override: true,
  });
const found = (s: Verified, route: string) => s.handIn('check', { findings: [big(route)] });
const sentBack = async (s: Verified) => {
  await found(s, 'send back s1');
  await expect.poll(() => s.told('alpha').length, soon).toBe(1);
};
const spawned = async (s: Verified) => {
  await found(s, 'implement');
  await decide(s, 'spawned', { agent: 'mender', kind: 'implement' });
};
const items = async (s: Verified) =>
  (await s.pending()).filter((item) => item.id.startsWith('verify:'));
const drop = (s: Verified, name: string) => s.call('agent_drop', { name }, 'main');
const mender = {
  name: 'mender',
  kind: 'implement',
  job: 1,
  mission: 'Mend it',
  task: 'Mend it',
  attachments: [{ type: 'findings', review: 'check', n: [1] }],
};

// What holds a Verify, what is told of it, and what starts next.
const table: {
  when: string;
  setup: (s: Verified) => Promise<unknown>;
  held: boolean;
  told?: string;
  next?: string;
}[] = [
  {
    when: 'its own fixes are not applied',
    setup: (s) => s.change('check', 'fix'),
    held: true,
  },
  {
    when: 'a finding is not decided',
    setup: (s) => found(s, 'implement'),
    held: true,
  },
  {
    when: 'a finding is sent and its implement at work',
    setup: sentBack,
    held: true,
  },
  {
    when: 'a finding is sent and its rework applied',
    setup: async (s) => {
      await sentBack(s);
      await s.rework('alpha', 'fixed');
    },
    held: true,
    next: 'check',
  },
  {
    when: 'a finding is sent and its implement closed',
    setup: async (s) => {
      await sentBack(s);
      await drop(s, 'alpha');
    },
    held: true,
    told: 'alpha closed without its rework for finding 1 applied.',
  },
  {
    when: 'a finding is spawned and no agent started',
    setup: spawned,
    held: true,
    told: 'No agent was started for finding 1.',
  },
  {
    when: 'a finding is fixed',
    setup: async (s) => {
      await found(s, 'implement');
      await decide(s, 'fixed');
    },
    held: false,
  },
  {
    when: 'a finding is ignored',
    setup: async (s) => {
      await found(s, 'implement');
      await decide(s, 'ignored', { reason: 'later' });
    },
    held: false,
  },
  {
    when: 'its job is stopped',
    setup: async (s) => {
      await sentBack(s);
      await s.client().request('job.stop', { session: s.id, job: 1 });
      await drop(s, 'alpha');
    },
    held: true,
  },
  {
    when: 'its step is skipped',
    setup: async (s) => {
      await found(s, 'implement');
      await drop(s, 'check');
      await s.client().request('job.step', { session: s.id, job: 1, step: 'v', action: 'skip' });
    },
    held: false,
  },
];

test.each(table)('held when $when: $held', async ({ setup, held, told, next }) => {
  const s = await verified(heldSteps, ['alpha']);
  await setup(s);
  if (!held) await s.atWork('omega');
  if (next === 'check') await s.again(2);
  if (told) await expect.poll(async () => (await items(s)).length, soon).toBe(1);
  await s.say('hello');
  expect(s.agent('omega') === undefined).toBe(held);
  const lines = s.held();
  expect(lines).toHaveLength(told ? 1 : 0);
  if (told) {
    expect(lines[0]).toContain(told);
    const [item] = await items(s);
    expect(item!.text).toContain(told);
    expect(item!.text).not.toContain('review_decide');
    const { sessions } = await s.client().request('session.list', {});
    expect(sessions[0]).toMatchObject({ activity: 'waiting', can: { done: false } });
  } else expect(await items(s)).toHaveLength(0);
});

test('a finding spawned beside one sent is not lost by a new run', async () => {
  const s = await verified(heldSteps, ['alpha']);
  await s.handIn('check', { findings: [big('send back s1'), big('implement', 'other')] });
  await s.call('review_decide', {
    name: 'check',
    decisions: [{ n: 2, decision: 'spawned', agent: 'mender', kind: 'implement' }],
  });
  await expect.poll(() => s.told('alpha').length, soon).toBe(1);
  await s.rework('alpha', 'fixed');
  await s.say('hello');
  expect(s.checks()).toBe(1);
  expect(s.agent('omega')).toBeUndefined();
  await s.call('review_decide', {
    name: 'check',
    decisions: [{ n: 2, decision: 'fixed' }],
    override: true,
  });
  await s.again(2);
});

const launches = { autonomy: { gestures: { launch: 'auto' } } };

test('an agent for a finding is created once the fixes of the verify are applied', async () => {
  const s = await verified(heldSteps, ['alpha'], launches);
  writeFileSync(join(s.agent('check').isolated_space, 'small.txt'), 'small\n');
  await found(s, 'implement');
  const reply = await decide(s, 'spawned', { agent: 'mender', kind: 'implement' });
  expect(reply).toContain('The Verify waits for finding 1.');
  expect(s.agent('mender')).toBeUndefined();
  await expect.poll(() => s.agent('check').status, soon).toBe('apply');
  await s.applied('check');
  await s.atWork('mender');
  expect(existsSync(join(s.agent('mender').isolated_space, 'small.txt'))).toBe(true);
});

test('a finding that names no implement is offered one way back per implement', async () => {
  const s = await verified(
    [implement('s1', 'alpha'), implement('s2', 'bravo'), verify('v', ['s1', 's2'])],
    ['alpha', 'bravo'],
  );
  await found(s, 'send back');
  const item = (await s.pending()).find((one) => one.type === 'finding')!;
  expect(item.options.map((one) => one.id)).toEqual(
    expect.arrayContaining(['route:send back s1', 'route:send back s2']),
  );
  await s.client().request('pending.reply', {
    session: s.id,
    item: item.id,
    option: 'route:send back s2',
  });
  await expect.poll(() => s.told('bravo').length, soon).toBe(1);
  expect(s.told('alpha')).toHaveLength(0);
});

test('a stopped job sends its round once it is resumed', async () => {
  const s = await verified([implement('s1', 'alpha'), verify('v', ['s1'])], ['alpha']);
  writeFileSync(join(s.agent('check').isolated_space, 'small.txt'), 'small\n');
  await found(s, 'send back s1');
  await expect.poll(() => s.agent('check').status, soon).toBe('apply');
  await s.client().request('job.stop', { session: s.id, job: 1 });
  await s.client().request('apply.enqueue', { session: s.id, agents: ['check'] });
  await expect.poll(() => s.agent('check').status, soon).toBe('test');
  await s.say('hello');
  expect(s.told('alpha')).toHaveLength(0);
  await s.client().request('job.resume', { session: s.id, job: 1 });
  await expect.poll(() => s.told('alpha').length, soon).toBe(1);
});

test('a held Verify and the step it holds wake once the session that leads the job', async () => {
  const s = await verified([implement('s1', 'alpha'), verify('v', ['s1'])], ['alpha']);
  await sentBack(s);
  s.rows("UPDATE jobs SET owner = 'session'");
  await drop(s, 'alpha');
  const wakes = () =>
    s
      .main()
      .sent.filter((input) => input.text.includes('<rucher-wake ends="check:held,job 1:stuck">'));
  await expect.poll(() => wakes().length, soon).toBe(1);
});

test('a skipped Verify is named in the summary with what it leaves open', async () => {
  const s = await verified(heldSteps, ['alpha']);
  await found(s, 'implement');
  await drop(s, 'check');
  await s.client().request('job.step', { session: s.id, job: 1, step: 'v', action: 'skip' });
  await s.atWork('omega');
  await s.handIn('omega');
  await s.client().request('job.done', { session: s.id, job: 1, commit: false });
  const [job] = s.rows<{ summary: string }>('SELECT summary FROM jobs');
  expect(job!.summary).toContain('v (finding 1 open)');
});

const slowToRead = (s: Verified) => {
  s.host.harness.slowBoot = true;
  for (const runner of s.runnersOf('alpha')) runner.booting = [];
};

test('an agent continued over steps is sent again what a step of its own was sent', async () => {
  const s = await boot();
  await s.start([
    { ...implement('s1', 'alpha'), kind: 'research' },
    { ...implement('s2', 'alpha again', ['s1']), continue: 's1' },
    verify('v', ['s2']),
  ]);
  await s.atWork('alpha');
  await s.handIn('alpha');
  const accepting = async () =>
    (await s.pending()).find((item) => item.options.some((one) => one.id === 'step:accept'));
  await expect.poll(accepting, soon).toBeDefined();
  await s.client().request('pending.reply', {
    session: s.id,
    item: (await accepting())!.id,
    option: 'step:accept',
  });
  await expect
    .poll(() => s.rows("SELECT id FROM job_steps WHERE id = 's2' AND agent_id IS NOT NULL"), soon)
    .toHaveLength(1);
  await s.change('alpha');
  await s.applied('alpha');
  await s.atWork('check');
  s.host.harness.slowBoot = true;
  for (const runner of s.runnersOf('alpha')) runner.booting = [];
  // The first step of the two it did.
  await s.handIn('check', { findings: [big('send back s1')] });
  const told = () => s.sent('alpha').filter((text) => text.includes('findings of'));
  await expect.poll(() => told().length, soon).toBe(1);
  s.host.harness.slowBoot = false;
  await s.restart();
  await expect.poll(() => told().length, soon).toBe(2);
});

test('two verifies of one implement each keep their own round until it is read', async () => {
  const s = await verified(
    [
      implement('s1', 'alpha'),
      implement('s2', 'bravo'),
      verify('v', ['s1']),
      { ...verify('w', ['s2']), title: 'other' },
    ],
    ['alpha', 'bravo'],
  );
  await s.atWork('other');
  slowToRead(s);
  await found(s, 'send back s1');
  await s.handIn('other', { findings: [big('send back s1', 'worse')] });
  const rounds = () => s.rows("SELECT * FROM events WHERE type = 'round_sent'").length;
  await expect.poll(rounds, soon).toBe(2);
  s.host.harness.slowBoot = false;
  await s.restart();
  await expect
    .poll(() => s.sent('alpha').filter((text) => text.includes('worse')).length, soon)
    .toBe(2);
});

test('a round kept behind a message of yours is sent once, and your words stay', async () => {
  const s = await verified(heldSteps, ['alpha']);
  slowToRead(s);
  await found(s, 'send back s1');
  const told = () => s.sent('alpha').filter((text) => text.includes('findings of'));
  await expect.poll(() => told().length, soon).toBe(1);
  // Words the round holds too, kept ahead of it.
  const db = new DatabaseSync(databasePath(s.host.env), { timeout: 5_000 });
  db.exec('UPDATE agent_messages SET seq = seq + 1000');
  db.exec(
    `INSERT INTO agent_messages (seq, agent_id, id, entry)
     SELECT 1, id, 'said', '{"input":{"id":"said","text":"findings of"}}'
     FROM agents WHERE name = 'alpha'`,
  );
  db.close();
  s.host.harness.slowBoot = false;
  await s.restart();
  await expect.poll(() => s.sent('alpha').filter((text) => text === 'findings of').length).toBe(1);
  await expect.poll(() => s.rows('SELECT * FROM agent_messages').length, soon).toBe(0);
  expect(told().filter((text) => text !== 'findings of')).toHaveLength(2);
});

test('a launch the user is to allow is proposed once the fixes are applied', async () => {
  const s = await verified(heldSteps, ['alpha']);
  writeFileSync(join(s.agent('check').isolated_space, 'small.txt'), 'small\n');
  await spawned(s);
  await expect.poll(() => s.agent('check').status, soon).toBe('apply');
  await s.applied('check');
  const proposal = async () => (await s.pending()).filter((item) => item.type === 'proposal');
  await expect.poll(async () => (await proposal()).length, soon).toBe(1);
  expect(s.agent('mender')).toBeUndefined();
  expect(await items(s)).toHaveLength(0);
});

test('a launch that waits for the user does not hold the verify', async () => {
  const s = await verified(heldSteps, ['alpha']);
  await spawned(s);
  await s.call('agent_create', mender);
  await s.say('hello');
  expect(await items(s)).toHaveLength(0);
});

test.each(['fixed', 'ignored'])('a held verify is settled from its item: %s', async (choice) => {
  const s = await verified(heldSteps, ['alpha']);
  await sentBack(s);
  await drop(s, 'alpha');
  await expect.poll(async () => (await items(s)).length, soon).toBe(1);
  const [item] = await items(s);
  await s.client().request('pending.reply', {
    session: s.id,
    item: item!.id,
    option: `verify:${choice}`,
  });
  await s.atWork('omega');
  expect(await items(s)).toHaveLength(0);
});

test('settling a held verify leaves the findings under rework to their implement', async () => {
  const s = await verified(heldSteps, ['alpha']);
  await s.handIn('check', { findings: [big('send back s1'), big('implement', 'other')] });
  await s.call('review_decide', {
    name: 'check',
    decisions: [{ n: 2, decision: 'spawned', agent: 'mender', kind: 'implement' }],
  });
  await expect.poll(() => s.told('alpha').length, soon).toBe(1);
  await expect.poll(async () => (await items(s)).length, soon).toBe(1);
  const [item] = await items(s);
  expect(item!.text).toContain('finding 2');
  expect(item!.text).not.toContain('finding 1');
  expect(item!.text).not.toContain('1, 2');
  await s.client().request('pending.reply', {
    session: s.id,
    item: item!.id,
    option: 'verify:ignored',
  });
  await s.say('hello');
  expect(s.agent('omega')).toBeUndefined();
  await s.rework('alpha', 'fixed');
  await s.handIn(await s.again(2));
  await s.atWork('omega');
});

// Where the verify's own fixes stand, and whether what starts from them may.
const work: { state: string; put: (s: Verified) => Promise<unknown>; in: boolean }[] = [
  { state: 'not applied', put: async () => undefined, in: false },
  { state: 'applied', put: (s) => s.applied('check'), in: true },
  {
    state: 'committed',
    put: async (s) => {
      await s.applied('check');
      await s.client().request('apply.commit', { session: s.id, agents: ['check'] });
      await expect.poll(() => s.agent('check').status, soon).toBe('closed');
    },
    in: true,
  },
  {
    state: 'taken back',
    put: async (s) => {
      await s.applied('check');
      await s.client().request('apply.unapply', { session: s.id, agent: 'check' });
      await expect.poll(() => s.agent('check').status, soon).toBe('apply');
    },
    in: false,
  },
  {
    state: 'applied, then changed again',
    put: async (s) => {
      await s.applied('check');
      await s.call('agent_modify', { name: 'check', text: 'One more' }, 'main');
      await s.atWork('check');
      writeFileSync(join(s.agent('check').isolated_space, 'more.txt'), 'more\n');
      await s.handIn('check');
      await expect.poll(() => s.agent('check').status, soon).toBe('apply');
    },
    in: false,
  },
  {
    state: 'marked applied by hand',
    put: (s) => s.call('agent_step', { name: 'check', step: 'applied' }, 'main'),
    in: true,
  },
];

const fixing = async (route: string) => {
  const s = await verified(heldSteps, ['alpha'], launches);
  writeFileSync(join(s.agent('check').isolated_space, 'small.txt'), 'small\n');
  await found(s, route);
  return s;
};

test.each(work)('its own fixes $state, a resumed job sends its round: $in', async (row) => {
  const s = await fixing('send back s1');
  await expect.poll(() => s.agent('check').status, soon).toBe('apply');
  await s.client().request('job.stop', { session: s.id, job: 1 });
  await row.put(s);
  await s.say('hello');
  expect(s.told('alpha')).toHaveLength(0);
  await s.client().request('job.resume', { session: s.id, job: 1 });
  if (row.in) await expect.poll(() => s.told('alpha').length, soon).toBe(1);
  await s.say('hello');
  expect(s.told('alpha')).toHaveLength(row.in ? 1 : 0);
  expect(s.agent('omega')).toBeUndefined();
});

test.each(work)('its own fixes $state, an agent is taken for a finding: $in', async (row) => {
  const s = await fixing('implement');
  await decide(s, 'spawned', { agent: 'mender', kind: 'implement' });
  await expect.poll(() => s.agent('check').status, soon).toBe('apply');
  await row.put(s);
  // Applied first, which launched the agent, even when what it holds now is not in.
  const launched = row.in || ['taken back', 'applied, then changed again'].includes(row.state);
  if (launched) {
    await s.atWork('mender');
    await drop(s, 'mender');
  }
  if (row.in) await expect.poll(async () => (await items(s)).length, soon).toBe(1);
  const reply = await s.call('agent_create', mender, 'main');
  if (row.in) await s.atWork('mender');
  else {
    expect(reply).toContain('Apply the changes of check first');
    expect(s.agent('mender')?.status).toBe(launched ? 'closed' : undefined);
  }
});

test('a verify whose findings were all sent back leaves its report to nobody', async () => {
  const s = await verified([implement('s1', 'alpha'), verify('v', ['s1'])], ['alpha']);
  await s.handIn('check', { findings: [big('send back s1')] });
  await expect.poll(() => s.told('alpha').length, soon).toBe(1);
  await expect
    .poll(() => s.runnersOf(s.lead().name).every((runner) => runner.closed), soon)
    .toBe(true);
  const mine = (await s.pending()).filter(
    (item) => item.agent === 'check' && item.expected?.who !== 'owner',
  );
  expect(mine).toEqual([]);
});
