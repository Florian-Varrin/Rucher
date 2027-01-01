import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, test } from 'vite-plus/test';
import { databasePath } from '@rucher/system';
import {
  soon,
  implement,
  verify,
  after,
  big,
  boot,
  verified,
  type Verified,
  heldSteps,
  found,
} from './verify-step-fixture.ts';

test('an implement above the soft threshold is compacted before a verify round', async () => {
  const s = await verified([implement('s1', 'alpha'), verify('v', ['s1'])], ['alpha']);
  s.host.harness.live = {
    turnTokens: 0,
    context: { tokens: 250_000, compactAt: 367_000, window: 400_000, autoCompact: true },
  };
  await s.handIn('check', { findings: [big('send back')] });
  await s.call('review_decide', {
    name: 'check',
    decisions: [{ n: 1, decision: 'sent', agent: 'alpha' }],
  });
  await expect.poll(() => s.told('alpha').length, soon).toBe(1);
  const woken = s.runnersOf('alpha').at(-1)!;
  expect(woken.compactions).toBe(1);
});

test('a finding that names no implement waits for whoever leads the job', async () => {
  const s = await verified([implement('s1', 'alpha'), verify('v', ['s1'])], ['alpha']);
  await s.handIn('check', { findings: [big('send back')] });
  const decide = (extra: object) =>
    s.call('review_decide', { name: 'check', decisions: [{ n: 1, decision: 'sent', ...extra }] });
  expect(await decide({})).toContain('names no implement');
  expect(await decide({ agent: 'nobody' })).toContain('No work of step or agent nobody');
  await decide({ agent: 'alpha' });
  await expect.poll(() => s.told('alpha').length, soon).toBe(1);
});

test('a server stopped in the middle of a round goes on with it, sending nothing twice', async () => {
  const s = await verified([implement('s1', 'alpha'), verify('v', ['s1'])], ['alpha']);
  await s.handIn('check', { findings: [big('send back s1')] });
  await expect.poll(() => s.told('alpha').length, soon).toBe(1);
  await s.restart();
  expect(s.told('alpha')).toHaveLength(1);
  expect(s.rows("SELECT * FROM events WHERE type = 'round_sent'")).toHaveLength(1);
  await s.client().request('agent.resume', { session: s.id, agents: ['alpha'] });
  await s.rework('alpha', 'fixed');
  await s.again(2);
  expect(s.rows("SELECT * FROM events WHERE type = 'round_sent'")).toHaveLength(1);
});

// What the implement is told, taken by its conversation or not.
const booting = (s: Awaited<ReturnType<typeof verified>>) =>
  s.runnersOf('alpha').filter((runner) => runner.booting).length;

test('a server stopped before the implement took its round sends it again, once', async () => {
  const s = await verified([implement('s1', 'alpha'), verify('v', ['s1'])], ['alpha']);
  s.host.harness.slowBoot = true;
  for (const runner of s.runnersOf('alpha')) runner.booting = [];
  await s.handIn('check', { findings: [big('send back s1')] });
  await expect.poll(() => s.told('alpha').length, soon).toBe(1);
  expect(booting(s)).toBeGreaterThan(0);
  expect(s.rows("SELECT * FROM events WHERE type = 'told'")).toHaveLength(0);
  s.host.harness.slowBoot = false;
  await s.restart();
  await expect.poll(() => s.told('alpha').length, soon).toBe(2);
  await expect.poll(() => s.rows("SELECT * FROM events WHERE type = 'told'").length, soon).toBe(1);
  await s.restart();
  expect(s.told('alpha')).toHaveLength(2);
  expect(s.rows("SELECT * FROM events WHERE type = 'round_sent'")).toHaveLength(1);
});

test('a server stopped in the turn that took the round does not send it again', async () => {
  const s = await verified([implement('s1', 'alpha'), verify('v', ['s1'])], ['alpha']);
  const endless = (runner: ReturnType<typeof s.runnersOf>[number]) => {
    (runner as unknown as { reply: () => void }).reply = () => undefined;
    return runner;
  };
  s.runnersOf('alpha').forEach(endless);
  const resume = s.host.harness.resume.bind(s.host.harness);
  s.host.harness.resume = (id, opts) => endless(resume(id, opts) as never);
  await s.handIn('check', { findings: [big('send back s1')] });
  await expect.poll(() => s.rows("SELECT * FROM events WHERE type = 'told'").length, soon).toBe(1);
  await s.restart();
  expect(s.told('alpha')).toHaveLength(1);
});

test('an implement closed without its rework is told to the lead, once', async () => {
  const s = await verified([implement('s1', 'alpha'), verify('v', ['s1'])], ['alpha']);
  await s.handIn('check', { findings: [big('send back s1')] });
  await expect.poll(() => s.told('alpha').length, soon).toBe(1);
  await s.call('agent_drop', { name: 'alpha' }, 'main');
  await expect.poll(s.held, soon).toHaveLength(1);
  expect(s.held()[0]).toContain('alpha closed without its rework for finding 1 applied.');
  expect(s.held()[0]).toContain('review_decide and override');
  await s.say('hello');
  expect(s.held()).toHaveLength(1);
  await s.call('review_decide', {
    name: 'check',
    decisions: [{ n: 1, decision: 'ignored', reason: 'given up' }],
    override: true,
  });
  await expect.poll(() => s.state('v'), soon).not.toBe('running');
});

test('a spawned finding whose work is applied is told to the lead, once', async () => {
  const s = await verified(
    [implement('s1', 'alpha'), verify('v', ['s1']), after(['v'])],
    ['alpha'],
  );
  await s.handIn('check', { findings: [big('implement')] });
  await s.call('review_decide', {
    name: 'check',
    decisions: [{ n: 1, decision: 'spawned', agent: 'mender', kind: 'implement' }],
  });
  await s.call(
    'agent_create',
    {
      name: 'mender',
      kind: 'implement',
      job: 1,
      mission: 'Mend it',
      task: 'Mend it',
      attachments: [{ type: 'findings', review: 'check', n: [1] }],
    },
    'main',
  );
  await s.change('mender');
  const done = () => s.held().filter((text) => text.includes('The work of'));
  expect(done()).toHaveLength(0);
  await s.applied('mender');
  await expect.poll(done, soon).toHaveLength(1);
  expect(done()[0]).toContain('The work of mender, spawned for finding 1, is in.');
  expect(s.agent('omega')).toBeUndefined();
  await s.call('review_decide', {
    name: 'check',
    decisions: [{ n: 1, decision: 'fixed' }],
    override: true,
  });
  await s.atWork('omega');
});

test('a round that is refused leaves those of the other verifies', async () => {
  const s = await verified(
    [
      implement('s1', 'alpha'),
      implement('s2', 'bravo'),
      verify('v', ['s1']),
      { ...verify('w', ['s2']), title: 'other' },
    ],
    ['alpha', 'bravo'],
  );
  await s.atWork('other');
  writeFileSync(join(s.agent('check').isolated_space, 'small.txt'), 'small\n');
  await s.handIn('check', { findings: [big('send back s1')] });
  await expect.poll(() => s.agent('check').status, soon).toBe('apply');
  s.rows("UPDATE review_findings SET spawn_name = 'nowhere' WHERE spawn_name = 's1'");
  await s.applied('check');
  await s.handIn('other', { findings: [big('send back s2')] });
  await expect.poll(() => s.told('bravo').length, soon).toBe(1);
  expect(s.told('alpha')).toHaveLength(0);
  await s.say('hello');
  expect(s.held()).toHaveLength(1);
});

const slowToRead = (s: Verified) => {
  s.host.harness.slowBoot = true;
  for (const runner of s.runnersOf('alpha')) runner.booting = [];
};

test('an agent continued over steps is sent again what a step of its own was sent', async () => {
  const s = await boot();
  await s.start([
    { ...implement('s1', 'alpha'), kind: 'research' },
    { ...implement('s2', 'alpha again', ['s1']), continue: 's1' },
    verify('v', ['s2']),
  ]);
  await s.atWork('alpha');
  await s.handIn('alpha');
  const accepting = async () =>
    (await s.pending()).find((item) => item.options.some((one) => one.id === 'step:accept'));
  await expect.poll(accepting, soon).toBeDefined();
  await s.client().request('pending.reply', {
    session: s.id,
    item: (await accepting())!.id,
    option: 'step:accept',
  });
  await expect
    .poll(() => s.rows("SELECT id FROM job_steps WHERE id = 's2' AND agent_id IS NOT NULL"), soon)
    .toHaveLength(1);
  await s.change('alpha');
  await s.applied('alpha');
  await s.atWork('check');
  s.host.harness.slowBoot = true;
  for (const runner of s.runnersOf('alpha')) runner.booting = [];
  // The first step of the two it did.
  await s.handIn('check', { findings: [big('send back s1')] });
  const told = () => s.sent('alpha').filter((text) => text.includes('findings of'));
  await expect.poll(() => told().length, soon).toBe(1);
  s.host.harness.slowBoot = false;
  await s.restart();
  await expect.poll(() => told().length, soon).toBe(2);
});

test('two verifies of one implement each keep their own round until it is read', async () => {
  const s = await verified(
    [
      implement('s1', 'alpha'),
      implement('s2', 'bravo'),
      verify('v', ['s1']),
      { ...verify('w', ['s2']), title: 'other' },
    ],
    ['alpha', 'bravo'],
  );
  await s.atWork('other');
  slowToRead(s);
  await found(s, 'send back s1');
  await s.handIn('other', { findings: [big('send back s1', 'worse')] });
  const rounds = () => s.rows("SELECT * FROM events WHERE type = 'round_sent'").length;
  await expect.poll(rounds, soon).toBe(2);
  s.host.harness.slowBoot = false;
  await s.restart();
  await expect
    .poll(() => s.sent('alpha').filter((text) => text.includes('worse')).length, soon)
    .toBe(2);
});

test('a round kept behind a message of yours is sent once, and your words stay', async () => {
  const s = await verified(heldSteps, ['alpha']);
  slowToRead(s);
  await found(s, 'send back s1');
  const told = () => s.sent('alpha').filter((text) => text.includes('findings of'));
  await expect.poll(() => told().length, soon).toBe(1);
  // Words the round holds too, kept ahead of it.
  const db = new DatabaseSync(databasePath(s.host.env), { timeout: 5_000 });
  db.exec('UPDATE agent_messages SET seq = seq + 1000');
  db.exec(
    `INSERT INTO agent_messages (seq, agent_id, id, entry)
     SELECT 1, id, 'said', '{"input":{"id":"said","text":"findings of"}}'
     FROM agents WHERE name = 'alpha'`,
  );
  db.close();
  s.host.harness.slowBoot = false;
  await s.restart();
  await expect.poll(() => s.sent('alpha').filter((text) => text === 'findings of').length).toBe(1);
  await expect.poll(() => s.rows('SELECT * FROM agent_messages').length, soon).toBe(0);
  expect(told().filter((text) => text !== 'findings of')).toHaveLength(2);
});

test('a verify started again after a fix is told to check only what was sent back', async () => {
  const s = await verified([implement('s1', 'alpha'), verify('v', ['s1'])], ['alpha']);
  expect(s.sent('check').join('\n')).not.toContain('## Earlier checks of this job');
  await s.handIn('check', { findings: [big('send back s1', 'the total is wrong')] });
  await expect.poll(() => s.told('alpha').length, soon).toBe(1);
  await s.rework('alpha', 'fixed');
  const name = await s.again(2);
  const brief = s.sent(name).join('\n');
  expect(brief).toContain('## Earlier checks of this job');
  expect(brief).toContain('- report of check: ');
  expect(brief).toContain('Check only these points:\n1. [blocking] — the total is wrong');
});
