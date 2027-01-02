// Sessions, the Main line, references, specs and launch proposals.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect } from 'vite-plus/test';
import type { MethodName } from '@rucher/protocol';
import { story, open, call, say, item } from './mirror-stories.ts';

story('sessions', 'sessions, their lists and their messages', {}, async (h, step) => {
  const id = await step('session.create', () => open(h));
  await step('chat.send', () => say(h, 'again'));
  // Told by their event alone.
  const runner = h.main();
  runner.report({ type: 'context', tokens: 300_000, window: 400_000, autoCompact: true });
  await h.check('a gauge reported outside a turn');
  runner.report({ type: 'compacting', active: true });
  await h.check('a compaction begun');
  runner.report({ type: 'compacting', active: false });
  await h.check('a compaction ended');
  await step('session.rename', () => call(h, 'session.rename', { name: 'cart2' }));
  await step('session_new', () => h.tool('session_new', { name: 'cart3' }));

  await step('permission.resolve', async () => {
    await say(h, 'ask to run');
    const asked = await item(h, (one) => one.type === 'permission');
    await h.check('a permission asked');
    await h.request('permission.resolve', {
      id: asked.id.replace(/^permission:/, ''),
      decision: 'allow',
    });
  });

  await say(h, 'open');
  const queued = async (text: string) => {
    const { messageId } = (await say(h, text)) as { messageId: string };
    await h.check('a message queued');
    return messageId;
  };
  const first = await queued('one');
  await step('chat.edit', () => call(h, 'chat.edit', { messageId: first, text: 'one again' }));
  await step('chat.moment', () => call(h, 'chat.moment', { messageId: first, moment: 'turn' }));
  await step('chat.withdraw', () => call(h, 'chat.withdraw', { messageId: first }));
  await queued('two');
  await step('chat.force', () => call(h, 'chat.force', {}));
  await step('chat.interrupt', () => call(h, 'chat.interrupt', { target: { to: 'main' } }));
  await step('chat.compact', () => call(h, 'chat.compact', { target: { to: 'main' } }));

  const other = (await h.request('session.create', {
    workspace: 'shop',
    name: 'other',
    kind: 'active',
  })) as { session: { id: string } };
  const otherId = other.session.id;
  await h.check('another session');
  const on = (method: MethodName) => () => h.request(method, { session: otherId } as never);
  await step('session.pin', on('session.pin'));
  await step('session.unpin', on('session.unpin'));
  await step('session.close', on('session.close'));
  await step('session.done', on('session.done'));
  await step('session.hide', on('session.hide'));
  await step('session.resume', on('session.resume'));
  await step('session.detach', () =>
    h.request('session.detach', { session: otherId, confirmed: true }),
  );
  await step('session.archive', on('session.archive'));
  await h.request('session.create', { workspace: 'shop', name: 'third', kind: 'active' });
  await h.check('a third session');
  await step('session_archive', () => h.tool('session_archive', { name: 'third' }));
  expect(h.session()).toBe(id);
});

story('references', 'the Main line, references and specs', {}, async (h, step) => {
  const id = await open(h);
  await step('table_set', () => h.tool('table_set', { text: 'choosing', status: 'discussing' }));
  await step('table_clear', () => h.tool('table_clear', {}));
  const doc = h.write('doc', '# Doc\n');
  const added = (await step('ref.add', () => call(h, 'ref.add', { path: doc }))) as {
    reference: { id: number };
  };
  await step('ref.remove', () => call(h, 'ref.remove', { ref: String(added.reference.id) }));
  await step('ref_add', () => h.tool('ref_add', { path: doc }));
  await step('ref_remove', () => h.tool('ref_remove', { ref: doc }));

  const folder = join(h.root, 'specs');
  mkdirSync(folder);
  writeFileSync(join(folder, 'checkout.md'), '# Checkout\n');
  writeFileSync(
    join(folder, 'rucher-index.yaml'),
    'version: 1\nentries:\n  - path: checkout.md\n    type: doc\n    description: "Checkout"\n',
  );
  const session = { level: 'session', session: id };
  const workspace = { level: 'workspace' };
  await step('spec.attach', () =>
    h.request('spec.attach', { workspace: 'shop', folder, holder: session } as never),
  );
  const [listed] = h.app().specs.state.folders;
  expect(listed).toBeDefined();
  const at = { workspace: 'shop', folder: listed!.path, index: listed!.indexFile };
  await step('spec.move', () =>
    h.request('spec.move', { ...at, from: session, to: workspace } as never),
  );
  await step('spec.read', () => h.request('spec.read', { ...at, entry: 'checkout' } as never));
  await step('spec.detach', () => h.request('spec.detach', { ...at, holder: workspace } as never));
  await step('spec.undetach', () =>
    h.request('spec.undetach', { ...at, holder: workspace } as never),
  );
  await h.request('spec.detach', { ...at, holder: workspace } as never);
  await step('spec.reattach', () =>
    h.request('spec.reattach', { workspace: 'shop', folder: at.folder, index: at.index } as never),
  );
  await h.request('spec.detach', { ...at, holder: workspace } as never);
  await step('spec.forget', () =>
    h.request('spec.forget', { workspace: 'shop', folder: at.folder, index: at.index } as never),
  );
  await step('spec.restore', () =>
    h.request('spec.restore', { workspace: 'shop', folder: at.folder, index: at.index } as never),
  );
});

story('proposals', 'launch proposals', {}, async (h, step) => {
  await open(h);
  const request = () =>
    call(h, 'launch.request', { instruction: 'Look at carts', kind: 'research' }) as Promise<{
      proposal: number;
    }>;
  const prepared = {
    name: 'cart-look',
    task: 'Look',
    kind: 'research',
    mode: 'cold',
    mission: 'Look',
  };
  const first = (await step('launch.request', request)).proposal;
  await step('launch.prepare', () => call(h, 'launch.prepare', { proposal: first, ...prepared }));
  await step('launch.dismiss', () => call(h, 'launch.dismiss', { proposal: first }));
  const second = (await request()).proposal;
  await step('launch_prepare', () => h.tool('launch_prepare', { proposal: second, ...prepared }));
  await step('launch_dismiss', () => h.tool('launch_dismiss', { proposal: second }));
  await step('launch_propose', () => h.tool('launch_propose', prepared));
});
