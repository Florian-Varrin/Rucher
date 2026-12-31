import { expect, test, vi } from 'vite-plus/test';
import { quiet, boot, type Booted, cutLead, ask } from './orchestrator-fixture.ts';

// The server looks at token limits every 5 s: before that, nothing could wake.
const PAST_A_LIMIT_CHECK = 6_000;

test.each([
  ['no answer', false, false],
  ['no answer, a restart between', false, true],
  ['Do nothing', true, false],
  ['Do nothing, a restart between', true, true],
])('a cut orchestrator never wakes by itself: %s', async (_, answers, restarts) => {
  vi.useFakeTimers({
    shouldAdvanceTime: true,
    toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'],
  });
  const s = await boot();
  // A model the limit does not name: a refused turn is enough.
  const until = new Date(Date.now() + 1500).toISOString();
  const { name, later } = await cutLead(s, { until, models: ['none'] });
  if (answers) await s.reply((await ask(s))!.id, 'limit:nothing');
  if (restarts) await s.restart();
  await vi.advanceTimersByTimeAsync(PAST_A_LIMIT_CHECK);
  await quiet();
  expect(later()).toEqual([]);
  expect(s.lead().stop_cause).toContain('out of tokens');
  expect(s.sent(name).filter((text) => text.includes('keep the ttl short'))).toHaveLength(1);
});

test.each([
  ['the session reopened', (s: Booted) => s.client().request('session.resume', { session: s.id })],
  [
    'a resume by hand',
    (s: Booted, name: string) =>
      s.client().request('agent.resume', { session: s.id, agents: [name] }),
  ],
])(
  'closed after Wait and resume, no limit opens the session again: %s lets it go on',
  async (_, back) => {
    vi.useFakeTimers({
      shouldAdvanceTime: true,
      toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'],
    });
    const s = await boot();
    const until = new Date(Date.now() + 2500).toISOString();
    const { name, later, got, unsent } = await cutLead(s, { until });
    await s.reply((await ask(s))!.id, 'limit:wait');
    await s.client().request('session.close', { session: s.id });
    // Past the time: nothing runs, after a restart either.
    await vi.advanceTimersByTimeAsync(PAST_A_LIMIT_CHECK);
    await s.reboot();
    await quiet();
    expect(later()).toEqual([]);
    expect(got()).toBe(0);
    await back(s, name);
    await expect.poll(got, { timeout: 15_000 }).toBe(1);
    await quiet();
    expect(got()).toBe(1);
    expect(unsent).toEqual([]);
  },
);
