import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import { pendingItems, pendingList } from '../src/pending.ts';
import { SESSION, withSession } from './helpers.ts';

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
