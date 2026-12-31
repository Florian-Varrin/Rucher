import { join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import { soon, implement, research, boot, AUTO, refuse } from './job-end-fixture.ts';

test('on commit auto, what an orchestrator applies is committed unasked, and not pushed', async () => {
  const s = await boot(AUTO);
  const remote = join(s.repo, '..', 'remote.git');
  s.git('init', '--bare', remote);
  s.git('remote', 'add', 'origin', remote);
  s.git('push', '-u', 'origin', 'HEAD');
  const pushed = () => s.git('rev-parse', '@{upstream}');
  const before = pushed();

  await s.shortJob();

  await expect
    .poll(() => s.rows('SELECT state FROM applies'), soon)
    .toEqual([{ state: 'committed' }]);
  expect(s.commits()).toEqual(['Add alpha']);
  expect((await s.pending()).filter((item) => item.id.startsWith('gesture:'))).toEqual([]);
  const answer = await s.call('job_done', { job: 1, summary: 'Carts expire' });
  expect(answer).toContain('Job 1 is done');
  expect(pushed()).toBe(before);
  expect(s.git('ls-remote', '--heads', 'origin')).toContain(before);
});

test.each(['main', 'client'] as const)(
  'on commit auto, an agent alone applied by %s is committed unasked',
  async (by) => {
    const s = await boot(AUTO);
    await s.say(
      `call agent_create ${JSON.stringify({ name: 'solo', kind: 'implement', task: 't', mission: 'm' })}`,
    );
    await s.change('solo');
    if (by === 'main') await s.say(`call agent_apply ${JSON.stringify({ agents: ['solo'] })}`);
    else await s.client().request('apply.enqueue', { session: s.id, agents: ['solo'] });

    await expect.poll(() => s.commits(), soon).toEqual(['Add solo']);
  },
);

test('on commit auto, what a session leading a job applies is committed unasked', async () => {
  const s = await boot(AUTO);
  await s.start([implement('s1', 'alpha'), research('s2', 'bravo', ['s1'])]);
  await s.atWork('alpha');
  await s
    .client()
    .request('chat.interrupt', { session: s.id, target: { to: 'agent', name: s.lead().name } });
  const item = (await s.pending()).find((entry) => entry.id.startsWith('lead:'))!;
  await s
    .client()
    .request('pending.reply', { session: s.id, item: item.id, option: 'lead:session' });
  await s.change('alpha');
  expect(s.rows('SELECT owner FROM jobs')).toEqual([{ owner: 'session' }]);

  await s.say(`call agent_apply ${JSON.stringify({ agents: ['alpha'] })}`);

  await expect.poll(() => s.commits(), soon).toEqual(['Add alpha']);
});

test('on commit auto, a refused hook is told to the orchestrator', async () => {
  const s = await boot(AUTO);
  refuse(s.repo);

  await s.shortJob();

  await expect.poll(() => s.sent(s.lead().name).join('\n'), soon).toContain('no hats on fridays');
  expect(s.commits()).toEqual([]);
});

test.each(['a report', 'a change'])(
  'on commit auto, a commit refused before the last step, %s, ends with the session, then the user',
  async (last) => {
    const s = await boot(AUTO);
    refuse(s.repo);
    const second = last === 'a report' ? research('s2', 'bravo', []) : implement('s2', 'bravo');
    await s.start([implement('s1', 'alpha'), second]);
    const lead = () => s.sent(s.lead().name).join('\n');
    const main = () =>
      s
        .main()
        .sent.map((input) => input.text)
        .join('\n');
    await s.change('alpha');
    await s.applied('alpha');
    await expect.poll(lead, soon).toContain('no hats on fridays');
    // The orchestrator's turn is over, and the commit still its own while a step is at work.
    await s.say('go on', s.lead().name);
    expect(main()).not.toContain('leaves the commit of alpha');

    if (last === 'a report') {
      await s.atWork('bravo');
      await s.handIn('bravo');
    } else {
      await s.change('bravo');
      await s.applied('bravo');
    }

    await expect.poll(lead, soon).toContain('The commit of alpha was refused');
    await expect.poll(main, soon).toContain('leaves the commit of alpha to you');
    await expect
      .poll(async () => (await s.pending()).find((item) => item.agent === 'alpha')?.expected, soon)
      .toEqual({ who: 'human', why: 'the session did not decide' });
    expect(s.commits()).toEqual([]);
  },
);
