import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createWorkspace, openCarnetStore } from '@rucher/core';
import { connectOrSpawn } from '@rucher/protocol/node';

export const WORKSPACE = 'shop';

// A known state for the pupitre: a Claude Code session whose agents wait on each gesture.
export function seed(env: NodeJS.ProcessEnv, root: string): void {
  const repo = join(root, 'repos', 'shop-api');
  mkdirSync(repo, { recursive: true });
  const workspace = createWorkspace(WORKSPACE, { repos: [repo], env });
  const store = openCarnetStore({ env });
  try {
    const carnet = store.workspace(WORKSPACE);
    const session = randomUUID();
    carnet.sessions.ensure(session, workspace.runDirectory);
    carnet.sessions.name(session, 'checkout');
    carnet.table.set(session, { text: 'checkout: payment retries' });
    const report = (name: string) => {
      const path = join(root, 'reports', `${name}.md`);
      mkdirSync(join(root, 'reports'), { recursive: true });
      writeFileSync(path, `# ${name}\n\n## Done\n\nSeeded report.\n`);
      return path;
    };
    carnet.agents.start(session, { name: 'retry-policy', task: 'Plan the retries', kind: 'plan' });
    carnet.questions.add(session, 'retry-policy', [
      {
        text: 'Retry a declined card, or only network errors?',
        recommendation: 'Only network errors',
        alternatives: ['Declined cards too, once'],
      },
    ]);
    carnet.agents.update(session, 'retry-policy', {
      status: 'answer',
      reportPath: report('retry-policy'),
    });
    carnet.agents.start(session, { name: 'webhooks', task: 'Store webhooks', kind: 'implement' });
    carnet.agents.update(session, 'webhooks', { status: 'running', note: 'writing the handler' });
    carnet.agents.start(session, { name: 'idempotency', task: 'Keys', kind: 'implement' });
    carnet.agents.update(session, 'idempotency', {
      status: 'apply',
      reportPath: report('idempotency'),
    });
    carnet.agents.start(session, { name: 'ledger', task: 'Why the drift', kind: 'research' });
    carnet.agents.update(session, 'ledger', { status: 'blocked', note: 'sandbox has no network' });
  } finally {
    store.close();
  }
}

// A server session with an agent launched from a client, whose main waits on a permission: the
// launch reaches the main with that message, as a line of its context.
export async function seedServerSession(env: NodeJS.ProcessEnv, socketPath: string): Promise<void> {
  const client = await connectOrSpawn({ socketPath, clientInfo: { name: 'gui-dev-seed' } });
  try {
    const { session } = await client.request('session.create', {
      workspace: WORKSPACE,
      name: 'deps',
      kind: 'active',
    });
    await client.request('agent.create', {
      session: session.id,
      name: 'cache-lib',
      task: 'Compare the Redis clients for the cache',
      kind: 'research',
      mode: 'cold',
      mission: 'Compare ioredis and node-redis for a read-through cache; recommend one.',
    });
    await client.request('chat.send', {
      session: session.id,
      target: { to: 'main' },
      text: 'ask pnpm add ioredis',
    });
    const store = openCarnetStore({ env });
    try {
      store.workspace(WORKSPACE).table.set(session.id, { text: 'deps: add the cache client' });
    } finally {
      store.close();
    }
  } finally {
    await new Promise<void>((resolve) => {
      client.onClose(() => resolve());
      client.close();
    });
  }
}
