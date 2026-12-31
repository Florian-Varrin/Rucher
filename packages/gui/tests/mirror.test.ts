// After every gesture, tool and server move, the app, which reads again only on the events it
// listens to, shows what a freshly opened one shows. A new method or tool needs a scenario below, or
// a reason here.
// It proves the views stay fresh, not that each event or trigger is needed: any change reads nearly
// all again. That each table has its trigger is held by carnet's `UNFED_TABLES` test, and a listener
// that works alone has its own test.
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, expect, test, vi } from 'vite-plus/test';
import { toolsFor } from '@rucher/core';
import { type MethodName, PARITY } from '@rucher/protocol';
import { bootHost, type Host, quiet, soon } from './mirror-host.ts';

const READS = 'Writes nothing';
const DEFINITIONS = 'Writes definition files, which no view of the desk shows';

const NO_SCENARIO: Record<string, string> = {
  initialize: 'The handshake, made by every app above',
  'server.status': READS,
  'server.stop': 'Ends the connection, after which the app reads all again',
  'state.snapshot': READS,
  'state.subscribe': READS,
  'workspace.list': READS,
  'session.list': READS,
  'session.choices': READS,
  'launch.suggest': READS,
  'agent.list': READS,
  'agent.context': READS,
  'agent.report': READS,
  'chat.commands': READS,
  'chat.history': READS,
  'questions.list': READS,
  'findings.list': READS,
  'discussion.list': READS,
  'pending.list': READS,
  'plan.show': READS,
  'job.show': READS,
  'plan.stepChoices': READS,
  'kinds.list': READS,
  'kinds.show': READS,
  'kinds.check': READS,
  'kinds.save': DEFINITIONS,
  'kinds.customize': DEFINITIONS,
  'kinds.delete': DEFINITIONS,
  'presets.list': READS,
  'config.show': READS,
  'apply.status': READS,
  'ref.list': READS,
  'spec.list': READS,
  agent_list: READS,
  agent_questions: READS,
  agent_report: READS,
  review_findings: READS,
  agent_brief: READS,
  ref_list: READS,
  spec_read: READS,
  session_list: READS,
  session_resume_info: READS,
  log_read: READS,
  find: READS,
  session_find: READS,
  log_event: 'Writes the journal, which no view of the desk shows',
};

const covered = new Set<string>();

let host: Host | undefined;
afterEach(async () => {
  await host?.stop();
  host = undefined;
});

// `keys`: what the story goes through; it fails when one of them is not stepped.
function story(
  title: string,
  keys: string[],
  options: Parameters<typeof bootHost>[0],
  run: (h: Host, step: Step) => Promise<void>,
): void {
  for (const key of keys) covered.add(key);
  test(
    title,
    async () => {
      host = await bootHost(options);
      const done: string[] = [];
      const h = host;
      await run(h, async (key, act) => {
        const result = await act();
        await h.check(key);
        done.push(key);
        return result;
      });
      expect(keys.filter((key) => !done.includes(key))).toEqual([]);
      // Nothing follows the last step, to catch what came after its check.
      await h.check('the end', 500);
    },
    60_000,
  );
}

type Step = <T>(key: string, act: () => T | Promise<T>) => Promise<T>;

async function open(h: Host, name = 'cart'): Promise<string> {
  const { session } = await h.request('session.create', {
    workspace: 'shop',
    name,
    kind: 'active',
  });
  await h.watch(session.id);
  await h.request('chat.send', { session: session.id, target: { to: 'main' }, text: 'hello' });
  return session.id;
}

const call = <M extends MethodName>(h: Host, method: M, params: object) =>
  h.request(method, { session: h.session(), ...params } as never);

const say = (h: Host, text: string, agent?: string) =>
  call(h, 'chat.send', { target: agent ? { to: 'agent', name: agent } : { to: 'main' }, text });

const cold = (name: string, kind = 'research') => ({
  name,
  task: `${name} task`,
  kind,
  mode: 'cold',
  mission: 'Look around',
});

async function start(h: Host, name: string, kind = 'research'): Promise<void> {
  await call(h, 'agent.create', cold(name, kind));
  await vi.waitFor(async () => {
    const row = await h.agentRow(name);
    expect(h.runnerOf(row!.id!)?.sent.length).toBeGreaterThan(0);
  }, soon);
}

const items = async (h: Host) => (await call(h, 'pending.list', {})) as { items: Item[] };
type Item = {
  id: string;
  type: string;
  agent?: string;
  options: { id: string; role?: string }[];
};

async function item(h: Host, match: (item: Item) => boolean): Promise<Item> {
  return vi.waitFor(async () => {
    const found = (await items(h)).items.find(match);
    expect(found).toBeDefined();
    return found!;
  }, soon);
}

const QUESTION = { text: 'Which store?', recommendation: 'Redis', alternatives: ['Memory'] };
const FINDING = { severity: 'to_fix', text: 'No expiry' };

story(
  'sessions, their lists and their messages',
  [
    'session.create',
    'chat.send',
    'session.rename',
    'session_new',
    'session.pin',
    'session.unpin',
    'session.done',
    'session.hide',
    'session.close',
    'session.resume',
    'session.detach',
    'session.archive',
    'session_archive',
    'permission.resolve',
    'chat.edit',
    'chat.moment',
    'chat.withdraw',
    'chat.force',
    'chat.interrupt',
    'chat.compact',
  ],
  {},
  async (h, step) => {
    const id = await step('session.create', () => open(h));
    await step('chat.send', () => say(h, 'again'));
    // Told by their event alone.
    const runner = h.main();
    runner.report({ type: 'context', tokens: 300_000, window: 400_000, autoCompact: true });
    await h.check('a gauge reported outside a turn');
    runner.report({ type: 'compacting', active: true });
    await h.check('a compaction begun');
    runner.report({ type: 'compacting', active: false });
    await h.check('a compaction ended');
    await step('session.rename', () => call(h, 'session.rename', { name: 'cart2' }));
    await step('session_new', () => h.tool('session_new', { name: 'cart3' }));

    await step('permission.resolve', async () => {
      await say(h, 'ask to run');
      const asked = await item(h, (one) => one.type === 'permission');
      await h.check('a permission asked');
      await h.request('permission.resolve', {
        id: asked.id.replace(/^permission:/, ''),
        decision: 'allow',
      });
    });

    await say(h, 'open');
    const queued = async (text: string) => {
      const { messageId } = (await say(h, text)) as { messageId: string };
      await h.check('a message queued');
      return messageId;
    };
    const first = await queued('one');
    await step('chat.edit', () => call(h, 'chat.edit', { messageId: first, text: 'one again' }));
    await step('chat.moment', () => call(h, 'chat.moment', { messageId: first, moment: 'turn' }));
    await step('chat.withdraw', () => call(h, 'chat.withdraw', { messageId: first }));
    await queued('two');
    await step('chat.force', () => call(h, 'chat.force', {}));
    await step('chat.interrupt', () => call(h, 'chat.interrupt', { target: { to: 'main' } }));
    await step('chat.compact', () => call(h, 'chat.compact', { target: { to: 'main' } }));

    const other = (await h.request('session.create', {
      workspace: 'shop',
      name: 'other',
      kind: 'active',
    })) as { session: { id: string } };
    const otherId = other.session.id;
    await h.check('another session');
    const on = (method: MethodName) => () => h.request(method, { session: otherId } as never);
    await step('session.pin', on('session.pin'));
    await step('session.unpin', on('session.unpin'));
    await step('session.close', on('session.close'));
    await step('session.done', on('session.done'));
    await step('session.hide', on('session.hide'));
    await step('session.resume', on('session.resume'));
    await step('session.detach', () =>
      h.request('session.detach', { session: otherId, confirmed: true }),
    );
    await step('session.archive', on('session.archive'));
    await h.request('session.create', { workspace: 'shop', name: 'third', kind: 'active' });
    await h.check('a third session');
    await step('session_archive', () => h.tool('session_archive', { name: 'third' }));
    expect(h.session()).toBe(id);
  },
);

story(
  'the Main line, references and specs',
  [
    'table_set',
    'table_clear',
    'ref.add',
    'ref.remove',
    'ref_add',
    'ref_remove',
    'spec.attach',
    'spec.move',
    'spec.read',
    'spec.detach',
  ],
  {},
  async (h, step) => {
    const id = await open(h);
    await step('table_set', () => h.tool('table_set', { text: 'choosing', status: 'discussing' }));
    await step('table_clear', () => h.tool('table_clear', {}));
    const doc = h.write('doc', '# Doc\n');
    const added = (await step('ref.add', () => call(h, 'ref.add', { path: doc }))) as {
      reference: { id: number };
    };
    await step('ref.remove', () => call(h, 'ref.remove', { ref: String(added.reference.id) }));
    await step('ref_add', () => h.tool('ref_add', { path: doc }));
    await step('ref_remove', () => h.tool('ref_remove', { ref: doc }));

    const folder = join(h.root, 'specs');
    mkdirSync(folder);
    writeFileSync(join(folder, 'checkout.md'), '# Checkout\n');
    writeFileSync(
      join(folder, 'rucher-index.yaml'),
      'version: 1\nentries:\n  - path: checkout.md\n    type: doc\n    description: "Checkout"\n',
    );
    const session = { level: 'session', session: id };
    const workspace = { level: 'workspace' };
    await step('spec.attach', () =>
      h.request('spec.attach', { workspace: 'shop', folder, holder: session } as never),
    );
    const [listed] = h.app().specs.state.folders;
    expect(listed).toBeDefined();
    const at = { workspace: 'shop', folder: listed!.path, index: listed!.indexFile };
    await step('spec.move', () =>
      h.request('spec.move', { ...at, from: session, to: workspace } as never),
    );
    await step('spec.read', () => h.request('spec.read', { ...at, entry: 'checkout' } as never));
    await step('spec.detach', () =>
      h.request('spec.detach', { ...at, holder: workspace } as never),
    );
  },
);

story(
  'an agent from its launch to its close',
  [
    'agent.create',
    'agent_create',
    'agent_done',
    'agent_update',
    'agent.inject',
    'agent_inject',
    'agent.modify',
    'agent_modify',
    'agent.close',
    'agent_drop',
    'agent.later',
    'agent_step',
    'agent.next',
    'queue.reorder',
    'queue_reorder',
    'agent_compact',
    'agent.resume',
    'agent_resume',
    'agent_interrupt',
    'agent.promote',
    'agent_promote',
    'pass_to_session',
  ],
  {},
  async (h, step) => {
    await open(h);
    await step('agent.create', () => start(h, 'one'));
    await step('agent_create', () => h.tool('agent_create', cold('two')));
    for (const name of ['three', 'four', 'five', 'six']) await start(h, name);
    await h.check('six agents');
    await step('agent_update', () =>
      h.tool('agent_update', { name: 'one', status: 'running', note: 'halfway' }, 'one'),
    );
    await step('agent_done', () => h.handIn('one'));
    await h.handIn('two');
    await step('agent.inject', () => call(h, 'agent.inject', { agent: 'one' }));
    await step('agent_inject', () => h.tool('agent_inject', { name: 'two' }));
    await step('agent.modify', () => call(h, 'agent.modify', { agent: 'one', text: 'More' }));
    await h.handIn('three');
    await step('agent_modify', () => h.tool('agent_modify', { name: 'three', text: 'More' }));
    await step('agent.later', () => call(h, 'agent.later', { agent: 'two' }));
    await h.handIn('four');
    await step('agent_step', () => h.tool('agent_step', { name: 'four', step: 'tested' }));
    await h.handIn('five');
    await step('agent.next', () =>
      call(h, 'agent.next', { agent: 'five', option: { type: 'promote', kind: 'plan' } }),
    );
    await step('queue.reorder', () =>
      call(h, 'queue.reorder', { agents: ['five', 'four', 'two'] }),
    );
    await step('queue_reorder', () => h.tool('queue_reorder', { names: ['two', 'four'] }));
    await step('agent_compact', () => h.tool('agent_compact', { name: 'six' }));
    await step('agent_interrupt', () => h.tool('agent_interrupt', { name: 'six' }));
    await step('agent.resume', () => call(h, 'agent.resume', { agents: ['six'] }));
    await call(h, 'chat.interrupt', { target: { to: 'agent', name: 'six' } });
    await h.check('interrupted by the user');
    await step('agent_resume', () => h.tool('agent_resume', { names: ['six'] }));
    await step('pass_to_session', () =>
      h.tool('pass_to_session', { name: 'six', text: 'Seen' }, 'six'),
    );
    await step('agent.close', () => call(h, 'agent.close', { agent: 'one' }));
    await step('agent_drop', () => h.tool('agent_drop', { name: 'two' }));
    await step('agent.promote', () =>
      call(h, 'agent.promote', { agent: 'three', kind: 'plan', mode: 'cold', mission: 'Plan' }),
    );
    await step('agent_promote', () =>
      h.tool('agent_promote', { name: 'four', kind: 'plan', mission: 'Plan', mode: 'cold' }),
    );
  },
);

story(
  'questions, findings, discussions and what waits',
  [
    'questions.answer',
    'agent_answer',
    'discussion.open',
    'discussion_propose',
    'discussion.settle',
    'findings.decide',
    'review_decide',
    'pending.reply',
  ],
  {},
  async (h, step) => {
    await open(h);
    for (const name of ['ask', 'tell', 'talk', 'pick']) {
      await start(h, name, 'plan');
      await h.handIn(name, { questions: [QUESTION] }, PLAN);
    }
    await h.check('questions asked');
    await step('questions.answer', () =>
      call(h, 'questions.answer', { agent: 'ask', answers: [{ n: 1, answer: 'Redis' }] }),
    );
    await step('agent_answer', () =>
      h.tool('agent_answer', { name: 'tell', answers: [{ n: 1, answer: 'Redis' }] }),
    );
    const thread = (await step('discussion.open', () =>
      call(h, 'discussion.open', { agent: 'talk', item: 'question', n: 1 }),
    )) as { thread: { id: number } };
    await step('discussion_propose', () =>
      h.tool(
        'discussion_propose',
        { name: 'talk', item: 'question', n: 1, answer: 'Memory' },
        'talk',
      ),
    );
    await step('discussion.settle', () =>
      call(h, 'discussion.settle', {
        thread: thread.thread.id,
        settle: 'accept',
      }),
    );
    await step('pending.reply', async () => {
      const waiting = await item(h, (one) => one.agent === 'pick');
      await call(h, 'pending.reply', { item: waiting.id, option: waiting.options[0]!.id });
    });
    await changed(h, 'built', 2);
    for (const name of ['read', 'judge']) {
      await call(h, 'agent.create', { ...cold(name, 'review'), target: 'built' });
      await h.handIn(name, { findings: [FINDING] });
    }
    await h.check('findings handed in');
    const decisions = [{ n: 1, decision: 'ignored', reason: 'kept' }];
    await step('findings.decide', () => call(h, 'findings.decide', { agent: 'read', decisions }));
    await step('review_decide', () => h.tool('review_decide', { name: 'judge', decisions }));
  },
);

story(
  'launch proposals',
  [
    'launch.request',
    'launch.prepare',
    'launch.dismiss',
    'launch_propose',
    'launch_prepare',
    'launch_dismiss',
  ],
  {},
  async (h, step) => {
    await open(h);
    const request = () =>
      call(h, 'launch.request', { instruction: 'Look at carts', kind: 'research' }) as Promise<{
        proposal: number;
      }>;
    const prepared = {
      name: 'cart-look',
      task: 'Look',
      kind: 'research',
      mode: 'cold',
      mission: 'Look',
    };
    const first = (await step('launch.request', request)).proposal;
    await step('launch.prepare', () => call(h, 'launch.prepare', { proposal: first, ...prepared }));
    await step('launch.dismiss', () => call(h, 'launch.dismiss', { proposal: first }));
    const second = (await request()).proposal;
    await step('launch_prepare', () => h.tool('launch_prepare', { proposal: second, ...prepared }));
    await step('launch_dismiss', () => h.tool('launch_dismiss', { proposal: second }));
    await step('launch_propose', () => h.tool('launch_propose', prepared));
  },
);

const planStep = (id: string, title: string) =>
  `  - { id: ${id}, title: ${title}, kind: research, brief: { goal: g, why: w, done: d } }`;
const PLAN = `## Understanding\n\nu\n\n## Plan\n\n\`\`\`yaml\nsteps:\n${planStep('s1', 'alpha')}\n${planStep('s2', 'bravo')}\n\`\`\`\n`;

async function planned(h: Host, name: string): Promise<string> {
  await start(h, name, 'plan');
  await h.handIn(name, {}, PLAN);
  return name;
}

async function approve(h: Host, name: string): Promise<void> {
  const waiting = await item(h, (one) => one.agent === name);
  const option = waiting.options.find((one) => one.id.startsWith('approve:'))!;
  await call(h, 'pending.reply', { item: waiting.id, option: option.id });
}

const jobOf = async (h: Host, name: string): Promise<number> => {
  const row = await vi.waitFor(async () => {
    const found = await h.agentRow(name);
    expect(found?.step).toBeDefined();
    return found!;
  }, soon);
  return row.step!.job;
};

story(
  'plans and jobs',
  [
    'plan.save',
    'plan.setStep',
    'plan_save',
    'job.rename',
    'job_rename',
    'job.stop',
    'job.resume',
    'job.step',
    'job.done',
    'job_done',
    'job_start',
    'job_allow',
    'permission.cancel',
    'unblock',
  ],
  {},
  async (h, step) => {
    await open(h);
    await planned(h, 'ttl');
    const shown = async () =>
      (await call(h, 'plan.show', { agent: 'ttl' })) as { version: number; content: string };
    await step('plan.save', async () => {
      const { version, content } = await shown();
      await call(h, 'plan.save', { agent: 'ttl', base: version, content: `${content}\nMore.\n` });
    });
    await step('plan.setStep', async () => {
      const { version } = await shown();
      await call(h, 'plan.setStep', {
        agent: 'ttl',
        base: version,
        step: 's1',
        field: 'effort',
        value: 'low',
      });
    });
    await step('plan_save', async () => {
      const { version } = await shown();
      return h.tool('plan_save', { name: 'ttl', base: version, content: `${PLAN}\nAgain.\n` });
    });
    await approve(h, 'ttl');
    const job = await jobOf(h, 'alpha');
    await h.check('a job started');
    await step('job.rename', () => call(h, 'job.rename', { job, title: 'Expiry' }));
    await step('job_rename', () => h.tool('job_rename', { job, title: 'Expiry again' }));
    await step('job.stop', () => call(h, 'job.stop', { job }));
    await step('job.resume', () => call(h, 'job.resume', { job }));
    await call(h, 'agent.close', { agent: 'bravo' });
    await h.check('a step left without its agent');
    await step('unblock', () => h.tool('unblock', { job, step: 's2', choice: 'start' }));
    await vi.waitFor(async () => expect((await h.agentRow('bravo'))?.status).toBe('running'), soon);
    await call(h, 'agent.close', { agent: 'bravo' });
    await step('job.step', () => call(h, 'job.step', { job, step: 's2', action: 'skip' }));
    await step('job_allow', () =>
      say(h, 'you may apply').then(() =>
        h.tool('job_allow', { job, acts: ['apply'], words: 'you may apply' }),
      ),
    );
    await step('permission.cancel', async () => {
      const { workspaces } = await h.request('state.snapshot', {});
      const holders = workspaces[0]!.sessions.flatMap((one) => [one, ...one.jobs]);
      const [given] = holders.flatMap((one) => one.permissions ?? []);
      await call(h, 'permission.cancel', { id: given!.id });
    });
    for (const name of ['alpha', 'bravo']) {
      if ((await h.agentRow(name))?.status === 'running') await h.handIn(name);
    }
    await step('job.done', () => call(h, 'job.done', { job, summary: 'Done' }));

    await planned(h, 'csv');
    await approve(h, 'csv');
    const second = await jobOf(h, 'alpha');
    for (const name of ['alpha', 'bravo']) await h.handIn(name);
    await step('job_done', async () => {
      await h.tool('job_done', { job: second, summary: 'Done' });
    });
    await say(h, 'start it');
    await step('job_start', () =>
      h.tool('job_start', {
        words: 'start it',
        title: 'Own',
        steps: [
          { id: 's1', title: 'own', kind: 'research', brief: { goal: 'g', why: 'w', done: 'd' } },
        ],
      }),
    );
  },
);

const edit = (folder: string, line: number, word: string) => {
  const path = join(folder, 'mod.txt');
  const lines = readFileSync(path, 'utf8').split('\n');
  lines[line - 1] = `line ${line} ${word}`;
  writeFileSync(path, lines.join('\n'));
};

// An implement agent which changed one line of its worktree and handed in.
async function changed(h: Host, name: string, line: number, userToo = false): Promise<void> {
  await start(h, name, 'implement');
  const row = await h.agentRow(name);
  edit(h.runnerOf(row!.id!).opts.cwd, line, name);
  if (userToo) edit(h.repo, line, 'USER');
  await h.handIn(name);
}

async function applyState(h: Host, name: string, state: string): Promise<number> {
  return vi.waitFor(async () => {
    const { repos } = (await call(h, 'apply.status', {})) as {
      repos: { queue: Entry[]; stack: Entry[] }[];
    };
    const all = repos.flatMap((repo) => [...repo.queue, ...repo.stack]);
    const found = all.find((entry) => entry.agent === name && entry.state === state);
    expect(found, `${name} ${state}`).toBeDefined();
    return found!.id;
  }, soon);
}
type Entry = { id: number; agent: string; state: string };

story(
  'applies the user settles',
  [
    'apply.enqueue',
    'apply.unapply',
    'apply.commit',
    'apply.resolve',
    'agent_apply',
    'agent_commit',
    'server:apply blocked',
  ],
  {},
  async (h, step) => {
    await open(h);
    await changed(h, 'one', 2);
    await h.check('a change to apply');
    await step('apply.enqueue', async () => {
      await call(h, 'apply.enqueue', { agents: ['one'] });
      await applyState(h, 'one', 'applied');
    });
    await step('apply.unapply', () => call(h, 'apply.unapply', { agent: 'one' }));
    await step('agent_apply', async () => {
      await say(h, 'apply it');
      await h.tool('agent_apply', { agents: ['one'], words: 'apply it' });
      await applyState(h, 'one', 'applied');
    });
    await step('apply.commit', () => call(h, 'apply.commit', { message: 'One' }));
    await changed(h, 'two', 4);
    await call(h, 'apply.enqueue', { agents: ['two'] });
    await applyState(h, 'two', 'applied');
    await step('agent_commit', async () => {
      await say(h, 'commit it');
      await h.tool('agent_commit', { name: 'two', words: 'commit it' });
    });
    await changed(h, 'three', 6, true);
    const id = await step('server:apply blocked', async () => {
      await call(h, 'apply.enqueue', { agents: ['three'] });
      return applyState(h, 'three', 'blocked');
    });
    await step('apply.resolve', () =>
      call(h, 'apply.resolve', { agent: 'three', id, choice: 'cancel' }),
    );
  },
);

test('an orchestrator whose turn ends with nothing written is shown at rest', async () => {
  host = await bootHost();
  const h = host;
  await open(h);
  await planned(h, 'ttl');
  await approve(h, 'ttl');
  await jobOf(h, 'alpha');
  const leader = () =>
    h
      .app()
      .desk.state.snapshot!.workspaces[0]!.sessions.flatMap((one) => one.jobs)
      .find((job) => job.leader)?.leader;
  await vi.waitFor(() => expect(leader()?.state).toBe('at rest'), soon);
  const name = leader()!.name!;
  const { id } = (await h.agentRow(name))!;
  await say(h, 'open', name);
  await vi.waitFor(() => expect(leader()?.state).toBe('at work'), soon);
  await quiet(h.app(), 500);
  h.runnerOf(id!).report({ type: 'turn-end', reason: 'done' });
  await vi.waitFor(() => expect(leader()?.state).toBe('at rest'), soon);
  await h.check('a turn that ends with nothing written');
}, 60_000);

story(
  'applies the server moves itself',
  ['server:apply sent back', 'server:commit retried'],
  { config: { autonomy: { gestures: { question: 'human' } } } },
  async (h, step) => {
    await open(h);
    await step('server:apply sent back', async () => {
      await changed(h, 'one', 2, true);
      await call(h, 'apply.enqueue', { agents: ['one'] });
      await applyState(h, 'one', 'sent-back');
    });
    await step('server:commit retried', async () => {
      h.git('checkout', '--', '.');
      for (const [name, line] of [
        ['two', 8],
        ['three', 9],
      ] as const) {
        await changed(h, name, line);
        await call(h, 'apply.enqueue', { agents: [name] });
        await applyState(h, name, 'applied');
      }
      // Its change sits on the other's, so its commit waits for it, then is made with no one asking.
      await say(h, 'commit it');
      await h.tool('agent_commit', { name: 'three', words: 'commit it' });
      await h.check('a commit that waits');
      await call(h, 'apply.commit', { agents: ['two'] });
      await vi.waitFor(() => expect(h.git('log', '--oneline').trim().split('\n')).toHaveLength(3), {
        timeout: 15_000,
      });
    });
  },
);

story('a heavy command that waits, started by hand', ['command.start'], {}, async (h, step) => {
  await open(h);
  h.room.full = true;
  // What `rucher run` writes.
  writeFileSync(
    join(h.main().opts.commands!.writable, `${randomUUID()}.json`),
    JSON.stringify({ state: 'asking', command: 'pnpm test', beat: 1 }),
  );
  const waiting = await vi.waitFor(async () => {
    const command = (await h.request('server.status', {})).room?.commands[0];
    expect(command?.forceStart).toBeDefined();
    return command!;
  }, soon);
  await h.check('a command that waits');
  const started = await step('command.start', () =>
    h.request('command.start', { key: waiting.id }),
  );
  expect(started).toMatchObject({ started: true });
  expect(h.app().desk.state.snapshot?.room?.commands).toMatchObject([{ state: 'running' }]);
});

story(
  'what happens to agents with no one asking',
  ['server:agent idle', 'server:agent paused', 'server:limit lifted', 'server:resumed'],
  {},
  async (h, step) => {
    await open(h);
    await step('server:agent idle', async () => {
      await start(h, 'one');
      await vi.waitFor(
        async () => expect((await h.agentRow('one'))?.note).toContain('ended'),
        soon,
      );
    });
    await step('server:limit lifted', async () => {
      await start(h, 'two');
      await say(h, 'open', 'two');
      const row = await h.agentRow('two');
      h.runnerOf(row!.id!).outOfTokens({ until: new Date(Date.now() + 1_500).toISOString() });
      const asked = await item(h, (one) => one.id.startsWith('limit:'));
      await h.check('a limit met');
      await call(h, 'pending.reply', { item: asked.id, option: 'limit:wait' });
      await vi.waitFor(
        async () =>
          expect((await items(h)).items.some((one) => one.id.startsWith('limit:'))).toBe(false),
        { timeout: 15_000 },
      );
    });
    await step('server:agent paused', async () => {
      h.machine.heat(88);
      await vi.waitFor(
        async () => expect((await h.agentRow('two'))?.note).toContain('paused'),
        soon,
      );
      await h.check('an agent paused for heat');
      h.machine.heat(40);
      await vi.waitFor(
        async () => expect((await h.agentRow('two'))?.note).not.toContain('paused'),
        soon,
      );
    });
    await step('server:resumed', async () => {
      await start(h, 'three');
      await say(h, 'open', 'three');
      await h.check('an agent mid turn');
      // The same app, which connects again by itself.
      await h.restart();
      await vi.waitFor(() => expect(h.app().desk.state.connection).toBe('open'), soon);
      await h.request('session.resume', { session: h.session() });
      const row = await h.agentRow('three');
      await vi.waitFor(() => expect(h.runnerOf(row!.id!).closed).toBe(false), soon);
    });
  },
);

test('every method and tool that writes has a scenario or a reason', () => {
  const methods = Object.keys(PARITY);
  const tools = toolsFor('server').map((tool) => tool.name);
  const all = [...methods, ...new Set(tools)];
  expect(all.filter((key) => !covered.has(key) && !(key in NO_SCENARIO))).toEqual([]);
  expect(Object.keys(NO_SCENARIO).filter((key) => !all.includes(key) || covered.has(key))).toEqual(
    [],
  );
});
