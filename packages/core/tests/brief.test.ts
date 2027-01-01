import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import type { Carnet } from '../src/index.ts';
import { SESSION, withSession } from './helpers.ts';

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
