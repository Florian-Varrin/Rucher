import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { computedLimit } from '@rucher/config';
import { rucherPaths } from '@rucher/system';
import type { AnswerEffect, PendingItem } from '@rucher/protocol';
import { describe, expect, test, vi } from 'vite-plus/test';
import { Carnet } from '../src/index.ts';
import { type AskedPermission, pendingItems, pendingList } from '../src/pending.ts';
import { resolvePlan } from '../src/plan-check.ts';
import { moveLead } from '../src/orchestrator.ts';
import { noteTurnFailed } from '../src/turn-failure.ts';
import { SESSION, tempDirectory, testHome, withSession, workspaceAt } from './helpers.ts';
import { memoryDatabase } from './migrated-database.ts';

const host = {
  forkUnavailable: null,
  permissions: [],
};

test('a session the server does not run offers only what Carnet completes alone', () => {
  const { carnet, root } = withSession();
  const handIn = (name: string, kind: 'research' | 'plan', extra: object = {}) => {
    carnet.agents.create(SESSION, { name, task: 't', kind });
    const reportPath = join(root, `${name}.md`);
    writeFileSync(reportPath, '## For the main\n\nDone.\n');
    carnet.agents.finishWith(SESSION, name, { reportPath, ...extra });
  };
  handIn('digest', 'research');
  handIn('stuck', 'research', { blocked: { on: 'environment', cause: 'down', tried: 'ping' } });
  handIn('ttl', 'plan', { questions: [{ text: 'Which?', recommendation: 'ioredis' }] });
  carnet.agents.create(SESSION, {
    name: 'check',
    task: 't',
    kind: 'review',
    mission: 'm',
    target: 'main',
  });
  const review = join(root, 'check.md');
  writeFileSync(review, '## Verdict\n\nOne gap.\n');
  carnet.agents.finishWith(SESSION, 'check', {
    reportPath: review,
    findings: [{ severity: 'blocking', text: 'expiry never set' }],
  });
  const items = () => pendingItems(carnet, SESSION, []);
  const of = (name: string) => items().find((item) => item.agent === name)!;
  const ids = (name: string) => of(name).options.map((option) => option.id);

  expect(ids('digest')).toEqual(['next:close', 'next:later']);
  expect(ids('stuck')).toEqual(['next:close', 'next:later']);
  expect(ids('ttl')).toEqual(['answer:0', 'later']);
  expect(ids('check')).toEqual(['dismiss', 'later']);
  expect(of('check').freeText).toBeNull();
  expect(of('digest').freeText).toBeNull();
  expect(of('ttl').freeText).not.toBeNull();

  const refused = [
    { item: of('digest').id, text: 'dig further' },
    { item: of('stuck').id, option: 'next:resume' },
    { item: of('digest').id, option: 'next:inject' },
    { item: of('check').id, option: 'route:in main' },
    { item: of('check').id, text: 'set it' },
  ];
  const agents = () => carnet.agents.list(SESSION);
  const before = agents();
  for (const input of refused) {
    expect(() => carnet.supervisor.reply(SESSION, input, host)).toThrow(
      expect.objectContaining({ code: 'INTERFACE_MISMATCH' }),
    );
  }
  expect(agents()).toEqual(before);

  const answered = carnet.supervisor.reply(SESSION, { item: of('ttl').id, text: 'node' }, host);
  expect(answered.line).toMatchObject({ sent: 'node', state: 'done' });
  carnet.supervisor.reply(SESSION, { item: of('digest').id, option: 'next:close' }, host);
  expect(carnet.agents.require(SESSION, 'digest').status).toBe('closed');
});

test('a context warning adds nothing to what waits on the user', () => {
  const { carnet } = withSession();
  const dig = carnet.agents.start(SESSION, { name: 'dig', task: 't', kind: 'research' });
  const before = pendingItems(carnet, SESSION, []);
  carnet.events.contextWarned(dig);
  expect(pendingItems(carnet, SESSION, [])).toEqual(before);
});

test('a waiting plan asks one line and notes its excerpt without Markdown marks, code kept', () => {
  const { carnet, root } = withSession();
  carnet.agents.create(SESSION, { name: 'ttl', task: 't', kind: 'plan' });
  const reportPath = join(root, 'ttl.md');
  writeFileSync(
    reportPath,
    '## Plan\n\n### Cache\n\n**May start** on `a**b**` and *.ts, see [the doc](docs/a.md), [wiki](https://x.org/A_(b)) ![shot](a.png) ``a `b` c`` __bold__ \\*kept\\* __init__.py.\n\n```sh\n# install\n```\n',
  );
  carnet.agents.finishWith(SESSION, 'ttl', {
    reportPath,
    recommendedThen: { then: 'promote implement', reason: 'one step' },
  });
  const [item] = pendingItems(carnet, SESSION, []);
  expect(item!.text).toBe('Approve the plan?');
  expect(item!.note).toBe(
    'Cache\nMay start on a**b** and *.ts, see the doc, wiki shot a `b` c bold *kept* __init__.py.\n# install\n\none step',
  );
});

test("an agent's findings make one entry, as its questions do, each item kept", () => {
  const { carnet, root } = withSession();
  const handIn = (name: string, kind: 'review' | 'plan', extra: object) => {
    carnet.agents.create(SESSION, {
      name,
      task: 't',
      kind,
      mission: 'm',
      ...(kind === 'review' ? { target: 'main' } : {}),
    });
    const reportPath = join(root, `${name}.md`);
    writeFileSync(reportPath, '## Verdict\n\nDone.\n');
    carnet.agents.finishWith(SESSION, name, { reportPath, ...extra });
  };
  handIn('check', 'review', {
    findings: [
      { severity: 'suggestion', text: 'name it' },
      { severity: 'blocking', text: 'expiry never set' },
      { severity: 'blocking', text: 'key never removed' },
    ],
  });
  const question = { text: 'Which?', recommendation: 'ioredis' };
  handIn('ttl', 'plan', { questions: [question, question] });

  const { items, entries } = pendingList(carnet, SESSION, []);
  const idsOf = (name: string) =>
    items.filter((item) => item.agent === name).map((item) => item.id);
  expect(entries).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        items: idsOf('check'),
        count: 3,
        blocking: 2,
        what: '3 findings, 2 blocking',
      }),
      expect.objectContaining({ items: idsOf('ttl'), count: 2, blocking: 0, what: '2 questions' }),
    ]),
  );
  expect(entries).toHaveLength(2);
  expect(items).toHaveLength(5);

  for (const id of idsOf('check')) {
    carnet.supervisor.reply(SESSION, { item: id, option: 'later' }, host);
  }
  expect(pendingList(carnet, SESSION, []).entries).toContainEqual(
    expect.objectContaining({ what: '3 deferred, 2 blocking' }),
  );
});

test('a terminal session is told of no approval it cannot give', () => {
  const { carnet, root } = withSession();
  carnet.agents.create(SESSION, { name: 'ttl', task: 't', kind: 'plan' });
  const reportPath = join(root, 'ttl.md');
  writeFileSync(reportPath, '## Plan\n\n1. Cache\n2. Routes\n');
  carnet.agents.finishWith(SESSION, 'ttl', { reportPath });
  const [item] = pendingItems(carnet, SESSION, []);
  expect(item!.options.map(({ id }) => id)).toEqual(['next:close', 'next:later']);
  expect(item!.note).not.toContain('steps block');
});

interface Scenario {
  carnet: Carnet;
  root: string;
  permissions: AskedPermission[];
}

function served(repos = ['api']): Scenario {
  const root = tempDirectory();
  mkdirSync(join(root, 'api'));
  const workspace = workspaceAt(
    root,
    'test-workspace',
    repos.map((name) => join(root, name)),
  );
  const carnet = new Carnet(memoryDatabase(), workspace, { env: testHome() });
  carnet.sessions.create({
    id: SESSION,
    kind: 'active',
    name: 'cart',
    cwd: root,
    interface: 'rucher',
  });
  carnet.sessions.attach(SESSION, { kind: 'server' });
  return { carnet, root, permissions: [] };
}

function handIn(
  { carnet, root }: Scenario,
  name: string,
  kind: string,
  extra: Partial<Parameters<Carnet['agents']['finishWith']>[2]> & {
    job?: number;
    target?: string;
  } = {},
) {
  const { job, target, ...finished } = extra;
  carnet.agents.start(SESSION, {
    name,
    task: 't',
    kind,
    ...(job ? { job } : {}),
    ...(target ? { target } : {}),
    mission: 'm',
  });
  const reportPath = join(root, `${name}.md`);
  writeFileSync(reportPath, '## For the main\n\nDone.\n');
  carnet.agents.finishWith(SESSION, name, { reportPath, ...finished });
  return carnet.agents.require(SESSION, name);
}

const itemsOf = ({ carnet, permissions }: Scenario) => pendingItems(carnet, SESSION, permissions);

function find(scenario: Scenario, match: string): PendingItem {
  const found = itemsOf(scenario).find((item) => item.id.startsWith(match) || item.agent === match);
  expect(found, match).toBeDefined();
  return found!;
}

const said = (effect: AnswerEffect | undefined) =>
  effect?.type === 'works' ? effect.text : effect?.type;

const effectsOf = (item: PendingItem): Record<string, string | undefined> => ({
  ...Object.fromEntries(item.options.map((option) => [option.id, said(option.effect)])),
  ...(item.freeText === null ? {} : { text: said(item.freeTextEffect) }),
});

// What the effects say is compared with what each reply leaves in the list.
function holds(make: () => Scenario, match: string, expected: Record<string, string>) {
  const item = find(make(), match);
  expect(effectsOf(item)).toEqual(expected);
  for (const [option, effect] of Object.entries(expected)) {
    if (effect !== 'leaves' && effect !== 'stays') continue;
    // Only whoever runs the agents carries these out.
    if (option === 'gesture:run' || item.options.find(({ id }) => id === option)?.unavailable) {
      continue;
    }
    const scenario = make();
    const { id } = find(scenario, match);
    scenario.carnet.supervisor.reply(
      SESSION,
      {
        item: id,
        ...(option === 'text' ? {} : { option }),
        ...(option === 'text' || option.startsWith('next:send-back') ? { text: 'go on' } : {}),
      },
      { forkUnavailable: null, permissions: scenario.permissions },
    );
    // A permission is the runner's to drop, a blocked apply the server's to move.
    const applyStuck = item.options.some(({ id }) => id.startsWith('apply:'));
    if (id.startsWith('permission:') || applyStuck) continue;
    const still = itemsOf(scenario).some((entry) => entry.id === id);
    expect(still, `${match} ${option}`).toBe(effect === 'stays');
  }
}

const rest = (item: PendingItem, without: string) => {
  const { [without]: _, ...others } = effectsOf(item) as Record<string, string>;
  return others;
};

const asked = (extra: Partial<AskedPermission>): (() => Scenario) => {
  return () => ({
    ...served(),
    permissions: [
      {
        id: 'p1',
        agent: null,
        tool: 'Bash',
        line: 'ls',
        raw: {},
        at: '2026-01-01T09:00:00.000Z',
        ...extra,
      } as AskedPermission,
    ],
  });
};

const QUESTION = { text: 'Which store?', recommendation: 'redis' };
const GAP = { severity: 'blocking' as const, text: 'expiry never set' };

describe('each answer says what it does to its item', () => {
  test('a permission and a session question', () => {
    holds(asked({ sessionGrants: ['Bash(ls)'] }), 'permission:', {
      allow: 'leaves',
      'allow-session': 'leaves',
      deny: 'leaves',
      text: 'leaves',
    });
    const options = [{ label: 'redis' }, { label: 'memory' }];
    const question = { text: 'Which?', header: 'Store', options, multiSelect: false };
    holds(asked({ question: { questions: [question] } }), 'permission:', {
      'label:0': 'leaves',
      'label:1': 'leaves',
      skip: 'leaves',
      text: 'leaves',
    });
  });

  const questioned = (discussed?: 'open' | 'proposed') => () => {
    const scenario = served();
    handIn(scenario, 'ttl', 'plan', { questions: [QUESTION] });
    if (!discussed) return scenario;
    const { carnet } = scenario;
    const { id } = carnet.discussions.openThread(SESSION, 'ttl', 'question', 1).discussion;
    if (discussed === 'proposed') carnet.discussions.propose(id, { answer: 'redis' });
    return scenario;
  };

  test('a question, discussed or not', () => {
    holds(questioned(), 'ttl', {
      'answer:0': 'leaves',
      discuss: 'stays',
      later: 'stays',
      text: 'leaves',
    });
    holds(questioned('open'), 'ttl', { 'answer:0': 'leaves', later: 'stays', text: 'stays' });
    holds(questioned('proposed'), 'ttl', { accept: 'leaves', later: 'stays', text: 'stays' });
  });

  const reviewed = (discussed?: 'open' | 'fixed' | 'deferred') => () => {
    const scenario = served();
    handIn(scenario, 'check', 'review', { target: 'main', findings: [GAP, GAP] });
    if (!discussed) return scenario;
    const { carnet } = scenario;
    const { id } = carnet.discussions.openThread(SESSION, 'check', 'finding', 1).discussion;
    if (discussed !== 'open') carnet.discussions.propose(id, { decision: discussed });
    return scenario;
  };

  test('a finding, discussed or not', () => {
    const item = find(reviewed()(), 'finding:');
    const routes = item.options.filter((option) => option.id.startsWith('route:'));
    expect(routes).not.toHaveLength(0);
    const routed = Object.fromEntries(routes.map((option) => [option.id, 'leaves']));
    const rest = { ...routed, dismiss: 'leaves', later: 'stays' };
    holds(reviewed(), 'finding:', { ...rest, discuss: 'stays', text: 'leaves' });
    holds(reviewed('open'), 'finding:', { ...rest, text: 'stays' });
    holds(reviewed('fixed'), 'finding:', { accept: 'leaves', later: 'stays', text: 'stays' });
    holds(reviewed('deferred'), 'finding:', { accept: 'stays', later: 'stays', text: 'stays' });
  });

  // The running one is what another can wait after.
  const handed = (name: string, kind: string, extra: Parameters<typeof handIn>[3] = {}) => {
    return () => {
      const scenario = served();
      scenario.carnet.agents.start(SESSION, { name: 'dig', task: 't', kind: 'research' });
      handIn(scenario, name, kind, extra);
      return scenario;
    };
  };
  const put = { 'next:later': 'stays', 'next:later-after:dig': 'leaves' };

  test('a report and a plan', () => {
    holds(handed('digest', 'research'), 'digest', {
      'next:promote:implement': 'Starting…',
      'next:promote:plan': 'Starting…',
      'next:inject': 'leaves',
      'next:summarize': 'leaves',
      'next:close': 'leaves',
      ...put,
      text: 'leaves',
    });
    holds(handed('ttl', 'plan'), 'ttl', {
      'next:promote:implement': 'Starting…',
      'next:close': 'leaves',
      ...put,
      text: 'leaves',
    });
  });

  test('a plan whose steps are approved', () => {
    const make = (repos = ['api'], kind = 'research') => {
      const scenario = served(repos);
      const { id: job } = scenario.carnet.jobs.open(SESSION, 'Carts');
      const plan = `## Plan\n\n\`\`\`yaml\nsteps:\n  - {id: s1, title: a, kind: ${kind}, brief: {goal: g, why: w, done: d}}\n\`\`\`\n`;
      scenario.carnet.agents.start(SESSION, { name: 'ttl', task: 't', kind: 'plan', job });
      const reportPath = join(scenario.root, 'ttl.md');
      writeFileSync(reportPath, plan);
      scenario.carnet.agents.finishWith(SESSION, 'ttl', { reportPath });
      return scenario;
    };
    const approve = find(make(), 'ttl').options.find((option) => option.id.startsWith('approve:'))!;
    expect(said(approve.effect)).toBe('Starting…');

    const stuck = find(make([], 'implement'), 'ttl').options.find((option) =>
      option.id.startsWith('approve:'),
    )!;
    expect(stuck.unavailable).toBe(true);
    expect(said(stuck.effect)).toBe('Starting…');
  });

  test('changes to apply, to commit, and a blocked agent', () => {
    const then = { then: 'spawn review', reason: 'r' };
    holds(handed('cart', 'implement', { recommendedThen: then }), 'cart', {
      'next:apply': 'Applying…',
      'next:spawn:review': 'stays',
      'next:close': 'leaves',
      ...put,
      text: 'leaves',
    });
    const committed = () => {
      const scenario = handed('cart', 'implement')();
      scenario.carnet.db.prepare("UPDATE agents SET status = 'test' WHERE name = 'cart'").run();
      return scenario;
    };
    holds(committed, 'cart', { 'next:commit': 'Committing…', ...put, text: 'leaves' });
    const blocked = { on: 'environment' as const, cause: 'down', tried: 'ping' };
    holds(handed('stuck', 'research', { blocked }), 'stuck', {
      'next:resume': 'leaves',
      'next:close': 'leaves',
      ...put,
      text: 'leaves',
    });
  });

  test('a blocked apply', () => {
    const make = () => {
      const scenario = handed('cart', 'implement')();
      const { carnet } = scenario;
      // Else the server sends it back by itself, and nothing waits.
      const config = join(rucherPaths(carnet.env).config, 'config.json');
      mkdirSync(dirname(config), { recursive: true });
      writeFileSync(config, JSON.stringify({ autonomy: { gestures: { send_back: 'human' } } }));
      const { id: agentId } = carnet.agents.require(SESSION, 'cart');
      carnet.db.prepare("UPDATE agents SET status = 'apply' WHERE id = ?").run(agentId);
      const [entry] = carnet.applies.enqueue([{ agentId, repos: ['api'] }]);
      const block = { repo: 'api', cause: 'conflict' as const, files: ['a.ts'], lines: [] };
      carnet.applies.lock({ repos: ['api'], operation: 'apply', applyId: entry!.id });
      carnet.applies.move(entry!.id, 'blocked', { blocked: [block] });
      carnet.applies.release(['api']);
      return scenario;
    };
    holds(make, 'cart', {
      'apply:send-back': 'leaves',
      'apply:apply-anyway': 'Applying…',
      'apply:cancel': 'stays',
      text: 'leaves',
    });
  });

  // The cancel itself is the server's: what it leaves in Carnet is made here.
  test('a cancelled apply keeps the item of an open agent', () => {
    const scenario = handed('cart', 'implement')();
    const { carnet } = scenario;
    const { id: agentId } = carnet.agents.require(SESSION, 'cart');
    carnet.db.prepare("UPDATE agents SET status = 'apply' WHERE id = ?").run(agentId);
    const [entry] = carnet.applies.enqueue([{ agentId, repos: ['api'] }]);
    carnet.applies.move(entry!.id, 'cancelled');
    expect(find(scenario, 'cart').id).toBe(`agent:${agentId}`);
  });

  test('sending work back outside a loop round', () => {
    const make = () => {
      const scenario = served();
      handIn(scenario, 'cart', 'implement');
      handIn(scenario, 'check', 'review', { target: 'cart' });
      return scenario;
    };
    const item = find(make(), 'check');
    expect(effectsOf(item)['next:send-back:cart']).toBe('stays');
    holds(make, 'check', effectsOf(item) as Record<string, string>);
  });

  // A job that loops between `ring` and the agent that checks it.
  const looping = () => {
    const scenario = served();
    const { carnet, root } = scenario;
    const directory = join(rucherPaths(carnet.env).config, 'kinds');
    mkdirSync(directory, { recursive: true });
    writeFileSync(
      join(directory, 'verify.md'),
      '---\nabbr: vf\nmode: fork\naccess: read-only\ntarget: required\nproduces: [report]\nsupervisor: [read]\nthen: [inject, resume source, none]\n---\n\nCheck.\n',
    );
    let count = 0;
    const done = (name: string) => {
      const reportPath = join(root, `${name}-${(count += 1)}.md`);
      writeFileSync(reportPath, '## Done\n\n- x\n\n## Verdict\n\nSee.\n');
      carnet.agents.finishWith(SESSION, name, { reportPath });
    };
    carnet.agents.create(SESSION, {
      name: 'ring',
      task: 't',
      kind: 'implement',
      isolated: '/wt/ring',
      then: [{ kind: 'verify', via: 'spawn', loop: { rounds: 2 } }],
    });
    done('ring');
    carnet.agents.create(SESSION, {
      name: 'ring-check',
      task: 't',
      kind: 'verify',
      job: 1,
      mission: 'm',
    });
    done('ring-check');
    return { ...scenario, done };
  };

  test('sending work back in a loop round, and back to the checker', () => {
    const round = find(looping(), 'ring-check');
    expect(effectsOf(round)['next:send-back:ring']).toBe('leaves');
    holds(looping, 'ring-check', {
      'next:send-back:ring': 'leaves',
      ...rest(round, 'next:send-back:ring'),
    });

    const reworked = () => {
      const scenario = looping();
      scenario.carnet.agents.step(SESSION, { name: 'ring-check', step: 'sent_back' });
      scenario.done('ring');
      return scenario;
    };
    const back = find(reworked(), 'ring');
    expect(Object.keys(effectsOf(back))).toContain('next:back:ring-check');
    holds(reworked, 'ring', effectsOf(back) as Record<string, string>);
  });

  test('a failed turn', () => {
    const make = () => {
      const scenario = served();
      const { carnet } = scenario;
      const agent = carnet.agents.start(SESSION, { name: 'dig', task: 't', kind: 'research' });
      noteTurnFailed(carnet, agent, 'boom');
      return scenario;
    };
    holds(make, 'dig', { 'next:resume': 'leaves', 'next:close': 'leaves', text: 'leaves' });
  });

  test('a launch proposal', () => {
    const make = () => {
      const scenario = served();
      scenario.carnet.launchProposals.propose(SESSION, {
        name: 'dig',
        task: 't',
        kind: 'research',
        mode: 'cold',
        mission: 'm',
      });
      return scenario;
    };
    holds(make, 'proposal:', {
      launch: 'Starting…',
      edit: 'stays',
      dismiss: 'leaves',
      later: 'stays',
      text: 'stays',
    });
  });

  // A job whose two steps nobody said yes to.
  const planned = () => {
    const scenario = served();
    const { carnet } = scenario;
    const step = {
      id: 's1',
      title: 'a',
      kind: 'research',
      brief: { goal: 'g', why: 'w', done: 'd' },
    };
    const block = `\`\`\`yaml\nsteps:\n  - ${JSON.stringify(step)}\n\`\`\`\n`;
    const { id: job } = carnet.jobs.open(SESSION, 'Export');
    carnet.steps.setPlan(SESSION, job, -job, resolvePlan(carnet, SESSION, block).steps);
    return { ...scenario, job };
  };

  test('a wave, a blocked step and a stopped job', () => {
    holds(planned, 'wave:', { 'wave:start': 'Starting…' });
    const blocked = () => {
      const scenario = planned();
      scenario.carnet.steps.block(SESSION, scenario.job, 's1', 'no repository');
      return scenario;
    };
    holds(blocked, 'step:', { 'step:start': 'Starting…', 'step:skip': 'leaves' });
    const stopped = () => {
      const scenario = planned();
      scenario.carnet.steps.hold(SESSION, scenario.job, true);
      return scenario;
    };
    holds(stopped, 'job:', { 'job:resume': 'Starting…' });
  });

  test('a held verify', () => {
    const make = () => {
      const scenario = served();
      const { carnet } = scenario;
      const { id: job } = carnet.jobs.open(SESSION, 'Carts');
      const verify = handIn(scenario, 'check', 'verify', { job, findings: [GAP] });
      const insert = carnet.db.prepare(
        `INSERT INTO job_steps (job, id, position, definition, status, agent_id, preset_def, kind_def, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, '{}', (SELECT kind_def FROM agents WHERE id = ?), 'now')`,
      );
      const row = (id: string, position: number, status: string, agent: number | null) =>
        insert.run(job, id, position, JSON.stringify({ id, title: id }), status, agent, verify.id);
      row('v', 0, 'running', verify.id);
      row('s1', 1, 'blocked', null);
      carnet.db
        .prepare(
          "UPDATE review_findings SET decision = 'sent', spawn_name = 's1', delivered_at = 'x'",
        )
        .run();
      return scenario;
    };
    holds(make, 'verify:', { 'verify:fixed': 'leaves', 'verify:ignored': 'leaves' });
  });

  test.each([
    ['apply', {}, 'Applying…'],
    ['apply', { unapply: true }, 'Taking back…'],
    ['commit', {}, 'Committing…'],
    ['push', {}, 'Pushing…'],
    ['launch', {}, 'Starting…'],
    ['promote', {}, 'Starting…'],
    ['close', {}, 'leaves'],
  ])('a held %s %o', (act, args, run) => {
    const make = () => {
      const scenario = served();
      scenario.carnet.events.log(SESSION, {
        type: 'gesture_held',
        payload: {
          act,
          tool: 'agent_commit',
          args,
          by: 'main',
          caller: null,
          job: null,
          agents: [],
          subjects: ['alpha'],
          why: 'not said',
          seen: [],
        },
      });
      return scenario;
    };
    holds(make, 'gesture:', { 'gesture:run': run, 'gesture:refuse': 'leaves' });
  });

  test('a stopped orchestrator', () => {
    const make = () => {
      const scenario = served();
      const { carnet } = scenario;
      const { id: job } = carnet.jobs.open(SESSION, 'Export');
      const lead = carnet.jobs.startOrchestrator(SESSION, { name: 'conductor', job, task: 'lead' });
      carnet.jobs.handToOrchestrator(SESSION, job, { words: 'go', source: 'message' });
      moveLead(carnet, lead.id, { to: 'stop' });
      return scenario;
    };
    holds(make, 'lead:', { 'lead:new': 'Starting…', 'lead:session': 'leaves' });
  });

  test('a token limit and a raise of the room limit', () => {
    const limited = () => {
      const scenario = served();
      const { carnet } = scenario;
      const limit = carnet.tokenLimits.put({ harness: 'claude-code', models: [], until: null });
      carnet.tokenLimits.addSession(limit.id, SESSION);
      return scenario;
    };
    holds(limited, 'limit:', { 'limit:nothing': 'leaves', 'limit:substitute': 'leaves' });
    const raised = () => {
      const scenario = served();
      const waits = { waited: 60, cpu: 10, memory: 10, sessions: [SESSION] };
      const size = { processors: 16, memory: 64 * 1024 ** 3 };
      vi.spyOn(scenario.carnet, 'machineSize').mockReturnValue(size);
      const from = computedLimit(size);
      scenario.carnet.raiseProposals.add({ from, to: from + 1, ...waits });
      return scenario;
    };
    holds(raised, 'raise:', { 'raise:accept': 'leaves', 'raise:refuse': 'leaves' });
  });
});
