import { execFileSync } from 'node:child_process';
import { chmodSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { afterEach, expect, vi } from 'vite-plus/test';
import type { EventPayload } from '@rucher/protocol';
import { connectOrSpawn } from '@rucher/protocol/node';
import { databasePath, rucherPaths } from '@rucher/system';
import { bootHost } from './bare-host.ts';

// Real repos and processes: slow beside the other suites.
vi.setConfig({ testTimeout: 60_000 });

const cleanups: (() => Promise<void> | void)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

export const soon = { timeout: 15_000 };

export const WORDS = 'apply and commit at the end';

export const implement = (id: string, title: string) => ({
  id,
  title,
  kind: 'implement',
  brief: { goal: 'g', why: 'w', done: 'd' },
});

export const research = (id: string, title: string, deps: string[]) => ({
  ...implement(id, title),
  kind: 'research',
  deps,
});

export const review = (id: string, title: string, back: string) => ({
  ...implement(id, title),
  kind: 'review',
  target: back,
  loop: { back, rounds: 2 },
});

const report = (title: string) => `## Done\n\n- ${title}\n\n## Commit message\n\n${title}\n`;

export async function boot(global: object = {}) {
  const host = await bootHost(
    { waves: { launch: 'auto' }, ...global },
    { wakeDelayMs: 100, closeTimeoutMs: 1_000 },
  );
  cleanups.push(() => host.stop());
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
  // One change to apply and one report: the shortest job with an orchestrator.
  const shortJob = async (first: object = {}) => {
    await start([{ ...implement('s1', 'alpha'), ...first }, research('s2', 'bravo', ['s1'])]);
    await change('alpha');
    await applied('alpha');
    await atWork('bravo');
    await handIn('bravo');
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
    shortJob,
    restart,
    notices,
  };
}

export const offerOf = async (s: Awaited<ReturnType<typeof boot>>) => {
  const { workspaces } = await s.client().request('state.snapshot', {});
  return workspaces.flatMap((workspace) => workspace.sessions)[0]!.jobs[0]?.can?.done;
};

export const permit = async (s: Awaited<ReturnType<typeof boot>>) => {
  const ask = 'Commit until this job is finished';
  await s.say(`${ask}.`);
  const given = await s.call('job_allow', { job: 1, acts: ['commit'], words: ask }, 'main');
  expect(given).toContain('Permission given: commit in job 1');
  const [row] = s.rows<{ id: number }>('SELECT id FROM permissions');
  return () => s.client().request('permission.cancel', { session: s.id, id: row!.id });
};

export const child = fileURLToPath(new URL('./job-end-crash-child.ts', import.meta.url));

// A local bare repository stands for the remote: nothing here leaves the machine.
export function withRemote(s: Awaited<ReturnType<typeof boot>>) {
  const bare = join(s.repo, '..', 'remote.git');
  execFileSync('git', ['init', '-q', '--bare', bare]);
  const branch = s.git('branch', '--show-current');
  s.git('remote', 'add', 'origin', bare);
  s.git('push', '-q', '-u', 'origin', branch);
  const sent = () =>
    String(execFileSync('git', ['-C', bare, 'log', '--format=%s', branch]))
      .trim()
      .split('\n')
      .reverse()
      .slice(1);
  const hook = join(bare, 'hooks', 'pre-receive');
  const refuse = () => writeFileSync(hook, '#!/bin/sh\necho no thanks >&2\nexit 1\n');
  return { bare, branch, sent, hook, refuse: () => (refuse(), chmodSync(hook, 0o755)) };
}

export async function allow(s: Awaited<ReturnType<typeof boot>>, acts: string[], ask: string) {
  await s.say(`${ask}.`);
  const given = await s.call('job_allow', { job: 1, acts, words: ask }, 'main');
  expect(given).toContain('Permission given');
  const row = s.rows<{ id: number }>('SELECT id FROM permissions ORDER BY id').at(-1)!;
  return () => s.client().request('permission.cancel', { session: s.id, id: row.id });
}

export const BOTH = 'Commit and push until this job is finished';

export const held = async (s: Awaited<ReturnType<typeof boot>>) =>
  (await s.pending()).filter((item) => item.id.startsWith('gesture:'));

export const answer = (s: Awaited<ReturnType<typeof boot>>, item: string, option = 'gesture:run') =>
  s.client().request('pending.reply', { session: s.id, item, option });

export const done = (s: Awaited<ReturnType<typeof boot>>) =>
  s.call('job_done', { job: 1, summary: 'Carts expire' }, 'main');

export const script = (path: string, body: string) => {
  writeFileSync(path, `#!/bin/sh\n${body}\n`);
  chmodSync(path, 0o755);
  return path;
};

export const recommended = (item: {
  options: { id: string; recommended?: boolean | undefined }[];
}) => item.options.find((one) => one.id === 'gesture:run')!.recommended === true;

export const AUTO = { autonomy: { gestures: { commit: 'auto' } } };

export const refuse = (repo: string) => {
  const hook = join(repo, '.git', 'hooks', 'pre-commit');
  writeFileSync(hook, '#!/bin/sh\necho no hats on fridays\nexit 1\n');
  chmodSync(hook, 0o755);
};

export const setCommit = (s: Awaited<ReturnType<typeof boot>>, commit: 'auto' | 'human') => {
  const path = join(rucherPaths(s.host.env).config, 'config.json');
  const config = JSON.parse(readFileSync(path, 'utf8'));
  writeFileSync(path, JSON.stringify({ ...config, autonomy: { gestures: { commit } } }));
};

export const solo = async (s: Awaited<ReturnType<typeof boot>>, name: string) => {
  await s.say(
    `call agent_create ${JSON.stringify({ name, kind: 'implement', task: 't', mission: 'm' })}`,
  );
  await s.change(name);
};

export const enqueue = (s: Awaited<ReturnType<typeof boot>>, name: string) =>
  s.client().request('apply.enqueue', { session: s.id, agents: [name] });

export const states = (s: Awaited<ReturnType<typeof boot>>) =>
  s.rows<{ state: string }>('SELECT state FROM applies ORDER BY id').map((row) => row.state);

export const declinedWork = async (setting: string) => {
  const s = await boot({ autonomy: { gestures: { commit: 'human' } } });
  await solo(s, 'solo');
  await enqueue(s, 'solo');
  await expect.poll(() => states(s), soon).toEqual(['applied']);
  setCommit(s, 'auto');
  refuse(s.repo);
  await s.shortJob();
  const waits = () => JSON.stringify(s.rows('SELECT provider_data FROM apply_repos'));
  await expect.poll(waits, soon).toMatch(/behind\W+\[\d/);
  const [{ job }] = s.rows<{ job: number }>("SELECT job FROM agents WHERE name = 'alpha'") as [
    { job: number },
  ];

  if (setting !== 'stays auto') setCommit(s, 'human');
  const request = { session: s.id, job, summary: 'Carts expire', commit: false };
  const end = await s.client().request('job.done', request);
  expect(end.summary).toContain('applied, not committed: alpha');
  setCommit(s, 'auto');
  rmSync(join(s.repo, '.git', 'hooks', 'pre-commit'));
  await s.client().request('apply.commit', { session: s.id, agents: ['solo'] });

  await new Promise((resolve) => setTimeout(resolve, 2_000));
  expect(s.commits()).toEqual(['Add solo']);

  await s.client().request('apply.commit', { session: s.id, agents: ['alpha'] });
  expect(s.commits()).toEqual(['Add solo', 'Add alpha']);
};
