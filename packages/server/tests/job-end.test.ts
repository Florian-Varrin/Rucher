import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { afterEach, expect, test, vi } from 'vite-plus/test';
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

const soon = { timeout: 15_000 };
const WORDS = 'apply and commit at the end';

const implement = (id: string, title: string) => ({
  id,
  title,
  kind: 'implement',
  brief: { goal: 'g', why: 'w', done: 'd' },
});
const research = (id: string, title: string, deps: string[]) => ({
  ...implement(id, title),
  kind: 'research',
  deps,
});
const review = (id: string, title: string, back: string) => ({
  ...implement(id, title),
  kind: 'review',
  target: back,
  loop: { back, rounds: 2 },
});

const report = (title: string) => `## Done\n\n- ${title}\n\n## Commit message\n\n${title}\n`;

async function boot(global: object = {}) {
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

const offerOf = async (s: Awaited<ReturnType<typeof boot>>) => {
  const { workspaces } = await s.client().request('state.snapshot', {});
  return workspaces.flatMap((workspace) => workspace.sessions)[0]!.jobs[0]?.can?.done;
};

test('a job of five steps in three waves with two loops ends on its commits', async () => {
  const s = await boot();
  await s.start([
    implement('s1', 'alpha'),
    implement('s2', 'bravo'),
    review('s3', 'charlie', 's1'),
    review('s4', 'delta', 's2'),
    research('s5', 'echo', ['s3', 's4']),
  ]);
  await s.change('alpha');
  await s.change('bravo');
  for (const [reviewer, target] of [
    ['charlie', 'alpha'],
    ['delta', 'bravo'],
  ] as const) {
    await s.atWork(reviewer);
    await s.handIn(reviewer, { findings: [{ severity: 'to_fix', text: 'more' }] });
    const early = await s.call('job_done', { summary: 'too soon' });
    expect(early).toContain('is not done');
    expect(early).toContain('Step s5 has not started.');
    await s.call('review_decide', { name: reviewer, decisions: [{ n: 1, decision: 'sent' }] });
    await s.change(target, `${target} again`);
    await s.call('agent_modify', { name: reviewer, text: 'check' });
    await s.atWork(reviewer);
    await s.handIn(reviewer);
    await s.call('agent_drop', { name: reviewer, reason: 'clean' });
  }
  await s.applied('alpha', 'bravo');
  await s.atWork('echo');
  await s.handIn('echo');

  await expect
    .poll(() => s.sent(s.lead().name).join('\n'), soon)
    .toContain('every step of job 1 is finished');
  expect(s.commits()).toEqual([]);
  const answer = await s.call('job_done', {
    summary: 'Carts expire',
    commit: true,
    words: WORDS,
  });

  expect(answer).toContain('Job 1 is done · Carts expire');
  expect(s.commits()).toEqual(['Add alpha', 'Add bravo']);
  // The implement steps are committed: they stay as applied.
  expect(s.stepStates()).toEqual(['applied', 'applied', 'done', 'done', 'done']);
  expect(s.ends()).toBe(1);
  expect(s.rows('SELECT state, summary, owner FROM jobs')).toEqual([
    { state: 'closed', summary: 'Carts expire', owner: 'session' },
  ]);
  expect(s.lead().status).toBe('closed');
  await expect.poll(() => s.runnersOf(s.lead().name).at(-1)!.closed, soon).toBe(true);
  await expect.poll(() => s.notices.map((notice) => notice.body), soon).toEqual(['job 1 "Carts"']);
  expect(await s.failedLines()).toEqual([]);
  await s.say('how did it go');
  await expect
    .poll(
      () =>
        s
          .main()
          .sent.map((input) => input.text)
          .join('\n'),
      soon,
    )
    .toContain('job 1 "Carts" done · Carts expire');

  // Said again, after a restart too: one end and one commit each.
  await s.restart();
  const again = await s.client().request('job.done', { session: s.id, job: 1, commit: true });
  expect(again.summary).toBe('Carts expire');
  expect(s.ends()).toBe(1);
  expect(s.commits()).toEqual(['Add alpha', 'Add bravo']);
});

test('without words the commit waits for the user', async () => {
  const s = await boot();
  await s.shortJob();

  const answer = await s.call('job_done', { summary: 'Carts expire', commit: true });

  expect(answer).toContain('Waiting on the user, not done: commit job 1');
  expect(s.commits()).toEqual([]);
  expect(s.ends()).toBe(0);
  const item = (await s.pending()).find((entry) => entry.id.startsWith('gesture:'))!;
  await s
    .client()
    .request('pending.reply', { session: s.id, item: item.id, option: 'gesture:run' });
  await expect.poll(() => s.ends(), soon).toBe(1);
  expect(s.commits()).toEqual(['Add alpha']);
});

test.each(['held', 'cancelled', 'ended'] as const)(
  'a permission to commit lets job_done commit on its own, while it is %s',
  async (state) => {
    const s = await boot();
    await s.shortJob();
    const cancel = await permit(s);
    if (state === 'cancelled') await cancel();
    if (state === 'ended') await s.call('job_done', { summary: 'x', commit: false });

    const by = state === 'ended' ? 'main' : 'lead';
    const answer = await s.call('job_done', { job: 1, summary: 'Carts expire' }, by);

    expect(s.commits()).toEqual(state === 'held' ? ['Add alpha'] : []);
    expect(s.ends()).toBe(state === 'cancelled' ? 0 : 1);
    if (state === 'cancelled') {
      expect(answer).toContain('call job_done with commit');
      const asked = await s.call('job_done', { summary: 'Carts expire', commit: true });
      expect(asked).toContain('Waiting on the user');
    }
    expect(s.commits()).toEqual(state === 'held' ? ['Add alpha'] : []);
  },
);

const permit = async (s: Awaited<ReturnType<typeof boot>>) => {
  const ask = 'Commit until this job is finished';
  await s.say(`${ask}.`);
  const given = await s.call('job_allow', { job: 1, acts: ['commit'], words: ask }, 'main');
  expect(given).toContain('Permission given: commit in job 1');
  const [row] = s.rows<{ id: number }>('SELECT id FROM permissions');
  return () => s.client().request('permission.cancel', { session: s.id, id: row!.id });
};

test('a permission cancelled while the check runs commits nothing and holds the commit', async () => {
  // It runs in the repo, and waits there to be let go.
  const check = 'touch ../started; while [ ! -f ../go ]; do sleep 0.1; done';
  const s = await boot({ apply: { check } });
  const [started, go] = [join(s.repo, '..', 'started'), join(s.repo, '..', 'go')];
  writeFileSync(go, '');
  await s.shortJob();
  const cancel = await permit(s);
  rmSync(go);
  rmSync(started, { force: true });
  // An edit since the apply: the check has to run again.
  writeFileSync(join(s.repo, 'README.md'), 'edited\n');

  const answer = s.call('job_done', { summary: 'Carts expire' });
  await expect.poll(() => existsSync(started), soon).toBe(true);
  await cancel();
  writeFileSync(go, '');

  expect(await answer).toContain('cancelled meanwhile');
  expect(s.commits()).toEqual([]);
  expect(s.ends()).toBe(0);
  expect((await s.pending()).map((item) => item.id)).toContainEqual(
    expect.stringMatching(/^gesture:/),
  );
});

test('an offer read before a permission to commit does not commit with its stamp', async () => {
  const s = await boot();
  await s.shortJob();
  const { stamp } = (await offerOf(s))!;
  await permit(s);

  await expect(
    s.client().request('job.done', { session: s.id, job: 1, stamp }),
  ).rejects.toMatchObject({ data: { ask: {} } });

  expect(s.commits()).toEqual([]);
});

test('no commit is asked of the user when nothing is left to commit', async () => {
  const s = await boot();
  await s.shortJob();
  await s.client().request('apply.commit', { session: s.id });
  await expect.poll(() => s.commits(), soon).toEqual(['Add alpha']);

  const answer = await s.call('job_done', { summary: 'Carts expire', commit: true });

  expect(answer).toContain('Job 1 is done');
  expect((await s.pending()).filter((item) => item.id.startsWith('gesture:'))).toEqual([]);
});

test('words typed to launch an agent are not told to a session that leads the job', async () => {
  const s = await boot();
  await s.shortJob();
  const db = new DatabaseSync(databasePath(s.host.env), { timeout: 5_000 });
  db.exec(
    `UPDATE jobs SET owner = 'session', handover = '{"words":"typed at launch","source":"mission"}'`,
  );
  db.close();

  const answer = await s.call('job_done', { summary: 'x', job: 1 }, 'main');

  expect(answer).toContain('not committed');
  expect(answer).not.toContain('typed at launch');
});

test('applied work ends the job only once said whether it is committed', async () => {
  const s = await boot();
  await s.shortJob();
  const unsaid =
    'Job 1 has applied work not committed (alpha): call job_done with commit: true or false';

  const quoted = await s.call('job_done', { summary: 'Carts expire' });
  expect(quoted).toContain(`${unsaid}; the job's words: "${WORDS}".`);
  expect(quoted).not.toContain('is not done');
  const db = new DatabaseSync(databasePath(s.host.env), { timeout: 5_000 });
  db.exec('UPDATE jobs SET handover = NULL');
  db.close();
  await expect(s.client().request('job.done', { session: s.id, job: 1 })).rejects.toMatchObject({
    message: `${unsaid}.`,
  });
  expect(s.ends()).toBe(0);

  const answer = await s.call('job_done', { summary: 'Carts expire', commit: false });

  expect(answer).toContain('applied, not committed: alpha');
  expect(s.commits()).toEqual([]);
  expect(s.agent('alpha').status).toBe('test');
  expect(s.agent('bravo').status).toBe('closed');
  expect(await s.failedLines()).toEqual([]);
});

test('a plan that delivers a commit counts as commit true', async () => {
  const s = await boot();
  await s.shortJob({ deliver: 'commit' });

  const answer = await s.call('job_done', { summary: 'Carts expire', words: WORDS });

  expect(answer).toContain('Job 1 is done · Carts expire');
  expect(answer).not.toContain('commit: false');
  expect(s.commits()).toEqual(['Add alpha']);
});

test('the user ending such a job without saying commits it', async () => {
  const s = await boot();
  await s.shortJob({ deliver: 'commit' });

  await s.client().request('job.done', { session: s.id, job: 1 });

  expect(s.commits()).toEqual(['Add alpha']);
  expect(s.ends()).toBe(1);
});

test('a plan that commits only some of the work asks which', async () => {
  const s = await boot();
  await s.start([{ ...implement('s1', 'alpha'), deliver: 'commit' }, implement('s2', 'bravo')]);
  await s.change('alpha');
  await s.change('bravo');
  await s.applied('alpha', 'bravo');
  const unsaid =
    'Job 1 has applied work not committed, which the plan commits for alpha and only applies for ' +
    `bravo: call job_done with commit: true or false; the job's words: "${WORDS}".`;

  expect(await s.call('job_done', { summary: 'Carts expire', words: WORDS })).toContain(unsaid);
  await expect(s.client().request('job.done', { session: s.id, job: 1 })).rejects.toMatchObject({
    message: unsaid,
  });
  expect(s.commits()).toEqual([]);
  expect(s.ends()).toBe(0);

  await s.call('job_done', { summary: 'Carts expire', commit: true, words: WORDS });

  expect(s.commits()).toEqual(['Add alpha', 'Add bravo']);
});

test('commit false against a plan that delivers a commit is told in the summary', async () => {
  const s = await boot();
  await s.shortJob({ deliver: 'commit' });

  const answer = await s.call('job_done', { summary: 'Carts expire', commit: false });

  expect(answer).toContain(
    'Job 1 is done · Carts expire · commit: false given though the plan delivers a commit: alpha',
  );
  expect(s.commits()).toEqual([]);
  const again = await s.client().request('job.done', { session: s.id, job: 1 });
  expect(again.summary).toContain('commit: false given');
  expect(s.commits()).toEqual([]);
});

test('a red check at the end leaves the job open', async () => {
  const s = await boot({ apply: { check: 'test ! -e red' } });
  await s.shortJob();
  writeFileSync(join(s.repo, 'red'), 'x\n');

  for (const commit of [false, true]) {
    const answer = await s.call('job_done', {
      summary: 'Carts expire',
      commit,
      ...(commit ? { words: WORDS } : {}),
    });
    expect(answer).toContain('is not done');
    expect(answer).toContain('apply.check');
  }
  expect(s.commits()).toEqual([]);
  expect(s.ends()).toBe(0);
  expect(s.lead().status).not.toBe('closed');

  rmSync(join(s.repo, 'red'));
  await s.call('job_done', { summary: 'Carts expire', commit: true, words: WORDS });
  expect(s.commits()).toEqual(['Add alpha']);
});

test('a hook that refuses the commit leaves the job open, with no commit', async () => {
  const s = await boot();
  await s.shortJob();
  const hook = join(s.repo, '.git', 'hooks', 'pre-commit');
  writeFileSync(hook, '#!/bin/sh\necho no commit today\nexit 1\n');
  chmodSync(hook, 0o755);

  const answer = await s.call('job_done', { summary: 'x', commit: true, words: WORDS });

  expect(answer).toContain('is not done');
  expect(answer).toContain('no commit today');
  expect(s.commits()).toEqual([]);
  expect(s.ends()).toBe(0);
  expect(existsSync(join(s.repo, 'alpha.txt'))).toBe(true);
  rmSync(hook);
  await s.call('job_done', { summary: 'x', commit: true, words: WORDS });
  expect(s.commits()).toEqual(['Add alpha']);
});

test('the user ends a job with a skipped step, named, and two calls at once give one end', async () => {
  const s = await boot();
  await s.start([implement('s1', 'alpha'), research('s2', 'bravo', ['s1'])]);
  await s.change('alpha');
  await s.client().request('job.step', { session: s.id, job: 1, step: 's2', action: 'skip' });
  const end = () =>
    s.client().request('job.done', { session: s.id, job: 1, summary: 'Half', commit: true });
  await expect(end()).rejects.toMatchObject({
    message: expect.stringContaining('alpha is not applied.'),
  });
  await s.client().request('apply.enqueue', { session: s.id, agents: ['alpha'] });
  await expect.poll(() => s.agent('alpha').status, soon).toBe('test');

  const both = await Promise.all([end(), end()]);

  expect(both.map((done) => done.summary)).toEqual(['Half · skipped: s2', 'Half · skipped: s2']);
  expect(s.commits()).toEqual(['Add alpha']);
  expect(s.ends()).toBe(1);
  await expect.poll(() => s.notices.length, soon).toBe(1);
  expect(await s.failedLines()).toEqual([]);
});

test.each(['job_done', 'apply.commit'])(
  '%s leaves the work of a dropped agent whose name a second job reused',
  async (way) => {
    const s = await boot();
    await s.shortJob();
    await s.call('agent_drop', { name: 'alpha', reason: 'no' }, 'main');
    await s.start([implement('s1', 'alpha'), research('s2', 'zulu', ['s1'])], 'Second');
    await expect
      .poll(() => s.rows("SELECT 1 FROM agents WHERE name = 'alpha'").length, soon)
      .toBe(2);
    await s.atWork('alpha');
    writeFileSync(join(s.agent('alpha').isolated_space, 'second.txt'), 'x\n');
    await s.handIn('alpha');
    await s.applied('alpha');
    await s.atWork('zulu');
    await s.handIn('zulu');

    if (way === 'job_done') {
      await s.call('job_done', { summary: 'second', commit: true, words: WORDS });
    } else await s.client().request('apply.commit', { session: s.id, agents: ['alpha'] });

    expect(s.commits()).toEqual(['Add alpha']);
    expect(s.git('show', '--name-only', '--format=', 'HEAD')).toBe('second.txt');
    expect(s.git('status', '--short')).toContain('alpha.txt');
  },
);

const closing = (s: Awaited<ReturnType<typeof boot>>) =>
  s.call('agent_drop', { name: 'charlie', reason: 'clean' });
const HELD = 'Waiting on the user, not done: close charlie';

// One step to change and its reviewer, which the scheduler starts on the first hand-in.
async function looped() {
  const s = await boot();
  await s.start([implement('s1', 'alpha'), review('s2', 'charlie', 's1')]);
  await s.change('alpha');
  await s.atWork('charlie');
  return s;
}

const rework = async (s: Awaited<ReturnType<typeof boot>>, text: string) => {
  await s.call('agent_modify', { name: 'alpha', text });
  await s.change('alpha', text);
};

test('a clean review of the rework closes the reviewer without the user', async () => {
  const s = await looped();
  await s.handIn('charlie', { findings: [{ severity: 'to_fix', text: 'more' }] });
  await s.call('review_decide', { name: 'charlie', decisions: [{ n: 1, decision: 'sent' }] });
  await s.change('alpha', 'reworked');
  await s.call('agent_modify', { name: 'charlie', text: 'check' });
  await s.atWork('charlie');
  await s.handIn('charlie');

  expect(await closing(s)).not.toContain(HELD);
  expect(s.agent('charlie').status).toBe('closed');
});

test('a target taken up again before the review is settled keeps its reviewer open', async () => {
  const s = await looped();
  await s.handIn('charlie', { findings: [{ severity: 'to_fix', text: 'more' }] });
  await s.call('agent_modify', { name: 'alpha', text: 'more' });
  await s.atWork('alpha');
  await s.call('review_decide', { name: 'charlie', decisions: [{ n: 1, decision: 'dismissed' }] });

  expect(await closing(s)).toContain(HELD);
  await s.change('alpha', 'never reviewed');
  expect(await closing(s)).toContain(HELD);
  expect(s.agent('charlie').status).toBe('review');
});

test('a rework handed in during the review the scheduler started is not seen by it', async () => {
  const s = await looped();
  await rework(s, 'under its feet');
  // A message to the review under way starts no other.
  await s.call('agent_modify', { name: 'charlie', text: 'hurry' });
  await s.handIn('charlie');

  expect(await closing(s)).toContain(HELD);
  expect(s.agent('charlie').status).toBe('review');
});

test('a rework handed in during a review started by agent_modify is not seen by it', async () => {
  const s = await looped();
  await s.handIn('charlie', { findings: [{ severity: 'to_fix', text: 'more' }] });
  await s.call('review_decide', { name: 'charlie', decisions: [{ n: 1, decision: 'sent' }] });
  await s.change('alpha', 'reworked');
  await s.call('agent_modify', { name: 'charlie', text: 'again' });
  await s.atWork('charlie');
  await rework(s, 'under its feet');
  await s.call('agent_modify', { name: 'charlie', text: 'hurry' });
  await s.handIn('charlie');

  expect(await closing(s)).toContain(HELD);
  expect(s.agent('charlie').status).toBe('review');
});

test('work marked applied by hand is not passed over', async () => {
  const s = await boot();
  await s.start([implement('s1', 'alpha'), research('s2', 'bravo', [])]);
  await s.change('alpha');
  await s.atWork('bravo');
  await s.handIn('bravo');
  await s.call('agent_step', { name: 'alpha', step: 'applied' }, 'main');
  await expect.poll(() => s.agent('alpha').status, soon).toBe('test');

  expect(await s.call('job_done', { summary: 'x' })).toContain('not committed (alpha)');
  expect(await s.call('job_done', { summary: 'x', commit: true, words: WORDS })).toContain(
    'alpha was marked applied by hand',
  );
  expect(s.ends()).toBe(0);
  expect(await s.call('job_done', { summary: 'x', commit: false })).toContain(
    'x · applied, not committed: alpha',
  );
});

test('a held commit of the job goes with its end', async () => {
  const s = await boot();
  await s.shortJob();
  await s.call('job_done', { summary: 'x', commit: true });
  const held = async () => (await s.pending()).filter((item) => item.id.startsWith('gesture:'));
  expect(await held()).toHaveLength(1);

  await s.call('job_done', { summary: 'x', commit: false });

  expect(await held()).toEqual([]);
});

test('a held commit of the job goes when the work it was about changes', async () => {
  const s = await boot();
  await s.shortJob();
  await s.call('job_done', { summary: 'x', commit: true });
  const held = async () => (await s.pending()).filter((item) => item.id.startsWith('gesture:'));
  expect(await held()).toHaveLength(1);

  await s.call('agent_modify', { name: 'alpha', text: 'more' }, 'main');
  await s.change('alpha', 'reworked');
  await s.client().request('apply.enqueue', { session: s.id, agents: ['alpha'] });
  await expect.poll(() => s.agent('alpha').status, soon).toBe('test');

  await expect.poll(held, soon).toEqual([]);
  expect(s.commits()).toEqual([]);
});

test('a commit after an end without one corrects what the end said', async () => {
  const s = await boot();
  await s.shortJob();
  await s.call('job_done', { summary: 'x', commit: false });

  const answer = await s.call(
    'job_done',
    { job: 1, summary: 'y', commit: true, words: WORDS },
    'main',
  );

  expect(answer).toContain('Job 1 is done already · x\nCommitted now: alpha');
  expect(s.commits()).toEqual(['Add alpha']);
  expect(s.rows('SELECT summary FROM jobs')).toEqual([{ summary: 'x' }]);
  expect(s.ends()).toBe(1);
  await expect.poll(() => s.notices.length, soon).toBe(1);
});

test('two ends at once that ask different things both have their turn', async () => {
  const s = await boot({ apply: { check: 'sleep 1' } });
  await s.shortJob();
  const end = (commit: boolean) =>
    s.client().request('job.done', { session: s.id, job: 1, summary: 'x', commit });

  const [kept, committed] = await Promise.all([end(false), end(true)]);

  expect(kept.summary).toBe('x · applied, not committed: alpha');
  expect(committed.summary).toBe('x');
  expect(s.commits()).toEqual(['Add alpha']);
  expect(s.ends()).toBe(1);
});

test('the orchestrator is told again once a rework is finished', async () => {
  const s = await boot();
  await s.shortJob();
  const told = () =>
    s.sent(s.lead().name).filter((text) => text.includes('every step of job 1 is finished')).length;
  await expect.poll(told, soon).toBe(1);

  await s.call('agent_modify', { name: 'alpha', text: 'more' });
  await s.change('alpha', 'again');
  await s.client().request('apply.enqueue', { session: s.id, agents: ['alpha'] });

  await expect.poll(told, soon).toBe(2);
});

test('a verify that holds the end names its findings and the way out', async () => {
  const s = await boot();
  // The built-in Verify, not the research one of this host.
  rmSync(join(rucherPaths(s.host.env).config, 'kinds', 'verify.md'));
  await s.start([
    implement('s1', 'alpha'),
    { ...implement('s2', 'victor'), kind: 'verify', deps: ['s1'] },
  ]);
  await s.change('alpha');
  await s.applied('alpha');
  await s.atWork('victor');
  await s.handIn('victor', { findings: [{ severity: 'to_fix', text: 'more' }] });
  await s.call('review_decide', { name: 'victor', decisions: [{ n: 1, decision: 'sent' }] });

  expect(await s.call('job_done', { summary: 'x', commit: false })).toContain(
    'The verify of victor has not passed, held by finding 1: once dealt with, mark it fixed or ignored with review_decide and override.',
  );

  // What no status says: the offer's stamp follows the points themselves.
  const stamp = async () => (await offerOf(s))!.stamp;
  const held = await stamp();
  await s.call('review_decide', {
    name: 'victor',
    decisions: [{ n: 1, decision: 'fixed' }],
    override: true,
  });
  expect(await stamp()).not.toBe(held);
});

test('the summary tells what a commit left open', async () => {
  const s = await boot();
  await s.shortJob();
  writeFileSync(join(s.agent('alpha').isolated_space, 'more.txt'), 'later\n');

  const done = await s.client().request('job.done', { session: s.id, job: 1, commit: true });

  expect(done.summary).toContain('alpha: kept, as its worktree holds more than what was committed');
});

const child = fileURLToPath(new URL('./job-end-crash-child.ts', import.meta.url));

test.each([
  ['committing', 1],
  ['recorded', 1],
  ['told', 0],
] as const)(
  'a server killed while %s leaves one end, its patches gone and no second notification',
  async (point, owed) => {
    const s = await boot();
    await s.start([
      implement('s1', 'alpha'),
      implement('s2', 'bravo'),
      { ...implement('s3', 'golf'), kind: 'review', target: 'job', deps: ['s1', 's2'] },
    ]);
    await s.change('alpha');
    await s.change('bravo');
    await s.applied('alpha', 'bravo');
    await s.atWork('golf');
    await s.handIn('golf');
    const patches = () =>
      execFileSync(
        'find',
        [s.host.root, '-path', '*/repos/*', '-prune', '-o', '-name', '*.patch', '-print'],
        { encoding: 'utf8' },
      ).trim();
    expect(patches()).not.toBe('');
    const pid = join(s.host.root, 'pid');
    const hook = join(s.repo, '.git', 'hooks', 'post-commit');
    if (point === 'committing') {
      writeFileSync(hook, `#!/bin/sh\nkill -9 $(cat ${pid})\n`);
      chmodSync(hook, 0o755);
    }

    s.client().close();
    await s.host.restart(() => {
      const run = spawnSync(
        process.execPath,
        [
          '--experimental-transform-types',
          '--conditions=development',
          child,
          s.host.root,
          s.id,
          point,
          pid,
        ],
        { env: { ...process.env, ...s.host.env }, encoding: 'utf8', timeout: 40_000 },
      );
      expect([run.signal, run.stderr]).toEqual(['SIGKILL', expect.anything()]);
    });
    rmSync(hook, { force: true });
    await s.connect();
    await s.client().request('session.resume', { session: s.id });
    // Nothing recorded an end yet: it is asked again.
    if (point === 'committing') {
      await s
        .client()
        .request('job.done', { session: s.id, job: 1, summary: 'Whole', commit: true });
    }

    await expect.poll(patches, soon).toBe('');
    await expect.poll(() => s.notices.length, soon).toBe(owed);
    expect(s.commits()).toEqual(['Add alpha', 'Add bravo']);
    expect(s.ends()).toBe(1);

    await s.restart();
    await s.client().request('job.done', { session: s.id, job: 1, commit: true });
    expect(s.notices).toHaveLength(owed);
    expect(s.commits()).toEqual(['Add alpha', 'Add bravo']);
  },
);

test('a client is told what it offers, what is missing by agent, and what to ask', async () => {
  const s = await boot();
  const offered = async () => {
    const { workspaces } = await s.client().request('state.snapshot', {});
    return workspaces.flatMap((workspace) => workspace.sessions)[0]!.jobs[0]?.can?.done;
  };
  const end = () => s.client().request('job.done', { session: s.id, job: 1 });
  await s.start([implement('s1', 'alpha'), research('s2', 'bravo', ['s1'])]);
  await s.atWork('alpha');

  const before = await offered();
  expect(before).toEqual({
    hint: 'Left empty, the summary reads "Closed by the user".',
    busy: 'Marking as done…',
    stamp: expect.any(String),
  });
  await expect(end()).rejects.toMatchObject({
    data: {
      missing: expect.arrayContaining([
        { text: 'Step s2 has not started.' },
        { text: 'alpha is still at work.', agent: 'alpha' },
      ]),
    },
  });

  await s.change('alpha');
  expect((await offered())!.stamp).not.toBe(before!.stamp);
  await s.applied('alpha');
  await s.atWork('bravo');
  await s.handIn('bravo');

  await expect(end()).rejects.toMatchObject({
    data: {
      ask: {
        text: 'Applied work of alpha is not committed.',
        choices: [
          { commit: true, label: 'Commit it', busy: 'Committing…' },
          { commit: false, label: 'Leave it applied', busy: 'Marking as done…' },
        ],
      },
    },
  });
  await s.client().request('job.done', { session: s.id, job: 1, commit: false });
  expect(await offered()).toBeUndefined();
});

test('the offer of a job the plan delivers as a commit says it commits', async () => {
  const s = await boot();
  await s.shortJob({ deliver: 'commit' });

  const { workspaces } = await s.client().request('state.snapshot', {});
  const [job] = workspaces.flatMap((workspace) => workspace.sessions)[0]!.jobs;

  expect(job!.can!.done).toMatchObject({
    commits: 'The applied work of alpha is committed first, as the plan delivers it.',
    busy: 'Committing…',
  });
});

test('nothing is committed that the user was not shown', async () => {
  const s = await boot();
  await s.shortJob();
  const end = (stamp: string) =>
    s.client().request('job.done', { session: s.id, job: 1, commit: true, stamp });
  const { stamp } = (await offerOf(s))!;

  await expect(end('shown before')).rejects.toMatchObject({
    message: 'Job 1 holds other work than was shown.',
    data: { stamp, ask: { text: 'Applied work of alpha is not committed.' } },
  });
  expect(s.commits()).toEqual([]);

  await end(stamp!);
  expect(s.commits()).toEqual(['Add alpha']);
});

test('the offer says an end is under way, to any client, and clients are told', async () => {
  const s = await boot();
  await s.shortJob();
  const hook = join(s.repo, '.git', 'hooks', 'pre-commit');
  writeFileSync(hook, '#!/bin/sh\nsleep 3\nexit 1\n');
  chmodSync(hook, 0o755);
  let told = 0;
  s.client().on('pending.changed', () => void told++);

  const ending = s.client().request('job.done', { session: s.id, job: 1, commit: true });
  const refusedEnd = expect(ending).rejects.toMatchObject({ data: { missing: expect.any(Array) } });
  await expect.poll(() => offerOf(s), soon).toMatchObject({ underWay: true, busy: 'Committing…' });
  const before = told;
  await refusedEnd;

  expect((await offerOf(s))!.underWay).toBeUndefined();
  await expect.poll(() => told, soon).toBeGreaterThan(before);
});

// A local bare repository stands for the remote: nothing here leaves the machine.
function withRemote(s: Awaited<ReturnType<typeof boot>>) {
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

async function allow(s: Awaited<ReturnType<typeof boot>>, acts: string[], ask: string) {
  await s.say(`${ask}.`);
  const given = await s.call('job_allow', { job: 1, acts, words: ask }, 'main');
  expect(given).toContain('Permission given');
  const row = s.rows<{ id: number }>('SELECT id FROM permissions ORDER BY id').at(-1)!;
  return () => s.client().request('permission.cancel', { session: s.id, id: row.id });
}

const BOTH = 'Commit and push until this job is finished';
const held = async (s: Awaited<ReturnType<typeof boot>>) =>
  (await s.pending()).filter((item) => item.id.startsWith('gesture:'));
const answer = (s: Awaited<ReturnType<typeof boot>>, item: string, option = 'gesture:run') =>
  s.client().request('pending.reply', { session: s.id, item, option });
const done = (s: Awaited<ReturnType<typeof boot>>) =>
  s.call('job_done', { job: 1, summary: 'Carts expire' }, 'main');

test('a permission to commit and push pushes what job_done commits', async () => {
  const s = await boot();
  const remote = withRemote(s);
  await s.shortJob();
  await allow(s, ['commit', 'push'], BOTH);

  expect(await done(s)).toContain(`pushed to origin/${remote.branch}`);

  expect(remote.sent()).toEqual(['Add alpha']);
  expect(s.ends()).toBe(1);
  expect(await held(s)).toEqual([]);
});

test.each(['kept', 'cancelled'])(
  'a job of one agent, closed by its commit, is pushed under a permission %s',
  async (state) => {
    const s = await boot();
    const remote = withRemote(s);
    const solo = { name: 'solo', task: 't', kind: 'implement', mode: 'cold', mission: 'Do it.' };
    await s.say(`call agent_create ${JSON.stringify(solo)}`);
    await s.atWork('solo');
    const cancel = await allow(s, ['commit', 'push'], BOTH);
    await s.change('solo');
    await s.call('agent_apply', { agents: ['solo'], words: WORDS }, 'main');
    await expect.poll(() => s.agent('solo').status, soon).toBe('test');
    if (state === 'cancelled') await cancel();

    const { kept } = await s.client().request('apply.commit', { session: s.id, agents: ['solo'] });

    expect(s.commits()).toEqual(['Add solo']);
    expect(s.rows('SELECT state FROM jobs')).toEqual([{ state: 'closed' }]);
    expect(remote.sent()).toEqual(state === 'kept' ? ['Add solo'] : []);
    expect(kept ?? []).toHaveLength(state === 'kept' ? 1 : 0);
    expect(await held(s)).toEqual([]);
  },
);

test('a permission cancelled during the push stops it, its job closed by the commit', async () => {
  const s = await boot();
  const remote = withRemote(s);
  const started = join(s.repo, '..', 'pushing');
  script(join(s.repo, '.git', 'hooks', 'pre-push'), `touch ${started}; exec sleep 30`);
  const solo = { name: 'solo', task: 't', kind: 'implement', mode: 'cold', mission: 'Do it.' };
  await s.say(`call agent_create ${JSON.stringify(solo)}`);
  await s.atWork('solo');
  const cancel = await allow(s, ['push'], 'Push until this job is finished');
  await s.change('solo');
  await s.call('agent_apply', { agents: ['solo'], words: WORDS }, 'main');
  await expect.poll(() => s.agent('solo').status, soon).toBe('test');

  const committed = s.client().request('apply.commit', { session: s.id, agents: ['solo'] });
  await expect.poll(() => existsSync(started), soon).toBe(true);
  expect(s.rows('SELECT state FROM jobs')).toEqual([{ state: 'closed' }]);
  await cancel();

  expect((await committed).kept?.join()).toContain('was cancelled while pushing');
  expect(remote.sent()).toEqual([]);
});

test.each([
  ['no permission', undefined],
  ['a permission to commit only', ['commit']],
])('with %s nothing is pushed', async (_, acts) => {
  const s = await boot();
  const remote = withRemote(s);
  await s.shortJob();
  if (acts) await allow(s, acts, 'Commit until this job is finished');

  await s.call('job_done', { job: 1, summary: 'x', commit: true, words: WORDS }, 'main');

  expect(s.commits()).toEqual(['Add alpha']);
  expect(remote.sent()).toEqual([]);
  expect(await held(s)).toEqual([]);
});

test('a refused push asks the user, keeps the commit, and runs on their yes', async () => {
  const s = await boot();
  const remote = withRemote(s);
  await s.shortJob();
  await allow(s, ['commit', 'push'], BOTH);
  remote.refuse();

  expect(await done(s)).toContain('the push to origin/');

  expect(s.commits()).toEqual(['Add alpha']);
  expect(remote.sent()).toEqual([]);
  expect(s.ends()).toBe(1);
  const [first] = await held(s);
  expect(first!.text).toContain('no thanks');
  // Refused again: the question comes back.
  await expect(answer(s, first!.id)).rejects.toThrow('the push to origin/');
  const [second] = await held(s);
  expect(second!.id).not.toBe(first!.id);
  rmSync(remote.hook);
  await answer(s, second!.id);
  await expect.poll(() => remote.sent(), soon).toEqual(['Add alpha']);
  expect(await held(s)).toEqual([]);
});

test.each(['follows none', 'is gone from the remote'])(
  'a branch that %s is not pushed, and none is created',
  async (how) => {
    const s = await boot();
    const remote = withRemote(s);
    if (how === 'follows none') s.git('branch', '--unset-upstream');
    else
      execFileSync('git', ['-C', remote.bare, 'update-ref', '-d', `refs/heads/${remote.branch}`]);
    await s.shortJob();
    await allow(s, ['commit', 'push'], BOTH);

    expect(await done(s)).toContain('committed, not pushed');

    expect(s.commits()).toEqual(['Add alpha']);
    const heads = String(execFileSync('git', ['-C', remote.bare, 'for-each-ref']));
    if (how === 'follows none') expect(remote.sent()).toEqual([]);
    else expect(heads).toBe('');
    expect(await held(s)).toEqual([]);
  },
);

test('a commit of the user not yet pushed is not sent unasked', async () => {
  const s = await boot();
  const remote = withRemote(s);
  writeFileSync(join(s.repo, 'mine.txt'), 'mine\n');
  s.git('add', 'mine.txt');
  s.git('commit', '-q', '-m', 'Mine');
  await s.shortJob();
  await allow(s, ['commit', 'push'], BOTH);

  await done(s);

  expect(remote.sent()).toEqual([]);
  const [item] = await held(s);
  expect(item!.text).toContain('Mine');
  expect(item!.text).not.toContain('Add alpha');
  await answer(s, item!.id);
  await expect.poll(() => remote.sent(), soon).toEqual(['Mine', 'Add alpha']);
});

test('a permission to push cancelled while the check runs commits and does not push', async () => {
  const check = 'touch ../started; while [ ! -f ../go ]; do sleep 0.1; done';
  const s = await boot({ apply: { check } });
  const [started, go] = [join(s.repo, '..', 'started'), join(s.repo, '..', 'go')];
  writeFileSync(go, '');
  const remote = withRemote(s);
  await s.shortJob();
  await allow(s, ['commit'], 'Commit until this job is finished');
  const cancel = await allow(s, ['push'], 'Push until this job is finished');
  rmSync(go);
  rmSync(started, { force: true });
  writeFileSync(join(s.repo, 'README.md'), 'edited\n');

  const ended = done(s);
  await expect.poll(() => existsSync(started), soon).toBe(true);
  await cancel();
  writeFileSync(go, '');
  await ended;

  expect(s.commits()).toEqual(['Add alpha']);
  expect(remote.sent()).toEqual([]);
  expect(await held(s)).toEqual([]);
});

test("the user's Commit is pushed under a permission to push", async () => {
  const s = await boot();
  const remote = withRemote(s);
  await s.shortJob();
  await allow(s, ['push'], 'Push until this job is finished');

  const { kept } = await s.client().request('apply.commit', { session: s.id, agents: ['alpha'] });

  expect(kept).toContainEqual(expect.stringContaining('pushed to origin/'));
  expect(remote.sent()).toEqual(['Add alpha']);
});

test('a remote that moved on is left as it is, and the user is asked', async () => {
  const s = await boot();
  const remote = withRemote(s);
  const other = join(s.repo, '..', 'other');
  execFileSync('git', ['clone', '-q', '-b', remote.branch, remote.bare, other]);
  const theirs = ['-C', other, '-c', 'user.name=o', '-c', 'user.email=o@o'];
  execFileSync('git', [...theirs, 'commit', '-q', '--allow-empty', '-m', 'Theirs']);
  execFileSync('git', [...theirs, 'push', '-q']);
  await s.shortJob();
  await allow(s, ['commit', 'push'], BOTH);

  expect(await done(s)).toContain('pull them first');

  expect(remote.sent()).toEqual(['Theirs']);
  const [item] = await held(s);
  await expect(answer(s, item!.id)).rejects.toThrow('pull them first');
  await answer(s, (await held(s))[0]!.id, 'gesture:refuse');
  expect(await held(s)).toEqual([]);
  expect(remote.sent()).toEqual(['Theirs']);
});

const script = (path: string, body: string) => {
  writeFileSync(path, `#!/bin/sh\n${body}\n`);
  chmodSync(path, 0o755);
  return path;
};
const recommended = (item: { options: { id: string; recommended?: boolean | undefined }[] }) =>
  item.options.find((one) => one.id === 'gesture:run')!.recommended === true;

test.each(['another name', 'pushRemote', 'pushDefault'])(
  'where git push would not go on its own, as with %s, the user is asked first',
  async (how) => {
    const s = await boot();
    const remote = withRemote(s);
    const to = `origin/${remote.branch}`;
    if (how === 'another name') s.git('checkout', '-q', '-b', 'feature', '--track', to);
    else {
      const other = join(s.repo, '..', 'other.git');
      execFileSync('git', ['init', '-q', '--bare', other]);
      s.git('remote', 'add', 'fork', other);
      s.git(
        'config',
        how === 'pushRemote' ? `branch.${remote.branch}.pushRemote` : 'remote.pushDefault',
        'fork',
      );
    }
    await s.shortJob();
    await allow(s, ['commit', 'push'], BOTH);

    expect(await done(s)).toContain(`Push to ${to}?`);

    expect(remote.sent()).toEqual([]);
    const [item] = await held(s);
    expect(recommended(item!)).toBe(false);
    await answer(s, item!.id);
    await expect.poll(() => remote.sent(), soon).toEqual(['Add alpha']);
  },
);

test.each(['ls-remote', 'the pre-push hook'])(
  'a permission to push cancelled during %s stops the push',
  async (during) => {
    const s = await boot();
    const remote = withRemote(s);
    const started = join(s.repo, '..', 'started');
    const slow = `touch ${started}; exec sleep 30`;
    if (during === 'ls-remote') {
      s.git('remote', 'set-url', 'origin', `ssh://nowhere${remote.bare}`);
      s.git('config', 'core.sshCommand', script(join(s.repo, '..', 'ssh'), slow));
      s.git('config', 'ssh.variant', 'simple');
    } else script(join(s.repo, '.git', 'hooks', 'pre-push'), slow);
    await s.shortJob();
    await allow(s, ['commit'], 'Commit until this job is finished');
    const cancel = await allow(s, ['push'], 'Push until this job is finished');

    const ended = done(s);
    await expect.poll(() => existsSync(started), soon).toBe(true);
    await cancel();
    const answered = await ended;

    expect(answered).toContain('Job 1 is done');
    expect(answered.includes('was cancelled while pushing')).toBe(during !== 'ls-remote');
    expect(remote.sent()).toEqual([]);
    expect(await held(s)).toEqual([]);
  },
);

test('a server stopped while pushing asks once it is back, and pushes nothing alone', async () => {
  const s = await boot();
  const remote = withRemote(s);
  const started = join(s.repo, '..', 'started');
  const hook = script(join(s.repo, '.git', 'hooks', 'pre-push'), `touch ${started}; exec sleep 30`);
  await s.shortJob();
  await allow(s, ['commit', 'push'], BOTH);

  const ended = s
    .client()
    .request('job.done', { session: s.id, job: 1 })
    .catch(() => undefined);
  await expect.poll(() => existsSync(started), soon).toBe(true);
  await s.restart();
  await ended;
  rmSync(hook);

  const items = await held(s);
  expect(items).toHaveLength(1);
  expect(items[0]!.text).toContain(`Push to origin/${remote.branch}?`);
  expect(recommended(items[0]!)).toBe(true);
  expect(remote.sent()).toEqual([]);
  await answer(s, items[0]!.id);
  await expect.poll(() => remote.sent(), soon).toEqual(['Add alpha']);
  expect(await held(s)).toEqual([]);
});

test('a server killed between the commit and the push asks, and pushes nothing alone', async () => {
  const s = await boot();
  const remote = withRemote(s);
  await s.shortJob();
  await allow(s, ['commit', 'push'], BOTH);

  s.client().close();
  await s.host.restart(() => {
    const run = spawnSync(
      process.execPath,
      [
        '--experimental-transform-types',
        '--conditions=development',
        child,
        s.host.root,
        s.id,
        'made',
        join(s.host.root, 'pid'),
      ],
      { env: { ...process.env, ...s.host.env }, encoding: 'utf8', timeout: 40_000 },
    );
    expect([run.signal, run.stderr]).toEqual(['SIGKILL', expect.anything()]);
  });
  await s.connect();
  await s.client().request('session.resume', { session: s.id });

  await expect.poll(async () => (await held(s)).length, soon).toBe(1);
  expect(s.commits()).toEqual(['Add alpha']);
  expect(remote.sent()).toEqual([]);
  const [item] = await held(s);
  await answer(s, item!.id);
  await expect.poll(() => remote.sent(), soon).toEqual(['Add alpha']);
});

test("an end refused over another job's uncommitted work has its commit made after that one", async () => {
  const s = await boot();
  await s.shortJob();
  await s.start([implement('s1', 'gamma'), research('s2', 'delta', ['s1'])], 'Tags');
  await s.change('gamma');
  await s.applied('gamma');
  await s.atWork('delta');
  await s.handIn('delta');
  const hook = join(s.repo, '.git', 'hooks', 'pre-commit');
  writeFileSync(
    hook,
    '#!/bin/sh\nif [ -e alpha.txt ] && ! git cat-file -e :alpha.txt; then echo gamma needs alpha; exit 1; fi\n',
  );
  chmodSync(hook, 0o755);

  const allowed = 'Commit each agent when applying.';
  await s.say(allowed);
  await s.call('job_allow', { job: 2, acts: ['commit'], words: allowed }, 'main');

  const answer = await s.call('job_done', { summary: 'Tags', commit: true, words: allowed });
  expect(answer).toContain('waits for alpha');
  expect(answer).toContain('gamma needs alpha');
  expect(s.commits()).toEqual([]);

  await s.client().request('job.done', { session: s.id, job: 1, commit: true });

  await expect.poll(() => s.commits(), soon).toEqual(['Add alpha', 'Add gamma']);
});

test('a commit the orchestrator passes up under a permission wakes the session with it', async () => {
  const s = await boot();
  await s.shortJob();
  const words = 'Commit each agent when applying.';
  await s.say(words);
  await s.call('job_allow', { job: 1, acts: ['commit'], words }, 'main');

  const said = await s.call('agent_update', { name: 'alpha', pass_up: 'the hook refuses' });

  expect(said).toContain('left to the session');
  await expect
    .poll(
      () =>
        s
          .main()
          .sent.map((input) => input.text)
          .join('\n'),
      soon,
    )
    .toContain('leaves the commit of alpha to you: the hook refuses');
  // The session's turn ends without the commit: only then is it the user's.
  await expect
    .poll(async () => (await s.pending()).find((one) => one.agent === 'alpha')?.expected, soon)
    .toEqual({ who: 'human', why: 'the session did not decide' });
  const { repos } = await s.client().request('apply.status', { session: s.id });
  expect(repos[0]!.stack).toMatchObject([{ agent: 'alpha' }]);
  expect(repos[0]!.stack[0]).not.toHaveProperty('onItsOwn');
});

test('a commit left to a session in a turn is not the user’s before the session reads it', async () => {
  const s = await boot();
  await s.shortJob();
  const words = 'Commit each agent when applying.';
  await s.say(words);
  await s.call('job_allow', { job: 1, acts: ['commit'], words }, 'main');
  await s.say('open');

  await s.call('agent_update', { name: 'alpha', pass_up: 'the hook refuses' });
  await s.client().request('chat.interrupt', { session: s.id, target: { to: 'main' } });

  const item = (await s.pending()).find((one) => one.agent === 'alpha');
  expect(item?.expected?.who).toBe('owner');
});

test('a permission quoted to job_done and cancelled while it waits commits nothing', async () => {
  const s = await boot();
  await s.shortJob();
  await s.start([implement('s1', 'gamma'), research('s2', 'delta', ['s1'])], 'Tags');
  await s.change('gamma');
  await s.applied('gamma');
  await s.atWork('delta');
  await s.handIn('delta');
  const hook = join(s.repo, '.git', 'hooks', 'pre-commit');
  writeFileSync(
    hook,
    '#!/bin/sh\nif [ -e alpha.txt ] && ! git cat-file -e :alpha.txt; then exit 1; fi\n',
  );
  chmodSync(hook, 0o755);
  const words = 'Commit each agent when applying.';
  await s.say(words);
  await s.call('job_allow', { job: 2, acts: ['commit'], words }, 'main');
  await s.call('job_done', { summary: 'Tags', commit: true, words });
  const state = await s.client().request('state.snapshot', {});
  const permission = state.workspaces
    .flatMap((workspace) => workspace.sessions)[0]!
    .jobs.flatMap((job) => job.permissions ?? [])[0]!;
  await s.client().request('permission.cancel', { session: s.id, id: permission.id });

  await s.client().request('job.done', { session: s.id, job: 1, commit: true });

  // Long enough for the server to have retried it.
  await new Promise((resolve) => setTimeout(resolve, 1_500));
  expect(s.commits()).toEqual(['Add alpha']);
});

const AUTO = { autonomy: { gestures: { commit: 'auto' } } };

const refuse = (repo: string) => {
  const hook = join(repo, '.git', 'hooks', 'pre-commit');
  writeFileSync(hook, '#!/bin/sh\necho no hats on fridays\nexit 1\n');
  chmodSync(hook, 0o755);
};

test('on commit auto, what an orchestrator applies is committed unasked, and not pushed', async () => {
  const s = await boot(AUTO);
  const remote = join(s.repo, '..', 'remote.git');
  s.git('init', '--bare', remote);
  s.git('remote', 'add', 'origin', remote);
  s.git('push', '-u', 'origin', 'HEAD');
  const pushed = () => s.git('rev-parse', '@{upstream}');
  const before = pushed();

  await s.shortJob();

  await expect
    .poll(() => s.rows('SELECT state FROM applies'), soon)
    .toEqual([{ state: 'committed' }]);
  expect(s.commits()).toEqual(['Add alpha']);
  expect((await s.pending()).filter((item) => item.id.startsWith('gesture:'))).toEqual([]);
  const answer = await s.call('job_done', { job: 1, summary: 'Carts expire' });
  expect(answer).toContain('Job 1 is done');
  expect(pushed()).toBe(before);
  expect(s.git('ls-remote', '--heads', 'origin')).toContain(before);
});

test.each(['main', 'client'] as const)(
  'on commit auto, an agent alone applied by %s is committed unasked',
  async (by) => {
    const s = await boot(AUTO);
    await s.say(
      `call agent_create ${JSON.stringify({ name: 'solo', kind: 'implement', task: 't', mission: 'm' })}`,
    );
    await s.change('solo');
    if (by === 'main') await s.say(`call agent_apply ${JSON.stringify({ agents: ['solo'] })}`);
    else await s.client().request('apply.enqueue', { session: s.id, agents: ['solo'] });

    await expect.poll(() => s.commits(), soon).toEqual(['Add solo']);
  },
);

test('on commit auto, what a session leading a job applies is committed unasked', async () => {
  const s = await boot(AUTO);
  await s.start([implement('s1', 'alpha'), research('s2', 'bravo', ['s1'])]);
  await s.atWork('alpha');
  await s
    .client()
    .request('chat.interrupt', { session: s.id, target: { to: 'agent', name: s.lead().name } });
  const item = (await s.pending()).find((entry) => entry.id.startsWith('lead:'))!;
  await s
    .client()
    .request('pending.reply', { session: s.id, item: item.id, option: 'lead:session' });
  await s.change('alpha');
  expect(s.rows('SELECT owner FROM jobs')).toEqual([{ owner: 'session' }]);

  await s.say(`call agent_apply ${JSON.stringify({ agents: ['alpha'] })}`);

  await expect.poll(() => s.commits(), soon).toEqual(['Add alpha']);
});

test('on commit auto, a refused hook is told to the orchestrator', async () => {
  const s = await boot(AUTO);
  refuse(s.repo);

  await s.shortJob();

  await expect.poll(() => s.sent(s.lead().name).join('\n'), soon).toContain('no hats on fridays');
  expect(s.commits()).toEqual([]);
});

test.each(['a report', 'a change'])(
  'on commit auto, a commit refused before the last step, %s, ends with the session, then the user',
  async (last) => {
    const s = await boot(AUTO);
    refuse(s.repo);
    const second = last === 'a report' ? research('s2', 'bravo', []) : implement('s2', 'bravo');
    await s.start([implement('s1', 'alpha'), second]);
    const lead = () => s.sent(s.lead().name).join('\n');
    const main = () =>
      s
        .main()
        .sent.map((input) => input.text)
        .join('\n');
    await s.change('alpha');
    await s.applied('alpha');
    await expect.poll(lead, soon).toContain('no hats on fridays');
    // The orchestrator's turn is over, and the commit still its own while a step is at work.
    await s.say('go on', s.lead().name);
    expect(main()).not.toContain('leaves the commit of alpha');

    if (last === 'a report') {
      await s.atWork('bravo');
      await s.handIn('bravo');
    } else {
      await s.change('bravo');
      await s.applied('bravo');
    }

    await expect.poll(lead, soon).toContain('The commit of alpha was refused');
    await expect.poll(main, soon).toContain('leaves the commit of alpha to you');
    await expect
      .poll(async () => (await s.pending()).find((item) => item.agent === 'alpha')?.expected, soon)
      .toEqual({ who: 'human', why: 'the session did not decide' });
    expect(s.commits()).toEqual([]);
  },
);

test('on commit auto, a refused hook wakes a session that leads itself', async () => {
  const s = await boot(AUTO);
  refuse(s.repo);
  await s.say(
    `call agent_create ${JSON.stringify({ name: 'solo', kind: 'implement', task: 't', mission: 'm' })}`,
  );
  await s.change('solo');

  await s.client().request('apply.enqueue', { session: s.id, agents: ['solo'] });

  await expect
    .poll(
      () =>
        s
          .main()
          .sent.map((input) => input.text)
          .join('\n'),
      soon,
    )
    .toContain('no hats on fridays');
  expect(s.commits()).toEqual([]);
  // Left there, it is the user's.
  await expect
    .poll(async () => (await s.pending()).map((item) => item.expected?.who), soon)
    .toEqual(['human']);
});

const setCommit = (s: Awaited<ReturnType<typeof boot>>, commit: 'auto' | 'human') => {
  const path = join(rucherPaths(s.host.env).config, 'config.json');
  const config = JSON.parse(readFileSync(path, 'utf8'));
  writeFileSync(path, JSON.stringify({ ...config, autonomy: { gestures: { commit } } }));
};

// Leaves the checkout changed, so a commit runs it again; `../hold` makes it wait for `../go`.
const HOLDING = [
  'touch "churn-$$"',
  'if [ -e ../hold ]; then touch ../started; while [ ! -f ../go ]; do sleep 0.1; done; fi',
].join('; ');

const solo = async (s: Awaited<ReturnType<typeof boot>>, name: string) => {
  await s.say(
    `call agent_create ${JSON.stringify({ name, kind: 'implement', task: 't', mission: 'm' })}`,
  );
  await s.change(name);
};

const enqueue = (s: Awaited<ReturnType<typeof boot>>, name: string) =>
  s.client().request('apply.enqueue', { session: s.id, agents: [name] });

const states = (s: Awaited<ReturnType<typeof boot>>) =>
  s.rows<{ state: string }>('SELECT state FROM applies ORDER BY id').map((row) => row.state);

test.each(['agent_commit', 'job_done'])(
  'the setting turned off while %s waits for the check commits nothing',
  async (tool) => {
    const s = await boot({ ...AUTO, apply: { check: HOLDING } });
    const file = (name: string) => join(s.repo, '..', name);
    refuse(s.repo);
    await s.shortJob();
    await expect.poll(() => s.sent(s.lead().name).join('\n'), soon).toContain('no hats on fridays');
    rmSync(join(s.repo, '.git', 'hooks', 'pre-commit'));
    writeFileSync(join(s.repo, 'churn-again'), '');
    writeFileSync(file('hold'), '');

    const args = tool === 'job_done' ? { job: 1, summary: 'x' } : { name: 'alpha' };
    const answer = s.call(tool, args);
    await expect.poll(() => existsSync(file('started')), soon).toBe(true);
    setCommit(s, 'human');
    writeFileSync(file('go'), '');

    expect(await answer).toContain('no longer auto');
    expect(s.commits()).toEqual([]);
    expect(states(s)).toEqual(['applied']);
  },
);

test('the setting turned off while the commit after an apply waits for the check', async () => {
  // The apply's own run goes through, the one before the commit waits.
  const check = `if [ -e ../hold-next ]; then mv ../hold-next ../hold; touch churn; else ${HOLDING}; fi`;
  const s = await boot({ ...AUTO, apply: { check } });
  const file = (name: string) => join(s.repo, '..', name);
  await solo(s, 'solo');
  writeFileSync(file('hold-next'), '');
  await enqueue(s, 'solo');
  await expect.poll(() => existsSync(file('started')), soon).toBe(true);
  setCommit(s, 'human');
  writeFileSync(file('go'), '');

  await expect
    .poll(async () => (await s.pending()).map((item) => item.expected?.who), soon)
    .toEqual(['human']);
  await new Promise((resolve) => setTimeout(resolve, 1_000));
  expect(states(s)).toEqual(['applied']);
  expect(s.commits()).toEqual([]);
});

test('the setting turned off while a commit waits behind other work makes none', async () => {
  const s = await boot({ autonomy: { gestures: { commit: 'human' } } });
  await solo(s, 'bravo');
  await enqueue(s, 'bravo');
  await expect.poll(() => states(s), soon).toEqual(['applied']);
  setCommit(s, 'auto');
  refuse(s.repo);
  await solo(s, 'alpha');
  await enqueue(s, 'alpha');
  const waits = () => JSON.stringify(s.rows('SELECT provider_data FROM apply_repos'));
  await expect.poll(waits, soon).toMatch(/behind\W+\[\d/);

  setCommit(s, 'human');
  rmSync(join(s.repo, '.git', 'hooks', 'pre-commit'));
  await s.client().request('apply.commit', { session: s.id, agents: ['bravo'] });
  await s.restart();

  await new Promise((resolve) => setTimeout(resolve, 2_000));
  expect(states(s)).toEqual(['committed', 'applied']);
  expect(s.commits()).toEqual(['Add bravo']);
});

test.each(['solo.txt', 'more.txt'])(
  'on commit auto, a refused commit reworked in %s makes one commit of all of it',
  async (path) => {
    const s = await boot(AUTO);
    refuse(s.repo);
    await solo(s, 'solo');
    await enqueue(s, 'solo');
    await expect
      .poll(
        () =>
          s
            .main()
            .sent.map((input) => input.text)
            .join('\n'),
        soon,
      )
      .toContain('no hats on fridays');
    rmSync(join(s.repo, '.git', 'hooks', 'pre-commit'));

    await s.say(`call agent_modify ${JSON.stringify({ name: 'solo', text: 'more' })}`);
    await s.atWork('solo');
    writeFileSync(join(s.agent('solo').isolated_space, path), 'reworked\n');
    await s.handIn('solo');
    await enqueue(s, 'solo');

    await expect.poll(() => states(s), soon).toEqual(['committed', 'committed']);
    expect(s.commits()).toEqual(['Add solo']);
    expect(s.git('status', '--porcelain')).toBe('');
    expect(s.git('show', `HEAD:${path}`)).toBe('reworked');
    expect(s.git('show', 'HEAD:solo.txt')).toBe(path === 'solo.txt' ? 'reworked' : 'solo');
  },
);

test.each(['stays auto', 'is off while the job ends'])(
  'work declined at the end of its job is not committed later, when the setting %s',
  async (setting) => {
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
  },
);

test('applied work says it commits by itself while a permission to commit covers it', async () => {
  const s = await boot();
  await s.shortJob();
  let heard: string | undefined;
  s.client().on('apply.changed', ({ repo }) => (heard = repo.stack[0]?.onItsOwn));
  const read = async () => {
    const { repos } = await s.client().request('apply.status', { session: s.id });
    return repos[0]!.stack[0]!.onItsOwn;
  };
  expect(await read()).toBeUndefined();

  const cancel = await permit(s);

  await expect.poll(() => heard, soon).toBe('once lead-1 has checked it');
  expect(await read()).toBe(heard);

  await cancel();

  await expect.poll(() => heard, soon).toBeUndefined();
  expect(await read()).toBeUndefined();
});

test('a verify that sets a status of Rucher while it works does not let the job end', async () => {
  const s = await boot();
  // The built-in Verify, not the research one of this host.
  rmSync(join(rucherPaths(s.host.env).config, 'kinds', 'verify.md'));
  await s.start([
    implement('s1', 'alpha'),
    { ...implement('s2', 'victor'), kind: 'verify', deps: ['s1'] },
  ]);
  await s.change('alpha');
  await s.applied('alpha');
  await s.atWork('victor');
  const replies: string[] = [];
  s.client().on('chat.message', (message) => {
    if (message.agent === 'victor' && message.role === 'assistant') replies.push(message.text);
  });
  for (const status of ['test', 'apply', 'review']) {
    const before = replies.length;
    await s.say(`call agent_update ${JSON.stringify({ name: 'victor', status })}`, 'victor');
    await expect.poll(() => replies.length, soon).toBeGreaterThan(before);
    expect(replies.at(-1)).toContain(`Rucher sets ${status} itself: keep running`);
  }

  expect(s.agent('victor').status).toBe('running');
  expect(s.stepStates()).toEqual(['applied', 'running']);
  await s.call('job_done', { summary: 'x', commit: false });
  expect(s.ends()).toBe(0);
});
