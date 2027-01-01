// Agents from their launch to their close, asked for or not.
import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, vi } from 'vite-plus/test';
import { soon } from './mirror-host.ts';
import { story, open, call, say, cold, start, items, item } from './mirror-stories.ts';

story('agents', 'an agent from its launch to its close', {}, async (h, step) => {
  await open(h);
  await step('agent.create', () => start(h, 'one'));
  await step('agent_create', () => h.tool('agent_create', cold('two')));
  for (const name of ['three', 'four', 'five', 'six']) await start(h, name);
  await h.check('six agents');
  await step('agent_update', () =>
    h.tool('agent_update', { name: 'one', status: 'running', note: 'halfway' }, 'one'),
  );
  await step('agent_done', () => h.handIn('one'));
  await h.handIn('two');
  await step('agent.inject', () => call(h, 'agent.inject', { agent: 'one' }));
  await step('agent_inject', () => h.tool('agent_inject', { name: 'two' }));
  await step('agent.modify', () => call(h, 'agent.modify', { agent: 'one', text: 'More' }));
  await h.handIn('three');
  await step('agent_modify', () => h.tool('agent_modify', { name: 'three', text: 'More' }));
  await step('agent.later', () => call(h, 'agent.later', { agent: 'two' }));
  await h.handIn('four');
  await step('agent_step', () => h.tool('agent_step', { name: 'four', step: 'tested' }));
  await h.handIn('five');
  await step('agent.next', () =>
    call(h, 'agent.next', { agent: 'five', option: { type: 'promote', kind: 'plan' } }),
  );
  await step('queue.reorder', () => call(h, 'queue.reorder', { agents: ['five', 'four', 'two'] }));
  await step('queue_reorder', () => h.tool('queue_reorder', { names: ['two', 'four'] }));
  await step('agent_compact', () => h.tool('agent_compact', { name: 'six' }));
  await step('agent_interrupt', () => h.tool('agent_interrupt', { name: 'six' }));
  await step('agent.resume', () => call(h, 'agent.resume', { agents: ['six'] }));
  await call(h, 'chat.interrupt', { target: { to: 'agent', name: 'six' } });
  await h.check('interrupted by the user');
  await call(h, 'agent.resume', { agents: ['six'] });
  await step('agent.pause', () => call(h, 'agent.pause', { agents: ['six'] }));
  await step('agent_resume', () => h.tool('agent_resume', { names: ['six'] }));
  await step('pass_to_session', () =>
    h.tool('pass_to_session', { name: 'six', text: 'Seen' }, 'six'),
  );
  await step('agent.close', () => call(h, 'agent.close', { agent: 'one' }));
  await step('agent_drop', () => h.tool('agent_drop', { name: 'two' }));
  await step('agent.promote', () =>
    call(h, 'agent.promote', { agent: 'three', kind: 'plan', mode: 'cold', mission: 'Plan' }),
  );
  await step('agent_promote', () =>
    h.tool('agent_promote', { name: 'four', kind: 'plan', mission: 'Plan', mode: 'cold' }),
  );
});

story('unattended', 'what happens to agents with no one asking', {}, async (h, step) => {
  await open(h);
  await step('server:agent idle', async () => {
    await start(h, 'one');
    await vi.waitFor(async () => expect((await h.agentRow('one'))?.note).toContain('ended'), soon);
  });
  await step('server:limit lifted', async () => {
    await start(h, 'two');
    await say(h, 'open', 'two');
    const row = await h.agentRow('two');
    h.runnerOf(row!.id!).outOfTokens({ until: new Date(Date.now() + 1_500).toISOString() });
    const asked = await item(h, (one) => one.id.startsWith('limit:'));
    await h.check('a limit met');
    await call(h, 'pending.reply', { item: asked.id, option: 'limit:wait' });
    await vi.waitFor(
      async () =>
        expect((await items(h)).items.some((one) => one.id.startsWith('limit:'))).toBe(false),
      { timeout: 15_000 },
    );
  });
  await step('server:agent paused', async () => {
    h.machine.heat(88);
    await vi.waitFor(async () => expect((await h.agentRow('two'))?.note).toContain('paused'), soon);
    await h.check('an agent paused for heat');
    h.machine.heat(40);
    await vi.waitFor(
      async () => expect((await h.agentRow('two'))?.note).not.toContain('paused'),
      soon,
    );
  });
  await step('server:resumed', async () => {
    await start(h, 'three');
    await say(h, 'open', 'three');
    await h.check('an agent mid turn');
    // The same app, which connects again by itself.
    await h.restart();
    await vi.waitFor(() => expect(h.app().desk.state.connection).toBe('open'), soon);
    await h.request('session.resume', { session: h.session() });
    const row = await h.agentRow('three');
    await vi.waitFor(() => expect(h.runnerOf(row!.id!).closed).toBe(false), soon);
  });
});

story('commands', 'a heavy command that waits, started by hand', {}, async (h, step) => {
  await open(h);
  h.room.full = true;
  // What `rucher run` writes.
  writeFileSync(
    join(h.main().opts.commands!.writable, `${randomUUID()}.json`),
    JSON.stringify({ state: 'asking', command: 'pnpm test', beat: 1 }),
  );
  const waiting = await vi.waitFor(async () => {
    const command = (await h.request('server.status', {})).room?.commands[0];
    expect(command?.forceStart).toBeDefined();
    return command!;
  }, soon);
  await h.check('a command that waits');
  const started = await step('command.start', () =>
    h.request('command.start', { key: waiting.id }),
  );
  expect(started).toMatchObject({ started: true });
  expect(h.app().desk.state.snapshot?.room?.commands).toMatchObject([{ state: 'running' }]);
});
