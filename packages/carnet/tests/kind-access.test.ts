import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import {
  agentMode,
  type CarnetError,
  kindDirectories,
  requireKind,
  sandboxesDirectory,
  stepAgent,
  subagentVerdict,
} from '../src/index.ts';
import { denyReason } from '../src/guard.ts';
import { guardMainLaunch } from './guard-helpers.ts';
import { SESSION, withSession } from './helpers.ts';

const scratch = '/tmp/claude-1000';

const KINDS: Record<string, string> = {
  notes:
    'abbr: nt\nmode: fork\naccess: read-only\nproduces: [report]\nsupervisor: [read]\nthen: [inject]',
  refactor: 'extends: implement\nabbr: rf',
  'security-review': 'extends: review\nabbr: sr',
  design: 'extends: plan\nabbr: ds',
  scout: 'extends: research\nabbr: sc\nthen: [inject, promote plan]',
};

function withKinds() {
  const made = withSession();
  const directory = kindDirectories(made.carnet.env, made.carnet.workspace).at(-1)!.path;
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
    return (error as CarnetError).code;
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
  carnet.agents.start(SESSION, { name: 'tidy', task: 't', kind: 'refactor', worktree: '/wt/tidy' });
  const digest = writeBy(carnet, 'digest');
  expect(digest(`${scratch}/s/r.md`)).toBeUndefined();
  expect(digest('/repo/a.ts')).toContain('the notes contract is read-only');
  const tidy = writeBy(carnet, 'tidy');
  expect(tidy('/wt/tidy/a.ts')).toBeUndefined();
  expect(tidy('/repo/a.ts')).toContain('limits writes to its worktree /wt/tidy');
});

test('a worktree needs worktree access, a sandbox read-only access, review included', () => {
  const { carnet } = withKinds();
  const sandboxes = sandboxesDirectory(carnet.requireWorkspace());
  expect(
    codeOf(() =>
      carnet.agents.start(SESSION, { name: 'digest', task: 't', kind: 'notes', worktree: '/wt' }),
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
  carnet.agents.start(SESSION, { name: 'tidy', task: 't', kind: 'refactor', worktree: '/wt/tidy' });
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
    carnet.agents.promote(SESSION, 'map', { kind: 'plan', worktree: '/wt/map' }),
  ).toThrow('A plan agent is read-only and takes no worktree');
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

test('an agent whose snapshot cannot be read gets no write', () => {
  const { carnet } = withKinds();
  carnet.agents.start(SESSION, { name: 'digest', task: 't', kind: 'notes' });
  carnet.db.prepare("UPDATE agents SET kind_def = '{}' WHERE name = 'digest'").run();
  expect(writeBy(carnet, 'digest')(`${scratch}/s/r.md`)).toBe(
    'digest has no readable kind definition, so writes stay closed.',
  );
});
