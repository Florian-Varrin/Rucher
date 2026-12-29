import { kindBases, kindDirectories, loadKinds, requireKind } from '@rucher/config';
import { rucherPaths } from '@rucher/system';
import { kindDefOf, type RucherError } from '@rucher/protocol';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import { SESSION, tempDirectory, testHome, withSession } from './helpers.ts';

function setup(env = testHome(), definition = tempDirectory('definition-')) {
  const workspace = { definition };
  const [user, own] = kindDirectories(rucherPaths(env).config, workspace);
  const write = (where: 'user' | 'workspace', name: string, text: string) => {
    const directory = (where === 'user' ? user : own)!.path;
    mkdirSync(directory, { recursive: true });
    writeFileSync(join(directory, `${name}.md`), text);
  };
  return { env, workspace, write, load: () => loadKinds(rucherPaths(env).config, workspace) };
}

function problemsOf(kinds: ReturnType<typeof loadKinds>): Record<string, string> {
  return Object.fromEntries(kinds.problems.map((problem) => [problem.name, problem.message]));
}

const kind = (fields: string, body = 'Contract.') => `---\n${fields}\n---\n${body}\n`;

const FULL = `abbr: ck
mode: fork
access: read-only
produces: [report]
supervisor: [read]
then: [inject]`;

test('the built-in kinds load without problems and snapshot whole', () => {
  const kinds = setup().load();
  expect(kinds.problems).toEqual([]);
  expect([...kinds.resolved.keys()]).toEqual([
    'research',
    'plan',
    'implement',
    'review',
    'verify',
    'free',
    'spec-index',
  ]);
  const review = requireKind(kinds, 'review');
  expect(review).toMatchObject({
    name: 'review',
    layer: 'built-in',
    root: 'review',
    abbr: 'rv',
    mode: 'cold',
    access: ['read-only'],
    target: 'required',
    produces: ['findings'],
    supervisor: ['triage'],
  });
  expect(review.contract).toContain('You are a review agent');
  expect(requireKind(kinds, 'research').target).toBe('none');
});

test('a workspace kind extends a built-in, keeps its root and its contract unless it writes one', () => {
  const { write, load } = setup();
  write('workspace', 'security-review', kind('extends: review\nabbr: sr', ''));
  write('user', 'deep-review', kind('extends: review\nabbr: dr', 'Look for races.'));
  const kinds = load();
  expect(kinds.problems).toEqual([]);
  const security = requireKind(kinds, 'security-review');
  expect(security).toMatchObject({ layer: 'workspace', root: 'review', abbr: 'sr', mode: 'cold' });
  expect(security.contract).toContain('You are a review agent');
  expect(requireKind(kinds, 'deep-review').contract).toBe('Look for races.');
  expect(kindBases(kinds, 'security-review')).toEqual(['review']);
  expect(kindBases(kinds, 'review')).toEqual([]);
});

test('a kind with no built-in at the end of its chain has no root', () => {
  const { write, load } = setup();
  write('user', 'notes', kind(FULL));
  expect(requireKind(load(), 'notes').root).toBeUndefined();
});

test('an invalid kind replacing a built-in falls back to the built-in, with the problem kept', () => {
  const { write, load } = setup();
  write('workspace', 'research', kind('mode: sideways'));
  const kinds = load();
  expect(requireKind(kinds, 'research')).toMatchObject({ layer: 'built-in', mode: 'fork' });
  expect(kinds.top.get('research')!.layer).toBe('workspace');
  expect(problemsOf(kinds).research).toContain('mode');
});

test('single-kind constraints are problems', () => {
  const { write, load } = setup();
  write('user', 'bare', kind('abbr: br'));
  write('user', 'writer', kind(FULL.replace('[report]', '[changes]').replace('[read]', '[apply]')));
  write('user', 'applier', kind(FULL.replace('[inject]', '[apply]')));
  write('user', 'waver', kind(FULL.replace('[inject]', '[waves]')));
  write('user', 'asker', kind(FULL.replace('[read]', '[question]')));
  write('user', 'resumer', kind(FULL.replace('[inject]', '[resume source]')));
  write('user', 'looper', kind(FULL.replace('[inject]', '[promote looper]')));
  write('user', 'wide-review', kind('extends: review\nabbr: wr\naccess: [read-only, isolated]'));
  write(
    'user',
    'chooser',
    kind('abbr: ch\nmode: fork\naccess: read-only\nproduces: { declared: [report, changes] }'),
  );
  write('user', 'typo', kind(`${FULL}\nthen: [jump]`));
  write('user', 'loner', kind(FULL.replace('fork', 'cold')));
  const problems = problemsOf(load());
  expect(problems.bare).toBe('mode is required; access is required; produces is required');
  expect(problems.writer).toBe('produces changes needs access isolated only');
  expect(problems.applier).toBe('then apply needs produces changes');
  expect(problems.waver).toBe('then waves needs produces plan');
  expect(problems.asker).toBe('supervisor question needs produces questions');
  expect(problems.resumer).toBe('then resume source needs target: required');
  expect(problems.looper).toBe('then promote looper: a kind never promotes to itself');
  expect(problems['wide-review']).toBe(
    "access isolated is wider than review's (read-only), whose cold agent runs it",
  );
  expect(problems.chooser).toBe('declares changes its read-only access never allows');
  expect(problems.typo).toBeTruthy();
  expect(problems.loner).toBe(
    'mode cold needs a built-in kind in its extends chain, whose cold agent runs it',
  );
});

test('deliver needs a worktree deliverable and a target that takes its level', () => {
  const { write, load } = setup();
  write('user', 'reader', kind(`${FULL}\ndeliver: commit`));
  write('user', 'pusher', kind('extends: implement\nabbr: pu\ndeliver: pr'));
  write(
    'user',
    'shipper',
    kind('extends: implement\nabbr: sh\ndeliver: { level: pr, target: own }'),
  );
  const kinds = load();
  const problems = problemsOf(kinds);
  expect(problems.reader).toBe('deliver needs produces changes');
  expect(problems.pusher).toBe(
    'deliver: level pr needs target task or own: nothing pushes the main branch',
  );
  expect(requireKind(kinds, 'shipper').deliver).toEqual({ level: 'pr', target: 'own' });
  expect(requireKind(kinds, 'implement').deliver).toEqual({ level: 'apply', target: 'main' });
});

test('a kind never extends one with an open deliverable', () => {
  const { write, load } = setup();
  write(
    'user',
    'open',
    kind('abbr: op\nmode: fork\naccess: read-only\nproduces: { declared: all }'),
  );
  write('user', 'narrow', kind('extends: open\nabbr: na'));
  const kinds = load();
  expect(kinds.resolved.has('open')).toBe(true);
  expect(problemsOf(kinds).narrow).toBe(
    'extends open, whose open deliverable is no base for another kind',
  );
});

test('promote and spawn need an existing kind, and spawns never cycle without a gesture', () => {
  const { write, load } = setup();
  const silent = (then: string) =>
    kind(
      `abbr: sx\nmode: fork\naccess: read-only\nproduces: [report]\nsupervisor: []\nthen: [${then}]`,
    );
  write('user', 'ping', silent('spawn pong'));
  write('user', 'pong', silent('spawn ping'));
  write('user', 'echo', kind(FULL.replace('[inject]', '[spawn ping]')));
  write('user', 'lost', kind(FULL.replace('[inject]', '[promote nowhere]')));
  const kinds = load();
  const problems = problemsOf(kinds);
  expect(problems.lost).toBe('then promote nowhere: no kind named nowhere');
  expect(problems.ping).toBe('spawn cycle with no supervisor gesture: ping → pong → ping');
  expect(problems.pong).toBe('spawn cycle with no supervisor gesture: pong → ping → pong');
  // Its target went away, so it goes too.
  expect(problems.echo).toBe('then spawn ping: no kind named ping');
  expect(kinds.resolved.has('echo')).toBe(false);
});

test('an unknown kind names the known ones; an invalid one gives its problem', () => {
  const { write, load } = setup();
  write('user', 'broken', kind('mode: sideways'));
  const kinds = load();
  const message = (name: string) => {
    try {
      requireKind(kinds, name);
      return undefined;
    } catch (error) {
      return (error as RucherError).message;
    }
  };
  expect(message('audit')).toBe(
    'No kind named audit: research, plan, implement, review, verify, free, spec-index',
  );
  expect(message('broken')).toMatch(/^kind broken \(.*broken\.md\): /);
});

test('an agent snapshots its kind at start and again at each promotion', () => {
  const { carnet } = withSession();
  const { write } = setup(carnet.env, carnet.workspace!.definition);
  write('user', 'research', kind('extends: research', 'Answer in French.'));
  const started = carnet.agents.start(SESSION, { name: 'cache', task: 't', kind: 'research' });
  expect(kindDefOf(started)).toMatchObject({
    name: 'research',
    layer: 'user',
    contract: 'Answer in French.',
  });
  const promoted = carnet.agents.promote(SESSION, 'cache', { kind: 'plan' });
  expect(kindDefOf(promoted)).toMatchObject({ name: 'plan', layer: 'built-in' });
  expect(carnet.agents.kindHistory(promoted.id).map((step) => step.kindDef?.layer)).toEqual([
    'user',
    'built-in',
  ]);
});

test('a snapshot that does not parse is an error, never a guess', () => {
  expect(() => kindDefOf({ name: 'cache', kindDef: { name: 'research' } })).toThrow(
    'cache has no readable kind definition',
  );
});
