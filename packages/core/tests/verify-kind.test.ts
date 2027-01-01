import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { kindDirectories, loadKinds, requireKind } from '@rucher/config';
import { rucherPaths } from '@rucher/system';
import { beforeEach, describe, expect, test } from 'vite-plus/test';
import type { Carnet, FinishWithInput } from '../src/index.ts';
import { checkPlan } from '../src/plan-check.ts';
import { SESSION, tempDirectory, testHome, withSession } from './helpers.ts';

describe('the verify kind', () => {
  function kinds(files: Record<string, string> = {}) {
    const env = testHome();
    const workspace = { definition: tempDirectory('definition-') };
    const folder = kindDirectories(rucherPaths(env).config, workspace)[0]!.path;
    mkdirSync(folder, { recursive: true });
    for (const [name, text] of Object.entries(files)) {
      writeFileSync(join(folder, `${name}.md`), `---\n${text}\n---\nMine.\n`);
    }
    return loadKinds(rucherPaths(env).config, workspace);
  }

  test('is cold, isolated, level 3, under a tag of its own', () => {
    const loaded = kinds();
    expect(requireKind(loaded, 'verify')).toMatchObject({
      root: 'verify',
      mode: 'cold',
      access: ['isolated'],
      level: 3,
      deliver: { level: 'apply', target: 'main' },
      produces: ['report', 'findings', 'changes'],
    });
    const tags = [...loaded.resolved.values()].map((kind) => kind.value.abbr);
    expect(new Set(tags).size).toBe(tags.length);
  });

  test("leaves a user's own kind of that name as it was", () => {
    const loaded = kinds({
      verify:
        'abbr: ck\nmode: fork\naccess: read-only\nproduces: [report]\nsupervisor: [read]\nthen: [inject]',
    });
    expect(loaded.problems).toEqual([]);
    const own = requireKind(loaded, 'verify');
    expect(own).toMatchObject({ layer: 'user', abbr: 'ck', access: ['read-only'] });
    expect(own.root).toBeUndefined();
    expect(own.level).toBeUndefined();
    expect(requireKind(loaded, 'implement').level).toBeUndefined();
  });

  test("is extended by a user's kind, which keeps its level and contract", () => {
    const loaded = kinds({ verify: 'extends: verify\nabbr: vx' });
    expect(requireKind(loaded, 'verify')).toMatchObject({ root: 'verify', level: 3, abbr: 'vx' });
  });
});

describe('how a verification ends', () => {
  let carnet: Carnet;
  let root: string;
  let worktree: string;

  const git = (cwd: string, ...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], {
      cwd,
      encoding: 'utf8',
    }).trim();

  beforeEach(() => {
    ({ carnet, root } = withSession());
    const repo = join(root, 'api');
    git(repo, 'init', '-q', '-b', 'main');
    writeFileSync(join(repo, 'a.txt'), 'a\n');
    git(repo, 'add', 'a.txt');
    git(repo, 'commit', '-q', '-m', 'init');
    worktree = join(root, 'worktrees', 'check');
    git(repo, 'worktree', 'add', '-q', '-b', 'rucher/check', worktree);
    carnet.agents.create(SESSION, {
      name: 'check',
      task: 't',
      kind: 'verify',
      mission: 'Check the cart',
      isolated: worktree,
      baseCommit: git(repo, 'rev-parse', 'HEAD'),
    });
  });

  const agent = () => carnet.agents.require(SESSION, 'check');
  const change = () => writeFileSync(join(worktree, 'a.txt'), 'b\n');
  const finding = { severity: 'to_fix' as const, text: 'The cart loses its items' };

  function done(input: Partial<FinishWithInput> = {}) {
    const reportPath = join(root, 'check-scratch.md');
    writeFileSync(reportPath, '## Ran\n\n- tests: pass\n');
    return carnet.agents.finishWith(SESSION, 'check', { reportPath, ...input });
  }

  const ignore = () =>
    carnet.findings.decideAndClose(SESSION, 'check', [
      { n: 1, decision: 'ignored', reason: 'known' },
    ]);

  test('takes level 3', () => {
    expect(agent().level).toBe(3);
  });

  test('with nothing to triage or apply, it closes by itself', () => {
    done();
    expect(agent().status).toBe('closed');
  });

  test('with changes alone, they wait to be applied', () => {
    change();
    done();
    expect(agent().status).toBe('apply');
  });

  test('with findings alone, triaging them closes it', () => {
    done({ findings: [finding] });
    expect(agent().status).toBe('review');
    expect(carnet.status.agent(agent()).action).toBe('triage');
    expect(ignore().outcome).toBe('closed');
  });

  test('with both, the triage comes first and leaves the changes to apply', () => {
    change();
    done({ findings: [finding] });
    expect(carnet.status.agent(agent()).action).toBe('triage');
    expect(ignore()).toMatchObject({ outcome: 'deferred', applies: true });
    expect(agent().status).toBe('apply');
    expect(carnet.status.agent(agent()).action).toBe('apply');
  });
});

describe('a plan with a verify step', () => {
  const step = (id: string, kind: string, deps: string[] = []) =>
    `  - { id: ${id}, title: t, kind: ${kind}, deps: [${deps.join(', ')}], brief: { goal: g, why: w, done: d } }`;
  const problems = (...steps: string[]) => {
    const { carnet } = withSession();
    const content = ['```yaml', 'steps:', ...steps, '```'].join('\n');
    return (checkPlan(carnet, SESSION, content).problems ?? []).map(
      ({ step: id, field, message, fix }) => `${id} ${field}: ${message}. ${fix}`,
    );
  };

  test('makes what builds on the verified work wait for the verify', () => {
    expect(
      problems(
        step('migrate', 'implement'),
        step('check', 'verify', ['migrate']),
        step('next', 'implement', ['migrate']),
        step('later', 'implement', ['next']),
      ),
    ).toEqual(
      ['next', 'later'].map(
        (id) =>
          `${id} deps: comes after the verify check and does not wait for it. add check to its deps, or write it above check for it to check`,
      ),
    );
  });

  test('accepts a chain of single steps whose suite is left to the last verify', () => {
    expect(
      problems(
        step('shape', 'implement'),
        step('migrate', 'implement', ['shape']),
        step('check', 'verify', ['migrate']),
        step('api', 'implement', ['migrate', 'check']),
        step('client', 'implement', ['api']),
        step('suite', 'verify', ['shape', 'migrate', 'api', 'client', 'check']),
      ),
    ).toEqual([]);
  });

  test('leaves alone what runs beside it, is written above it or waits for it', () => {
    expect(
      problems(
        step('migrate', 'implement'),
        step('above', 'implement', ['migrate']),
        step('check', 'verify', ['migrate']),
        step('beside', 'implement'),
        step('next', 'implement', ['migrate', 'check']),
        step('last', 'implement', ['next']),
      ),
    ).toEqual([]);
  });
});
