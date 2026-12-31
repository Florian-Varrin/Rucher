import { expect, test, vi } from 'vite-plus/test';
import {
  soon,
  quiet,
  boot,
  research,
  building,
  handInChange,
  applyItem,
  cutLead,
  ask,
} from './orchestrator-fixture.ts';

const failedItem = async (s: Awaited<ReturnType<typeof boot>>) =>
  (await s.pending()).find((item) => item.type === 'failed');

test('an agent whose turn fails wakes its owner, and is the user’s once left there', async () => {
  const s = await boot();
  await s.led();
  await s.say('fail now', 'alpha');

  await expect.poll(() => s.wakes().join('\n'), soon).toContain('alpha');
  await expect.poll(async () => (await failedItem(s))?.expected?.who, soon).toBe('human');
  const item = (await failedItem(s))!;
  expect(item.text).toContain('nothing retries by itself');
  expect(item.options.map(({ id }) => id)).toEqual(['next:resume', 'next:close']);
  const wake = s.wakes().find((text) => text.includes('alpha'))!;
  expect(wake).toContain('failed:');
  expect(wake).toContain('agent_modify');
  expect(wake).not.toContain('waits on the human');
  expect(wake).toContain('waits on the orchestrator');

  await s.reply(item.id, 'next:resume');
  await expect.poll(() => failedItem(s), soon).toBeUndefined();

  // It worked again, so the next failure is told too.
  await s.say('fail again', 'alpha');
  await expect.poll(async () => (await failedItem(s))?.expected?.who, soon).toBe('human');
});

test('with no owner to act, a failed turn is the user’s at once', async () => {
  const s = await boot();
  await s.say('hello');
  await s.client().request('agent.create', {
    session: s.id,
    name: 'solo',
    task: 'Look',
    kind: 'research',
    mode: 'cold',
    mission: 'Look',
  });
  await s.started('solo');
  await expect.poll(() => s.sent('solo').length, soon).toBeGreaterThan(0);
  await s.say('fail now', 'solo');

  await expect.poll(async () => (await failedItem(s))?.agent, soon).toBe('solo');
});

test('a second failed turn that no message opened is told too', async () => {
  const s = await boot();
  await s.led();
  await s.say('fail now', 'alpha');
  await expect.poll(async () => (await failedItem(s))?.expected?.who, soon).toBe('human');
  const runner = s.runnersOf('alpha').at(-1)!;
  runner.report({ type: 'message', messageId: 'm1', role: 'assistant', text: 'the command ended' });
  await expect.poll(() => failedItem(s), soon).toBeUndefined();
  runner.report({ type: 'error', message: 'overloaded again' });
  runner.report({ type: 'turn-end', reason: 'failed' });

  await expect.poll(async () => (await failedItem(s))?.text, soon).toContain('overloaded again');
});

test('a message refused by a live runner leaves no failure once it answers again', async () => {
  const s = await boot();
  await s.led();
  await expect.poll(() => s.sent('alpha').length, soon).toBeGreaterThan(0);
  const runner = s.runnersOf('alpha').at(-1)!;
  runner.report({ type: 'message', messageId: 'm1', role: 'assistant', text: 'at work' });
  runner.report({ type: 'turn-end', reason: 'done' });
  const send = runner.send.bind(runner);
  runner.send = () => Promise.reject(new Error('refused'));
  await s.client().request('agent.modify', { session: s.id, agent: 'alpha', text: 'go' });
  await expect.poll(async () => (await failedItem(s))?.text, soon).toContain('refused');
  runner.send = send;
  runner.report({ type: 'message', messageId: 'm2', role: 'assistant', text: 'still here' });

  await expect.poll(() => failedItem(s), soon).toBeUndefined();
});

test('a commit waits for nobody while its job has steps to finish, then counts from the last', async () => {
  const s = await boot();
  const words_ = 'apply and commit at the end';
  const args = {
    title: 'Export CSV',
    words: words_,
    steps: [building('s1', 'alpha'), research('s2', 'bravo')],
  };
  await s.say(`call job_start ${JSON.stringify(args)}`);
  await expect.poll(() => s.leads().length, soon).toBe(1);
  await s.started(s.lead().name);
  await handInChange(s, 'alpha');
  await s.call('agent_apply', { agents: ['alpha'], words: words_ });
  await expect.poll(() => s.agent('alpha').status, soon).toBe('test');
  const past = new Date(Date.now() - 11 * 60_000).toISOString();
  s.db((open) => {
    open.prepare("UPDATE agents SET status_since = ? WHERE name = 'alpha'").run(past);
    open.prepare('UPDATE job_steps SET updated_at = ?').run(past);
  });
  const commit = async () => (await applyItem(s, 'alpha'))?.who;
  expect(await commit()).toBe('owner');
  // Past its ten minutes and still the owner's: the server does not read the list in a loop.
  const timers = vi.spyOn(globalThis, 'setTimeout');
  await new Promise((resolve) => setTimeout(resolve, 1_000));
  const atOnce = timers.mock.calls.filter(([, delay]) => delay === 0).length;
  timers.mockRestore();
  expect(atOnce).toBeLessThan(5);
  const settled = (at: string) =>
    s.db((open) =>
      open.prepare("UPDATE job_steps SET status = 'done', updated_at = ? WHERE id = 's2'").run(at),
    );
  settled(new Date().toISOString());
  expect(await commit()).toBe('owner');
  settled(past);
  expect(await commit()).toBe('human');
});

test('cut twice by a token limit it has not failed, and it starts nothing by itself', async () => {
  const s = await boot();
  await s.led();
  const name = s.lead().name;
  for (let cut = 0; cut < 2; cut++) {
    const before = s.runnersOf(name).length;
    await s.say('open', name);
    await expect.poll(() => s.runnersOf(name).length, soon).toBeGreaterThan(before);
    const runner = s.runnersOf(name).at(-1)!;
    await expect.poll(() => runner.sent.length, soon).toBeGreaterThan(0);
    runner.outOfTokens({ until: new Date(Date.now() + 1500).toISOString() });
    await expect.poll(() => runner.closed, soon).toBe(true);
    await quiet();
    expect(s.runnersOf(name)).toHaveLength(before + 1);
    expect(s.lead().stop_cause).toContain('out of tokens');
    await quiet();
  }
});

test('substitute puts a new orchestrator in place of a cut one', async () => {
  const s = await boot({ equivalents: { 'claude-code/none': 'claude-code/haiku' } });
  const until = new Date(Date.now() + 3_600_000).toISOString();
  const { name } = await cutLead(s, { until, models: ['none'] });
  const { id } = s.lead();

  await s.reply((await ask(s))!.id, 'limit:substitute');

  const open = () => s.rows("role = 'orchestrator' AND status != 'closed'");
  await expect.poll(() => open()[0]!.name, soon).not.toBe(name);
  const next = () => s.runnersOf(open()[0]!.name).filter((runner) => runner.opts.model === 'haiku');
  const read = () =>
    next()
      .flatMap((runner) => runner.sent)
      .filter((input) => input.text.includes('keep the ttl short')).length;
  await expect.poll(read, { timeout: 15_000 }).toBe(1);
  await quiet();
  expect(read()).toBe(1);
  expect(open().map((one) => one.id)).toEqual([id]);
  expect(next()[0]!.sent[0]!.text).toContain('You take over');
});

test('a close keeps what a held orchestrator has not read, sent once it goes on', async () => {
  const s = await boot();
  const { name, got, unsent } = await cutLead(s, {});
  await s.client().request('session.close', { session: s.id });
  await s.client().request('session.resume', { session: s.id });
  expect(s.lead().stop_cause).toContain('out of tokens');
  expect(got()).toBe(0);
  await s.client().request('agent.resume', { session: s.id, agents: [name] });
  await expect.poll(got, { timeout: 15_000 }).toBe(1);
  await quiet();
  expect(got()).toBe(1);
  expect(unsent).toEqual([]);
});

test('a server that stops keeps Wait and resume of a cut orchestrator', async () => {
  const s = await boot();
  const { got } = await cutLead(s, { until: new Date(Date.now() + 2500).toISOString() });
  await s.reply((await ask(s))!.id, 'limit:wait');
  await s.reboot();
  await expect.poll(got, { timeout: 15_000 }).toBe(1);
});
