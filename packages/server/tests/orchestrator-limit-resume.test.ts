import { expect, test } from 'vite-plus/test';
import { soon, quiet, boot, type Booted, cutLead, ask } from './orchestrator-fixture.ts';

const ways: [string, (s: Booted, name: string) => Promise<unknown>][] = [
  ['Wait and resume', async (s) => s.reply((await ask(s))!.id, 'limit:wait')],
  ['a message', (s, name) => s.say('go on', name)],
  [
    'a resume by hand',
    async (s, name) => {
      await s.reply((await ask(s))!.id, 'limit:nothing');
      await s.client().request('agent.resume', { session: s.id, agents: [name] });
    },
  ],
];

test.each(ways.flatMap(([way, back]) => [[way, back, false] as const, [way, back, true] as const]))(
  'a cut orchestrator goes on with %s, restart: %s',
  async (_, back, restarts) => {
    const s = await boot();
    const until = new Date(Date.now() + 2500).toISOString();
    const { name, later, got, unsent } = await cutLead(s, { until });
    if (restarts) await s.restart();
    await back(s, name);
    await expect.poll(got, { timeout: 15_000 }).toBe(1);
    await quiet();
    expect(got()).toBe(1);
    expect(later().length).toBeGreaterThan(0);
    expect(s.lead().stop_cause).toBeNull();
    expect(unsent).toEqual([]);
  },
);

test.each([
  ['Start now', true],
  ['Wait and resume, once tokens are seen back', false],
])('with no time, a cut orchestrator goes on with %s', async (_, byHand) => {
  const s = await boot();
  const { name, got } = await cutLead(s, {});
  if (byHand) {
    await s.client().request('agent.resume', { session: s.id, agents: [name] });
  } else {
    expect((await ask(s))!.options.map((one) => one.id)).toEqual([
      'limit:nothing',
      'limit:substitute',
    ]);
    await s.say('hello');
    await expect.poll(async () => (await ask(s))?.options[0]?.id, soon).toBe('limit:wait');
    await quiet();
    expect(got()).toBe(0);
    await s.reply((await ask(s))!.id, 'limit:wait');
  }
  await expect.poll(got, { timeout: 15_000 }).toBe(1);
  await quiet();
  expect(got()).toBe(1);
});
