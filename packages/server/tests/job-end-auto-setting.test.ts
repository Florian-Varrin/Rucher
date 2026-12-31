import { existsSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import { soon, boot, AUTO, refuse, setCommit, solo, enqueue, states } from './job-end-fixture.ts';

test('on commit auto, a refused hook wakes a session that leads itself', async () => {
  const s = await boot(AUTO);
  refuse(s.repo);
  await s.say(
    `call agent_create ${JSON.stringify({ name: 'solo', kind: 'implement', task: 't', mission: 'm' })}`,
  );
  await s.change('solo');

  await s.client().request('apply.enqueue', { session: s.id, agents: ['solo'] });

  await expect
    .poll(
      () =>
        s
          .main()
          .sent.map((input) => input.text)
          .join('\n'),
      soon,
    )
    .toContain('no hats on fridays');
  expect(s.commits()).toEqual([]);
  // Left there, it is the user's.
  await expect
    .poll(async () => (await s.pending()).map((item) => item.expected?.who), soon)
    .toEqual(['human']);
});

// Leaves the checkout changed, so a commit runs it again; `../hold` makes it wait for `../go`.
const HOLDING = [
  'touch "churn-$$"',
  'if [ -e ../hold ]; then touch ../started; while [ ! -f ../go ]; do sleep 0.1; done; fi',
].join('; ');

test.each(['agent_commit', 'job_done'])(
  'the setting turned off while %s waits for the check commits nothing',
  async (tool) => {
    const s = await boot({ ...AUTO, apply: { check: HOLDING } });
    const file = (name: string) => join(s.repo, '..', name);
    refuse(s.repo);
    await s.shortJob();
    await expect.poll(() => s.sent(s.lead().name).join('\n'), soon).toContain('no hats on fridays');
    rmSync(join(s.repo, '.git', 'hooks', 'pre-commit'));
    writeFileSync(join(s.repo, 'churn-again'), '');
    writeFileSync(file('hold'), '');

    const args = tool === 'job_done' ? { job: 1, summary: 'x' } : { name: 'alpha' };
    const answer = s.call(tool, args);
    await expect.poll(() => existsSync(file('started')), soon).toBe(true);
    setCommit(s, 'human');
    writeFileSync(file('go'), '');

    expect(await answer).toContain('no longer auto');
    expect(s.commits()).toEqual([]);
    expect(states(s)).toEqual(['applied']);
  },
);

test('the setting turned off while the commit after an apply waits for the check', async () => {
  // The apply's own run goes through, the one before the commit waits.
  const check = `if [ -e ../hold-next ]; then mv ../hold-next ../hold; touch churn; else ${HOLDING}; fi`;
  const s = await boot({ ...AUTO, apply: { check } });
  const file = (name: string) => join(s.repo, '..', name);
  await solo(s, 'solo');
  writeFileSync(file('hold-next'), '');
  await enqueue(s, 'solo');
  await expect.poll(() => existsSync(file('started')), soon).toBe(true);
  setCommit(s, 'human');
  writeFileSync(file('go'), '');

  await expect
    .poll(async () => (await s.pending()).map((item) => item.expected?.who), soon)
    .toEqual(['human']);
  await new Promise((resolve) => setTimeout(resolve, 1_000));
  expect(states(s)).toEqual(['applied']);
  expect(s.commits()).toEqual([]);
});

test('the setting turned off while a commit waits behind other work makes none', async () => {
  const s = await boot({ autonomy: { gestures: { commit: 'human' } } });
  await solo(s, 'bravo');
  await enqueue(s, 'bravo');
  await expect.poll(() => states(s), soon).toEqual(['applied']);
  setCommit(s, 'auto');
  refuse(s.repo);
  await solo(s, 'alpha');
  await enqueue(s, 'alpha');
  const waits = () => JSON.stringify(s.rows('SELECT provider_data FROM apply_repos'));
  await expect.poll(waits, soon).toMatch(/behind\W+\[\d/);

  setCommit(s, 'human');
  rmSync(join(s.repo, '.git', 'hooks', 'pre-commit'));
  await s.client().request('apply.commit', { session: s.id, agents: ['bravo'] });
  await s.restart();

  await new Promise((resolve) => setTimeout(resolve, 2_000));
  expect(states(s)).toEqual(['committed', 'applied']);
  expect(s.commits()).toEqual(['Add bravo']);
});

test.each(['solo.txt', 'more.txt'])(
  'on commit auto, a refused commit reworked in %s makes one commit of all of it',
  async (path) => {
    const s = await boot(AUTO);
    refuse(s.repo);
    await solo(s, 'solo');
    await enqueue(s, 'solo');
    await expect
      .poll(
        () =>
          s
            .main()
            .sent.map((input) => input.text)
            .join('\n'),
        soon,
      )
      .toContain('no hats on fridays');
    rmSync(join(s.repo, '.git', 'hooks', 'pre-commit'));

    await s.say(`call agent_modify ${JSON.stringify({ name: 'solo', text: 'more' })}`);
    await s.atWork('solo');
    writeFileSync(join(s.agent('solo').isolated_space, path), 'reworked\n');
    await s.handIn('solo');
    await enqueue(s, 'solo');

    await expect.poll(() => states(s), soon).toEqual(['committed', 'committed']);
    expect(s.commits()).toEqual(['Add solo']);
    expect(s.git('status', '--porcelain')).toBe('');
    expect(s.git('show', `HEAD:${path}`)).toBe('reworked');
    expect(s.git('show', 'HEAD:solo.txt')).toBe(path === 'solo.txt' ? 'reworked' : 'solo');
  },
);
