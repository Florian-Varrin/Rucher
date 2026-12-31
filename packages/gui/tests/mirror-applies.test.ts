// Applies and commits.
import { expect, vi } from 'vite-plus/test';
import { story, open, call, say, changed, applyState } from './mirror-stories.ts';

story('applies', 'applies the user settles', {}, async (h, step) => {
  await open(h);
  await changed(h, 'one', 2);
  await h.check('a change to apply');
  await step('apply.enqueue', async () => {
    await call(h, 'apply.enqueue', { agents: ['one'] });
    await applyState(h, 'one', 'applied');
  });
  await step('apply.unapply', () => call(h, 'apply.unapply', { agent: 'one' }));
  await step('agent_apply', async () => {
    await say(h, 'apply it');
    await h.tool('agent_apply', { agents: ['one'], words: 'apply it' });
    await applyState(h, 'one', 'applied');
  });
  await step('apply.commit', () => call(h, 'apply.commit', { message: 'One' }));
  await changed(h, 'two', 4);
  await call(h, 'apply.enqueue', { agents: ['two'] });
  await applyState(h, 'two', 'applied');
  await step('agent_commit', async () => {
    await say(h, 'commit it');
    await h.tool('agent_commit', { name: 'two', words: 'commit it' });
  });
  await changed(h, 'three', 6, true);
  const id = await step('server:apply blocked', async () => {
    await call(h, 'apply.enqueue', { agents: ['three'] });
    return applyState(h, 'three', 'blocked');
  });
  await step('apply.resolve', () =>
    call(h, 'apply.resolve', { agent: 'three', id, choice: 'cancel' }),
  );
});

story(
  'server applies',
  'applies the server moves itself',
  { config: { autonomy: { gestures: { question: 'human' } } } },
  async (h, step) => {
    await open(h);
    await step('server:apply sent back', async () => {
      await changed(h, 'one', 2, true);
      await call(h, 'apply.enqueue', { agents: ['one'] });
      await applyState(h, 'one', 'sent-back');
    });
    await step('server:commit retried', async () => {
      h.git('checkout', '--', '.');
      for (const [name, line] of [
        ['two', 8],
        ['three', 9],
      ] as const) {
        await changed(h, name, line);
        await call(h, 'apply.enqueue', { agents: [name] });
        await applyState(h, name, 'applied');
      }
      // Its change sits on the other's, so its commit waits for it, then is made with no one asking.
      await say(h, 'commit it');
      await h.tool('agent_commit', { name: 'three', words: 'commit it' });
      await h.check('a commit that waits');
      await call(h, 'apply.commit', { agents: ['two'] });
      await vi.waitFor(() => expect(h.git('log', '--oneline').trim().split('\n')).toHaveLength(3), {
        timeout: 15_000,
      });
    });
  },
);
