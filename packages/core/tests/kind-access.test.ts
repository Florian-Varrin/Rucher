import { kindDirectories, requireKind } from '@rucher/config';
import { type RucherError } from '@rucher/protocol';
import { rucherPaths, sandboxesDirectory } from '@rucher/system';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import { agentMode, stepAgent, subagentVerdict } from '../src/index.ts';
import { denyReason } from '../src/guard.ts';
import { guardMainLaunch } from './guard-helpers.ts';
import { SESSION, withSession } from './helpers.ts';

const scratch = '/tmp/claude-1000';

const KINDS: Record<string, string> = {
  notes:
    'abbr: nt\nmode: fork\naccess: read-only\nproduces: [report]\nsupervisor: [read]\nthen: [inject]',
  refactor: 'extends: implement\nabbr: rf',
  draft: 'extends: implement\nabbr: dt\nthen: [promote refactor]',
  'security-review': 'extends: review\nabbr: sr',
  design: 'extends: plan\nabbr: ds',
  scout: 'extends: research\nabbr: sc\nthen: [inject, promote plan]',
  brief:
    'abbr: bf\nmode: fork\naccess: read-only\nproduces: { declared: [report] }\nsupervisor: [read]\nthen: [inject]',
  ask: 'abbr: ak\nmode: fork\naccess: read-only\nproduces: { declared: [questions, report] }\nsupervisor: [read]\nthen: [inject]',
  sketch:
    'abbr: sk\nmode: fork\naccess: read-only\nproduces: { declared: [plan] }\nsupervisor: [plan]\nthen: [inject]',
  handoff:
    'abbr: ho\nmode: fork\naccess: isolated\nproduces: [changes]\nsupervisor: [apply]\nthen: [promote review]',
  trace:
    'abbr: tc\nmode: fork\naccess: read-only\ntarget: required\nproduces: [report]\nsupervisor: [read]\nthen: [promote notes]',
};

function withKinds() {
  const made = withSession();
  const directory = kindDirectories(rucherPaths(made.carnet.env).config, made.carnet.workspace).at(
    -1,
  )!.path;
  mkdirSync(directory, { recursive: true });
  for (const [name, fields] of Object.entries(KINDS)) {
    writeFileSync(join(directory, `${name}.md`), `---\n${fields}\n---\n`);
  }
  return made;
}

function codeOf(run: () => unknown): string | undefined {
  try {
    run();
  } catch (error) {
    return (error as RucherError).code;
  }
  return undefined;
}

const writeBy =
  (carnet: ReturnType<typeof withSession>['carnet'], name: string) => (file_path: string) => {
    carnet.agents.pairSubagent(SESSION, `host-${name}`, [name], 'fork');
    return denyReason(
      subagentVerdict(
        carnet,
        {
          session_id: SESSION,
          agent_id: `host-${name}`,
          agent_type: 'fork',
          tool_name: 'Write',
          file_path,
        },
        [scratch],
        [name],
      ),
    );
  };

test('the guard fences a custom kind by the access in its snapshot', () => {
  const { carnet } = withKinds();
  carnet.agents.start(SESSION, { name: 'digest', task: 't', kind: 'notes' });
  carnet.agents.start(SESSION, {
    name: 'tidy',
    task: 't',
    kind: 'refactor',
    isolatedSpace: '/wt/tidy',
  });
  const digest = writeBy(carnet, 'digest');
  expect(digest(`${scratch}/s/r.md`)).toBeUndefined();
  expect(digest('/repo/a.ts')).toContain('the notes contract is read-only');
  const tidy = writeBy(carnet, 'tidy');
  expect(tidy('/wt/tidy/a.ts')).toBeUndefined();
  expect(tidy('/repo/a.ts')).toContain('limits writes to its isolated space /wt/tidy');
});

test('a worktree needs worktree access, a sandbox read-only access, review included', () => {
  const { carnet } = withKinds();
  const sandboxes = sandboxesDirectory(carnet.requireWorkspace());
  expect(
    codeOf(() =>
      carnet.agents.start(SESSION, {
        name: 'digest',
        task: 't',
        kind: 'notes',
        isolatedSpace: '/wt',
      }),
    ),
  ).toBe('INVALID_KIND');
  expect(
    codeOf(() =>
      carnet.agents.start(SESSION, {
        name: 'tidy',
        task: 't',
        kind: 'refactor',
        sandbox: join(sandboxes, 'tidy'),
      }),
    ),
  ).toBe('INVALID_KIND');
  const check = carnet.agents.start(SESSION, {
    name: 'login-check',
    task: 't',
    kind: 'review',
    target: 'main',
    sandbox: join(sandboxes, 'login'),
  });
  expect(check.sandbox).toBe(join(sandboxes, 'login'));
});

test('a kind with target required needs a target that works in a worktree', () => {
  const { carnet } = withKinds();
  const start = (name: string, target?: string) => () =>
    carnet.agents.start(SESSION, { name, task: 't', kind: 'security-review', target });
  expect(codeOf(start('a'))).toBe('INVALID_TARGET');
  carnet.agents.start(SESSION, { name: 'why', task: 't', kind: 'research' });
  carnet.agents.update(SESSION, 'why', { status: 'review' });
  expect(codeOf(start('b', 'why'))).toBe('INVALID_TARGET');
  carnet.agents.start(SESSION, {
    name: 'tidy',
    task: 't',
    kind: 'refactor',
    isolatedSpace: '/wt/tidy',
  });
  carnet.agents.update(SESSION, 'tidy', { status: 'apply' });
  expect(start('tidy-check', 'tidy')().target).toBe('tidy');
  expect(
    codeOf(() =>
      carnet.agents.start(SESSION, { name: 'c', task: 't', kind: 'notes', target: 'main' }),
    ),
  ).toBe('INVALID_TARGET');
  expect(stepAgent(carnet, SESSION, { name: 'tidy', step: 'applying' })).toMatch(
    /tidy applying\nwarning: review tidy-check not triaged yet/,
  );
  expect(codeOf(() => stepAgent(carnet, SESSION, { name: 'why', step: 'applying' }))).toBe(
    'INVALID_KIND',
  );
});

test('a custom kind launches cold as the cold agent of its built-in root, else only as a fork', () => {
  const { carnet } = withKinds();
  carnet.agents.start(SESSION, {
    name: 'login',
    task: 't',
    kind: 'security-review',
    target: 'main',
  });
  const call = (type: string, name: string) =>
    guardMainLaunch(carnet, {
      session_id: SESSION,
      tool_name: 'Agent',
      subagent_type: type,
      launched_names: [name],
    });
  expect(call('rucher:review', 'login')).toBeUndefined();
  expect(call('fork', 'login')).toBe(
    'login is a Rucher security-review agent: launch it with subagent_type the rucher review agent (it started cold), not fork.',
  );
  carnet.agents.start(SESSION, { name: 'digest', task: 't', kind: 'notes' });
  expect(call('rucher:notes', 'digest')).toMatch(/launch it with subagent_type fork, not/);
  expect(call('fork', 'digest')).toBeUndefined();
});

test('plan mode waits on any kind that hands in a plan', () => {
  const { carnet } = withKinds();
  carnet.agents.start(SESSION, { name: 'layout', task: 't', kind: 'design' });
  expect(guardMainLaunch(carnet, { session_id: SESSION, tool_name: 'EnterPlanMode' })).toMatch(
    /layout is a Rucher plan agent waiting for its fork/,
  );
});

test('an agent is promoted only to a kind its then lists', () => {
  const { carnet } = withKinds();
  carnet.agents.start(SESSION, { name: 'map', task: 't', kind: 'scout' });
  expect(() => carnet.agents.promote(SESSION, 'map', { kind: 'implement' })).toThrow(
    'map is scout: it is promoted to plan, not implement',
  );
  carnet.agents.start(SESSION, { name: 'tidy', task: 't', kind: 'refactor' });
  expect(() => carnet.agents.promote(SESSION, 'tidy', { kind: 'plan' })).toThrow(
    'A refactor agent is never promoted: its then has no promote',
  );
  expect(() =>
    carnet.agents.promote(SESSION, 'map', { kind: 'plan', isolatedSpace: '/wt/map' }),
  ).toThrow('A plan agent is read-only and takes no isolated space');
  expect(carnet.agents.promote(SESSION, 'map', { kind: 'plan' }).kind).toBe('plan');
});

test('a kind runs cold only through the cold agent of a built-in it extends', () => {
  const { carnet } = withKinds();
  expect(agentMode(requireKind(carnet.kinds(), 'security-review'))).toBe('cold');
  expect(agentMode(requireKind(carnet.kinds(), 'review'), { fork: true })).toBe('fork');
  expect(() => agentMode(requireKind(carnet.kinds(), 'notes'), { cold: true })).toThrow(
    'notes extends no built-in kind, whose cold agent would run it: launch it as a fork',
  );
});

test('plan mode waits on a declared plan, not on free', () => {
  const { carnet } = withKinds();
  carnet.agents.start(SESSION, { name: 'cache', task: 't', kind: 'free' });
  carnet.agents.start(SESSION, { name: 'layout', task: 't', kind: 'sketch' });
  expect(guardMainLaunch(carnet, { session_id: SESSION, tool_name: 'EnterPlanMode' })).toMatch(
    /layout is a Rucher plan agent waiting for its fork/,
  );
  carnet.agents.pairSubagent(SESSION, 'host-layout', ['layout'], 'fork');
  expect(
    guardMainLaunch(carnet, { session_id: SESSION, tool_name: 'EnterPlanMode' }),
  ).toBeUndefined();
});

test('a questions list is refused unless the kind hands questions in', () => {
  const { carnet, root } = withKinds();
  const reportPath = join(root, 'report.md');
  writeFileSync(reportPath, '## For the main\n\nx\n');
  const questions = [{ text: 'Which?', recommendation: 'the first' }];
  carnet.agents.start(SESSION, { name: 'memo', task: 't', kind: 'brief' });
  expect(() => carnet.agents.finishWith(SESSION, 'memo', { reportPath, questions })).toThrow(
    /not questions/,
  );
  expect(carnet.agents.get(SESSION, 'memo')?.status).toBe('running');
  expect(carnet.questions.list(SESSION, 'memo')).toEqual([]);
  carnet.agents.finishWith(SESSION, 'memo', { reportPath, hasQuestions: true });
  expect(carnet.agents.get(SESSION, 'memo')?.status).toBe('answer');

  carnet.agents.start(SESSION, { name: 'quiz', task: 't', kind: 'ask' });
  carnet.agents.finishWith(SESSION, 'quiz', { reportPath, questions });
  expect(carnet.agents.get(SESSION, 'quiz')?.status).toBe('answer');
  expect(carnet.questions.list(SESSION, 'quiz')).toHaveLength(1);
});

test('a promotion that needs a target takes one, never itself, and keeps its step', () => {
  const { carnet } = withKinds();
  const now = '2026-12-06T00:00:00.000Z';
  carnet.agents.start(SESSION, {
    name: 'pass',
    task: 't',
    kind: 'handoff',
    isolatedSpace: '/wt/pass',
  });
  carnet.agents.update(SESSION, 'pass', { status: 'apply' });
  expect(() => carnet.agents.promote(SESSION, 'pass', { kind: 'review' })).toThrow(
    /needs a target/,
  );
  expect(carnet.agents.get(SESSION, 'pass')?.kind).toBe('handoff');
  expect(() => carnet.agents.promote(SESSION, 'pass', { kind: 'review', target: 'pass' })).toThrow(
    /is the agent being promoted/,
  );
  const id = carnet.agents.require(SESSION, 'pass').id;
  const runId = Number(
    carnet.db
      .prepare(
        `INSERT INTO workflow_runs (session, name, snapshot, step_index, agent_id, status, started_at, updated_at)
         VALUES (?, 'feature', '{}', 0, ?, 'running', ?, ?)`,
      )
      .run(SESSION, id, now, now).lastInsertRowid,
  );
  carnet.db
    .prepare('UPDATE agents SET workflow_run = ?, step_index = 0 WHERE id = ?')
    .run(runId, id);
  expect(
    carnet.agents.promote(SESSION, 'pass', { kind: 'review', target: 'main', stepIndex: 1 }),
  ).toMatchObject({ kind: 'review', target: 'main', stepIndex: 1, workflowRun: 1 });
});

test('an agent whose snapshot cannot be read gets no write', () => {
  const { carnet } = withKinds();
  carnet.agents.start(SESSION, { name: 'digest', task: 't', kind: 'notes' });
  carnet.db.prepare("UPDATE agents SET kind_def = '{}' WHERE name = 'digest'").run();
  expect(writeBy(carnet, 'digest')(`${scratch}/s/r.md`)).toBe(
    'digest has no readable kind definition, so writes stay closed.',
  );
});

test('a promotion resets the target the same way a start does', () => {
  const { carnet } = withKinds();
  carnet.agents.start(SESSION, { name: 'probe', task: 't', kind: 'trace', target: 'main' });
  carnet.agents.update(SESSION, 'probe', { status: 'review' });
  expect(() => carnet.agents.promote(SESSION, 'probe', { kind: 'notes', target: 'main' })).toThrow(
    /takes no target/,
  );
  expect(carnet.agents.promote(SESSION, 'probe', { kind: 'notes' })).toMatchObject({
    kind: 'notes',
    target: null,
  });
});

test('a promotion to another isolated space drops what was kept about the former one', () => {
  const { carnet } = withKinds();
  const former = { baseCommit: 'abc', branch: 'rucher/cart/old' };
  const promote = (name: string, extra: { fork?: true; mission?: string; isolated?: string }) => {
    carnet.agents.start(SESSION, {
      name,
      task: 't',
      kind: 'draft',
      isolatedSpace: `/wt/${name}`,
      providerData: former,
    });
    return carnet.agents.promoteWith(SESSION, name, { kind: 'refactor', ...extra }).agent;
  };
  const moved = { providerData: { baseCommit: 'abc' } };

  expect(promote('stays', { fork: true }).providerData).toEqual(former);
  expect(promote('moves', { fork: true, isolated: '/wt/new' })).toMatchObject({
    ...moved,
    isolatedSpace: '/wt/new',
  });
  expect(promote('replaced', { mission: 'm', isolated: '/wt/other' })).toMatchObject({
    ...moved,
    isolatedSpace: '/wt/other',
  });
});
