import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type Carnet, createWorkspace, openCarnetStore } from '@rucher/core';
import { connectOrSpawn } from '@rucher/protocol/node';

export const WORKSPACE = 'shop';
export const REPOS = ['shop-api', 'shop-web'];

// A repo with one commit, so the server can make an agent's worktree from it.
function gitRepo(path: string): void {
  mkdirSync(path, { recursive: true });
  writeFileSync(join(path, 'README.md'), `# ${path}\n`);
  const git = (...args: string[]) =>
    execFileSync(
      'git',
      [
        '-c',
        'user.name=seed',
        '-c',
        'user.email=seed@rucher',
        '-c',
        'commit.gpgsign=false',
        ...args,
      ],
      {
        cwd: path,
        stdio: 'ignore',
      },
    );
  git('init', '-q', '-b', 'main');
  git('add', '.');
  git('commit', '-q', '-m', 'seed');
}

export function specPath(root: string): string {
  return join(root, 'docs', 'cache.md');
}

// A known state for the desk: a Claude Code session whose agents wait on each gesture.
export function seed(env: NodeJS.ProcessEnv, root: string): void {
  const repos = REPOS.map((name) => join(root, 'repos', name));
  for (const repo of repos) gitRepo(repo);
  mkdirSync(join(root, 'docs'), { recursive: true });
  writeFileSync(specPath(root), '# Cache design\n\nRedis in front of the product reads.\n');
  const workspace = createWorkspace(WORKSPACE, { repos, env });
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

// A server session with a reference document and an agent launched from a client, whose main
// waits on a permission: the launch reaches the main with that message, as a line of its context.
// Its agents wait on each card: questions, findings, and a running one on a permission; on the
// report card, a research agent to inject or promote and one blocked by its environment. A second
// server session's main asks with AskUserQuestion.
export async function seedServerSession(
  env: NodeJS.ProcessEnv,
  socketPath: string,
  root: string,
): Promise<void> {
  const client = await connectOrSpawn({ socketPath, clientInfo: { name: 'gui-dev-seed' } });
  try {
    const { session } = await client.request('session.create', {
      workspace: WORKSPACE,
      name: 'deps',
      kind: 'active',
    });
    await client.request('ref.add', { session: session.id, path: specPath(root) });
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
      const carnet = store.workspace(WORKSPACE);
      carnet.table.set(session.id, { text: 'deps: add the cache client' });
      seedCards(carnet, session.id, root);
    } finally {
      store.close();
    }
    await client.request('agent.create', {
      session: session.id,
      name: 'audit',
      kind: 'research',
      task: 'Audit the new dependencies',
      mission: 'List the advisories of the cache client and its dependencies:\nask pnpm audit',
    });
    const { session: other } = await client.request('session.create', {
      workspace: WORKSPACE,
      name: 'store',
      kind: 'active',
    });
    await client.request('chat.send', {
      session: other.id,
      target: { to: 'main' },
      text: 'question Which cache store for the sessions?',
    });
  } finally {
    await new Promise<void>((resolve) => {
      client.onClose(() => resolve());
      client.close();
    });
  }
}

function writeReport(root: string, name: string, text: string): string {
  const path = join(root, 'reports', `${name}.md`);
  mkdirSync(join(root, 'reports'), { recursive: true });
  writeFileSync(path, `# ${name}\n\n${text}`);
  return path;
}

function seedCards(carnet: Carnet, session: string, root: string): void {
  const { id: cache } = carnet.jobs.open(session, 'Cache the product reads');
  const { id: redis } = carnet.jobs.open(session, 'Keep Redis within bounds');
  carnet.agents.start(session, {
    name: 'cache-keys',
    task: 'Plan the cache',
    kind: 'plan',
    job: cache,
  });
  carnet.questions.add(session, 'cache-keys', [
    {
      text: 'Which Redis client?',
      context: 'ioredis is already in the lockfile of another service',
      recommendation: 'ioredis',
      alternatives: ['node-redis'],
    },
    { text: 'What should the cache key hold?', recommendation: 'The route and its query' },
  ]);
  carnet.agents.update(session, 'cache-keys', {
    status: 'answer',
    reportPath: writeReport(
      root,
      'cache-keys',
      '## Understanding\n\nProduct reads hit Postgres on every request.\n\n## Plan\n\n1. Add the Redis client\n2. Cache the product reads\n3. Invalidate on write\n',
    ),
  });
  carnet.agents.start(session, {
    name: 'redis-client',
    task: 'Add the cache',
    kind: 'implement',
    job: cache,
  });
  carnet.agents.update(session, 'redis-client', {
    status: 'apply',
    reportPath: writeReport(
      root,
      'redis-client',
      '## Done\n\n- `src/cache.ts`: the client and a read-through helper\n\n## Risks\n\nNone known.\n\n## Commit message\n\nCache the product reads in Redis\n',
    ),
  });
  carnet.agents.start(session, {
    name: 'pool-size',
    task: 'Size the pool',
    kind: 'research',
    job: redis,
  });
  carnet.agents.finish(session, 'pool-size', {
    reportPath: writeReport(
      root,
      'pool-size',
      '## For the main\n\nA pool of 10 connections covers the peak with room to spare.\n',
    ),
    hasQuestions: false,
    recommendedThen: { then: 'promote implement', reason: 'the change is one setting' },
  });
  carnet.agents.start(session, {
    name: 'redis-ping',
    task: 'Measure Redis',
    kind: 'research',
    job: redis,
  });
  carnet.agents.finish(session, 'redis-ping', {
    reportPath: writeReport(
      root,
      'redis-ping',
      '## Blocked\n\nTried `redis-cli ping`: connection refused.\n',
    ),
    hasQuestions: false,
    blockedCause: 'no Redis on localhost:6379',
  });
  carnet.agents.start(session, {
    name: 'cache-check',
    task: 'Review the cache',
    kind: 'review',
    target: 'redis-client',
    job: cache,
  });
  carnet.findings.replace(session, 'cache-check', [
    {
      severity: 'blocking',
      location: 'src/cache.ts:12',
      text: 'The client never closes on shutdown',
      fix: 'Quit the client in the shutdown hook',
      route: 'send back',
    },
    {
      severity: 'to_fix',
      location: 'src/session-store.ts:40',
      text: 'Sessions are cached without a TTL',
      fix: 'Expire them with the session cookie',
      route: 'implement',
    },
    {
      severity: 'suggestion',
      location: 'src/cache.ts:30',
      text: 'The TTL is a magic number',
      route: 'in main',
    },
  ]);
  carnet.agents.update(session, 'cache-check', { status: 'review' });
}
