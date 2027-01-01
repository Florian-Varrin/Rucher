import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, test } from 'vite-plus/test';
import type { Agent, FindingDecision } from '@rucher/carnet';
import type { Carnet } from '../src/index.ts';
import { builtInDef, SESSION, withSession } from './helpers.ts';

function finished(
  carnet: Carnet,
  root: string,
  name: string,
  kind: 'research' | 'plan',
  body: string,
) {
  carnet.agents.start(SESSION, { name, task: `t ${name}`, kind });
  const reportPath = join(root, `${name}.md`);
  writeFileSync(reportPath, body);
  carnet.agents.finish(SESSION, name, { reportPath, hasQuestions: false });
  return carnet.agents.require(SESSION, name);
}

test('a cold brief: mission, documents by path, extracts inlined', () => {
  const { carnet, root } = withSession();
  const spec = join(root, 'spec.md');
  writeFileSync(spec, '# Cache spec\n\nlong body\n');
  carnet.references.add(SESSION, spec);
  const ticket = join(root, 'ticket.md');
  writeFileSync(ticket, '# Ticket 42\n');
  finished(
    carnet,
    root,
    'auth',
    'research',
    '# auth\n\n## For the main\n\ncookies only\n\n## Findings\n\nx',
  );
  finished(carnet, root, 'ring', 'plan', '# ring\n\n## Plan\n\n1. hash ring\n');
  carnet.agents.start(SESSION, {
    name: 'cache',
    task: 'cache research',
    kind: 'research',
    context: 'cold',
    mission: 'Find how to shard the cache.\nReturn two options.',
    attachments: carnet.agents.resolveAttachments(SESSION, [
      { type: 'doc', path: ticket },
      { type: 'for_main', agent: 'auth' },
      { type: 'deliverable', agent: 'ring', section: 'plan' },
      { type: 'deliverable', agent: 'auth', section: 'report' },
    ]),
  });
  const brief = carnet.brief(SESSION, 'cache');
  expect(brief.mission).toBe('Find how to shard the cache.\nReturn two options.');
  expect(brief.parts.map((part) => [part.type, part.title])).toEqual([
    ['reference', 'Cache spec'],
    ['reference', 'Ticket 42'],
    ['for_main', 'For the main, from auth'],
    ['deliverable', 'Plan of ring'],
    ['deliverable', 'Report of auth'],
  ]);
  const [specPart, , forMain, plan, report] = brief.parts;
  expect(specPart).toMatchObject({ path: spec, bytes: 24 });
  expect(specPart?.text).toBeUndefined();
  expect(forMain?.text).toBe('cookies only');
  expect(plan?.text).toContain('1. hash ring');
  expect(report?.text).toBeUndefined();
  expect(report?.path).toBe(join(root, 'auth.md'));
});

test('a fork gets what was attached, and what no longer resolves is flagged', () => {
  const { carnet, root } = withSession();
  const ticket = join(root, 'ticket.md');
  writeFileSync(ticket, '# Ticket\n');
  finished(carnet, root, 'auth', 'research', '# auth\n\nno section\n');
  carnet.agents.start(SESSION, {
    name: 'fix',
    task: 'fix it',
    kind: 'plan',
    context: 'fork',
    attachments: carnet.agents.resolveAttachments(SESSION, [
      { type: 'doc', path: ticket },
      { type: 'for_main', agent: 'auth' },
    ]),
  });
  rmSync(ticket);
  const brief = carnet.brief(SESSION, 'fix');
  expect(brief.mission).toBeNull();
  expect(brief.parts).toEqual([
    { type: 'reference', title: 'Ticket', path: ticket, bytes: null, missing: true },
    { type: 'for_main', title: 'For the main, from auth', missing: true },
  ]);
});

test('attachments keep the agent they named, even when the name is reused', () => {
  const { carnet, root } = withSession();
  finished(carnet, root, 'auth', 'research', '## For the main\n\nfirst\n');
  carnet.agents.start(SESSION, {
    name: 'next',
    task: 't',
    kind: 'plan',
    attachments: carnet.agents.resolveAttachments(SESSION, [{ type: 'for_main', agent: 'auth' }]),
  });
  carnet.agents.close(SESSION, 'auth', { type: 'injected' });
  carnet.agents.start(SESSION, { name: 'auth', task: 'again', kind: 'research' });
  expect(carnet.brief(SESSION, 'next').parts[0]?.text).toBe('first');
});

test('attachments are checked at start, and the first read of a brief is logged once', () => {
  const { carnet, root } = withSession();
  expect(() =>
    carnet.agents.resolveAttachments(SESSION, [{ type: 'doc', path: join(root, 'none.md') }]),
  ).toThrow('No file');
  expect(() => carnet.agents.resolveAttachments(SESSION, [{ type: 'ref', id: 99 }])).toThrow(
    'No reference 99',
  );
  carnet.agents.start(SESSION, { name: 'cache', task: 't', kind: 'research', mission: 'm' });
  carnet.brief(SESSION, 'cache');
  carnet.brief(SESSION, 'cache');
  const briefed = carnet.events.read(SESSION, 50).filter((event) => event.type === 'briefed');
  expect(briefed).toHaveLength(1);
  expect(briefed[0]?.payload).toEqual({ parts: [] });
});

test('a failed start keeps no reference row from its doc attachments', () => {
  const { carnet, root } = withSession();
  const doc = join(root, 'spec.md');
  writeFileSync(doc, '# Spec\n');
  carnet.agents.start(SESSION, { name: 'cache', task: 't', kind: 'research', mission: 'm' });
  expect(() =>
    carnet.agents.startWith(SESSION, { name: 'cache', task: 't', kind: 'research', mission: 'm' }, [
      { type: 'doc', path: doc },
    ]),
  ).toThrow('already open');
  expect(carnet.db.prepare('SELECT COUNT(*) AS n FROM reference_docs').get()).toEqual({ n: 0 });
});

test('a brief says which branch the job works on', () => {
  const { carnet } = withSession();
  const job = carnet.jobs.open(SESSION, 'Cart').id;
  carnet.agents.start(SESSION, { name: 'look', task: 't', kind: 'review', target: 'main', job });
  carnet.jobs.update(SESSION, job, { destination: { name: 'feature/cart', starts: {} } });
  const parts = carnet.brief(SESSION, 'look').parts;
  expect(parts.find((part) => part.type === 'workplace')?.text).toContain(
    'The job works on branch feature/cart',
  );
  expect(parts.find((part) => part.type === 'target')?.text).toContain(
    "the uncommitted changes: run git in the folder of the job's destination",
  );
});

test('a range reviewed in a job with a destination names where to run git', () => {
  const { carnet } = withSession();
  const job = carnet.jobs.open(SESSION, 'Cart').id;
  const target = 'main:HEAD~1..HEAD';
  carnet.agents.start(SESSION, { name: 'look', task: 't', kind: 'review', target, job });
  carnet.jobs.update(SESSION, job, { destination: { name: 'feature/cart', starts: {} } });
  const part = carnet.brief(SESSION, 'look').parts.find((one) => one.type === 'target');
  expect(part?.text).toContain('commits HEAD~1..HEAD: run git in the folder');
});

type FrozenSteps = Parameters<Carnet['steps']['setPlan']>[3];

const brief = { goal: 'g', why: 'w', done: 'd' };

describe('what the brief of a verify says already ran', () => {
  let carnet: Carnet;
  let root: string;
  let repo: string;

  const git = (cwd: string, ...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], {
      cwd,
      encoding: 'utf8',
    }).trim();

  beforeEach(() => {
    ({ carnet, root } = withSession());
    repo = join(root, 'api');
    git(repo, 'init', '-q', '-b', 'main');
    writeFileSync(join(repo, 'cart.txt'), 'cart\n');
    git(repo, 'add', 'cart.txt');
    git(repo, 'commit', '-q', '-m', 'init');
  });

  function agent(name: string, kind: 'verify' | 'implement', job?: number) {
    const worktree = join(root, 'worktrees', name);
    git(repo, 'worktree', 'add', '-q', '-b', `rucher/${name}`, worktree);
    carnet.agents.create(SESSION, {
      name,
      task: 't',
      kind,
      mission: 'Check the cart',
      isolated: worktree,
      baseCommit: git(repo, 'rev-parse', 'HEAD'),
      job,
    });
    return carnet.agents.require(SESSION, name);
  }

  function ran(
    command: string,
    exitCode: number | null,
    { by, code, folder }: { by: Agent; code?: string; folder?: string },
  ) {
    const id = carnet.loadJournal.askCommand({
      session: SESSION,
      agent: by.id,
      agentName: by.name,
      command,
      points: 2,
      folder: folder ?? by.isolatedSpace,
    });
    carnet.loadJournal.startCommand(id);
    carnet.loadJournal.endCommand(id, { exitCode, usage: null });
    carnet.loadJournal.setCommandCode(id, code ?? git(repo, 'rev-parse', 'HEAD^{tree}'));
  }

  const part = (name: string, title: string) =>
    carnet.brief(SESSION, name).parts.find((one) => one.title === title)?.text;
  const alreadyRun = (name: string) => part(name, 'Already run on this code');
  const earlierChecks = (name: string) => part(name, 'Earlier checks of this job');

  function handIn(name: string) {
    const reportPath = join(root, `${name}.md`);
    writeFileSync(reportPath, '## Ran\n\n- tests: pass\n');
    carnet.agents.finishWith(SESSION, name, { reportPath });
    return carnet.agents.require(SESSION, name).reportPath;
  }

  test('a suite passed on the same code, and one that failed, with folder, agent and time', () => {
    const author = agent('cart', 'implement');
    const folder = join(author.isolatedSpace!, 'server');
    mkdirSync(folder);
    ran('pnpm run test', 0, { by: author, folder });
    ran('pnpm run build', 1, { by: author });
    agent('check', 'verify');
    const lines = alreadyRun('check')!.split('\n').slice(1);
    expect(lines).toEqual([
      expect.stringMatching(
        /^- `pnpm run test` in `server`: passed · cart · \d{4}-\d\d-\d\d \d\d:\d\d$/,
      ),
      expect.stringContaining('- `pnpm run build` in `.`: failed · cart · '),
    ]);
  });

  test('nothing for other code, for a stopped command or with no record', () => {
    const author = agent('cart', 'implement');
    agent('check', 'verify');
    expect(alreadyRun('check')).toBeUndefined();
    ran('pnpm run test', 0, { by: author, code: '0'.repeat(40) });
    ran('pnpm run build', null, { by: author });
    expect(alreadyRun('check')).toBeUndefined();
  });

  test('only a verify is told', () => {
    const author = agent('cart', 'implement');
    ran('pnpm run test', 0, { by: author });
    agent('other', 'implement');
    expect(alreadyRun('other')).toBeUndefined();
  });

  test('a first verify has no earlier check', () => {
    const job = carnet.jobs.open(SESSION, 'Cart').id;
    agent('check', 'verify', job);
    expect(earlierChecks('check')).toBeUndefined();
  });

  test('a base given as a branch name, which may have moved, gives no code', () => {
    const author = agent('cart', 'implement');
    const worktree = join(root, 'worktrees', 'check');
    git(repo, 'worktree', 'add', '-q', '-b', 'rucher/check', worktree);
    carnet.agents.create(SESSION, {
      name: 'check',
      task: 't',
      kind: 'verify',
      mission: 'Check the cart',
      isolated: worktree,
      baseCommit: 'main',
    });
    writeFileSync(join(repo, 'cart.txt'), 'more\n');
    git(repo, 'commit', '-q', '-am', 'more');
    ran('pnpm run test', 0, { by: author });
    expect(alreadyRun('check')).toBeUndefined();
  });

  // A step whose former verifies each took their findings through these decisions.
  function restarted(checks: Record<string, FindingDecision[][]>) {
    const job = carnet.jobs.open(SESSION, 'Cart').id;
    const written = { id: 'v', title: 'check', kind: 'verify', deps: [], brief };
    const frozen = { step: written, written, kindDef: builtInDef('verify') };
    carnet.steps.setPlan(SESSION, job, -job, [frozen] as unknown as FrozenSteps);
    const bind = (name: string) => carnet.steps.bind(job, 'v', agent(name, 'verify', job).id);
    for (const [name, findings] of Object.entries(checks)) {
      bind(name);
      const reportPath = join(root, `${name}.md`);
      writeFileSync(reportPath, '## Ran\n');
      carnet.agents.finishWith(SESSION, name, {
        reportPath,
        findings: findings.map((_, index) => ({
          severity: 'to_fix',
          text: `${name} point ${index + 1}`,
        })),
      });
      findings.forEach((decisions, index) => {
        for (const decision of decisions) {
          const spawn = decision === 'spawned' ? { agent: 'mender', kind: 'implement' } : {};
          const input = { n: index + 1, decision, ...spawn };
          carnet.findings.decide(SESSION, name, [input], true);
          carnet.findings.deliverSent(SESSION, name);
        }
      });
      carnet.steps.rerun(SESSION, job, 'v');
    }
    bind('last');
    return earlierChecks('last')!;
  }
  test('a verify started again lists all that was fixed, sent back or spawned', () => {
    const told = restarted({
      check: [
        ['sent', 'fixed'],
        ['spawned', 'fixed'],
      ],
    });
    expect(told).toContain('Check only these points:');
    expect(told).toContain('check point 1');
    expect(told).toContain('check point 2');
  });

  test('no limit while the latest former verify has a finding unsettled', () => {
    const told = restarted({ check: [['sent', 'fixed']], again: [['sent']] });
    expect(told).toContain('- report of again: ');
    expect(told).not.toContain('Check only these points');
  });

  test('the final verify reads the report of the wave one, and has nothing to limit it to', () => {
    const job = carnet.jobs.open(SESSION, 'Cart').id;
    agent('wave', 'verify', job);
    const report = handIn('wave');
    agent('final', 'verify', job);
    expect(earlierChecks('final')).toBe(`- report of wave: ${report}`);
    expect(earlierChecks('wave')).toBeUndefined();
  });
});
