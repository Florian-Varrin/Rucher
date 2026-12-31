import { execFileSync } from 'node:child_process';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, expect, vi } from 'vite-plus/test';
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

export const soon = { timeout: 15_000 };

const WORDS = 'apply and commit at the end';

export const implement = (id: string, title: string, deps: string[] = []) => ({
  id,
  title,
  kind: 'implement',
  deps,
  brief: { goal: 'g', why: 'w', done: 'd' },
});

export const verify = (id: string, deps: string[]) => ({
  ...implement(id, 'check', deps),
  kind: 'verify',
});

export const after = (deps: string[]) => ({ ...implement('z', 'omega', deps), kind: 'research' });

const report = (title: string) => `## Done\n\n- ${title}\n\n## Commit message\n\n${title}\n`;

export const big = (route: string, text = 'broken') => ({ severity: 'blocking', text, route });

export async function boot(global: object = {}) {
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

export async function verified(steps: object[], implementations: string[], global: object = {}) {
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

export type Verified = Awaited<ReturnType<typeof verified>>;

export const heldSteps = [implement('s1', 'alpha'), verify('v', ['s1']), after(['v'])];

export const decide = (s: Verified, decision: string, extra: object = {}) =>
  s.call('review_decide', {
    name: 'check',
    decisions: [{ n: 1, decision, ...extra }],
    override: true,
  });

export const found = (s: Verified, route: string) => s.handIn('check', { findings: [big(route)] });

export const sentBack = async (s: Verified) => {
  await found(s, 'send back s1');
  await expect.poll(() => s.told('alpha').length, soon).toBe(1);
};

export const spawned = async (s: Verified) => {
  await found(s, 'implement');
  await decide(s, 'spawned', { agent: 'mender', kind: 'implement' });
};

export const items = async (s: Verified) =>
  (await s.pending()).filter((item) => item.id.startsWith('verify:'));

export const drop = (s: Verified, name: string) => s.call('agent_drop', { name }, 'main');

export const mender = {
  name: 'mender',
  kind: 'implement',
  job: 1,
  mission: 'Mend it',
  task: 'Mend it',
  attachments: [{ type: 'findings', review: 'check', n: [1] }],
};

// What holds a Verify, what is told of it, and what starts next.
export interface Case {
  when: string;
  setup: (s: Verified) => Promise<unknown>;
  held: boolean;
  told?: string;
  next?: string;
}

export const heldWhen = async ({ setup, held, told, next }: Case) => {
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
};

export const launches = { autonomy: { gestures: { launch: 'auto' } } };

// Where the verify's own fixes stand, and whether what starts from them may.
export const work: { state: string; put: (s: Verified) => Promise<unknown>; in: boolean }[] = [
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

export const fixing = async (route: string) => {
  const s = await verified(heldSteps, ['alpha'], launches);
  writeFileSync(join(s.agent('check').isolated_space, 'small.txt'), 'small\n');
  await found(s, route);
  return s;
};
