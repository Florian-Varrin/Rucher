import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { connect as connectSocket } from 'node:net';
import { join } from 'node:path';
import { Client as McpClient, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { afterEach, expect, test, vi } from 'vite-plus/test';
import { createWorkspace, interactiveHolder, openCarnetStore } from '@rucher/core';
import {
  PROTOCOL_VERSION,
  type ChatTarget,
  ERROR_CODES,
  type Client,
  type EventName,
  type EventPayload,
  KIND_DEFAULTS,
  ProtocolError,
  WORKFLOW_STEP_DEFAULTS,
} from '@rucher/protocol';
import { connectOrSpawn } from '@rucher/protocol/node';
import { rucherPaths, serverLockPath } from '@rucher/system';
import { type RunningServer, startServer } from '../src/index.ts';
import { fakeHarness } from './fake-harness.ts';
import { roomy } from './roomy.ts';

const stops: (() => Promise<void>)[] = [];

afterEach(async () => {
  for (const stop of stops.splice(0)) await stop();
});

function home(): NodeJS.ProcessEnv {
  const root = mkdtempSync(join(tmpdir(), 'rucher-server-'));
  return {
    RUCHER_HOME: root,
    HOME: root,
    CLAUDE_CONFIG_DIR: join(root, 'claude'),
    // A server started from inside a Claude Code session inherits that session's variables.
    RUCHER_SESSION_ID: 'launcher-session',
    CLAUDE_CODE_SESSION_ID: 'launcher-conversation',
    CLAUDE_PID: '1',
    CLAUDECODE: '1',
  };
}

const seen: { limit: number; afterMax?: number; before?: string; after?: string }[] = [];

function options(env: NodeJS.ProcessEnv, harness = fakeHarness()) {
  return {
    env,
    version: '0.0.0-test',
    harness: () => harness,
    history: (session: string, _cwd: string, query: { limit: number; before?: string }) => {
      seen.push(query);
      return Promise.resolve({
        messages: [
          { id: 'm1', role: 'user' as const, text: `history of ${session}`, context: [] },
          {
            id: 'm2',
            role: 'user' as const,
            text: 'Agent cache finished',
            kind: 'event' as const,
            context: [],
          },
        ],
        start: 4,
        total: 6,
      });
    },
    socketPath: join(env.RUCHER_HOME!, 'run', 'server.sock'),
    pollMs: 20,
    idleMinutes: 0,
    decider: roomy,
  };
}

async function boot(idleMinutes = 0, pollMs = 20, closeTimeoutMs?: number) {
  const env = home();
  const repo = join(env.RUCHER_HOME!, 'repos', 'shop-api');
  mkdirSync(repo, { recursive: true });
  createWorkspace('shop', { repos: [repo], env });
  const harness = fakeHarness();
  const server = await startServer({
    ...options(env, harness),
    idleMinutes,
    pollMs,
    ...(closeTimeoutMs === undefined ? {} : { closeTimeoutMs }),
  });
  stops.push(() => server.stop());
  return { env, server, harness, repo };
}

// By default the session that leads a job judges its hand-ins first.
function leaveToUser(env: NodeJS.ProcessEnv): void {
  writeFileSync(
    join(rucherPaths(env).config, 'config.json'),
    JSON.stringify({ autonomy: { gestures: { question: 'human', triage: 'human' } } }),
  );
}

async function connect(server: RunningServer): Promise<Client> {
  const client = await connectOrSpawn({
    socketPath: server.socketPath,
    clientInfo: { name: 'test' },
  });
  stops.unshift(() => Promise.resolve(client.close()));
  return client;
}

function next<E extends EventName>(
  client: Client,
  event: E,
  match: (payload: EventPayload<E>) => boolean = () => true,
): Promise<EventPayload<E>> {
  return new Promise((resolve) => {
    const off = client.on(event, (payload) => {
      if (!match(payload)) return;
      off();
      resolve(payload);
    });
  });
}

test('status, workspace list and config show answer through the socket', async () => {
  const { server } = await boot();
  const client = await connect(server);
  const status = await client.request('server.status', {});
  expect(status).toMatchObject({
    version: '0.0.0-test',
    clients: 1,
    runners: 0,
    sessions: [],
    mcp: { url: server.mcpUrl },
    harness: null,
  });
  expect(server.mcpUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/mcp$/);
  const [info] = status.harnesses;
  expect(info).toMatchObject({
    id: 'claude-code',
    capabilities: { fork: true, images: false, permissionModes: ['default', 'auto'] },
  });
  expect(info!.capabilities).not.toHaveProperty('effort');
  expect((await client.request('state.snapshot', {})).harnesses).toEqual(status.harnesses);
  const { workspaces } = await client.request('workspace.list', {});
  expect(workspaces).toEqual([expect.objectContaining({ name: 'shop', repos: ['shop-api'] })]);
  const config = await client.request('config.show', { workspace: 'shop' });
  expect(config.values['server.idleMinutes']).toBe(15);
});

test('a second server on the same home is refused; a dead holder lock is taken over', async () => {
  const { env } = await boot();
  await expect(
    startServer({ ...options(env), socketPath: join(env.RUCHER_HOME!, 'run', 'other.sock') }),
  ).rejects.toThrow(/already runs/);

  const other = home();
  mkdirSync(join(other.RUCHER_HOME!, 'run'), { recursive: true });
  writeFileSync(serverLockPath(other), JSON.stringify({ pid: 2 ** 22 + 1, pidStart: 'gone' }));
  const taken = await startServer(options(other));
  stops.push(() => taken.stop());
  expect(JSON.parse(readFileSync(serverLockPath(other), 'utf8')).pid).toBe(process.pid);
});

test('a created session runs its main: chat, turn, history, close', async () => {
  const { server, harness, env, repo } = await boot();
  const client = await connect(server);
  const { session } = await client.request('session.create', {
    workspace: 'shop',
    name: 'cache',
    kind: 'active',
    effort: 'high',
  });
  expect(session).toMatchObject({
    name: 'cache',
    interface: 'rucher',
    mode: 'server',
    harness: 'claude-code',
    attachedTo: { kind: 'server' },
    activity: 'idle',
  });
  const runner = harness.runners[0]!;
  expect(runner.opts).toMatchObject({ sessionId: session.id, effort: 'high', access: 'main' });
  expect(runner.opts.roots).toEqual([runner.opts.cwd, repo]);
  expect(runner.opts.mcp.url).toBe(server.mcpUrl);
  expect(runner.opts.env?.RUCHER_SESSION_ID).toBe(session.id);
  expect(runner.opts.systemAppend).toContain('cache');

  const reasoning = next(client, 'chat.reasoning');
  const reply = next(client, 'chat.message', (payload) => payload.role === 'assistant');
  expect(
    await client.request('chat.send', { session: 'cache', target: { to: 'main' }, text: 'hi' }),
  ).toEqual({ accepted: true, messageId: expect.any(String), state: 'sent' });
  expect(await reply).toMatchObject({ session: session.id, role: 'assistant', text: 'echo: hi' });
  expect((await reasoning).text).toBe('thinking');

  const history = await client.request('chat.history', { session: 'cache' });
  expect(history.messages).toEqual([
    { id: 'm1', role: 'user', text: `history of ${session.id}`, context: [], at: null },
    {
      id: 'm2',
      role: 'user',
      text: 'Agent cache finished',
      kind: 'event',
      context: [],
      at: null,
    },
  ]);
  expect(history).toMatchObject({ start: 4, total: 6 });
  expect(seen.at(-1)).toEqual({ limit: 50 });

  await client.request('chat.history', { session: 'cache', limit: 5000, before: 'm2' });
  expect(seen.at(-1)).toEqual({ limit: 1000, before: 'm2' });
  await client.request('chat.history', { session: 'cache', limit: 10, after: 'm1' });
  expect(seen.at(-1)).toEqual({ limit: 10, afterMax: 1000, after: 'm1' });
  await expect(
    client.request('chat.history', { session: 'cache', before: 'm2', after: 'm1' }),
  ).rejects.toBeInstanceOf(ProtocolError);

  await expect(
    client.request('chat.send', { session: 'cache', target: { to: 'thread', id: 1 }, text: 'x' }),
  ).rejects.toBeInstanceOf(ProtocolError);

  const { sessions } = await client.request('session.list', { workspace: 'shop' });
  expect(sessions.map((item) => [item.name, item.attachedTo?.kind])).toEqual([['cache', 'server']]);
  expect(sessions[0]!.lastActiveAt).toEqual(expect.any(String));

  const compacted = await client.request('chat.compact', {
    session: 'cache',
    target: { to: 'main' },
    focus: 'the cache',
  });
  expect(compacted).toEqual({ compacted: true });
  expect(runner.sent.at(-1)?.text).toBe('/compact the cache');

  const closed = await client.request('session.close', { session: 'cache' });
  expect(closed.session).toMatchObject({ activity: 'idle', attachedTo: null });
  expect(runner.closed).toBe(true);
  const store = openCarnetStore({ env });
  expect(store.turn(session.id)).toBeNull();
  store.close();
});

test('the main reaches Carnet over HTTP with its own token, revoked at close', async () => {
  const { server, harness, env } = await boot();
  const client = await connect(server);
  const { session } = await client.request('session.create', {
    workspace: 'shop',
    name: 'mcp',
    kind: 'active',
  });
  const { url, token } = harness.runners[0]!.opts.mcp;
  const connectMcp = async () => {
    const mcp = new McpClient({ name: 'test', version: '0.0.0' });
    await mcp.connect(
      new StreamableHTTPClientTransport(new URL(url), {
        requestInit: { headers: { Authorization: `Bearer ${token}` } },
      }),
    );
    return mcp;
  };
  const mcp = await connectMcp();
  await mcp.callTool({ name: 'table_set', arguments: { text: 'Through the server' } });
  await mcp.close();
  const store = openCarnetStore({ env });
  expect(store.forSession(session.id).table.get(session.id)?.text).toBe('Through the server');
  store.close();
  await client.request('session.close', { session: 'mcp' });
  await expect(connectMcp()).rejects.toThrow();
});

test('a scripted runner calls Carnet tools over its MCP URL with its token', async () => {
  const { server, env } = await boot();
  const client = await connect(server);
  const { session } = await client.request('session.create', {
    workspace: 'shop',
    name: 'scripted',
    kind: 'active',
  });
  const tool = next(client, 'chat.tool');
  const reply = next(client, 'chat.message');
  await client.request('chat.send', {
    session: 'scripted',
    target: { to: 'main' },
    text: 'call table_set {"text":"Scripted"}',
  });
  expect(await tool).toMatchObject({
    name: 'table_set',
    line: 'uses table_set',
    category: 'other',
    raw: { text: 'Scripted' },
    status: 'started',
  });
  expect((await reply).text).not.toContain('failed');
  const store = openCarnetStore({ env });
  expect(store.forSession(session.id).table.get(session.id)?.text).toBe('Scripted');
  store.close();
  await client.request('session.close', { session: 'scripted' });
});

test('a permission goes to every client and the first answer wins', async () => {
  const { server } = await boot();
  const first = await connect(server);
  const second = await connect(server);
  await first.request('session.create', { workspace: 'shop', name: 'perm', kind: 'active' });
  const asked = next(second, 'permission.requested');
  const seenByFirst = next(first, 'permission.requested');
  await first.request('chat.send', {
    session: 'perm',
    target: { to: 'main' },
    text: 'ask pnpm add ioredis',
  });
  const request = await asked;
  const late = await connect(server);
  const { runners } = await late.request('state.snapshot', {});
  expect(runners[0]?.permissions).toEqual([
    {
      id: request.id,
      tool: 'Bash',
      line: 'runs `ask pnpm add ioredis`',
      category: 'run',
      raw: { command: 'ask pnpm add ioredis' },
      toolCallId: `call-${request.id}`,
      cause: 'mode',
      sessionGrants: ['Bash(pnpm add:*)'],
    },
  ]);
  expect((await seenByFirst).id).toBe(request.id);
  const resolved = next(first, 'permission.resolved');
  const reply = next(first, 'chat.message');
  expect(await second.request('permission.resolve', { id: request.id, decision: 'allow' })).toEqual(
    { resolved: true },
  );
  expect(await first.request('permission.resolve', { id: request.id, decision: 'deny' })).toEqual({
    resolved: false,
  });
  expect(await resolved).toMatchObject({ id: request.id, decision: 'allow' });
  expect((await reply).text).toBe('allowed');
});

test('an interrupt settles a pending permission for every client', async () => {
  const { server } = await boot();
  const client = await connect(server);
  await client.request('session.create', { workspace: 'shop', name: 'stop', kind: 'active' });
  expect((await client.request('server.status', {})).sessions).toEqual([
    { id: expect.any(String), name: 'stop' },
  ]);
  const asked = next(client, 'permission.requested');
  await client.request('chat.send', { session: 'stop', target: { to: 'main' }, text: 'ask go' });
  const request = await asked;
  const settled = next(client, 'permission.resolved');
  expect(
    await client.request('chat.interrupt', { session: 'stop', target: { to: 'main' } }),
  ).toEqual({ interrupted: true });
  expect(await settled).toMatchObject({ id: request.id, decision: 'deny' });
  const { runners } = await client.request('state.snapshot', {});
  expect(runners[0]?.permissions).toEqual([]);
});

test('subscribers get the changes feed and the events derived from it', async () => {
  const { server } = await boot();
  const watcher = await connect(server);
  const snapshot = await watcher.request('state.snapshot', {});
  expect(snapshot.workspaces.map((view) => view.workspace)).toEqual(['shop']);
  await watcher.request('state.subscribe', { since: snapshot.seq });
  const changed = next(watcher, 'session.changed');
  // A permission holds the turn, so the poll sees it whatever its timing.
  const turn = next(watcher, 'turn.changed', (payload) => payload.turn === 'waiting');
  const driver = await connect(server);
  const { session } = await driver.request('session.create', {
    workspace: 'shop',
    name: 'feed',
    kind: 'active',
  });
  expect((await changed).session).toBe(session.id);
  await driver.request('chat.send', { session: 'feed', target: { to: 'main' }, text: 'ask go' });
  expect((await turn).session).toBe(session.id);
  const after = await watcher.request('state.snapshot', {});
  expect(after.runners).toEqual([
    {
      session: session.id,
      agent: null,
      harness: 'claude-code',
      activity: expect.any(String),
      permissions: [expect.objectContaining({ tool: 'Bash' })],
      compact: true,
      images: false,
    },
  ]);
  const late = await connect(server);
  const backlog = next(late, 'changes');
  await late.request('state.subscribe', { since: snapshot.seq });
  expect((await backlog).changes.length).toBeGreaterThan(0);
});

test('agents, reports, questions and findings read through the socket, and answers write', async () => {
  const { server, env } = await boot(0, 60_000);
  const client = await connect(server);
  const store = openCarnetStore({ env });
  const carnet = store.workspace('shop');
  const id = 'c1a2b3c4-0000-4000-8000-000000000003';
  carnet.sessions.create({ id, kind: 'active', name: 'reads', cwd: env.RUCHER_HOME! });
  const report = (name: string, body: string) => {
    const path = join(env.RUCHER_HOME!, `${name}.md`);
    writeFileSync(path, body);
    return path;
  };
  carnet.agents.start(id, { name: 'cache', task: 't', kind: 'plan' });
  carnet.agents.finishWith(id, 'cache', {
    reportPath: report('cache', '## Plan\n\n1. x\n'),
    questions: [{ text: 'Where?', recommendation: 'Redis' }],
  });
  carnet.agents.create(id, { name: 'cart', task: 't', kind: 'implement', isolated: '/wt/cart' });
  carnet.agents.finishWith(id, 'cart', { reportPath: report('cart', '## Done\n\n- cart\n') });
  carnet.agents.start(id, { name: 'cart-check', task: 't', kind: 'review', target: 'cart' });
  carnet.agents.finishWith(id, 'cart-check', {
    reportPath: report('check', '## Verdict\n\nOK\n'),
    findings: [{ severity: 'to_fix', text: 'no index' }],
  });
  store.close();

  const { agents } = await client.request('agent.list', { session: 'reads' });
  expect(agents.map((agent) => [agent.name, agent.status])).toEqual(
    expect.arrayContaining([
      ['cache', 'answer'],
      ['cart', 'apply'],
      ['cart-check', 'review'],
    ]),
  );
  const { summary } = await client.request('agent.report', { session: id, agent: 'cache' });
  expect(summary).toMatchObject({ agent: { name: 'cache' }, questions: { open: 1, total: 1 } });
  expect(await client.request('questions.list', { session: id, agent: 'cache' })).toMatchObject({
    questions: [{ n: 1, text: 'Where?', answer: null }],
    discussing: [],
  });
  const findings = await client.request('findings.list', { session: id, agent: 'cart-check' });
  expect(findings).toMatchObject({ findings: [{ n: 1, severity: 'to_fix' }], inRun: false });
  const answered = await client.request('questions.answer', {
    session: id,
    agent: 'cache',
    answers: [{ n: 1, answer: 'Redis' }],
  });
  expect(answered).toMatchObject({ answered: 1, open: 0, status: 'review' });
  expect(await client.request('chat.history', { session: id, agent: 'cache' })).toEqual({
    messages: [],
    start: 0,
    total: 0,
    queued: [],
    nextImage: 1,
  });
});

test('the editors check, save and customize kinds and workflows in their layers', async () => {
  const { server, env } = await boot();
  const client = await connect(server);
  const draft = {
    layer: 'workspace' as const,
    name: 'security-review',
    extends: 'review',
    fields: { abbr: 'sr', supervisor: ['plan'] },
    body: 'Review the worktree for security.',
  };
  const { problems } = await client.request('kinds.check', {
    workspace: 'shop',
    draft,
  });
  expect(problems).toEqual([
    expect.objectContaining({
      name: 'security-review',
      message: 'supervisor plan needs produces plan',
    }),
  ]);
  const refused = await client
    .request('kinds.save', { workspace: 'shop', ...draft })
    .catch((error: unknown) => error);
  expect((refused as ProtocolError).data).toEqual({ code: 'INVALID_KIND' });
  expect((refused as ProtocolError).message).toMatch(/supervisor plan needs produces plan/);

  const saved = await client.request('kinds.save', {
    workspace: 'shop',
    ...draft,
    fields: { abbr: 'sr' },
  });
  expect(saved).toMatchObject({ name: 'security-review', layer: 'workspace', created: true });
  expect(readFileSync(saved.path, 'utf8')).toContain('extends: review');
  expect(await client.request('kinds.check', { workspace: 'shop' })).toEqual({
    problems: [],
    resolved: null,
    sources: null,
  });
  const valid = await client.request('kinds.check', {
    workspace: 'shop',
    draft: { ...draft, name: 'security-audit', fields: { abbr: 'sa' } },
  });
  expect(valid.problems).toEqual([]);
  expect(valid.sources).toMatchObject({
    abbr: 'security-audit',
    mode: 'review',
    contract: 'security-audit',
  });
  expect(valid.resolved).toMatchObject({
    name: 'security-audit',
    layer: 'workspace',
    abbr: 'sa',
    mode: 'cold',
    contract: 'Review the worktree for security.',
  });
  const flowDraft = {
    layer: 'workspace' as const,
    name: 'two-reviews',
    fields: { steps: [{ kind: 'review' }, { kind: 'review' }] },
    body: '',
  };
  const flowCheck = await client.request('workflows.check', {
    workspace: 'shop',
    draft: flowDraft,
  });
  expect(flowCheck.problems).not.toEqual([]);
  expect(flowCheck.resolved).toMatchObject({ name: 'two-reviews', steps: flowDraft.fields.steps });
  expect(await client.request('workflows.check', { workspace: 'shop' })).toEqual({
    problems: [],
    resolved: null,
  });
  expect((await client.request('kinds.list', { workspace: 'shop' })).defaults).toEqual(
    KIND_DEFAULTS,
  );
  expect((await client.request('workflows.list', { workspace: 'shop' })).defaults).toEqual(
    WORKFLOW_STEP_DEFAULTS,
  );

  const masked = await client.request('workflows.customize', { name: 'feature', layer: 'user' });
  expect(masked.path).toBe(join(env.RUCHER_HOME!, 'config', 'workflows', 'feature.md'));
  const builtIn = await client
    .request('kinds.save', { layer: 'built-in', name: 'review', fields: {}, body: '' } as never)
    .catch((error: unknown) => error);
  expect((builtIn as ProtocolError).message).toMatch(/Invalid kinds.save params/);
});

test('held sessions refuse other holders; resume refuses another interface; restart releases', async () => {
  const { server, env } = await boot();
  const client = await connect(server);
  const { session } = await client.request('session.create', {
    workspace: 'shop',
    name: 'held',
    kind: 'active',
  });
  const store = openCarnetStore({ env });
  const carnet = store.workspace('shop');
  // The server's liveness comes from its lock, held by this very process.
  expect(() =>
    carnet.sessions.attach(session.id, interactiveHolder(process.pid, new Date().toISOString())),
  ).toThrow(expect.objectContaining({ code: 'ATTACHED' }));
  carnet.sessions.create({
    id: 'c1a2b3c4-0000-4000-8000-000000000001',
    kind: 'active',
    name: 'cli',
    cwd: env.RUCHER_HOME!,
  });
  await expect(client.request('session.resume', { session: 'cli' })).rejects.toMatchObject({
    data: { code: 'INTERFACE_MISMATCH' },
  });
  client.close();
  await server.stop();
  // A crash leaves the session held in Carnet; the next server releases it.
  carnet.sessions.attach(session.id, { kind: 'server' });
  const again = await startServer(options(env));
  stops.push(() => again.stop());
  expect(carnet.sessions.require(session.id)).toMatchObject({ status: 'idle', attachedTo: null });
  store.close();
});

test('takeOver moves a detached terminal session to the server, in its run directory only', async () => {
  const { server, harness, env } = await boot();
  const client = await connect(server);
  const store = openCarnetStore({ env });
  const carnet = store.workspace('shop');
  const runDirectory = carnet.requireWorkspace().runDirectory;
  carnet.sessions.create({
    id: 'c1a2b3c4-0000-4000-8000-00000000000a',
    kind: 'active',
    name: 'term',
    cwd: runDirectory,
  });
  carnet.sessions.create({
    id: 'c1a2b3c4-0000-4000-8000-00000000000b',
    kind: 'active',
    name: 'elsewhere',
    cwd: env.RUCHER_HOME!,
  });
  carnet.sessions.create({
    id: 'c1a2b3c4-0000-4000-8000-00000000000c',
    kind: 'active',
    name: 'open',
    cwd: runDirectory,
  });
  carnet.sessions.attach(
    'c1a2b3c4-0000-4000-8000-00000000000c',
    interactiveHolder(process.pid, new Date().toISOString()),
  );

  await expect(client.request('session.resume', { session: 'term' })).rejects.toMatchObject({
    data: { code: 'INTERFACE_MISMATCH' },
  });
  const { session } = await client.request('session.resume', { session: 'term', takeOver: true });
  expect(session).toMatchObject({ name: 'term', interface: 'rucher', mode: 'server' });
  expect(harness.runners.at(-1)?.opts.sessionId).toBe('c1a2b3c4-0000-4000-8000-00000000000a');

  await expect(
    client.request('session.resume', { session: 'elsewhere', takeOver: true }),
  ).rejects.toMatchObject({ data: { code: 'INTERFACE_MISMATCH' } });
  await expect(
    client.request('session.resume', { session: 'open', takeOver: true }),
  ).rejects.toMatchObject({ data: { code: 'ATTACHED' } });
  expect(carnet.sessions.require('c1a2b3c4-0000-4000-8000-00000000000c').interface).toBe(
    'claude-code',
  );
  store.close();
});

test('a restarted server resumes a session under its harness id', async () => {
  const { server, env } = await boot();
  const client = await connect(server);
  const { session } = await client.request('session.create', {
    workspace: 'shop',
    name: 'again',
    kind: 'active',
  });
  client.close();
  await server.stop();
  const harness = fakeHarness();
  const restarted = await startServer(options(env, harness));
  stops.push(() => restarted.stop());
  const other = await connect(restarted);
  const reply = next(other, 'chat.message');
  await other.request('chat.send', { session: 'again', target: { to: 'main' }, text: 'back' });
  expect((await reply).session).toBe(session.id);
  expect(harness.runners[0]!.opts.sessionId).toBe(session.id);
});

test('stop without force keeps a server with open sessions; the log records the work', async () => {
  const { server, env } = await boot();
  const client = await connect(server);
  await client.request('session.create', { workspace: 'shop', name: 'busy', kind: 'active' });
  expect(await client.request('server.stop', {})).toEqual({ stopping: false, runners: 1 });
  const stopped = server.stopped;
  expect(await client.request('server.stop', { force: true })).toEqual({
    stopping: true,
    runners: 1,
  });
  await stopped;
  const log = readFileSync(join(env.RUCHER_HOME!, 'state', 'server.log'), 'utf8');
  expect(log).toMatch(/server 0\.0\.0-test started/);
  expect(log).toMatch(/session .* closed/);
  expect(log).toMatch(/server stopped/);
});

test('an idle server stops by itself', async () => {
  const { server } = await boot(0.001);
  await server.stopped;
});

test('a subscriber behind purged changes is told to resync', async () => {
  const { server, env } = await boot();
  const client = await connect(server);
  await client.request('session.create', { workspace: 'shop', name: 'old', kind: 'active' });
  const { seq } = await client.request('state.snapshot', {});
  expect(await client.request('state.subscribe', { since: seq })).toEqual({ seq, resync: false });
  const store = openCarnetStore({ env });
  store.workspace(null).changes.purge(-1000);
  store.close();
  expect(await client.request('state.subscribe', { since: 0 })).toEqual({ seq, resync: true });
});

test('a snapshot reports the feed position of what it read: subscribing from it replays nothing', async () => {
  // No poll runs during the test: only the snapshot moves the feed.
  const { server, env } = await boot(0, 60_000);
  const client = await connect(server);
  const store = openCarnetStore({ env });
  store.workspace('shop').sessions.create({
    id: 'c1a2b3c4-0000-4000-8000-000000000002',
    kind: 'active',
    name: 'outside',
    cwd: env.RUCHER_HOME!,
  });
  const written = store.lastSeq();
  store.close();
  const snapshot = await client.request('state.snapshot', {});
  expect(snapshot.seq).toBe(written);
  const batches: unknown[] = [];
  client.on('changes', (payload) => batches.push(payload));
  expect(await client.request('state.subscribe', { since: snapshot.seq })).toEqual({
    seq: written,
    resync: false,
  });
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(batches).toEqual([]);
});

test('a catch-up subscribe answers first, then sends the changes it missed', async () => {
  const { server } = await boot();
  const client = await connect(server);
  const { seq } = await client.request('state.snapshot', {});
  await client.request('session.create', { workspace: 'shop', name: 'later', kind: 'active' });
  const socket = connectSocket(server.socketPath);
  const lines: { id?: number; method?: string }[] = [];
  let buffer = '';
  socket.on('data', (chunk) => {
    buffer += chunk.toString('utf8');
    let end;
    while ((end = buffer.indexOf('\n')) !== -1) {
      lines.push(JSON.parse(buffer.slice(0, end)) as { id?: number; method?: string });
      buffer = buffer.slice(end + 1);
    }
  });
  stops.unshift(() => Promise.resolve(void socket.destroy()));
  const send = (id: number, method: string, params: unknown) =>
    socket.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
  send(1, 'initialize', { protocolVersion: PROTOCOL_VERSION, client: { name: 'raw' } });
  send(2, 'state.subscribe', { since: seq });
  await vi.waitFor(() => expect(lines.some((line) => line.method === 'changes')).toBe(true));
  const result = lines.findIndex((line) => line.id === 2);
  const changes = lines.findIndex((line) => line.method === 'changes');
  expect(result).toBeGreaterThan(-1);
  expect(result).toBeLessThan(changes);
});

test("a closing session refuses another client and ignores its runner's late events", async () => {
  const { server, env, harness } = await boot();
  const closer = await connect(server);
  const sender = await connect(server);
  const { session } = await closer.request('session.create', {
    workspace: 'shop',
    name: 'shut',
    kind: 'active',
  });
  let open!: () => void;
  harness.runners[0]!.closeGate = new Promise((resolve) => (open = resolve));
  const closing = closer.request('session.close', { session: 'shut' });
  await vi.waitFor(() => expect(harness.runners[0]!.closed).toBe(true));
  await expect(
    sender.request('chat.send', { session: 'shut', target: { to: 'main' }, text: 'hi' }),
  ).rejects.toThrow(/is closing/);
  await expect(sender.request('session.resume', { session: 'shut' })).rejects.toThrow(/is closing/);
  open();
  expect((await closing).session).toMatchObject({ activity: 'idle', attachedTo: null });
  expect(harness.runners).toHaveLength(1);
  const store = openCarnetStore({ env });
  expect(store.turn(session.id)).toBeNull();
  store.close();
  expect((await closer.request('server.status', {})).runners).toBe(0);
});

test('a take-over whose harness fails to start leaves the session to its terminal', async () => {
  const { server, harness, env } = await boot();
  const client = await connect(server);
  const store = openCarnetStore({ env });
  const carnet = store.workspace('shop');
  const id = 'c1a2b3c4-0000-4000-8000-00000000000d';
  carnet.sessions.create({
    id,
    kind: 'active',
    name: 'term',
    cwd: carnet.requireWorkspace().runDirectory,
  });
  harness.startError = new Error('claude exited');
  await expect(
    client.request('session.resume', { session: 'term', takeOver: true }),
  ).rejects.toMatchObject({ data: { code: 'HARNESS_UNAVAILABLE' } });
  expect(carnet.sessions.require(id)).toMatchObject({
    interface: 'claude-code',
    attachedTo: null,
  });
  delete harness.startError;
  const { session } = await client.request('session.resume', { session: 'term', takeOver: true });
  expect(session).toMatchObject({ interface: 'rucher', mode: 'server' });
  store.close();
});

test('a session whose harness fails to start leaves its name free', async () => {
  const { server, harness } = await boot();
  const client = await connect(server);
  harness.startError = new Error('claude exited');
  await expect(
    client.request('session.create', { workspace: 'shop', name: 'retry', kind: 'active' }),
  ).rejects.toMatchObject({
    message: 'Session retry did not start: claude exited',
    data: { code: 'HARNESS_UNAVAILABLE', hint: expect.stringContaining('create it again') },
  });
  expect((await client.request('server.status', {})).runners).toBe(0);
  delete harness.startError;
  const { session } = await client.request('session.create', {
    workspace: 'shop',
    name: 'retry',
    kind: 'active',
  });
  expect(session).toMatchObject({ name: 'retry', activity: 'idle' });
  // A death is reported as an error and a failed turn, or thrown by the event stream.
  for (const [name, reported] of [
    ['died', true],
    ['thrown', false],
  ] as const) {
    harness.streamError = new Error('claude died');
    harness.deathReported = reported;
    await client.request('session.create', { workspace: 'shop', name, kind: 'active' });
    await vi.waitFor(async () =>
      expect((await client.request('server.status', {})).runners).toBe(1),
    );
    delete harness.streamError;
    expect(
      (await client.request('session.create', { workspace: 'shop', name, kind: 'active' })).session
        .name,
    ).toBe(name);
    await client.request('session.close', { session: name });
  }
});

test.each(['nothing', 'a message', 'an agent', 'a closed agent', 'a reference'])(
  'a new session that dies after %s is removed only if it got nothing',
  async (got) => {
    const { server, harness, env } = await boot();
    const client = await connect(server);
    const { session } = await client.request('session.create', {
      workspace: 'shop',
      name: 'early',
      kind: 'active',
    });
    const main = harness.runners[0]!;
    if (got === 'a message') {
      // The harness keeps them unread: it has shown no sign of life.
      main.holding = true;
      for (const text of ['sent', 'queued']) {
        await client.request('chat.send', { session: session.id, target: { to: 'main' }, text });
      }
    }
    if (got === 'a reference') {
      const path = join(env.RUCHER_HOME!, 'notes.md');
      writeFileSync(path, '# Notes\n');
      await client.request('ref.add', { session: session.id, path });
    }
    if (got === 'an agent' || got === 'a closed agent') {
      await client.request('agent.create', {
        session: session.id,
        name: 'look',
        task: 'look',
        kind: 'research',
        mode: 'cold',
        mission: 'Look.',
      });
    }
    if (got === 'a closed agent') {
      const store = openCarnetStore({ env });
      store.workspace('shop').agents.drop(session.id, 'look');
      store.close();
    }
    main.report({ type: 'error', message: 'claude died' });
    main.report({ type: 'turn-end', reason: 'failed' });
    await main.close();
    await vi.waitFor(async () => {
      const { sessions } = await client.request('session.list', { workspace: 'shop' });
      expect(sessions.filter((item) => item.holder === 'server')).toEqual([]);
      expect(sessions.map((item) => item.name)).toEqual(got === 'nothing' ? [] : ['early']);
    });
    const log = readFileSync(join(env.RUCHER_HOME!, 'state', 'server.log'), 'utf8');
    expect(log.includes('never started: removed')).toBe(got === 'nothing');
    expect(log).not.toContain('not removed');
  },
);

test('a failed reopen keeps an existing session that has no conversation yet', async () => {
  const { server, harness, env } = await boot();
  const client = await connect(server);
  const { session } = await client.request('session.create', {
    workspace: 'shop',
    name: 'keep',
    kind: 'active',
  });
  await client.request('session.close', { session: 'keep' });
  harness.startError = new Error('claude exited');
  await expect(client.request('session.resume', { session: 'keep' })).rejects.toMatchObject({
    data: { code: 'HARNESS_UNAVAILABLE', hint: expect.stringContaining('rucher server chat keep') },
  });
  delete harness.startError;
  harness.streamError = new Error('claude died');
  await client.request('session.resume', { session: 'keep' });
  await vi.waitFor(async () => expect((await client.request('server.status', {})).runners).toBe(0));
  const store = openCarnetStore({ env });
  expect(store.workspace('shop').sessions.get(session.id)).toMatchObject({
    name: 'keep',
    status: 'idle',
  });
  store.close();
});

test('a message to a detached server session reopens it', async () => {
  const { server, harness } = await boot();
  const client = await connect(server);
  const { session } = await client.request('session.create', {
    workspace: 'shop',
    name: 'detached',
    kind: 'active',
  });
  const closed = await client.request('session.close', { session: 'detached' });
  expect(closed.session).toMatchObject({ holder: 'none', can: { message: true } });
  await client.request('chat.send', {
    session: session.id,
    target: { to: 'main' },
    text: 'go on',
  });
  const listed = (await client.request('session.list', { workspace: 'shop' })).sessions;
  expect(listed.find((item) => item.id === session.id)).toMatchObject({ holder: 'server' });
  expect(harness.runners.at(-1)!.sent.at(-1)!.text).toContain('go on');
});

test('an agent on a closed session reopens its main, and starts even when the main cannot', async () => {
  const { server, harness, env } = await boot();
  const client = await connect(server);
  const { session } = await client.request('session.create', {
    workspace: 'shop',
    name: 'detached',
    kind: 'active',
  });
  await client.request('session.close', { session: 'detached' });
  const attached = async () =>
    (await client.request('session.list', { workspace: 'shop' })).sessions.find(
      (item) => item.id === session.id,
    )?.attachedTo;
  expect(await attached()).toBeNull();
  const create = (name: string) =>
    client.request('agent.create', {
      session: session.id,
      name,
      task: name,
      kind: 'research',
      mode: 'cold',
      mission: `${name}.`,
    });
  const agentRunner = (id: number) =>
    harness.runners.find((runner) => runner.opts.agent?.id === id && !runner.closed);
  const first = (await create('first')).agent.id;
  await vi.waitFor(async () => expect(await attached()).toMatchObject({ kind: 'server' }));
  expect(agentRunner(first)).toBeDefined();

  await client.request('session.close', { session: 'detached' });
  const start = harness.start.bind(harness);
  const resume = harness.resume.bind(harness);
  const refuseMain = (opts: { agent?: unknown }) => {
    if (opts.agent === undefined) throw new Error('main gone');
  };
  harness.start = (opts) => (refuseMain(opts), start(opts));
  harness.resume = (id, opts) => (refuseMain(opts), resume(id, opts));
  const second = (await create('second')).agent.id;
  await vi.waitFor(() => expect(agentRunner(second)).toBeDefined());
  expect(await attached()).toBeNull();
  await client.request('chat.send', {
    session: session.id,
    target: { to: 'agent', name: 'first' },
    text: 'again',
  });
  await vi.waitFor(() => expect(agentRunner(first)).toBeDefined());
  const log = readFileSync(join(env.RUCHER_HOME!, 'state', 'server.log'), 'utf8');
  expect(log.match(/did not reopen: .*main gone/g)).toHaveLength(2);
});

test('a runner that never stops is released once the close times out', async () => {
  const { server, harness } = await boot(0, 20, 50);
  const client = await connect(server);
  await client.request('session.create', { workspace: 'shop', name: 'stuck', kind: 'active' });
  harness.runners[0]!.closeGate = new Promise(() => {});
  expect((await client.request('session.close', { session: 'stuck' })).session).toMatchObject({
    activity: 'idle',
    attachedTo: null,
  });
  expect((await client.request('server.status', {})).runners).toBe(0);
  const reply = next(client, 'chat.message', (payload) => payload.role === 'assistant');
  await client.request('chat.send', { session: 'stuck', target: { to: 'main' }, text: 'back' });
  expect((await reply).text).toBe('echo: back');
});

test('chat.compact reaches the main, an agent and all, and refuses a thread', async () => {
  const { server, harness } = await boot();
  const client = await connect(server);
  const { session } = await client.request('session.create', {
    workspace: 'shop',
    name: 'compact',
    kind: 'active',
  });
  await client.request('chat.send', { session: 'compact', target: { to: 'main' }, text: 'hi' });
  const created = await client.request('agent.create', {
    session: session.id,
    name: 'look',
    task: 'Look',
    kind: 'research',
    mode: 'cold',
    mission: 'Look.',
  });
  const agent = harness.runners.find((runner) => runner.opts.agent?.id === created.agent.id)!;
  expect(
    await client.request('chat.compact', {
      session: 'compact',
      target: { to: 'agent', name: 'look' },
      focus: 'the cache',
    }),
  ).toEqual({ compacted: true });
  expect(agent.sent.at(-1)?.text).toBe('/compact the cache');
  expect(
    await client.request('chat.compact', { session: 'compact', target: { to: 'all' } }),
  ).toEqual({ compacted: true });
  expect(harness.runners[0]!.sent.at(-1)?.text).toBe('/compact');
  await expect(
    client.request('chat.compact', { session: 'compact', target: { to: 'thread', id: 1 } }),
  ).rejects.toBeInstanceOf(ProtocolError);
  harness.capabilities.compact = false;
  await expect(
    client.request('chat.compact', { session: 'compact', target: { to: 'main' } }),
  ).rejects.toBeInstanceOf(ProtocolError);
});

test('agent.later puts a waiting agent off, and refuses an agent that is not running', async () => {
  const { server, env } = await boot();
  leaveToUser(env);
  const client = await connect(server);
  const { session } = await client.request('session.create', {
    workspace: 'shop',
    name: 'later',
    kind: 'active',
  });
  for (const name of ['look', 'scan']) {
    await client.request('agent.create', {
      session: session.id,
      name,
      task: name,
      kind: 'research',
      mode: 'cold',
      mission: `${name}.`,
    });
    const path = join(env.RUCHER_HOME!, `${name}.md`);
    writeFileSync(path, '## For the main\n\n- done\n');
    await client.request('chat.send', {
      session: session.id,
      target: { to: 'agent', name },
      text: `call agent_done ${JSON.stringify({ name, report_path: path })}`,
    });
  }
  const waiting = async () =>
    (await client.request('state.snapshot', {})).workspaces[0]!.sessions[0]!.waiting.map(
      (agent) => agent.name,
    );
  await vi.waitFor(async () => expect((await waiting()).sort()).toEqual(['look', 'scan']));
  const first = (await waiting())[0]!;
  const result = await client.request('agent.later', { session: session.id, agent: first });
  expect(result.agent).toMatchObject({ name: first, later: 'plain', laterAfter: null });
  expect((await waiting())[1]).toBe(first);
  await expect(
    client.request('agent.later', { session: session.id, agent: first, after: first }),
  ).rejects.toBeInstanceOf(ProtocolError);
});

test('queue.reorder, kinds.delete, workflows.delete and agent.context answer a client', async () => {
  const { server, env } = await boot();
  leaveToUser(env);
  const client = await connect(server);
  const { session } = await client.request('session.create', {
    workspace: 'shop',
    name: 'queue',
    kind: 'active',
  });
  const report = (name: string) => {
    const path = join(env.RUCHER_HOME!, `${name}.md`);
    writeFileSync(path, '## For the main\n\n- done\n');
    return path;
  };
  for (const name of ['look', 'scan']) {
    await client.request('agent.create', {
      session: session.id,
      name,
      task: name,
      kind: 'research',
      mode: 'cold',
      mission: `${name}.`,
    });
    await client.request('chat.send', {
      session: session.id,
      target: { to: 'agent', name },
      text: `call agent_done ${JSON.stringify({ name, report_path: report(name) })}`,
    });
  }
  await vi.waitFor(async () => {
    const view = (await client.request('state.snapshot', {})).workspaces[0]!.sessions[0]!;
    expect(view.waiting.map((agent) => agent.name).sort()).toEqual(['look', 'scan']);
  });
  expect(
    await client.request('queue.reorder', { session: session.id, agents: ['scan', 'look'] }),
  ).toEqual({ agents: ['scan', 'look'] });
  const context = await client.request('agent.context', { session: session.id, agent: 'look' });
  expect(context).toMatchObject({ name: 'look', kind: 'research', mission: 'look.' });
  expect(context.attachments.every((part) => part.type !== 'workplace')).toBe(true);

  await client.request('kinds.save', {
    layer: 'user',
    name: 'checker',
    fields: {
      abbr: 'ck',
      mode: 'fork',
      access: 'read-only',
      produces: ['report'],
      supervisor: ['read'],
      then: ['inject'],
    },
    body: 'Check the docs.',
  });
  expect(await client.request('kinds.delete', { name: 'checker' })).toMatchObject({
    name: 'checker',
    layer: 'user',
  });
  await client.request('workflows.save', {
    layer: 'user',
    name: 'short',
    extends: 'feature',
    fields: {},
    body: '',
  });
  expect(await client.request('workflows.delete', { name: 'short' })).toMatchObject({
    name: 'short',
    layer: 'user',
  });
});

test('closing a session denies a pending permission, and an MCP write pokes the feed', async () => {
  const { server, harness } = await boot();
  const client = await connect(server);
  const { session } = await client.request('session.create', {
    workspace: 'shop',
    name: 'poke',
    kind: 'active',
  });
  await client.request('state.subscribe', { since: 0 });
  const asked = next(client, 'permission.requested');
  await client.request('chat.send', {
    session: 'poke',
    target: { to: 'main' },
    text: 'ask pnpm add ioredis',
  });
  await asked;
  const resolved = next(client, 'permission.resolved');
  await client.request('session.close', { session: 'poke' });
  expect(await resolved).toMatchObject({ decision: 'deny' });

  await client.request('session.resume', { session: 'poke' });
  const { url, token } = harness.runners.at(-1)!.opts.mcp;
  const mcp = new McpClient({ name: 'test', version: '0.0.0' });
  await mcp.connect(
    new StreamableHTTPClientTransport(new URL(url), {
      requestInit: { headers: { Authorization: `Bearer ${token}` } },
    }),
  );
  const changed = next(client, 'changes');
  await mcp.callTool({ name: 'table_set', arguments: { text: 'Poked' } });
  await changed;
  await mcp.close();
  expect(session.id).toBeTruthy();
});

test('a pending permission makes the session waiting and blocks its archive', async () => {
  const { server } = await boot();
  const client = await connect(server);
  await client.request('session.create', { workspace: 'shop', name: 'gate', kind: 'active' });
  const asked = next(client, 'permission.requested');
  await client.request('chat.send', {
    session: 'gate',
    target: { to: 'main' },
    text: 'ask pnpm add ioredis',
  });
  const request = await asked;
  const listed = await client.request('session.list', { workspace: 'shop' });
  expect(listed.sessions.find((session) => session.name === 'gate')).toMatchObject({
    activity: 'waiting',
    age: 'recent',
  });
  await expect(client.request('session.archive', { session: 'gate' })).rejects.toMatchObject({
    data: { code: 'SESSION_NOT_IDLE' },
  });
  await client.request('permission.resolve', { id: request.id, decision: 'allow' });
});

test('an idle session archives, leaves the list and cannot be resumed', async () => {
  const { server } = await boot();
  const client = await connect(server);
  await client.request('session.create', { workspace: 'shop', name: 'done', kind: 'active' });
  const { session } = await client.request('session.archive', { session: 'done' });
  expect(session.archivedAt).not.toBeNull();
  expect(session.age).toBe('archived');
  const listed = await client.request('session.list', { workspace: 'shop' });
  expect(listed.sessions.map((entry) => entry.name)).not.toContain('done');
  const all = await client.request('session.list', { workspace: 'shop', all: true });
  expect(all.sessions.map((entry) => entry.name)).toContain('done');
  await expect(client.request('session.resume', { session: 'done' })).rejects.toMatchObject({
    data: { code: 'SESSION_ARCHIVED' },
  });
});

test('find answers through the socket and leaves archived sessions out', async () => {
  const { server } = await boot();
  const client = await connect(server);
  await client.request('session.create', { workspace: 'shop', name: 'lookup', kind: 'active' });
  const none = await client.request('find', { question: 'zzzunmatched', workspace: 'shop' });
  expect(none).toEqual({ sessions: [] });
});

test('a client on another protocol is refused with the server version and its load', async () => {
  const { server } = await boot();
  const client = await connect(server);
  const idle = await rawInitialize(server, 1);
  expect(idle.error).toMatchObject({
    code: -32001,
    data: { server: PROTOCOL_VERSION, client: 1, version: '0.0.0-test', runners: 0, busy: 0 },
  });

  await client.request('session.create', { workspace: 'shop', name: 'gate', kind: 'active' });
  const asked = next(client, 'permission.requested');
  await client.request('chat.send', {
    session: 'gate',
    target: { to: 'main' },
    text: 'ask pnpm add ioredis',
  });
  await asked;
  const waiting = await rawInitialize(server, 1);
  expect(waiting.error?.data).toMatchObject({ runners: 1, busy: 0 });
});

async function rawInitialize(
  server: RunningServer,
  protocolVersion: number,
): Promise<{ error?: { code: number; data?: Record<string, unknown> } }> {
  const socket = connectSocket(server.socketPath);
  stops.unshift(() => Promise.resolve(void socket.destroy()));
  return await new Promise((resolve) => {
    socket.once('data', (chunk) => resolve(JSON.parse(chunk.toString('utf8').split('\n')[0]!)));
    socket.write(
      `${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion, client: { name: 'raw' } } })}\n`,
    );
  });
}

test('a draft method answers NOT_SUPPORTED', async () => {
  const { server } = await boot();
  const client = await connect(server);
  await expect(client.request('waves.launch', {})).rejects.toMatchObject({
    code: ERROR_CODES.NOT_SUPPORTED,
  });
});

test("a message sent during the main's turn is queued, and told where the main reads it", async () => {
  const { server, harness } = await boot();
  const client = await connect(server);
  await client.request('session.create', { workspace: 'shop', name: 'queue', kind: 'active' });
  const runner = harness.runners.at(-1)!;
  const events: string[] = [];
  client.on('chat.queued', (event) => events.push(`queued ${event.text}`));
  client.on('chat.withdrawn', (event) => events.push(`${event.reason} ${event.text}`));
  client.on('chat.message', (event) => {
    events.push(`${event.role} ${event.text}`);
  });
  const ids = [randomUUID(), randomUUID(), randomUUID(), randomUUID()] as const;
  const send = (text: string, messageId: string) =>
    client.request('chat.send', {
      session: 'queue',
      target: { to: 'main' },
      text,
      messageId,
      mode: 'steer',
    });
  const waiting = async () =>
    (await client.request('chat.history', { session: 'queue' })).queued?.map((item) => item.text);
  const turn = async () =>
    (await client.request('state.snapshot', {})).runners.find((item) => item.agent === null)
      ?.activity;

  expect(await send('ask first', ids[0])).toMatchObject({ messageId: ids[0], state: 'sent' });
  runner.holding = true;
  expect(await send('second', ids[1])).toMatchObject({ messageId: ids[1], state: 'forced' });
  await send('third', ids[2]);
  await send('fourth', ids[3]);
  expect(events).toEqual(['user ask first', 'queued second', 'queued third', 'queued fourth']);
  expect(await waiting()).toEqual(['second', 'third', 'fourth']);

  await runner.read('mid-turn');
  const withdraw = (messageId: string) =>
    client.request('chat.withdraw', { session: 'queue', messageId });
  expect(await withdraw(ids[2])).toEqual({ withdrawn: true });
  expect(await withdraw(ids[1])).toEqual({ withdrawn: false });
  expect(events.slice(4)).toEqual(['user second', 'withdrawn third']);

  runner.report({ type: 'turn-end', reason: 'done' });
  expect(await turn()).toBe('working');
  await runner.read('prompt');
  await vi.waitFor(() => expect(events).toContain('assistant echo: fourth'));
  expect(events.slice(6)).toEqual(['user fourth', 'assistant echo: fourth']);
  await vi.waitFor(async () => expect(await turn()).toBe('idle'));
  expect(await waiting()).toEqual([]);

  await send('ask again', randomUUID());
  await send('unread', randomUUID());
  await client.request('session.close', { session: 'queue' });
  // The runner holds both: neither was read.
  await vi.waitFor(async () => expect(await waiting()).toEqual(['ask again', 'unread']));
});

test('a turn that waits on a message taken back ends with it', async () => {
  const { server, harness } = await boot();
  const client = await connect(server);
  await client.request('session.create', { workspace: 'shop', name: 'back', kind: 'active' });
  const runner = harness.runners.at(-1)!;
  const messageId = randomUUID();
  await client.request('chat.send', { session: 'back', target: { to: 'main' }, text: 'ask go' });
  runner.holding = true;
  await client.request('chat.send', {
    session: 'back',
    target: { to: 'main' },
    text: 'more',
    messageId,
    mode: 'steer',
  });
  runner.report({ type: 'turn-end', reason: 'done' });
  await client.request('chat.withdraw', { session: 'back', messageId });
  const { runners } = await client.request('state.snapshot', {});
  expect(runners.map((item) => item.activity)).toEqual(['idle']);
});

test('what the model writes is told for the main and an agent, and ends with the turn', async () => {
  const { client, main, agent } = await compactions('typed');
  const events: { name: string }[] = [];
  client.on('chat.progress', ({ session: _session, agent: name = 'main', ...progress }) =>
    events.push({ name, ...progress }),
  );
  main.report({ type: 'progress', doing: 'thinking' });
  main.report({ type: 'progress', doing: null });
  main.report({ type: 'progress', doing: null });
  agent.report({ type: 'progress', doing: 'call', category: 'run' });
  agent.report({ type: 'turn-end', reason: 'failed' });
  main.report({ type: 'progress', doing: 'writing' });
  main.report({ type: 'turn-end', reason: 'interrupted' });
  await vi.waitFor(() => expect(events).toHaveLength(6));
  expect(events.filter((event) => event.name === 'main')).toEqual([
    { name: 'main', doing: 'thinking' },
    { name: 'main', doing: null },
    { name: 'main', doing: 'writing' },
    { name: 'main', doing: null },
  ]);
  expect(events.filter((event) => event.name === 'look')).toEqual([
    { name: 'look', doing: 'call', category: 'run' },
    { name: 'look', doing: null },
  ]);
});

test('a runner that stops mid-block ends what it was writing', async () => {
  const { client, session, main } = await compactions('halted');
  const events: unknown[] = [];
  client.on('chat.progress', (event) => events.push(event.doing));
  main.report({ type: 'progress', doing: 'writing' });
  await vi.waitFor(() => expect(events).toEqual(['writing']));
  await client.request('session.close', { session: session.id });
  await vi.waitFor(() => expect(events).toEqual(['writing', null]));
});

// A server session with an agent at work, and what clients hear of its compactions.
async function compactions(name: string) {
  const { server, harness } = await boot();
  const client = await connect(server);
  const { session } = await client.request('session.create', {
    workspace: 'shop',
    name,
    kind: 'active',
  });
  const created = await client.request('agent.create', {
    session: session.id,
    name: 'look',
    task: 'Look',
    kind: 'research',
    mode: 'cold',
    mission: 'ask look',
  });
  const main = harness.runners.find((runner) => runner.opts.agent === undefined)!;
  const agent = harness.runners.find((runner) => runner.opts.agent?.id === created.agent.id)!;
  const events: unknown[] = [];
  client.on('chat.compacting', (event) => events.push([event.agent ?? 'main', event.active]));
  client.on('chat.message', (event) => {
    if (event.kind === 'event') events.push([event.agent ?? 'main', event.messageId, event.text]);
  });
  const compacting = async () =>
    (await client.request('state.snapshot', {})).runners
      .filter((runner) => runner.compacting)
      .map((runner) => runner.agent);
  return { client, session, main, agent, events, compacting };
}

test('a compaction is told while it runs, then leaves its line, in the main and in an agent', async () => {
  const { main, agent, events, compacting } = await compactions('packed');
  main.report({ type: 'compacting', active: true });
  agent.report({ type: 'compacting', active: true });
  await vi.waitFor(async () => expect(await compacting()).toEqual([null, 'look']));
  main.report({ type: 'compacting', active: false });
  main.report({
    type: 'compacted',
    id: 'b1',
    trigger: 'manual',
    preTokens: 180_000,
    postTokens: 25_000,
  });
  agent.report({ type: 'compacted', id: 'b2', trigger: 'auto', preTokens: 180_000 });
  await vi.waitFor(() => expect(events).toHaveLength(6));
  const of = (who: string) => events.filter((event) => (event as unknown[])[0] === who);
  expect(of('main')).toEqual([
    ['main', true],
    ['main', false],
    ['main', 'b1', 'Compacted (manual): 180k → 25k tokens'],
  ]);
  expect(of('look')).toEqual([
    ['look', true],
    ['look', false],
    ['look', 'b2', 'Compacted (auto): 180k tokens'],
  ]);
  expect(await compacting()).toEqual([]);
});

test('a failed compaction says why; a turn end or a stopped runner ends one left open', async () => {
  const { client, session, main, events, compacting } = await compactions('unpacked');
  main.report({ type: 'compacting', active: true });
  main.report({ type: 'compacting', active: false, error: 'too short' });
  await vi.waitFor(() => expect(events).toHaveLength(3));
  expect(events[2]).toEqual(['main', expect.any(String), 'Compaction failed: too short']);

  main.report({ type: 'compacting', active: true });
  main.report({ type: 'turn-end', reason: 'done' });
  await vi.waitFor(() =>
    expect(events.slice(3)).toEqual([
      ['main', true],
      ['main', false],
    ]),
  );

  main.report({ type: 'compacting', active: true });
  await vi.waitFor(async () => expect(await compacting()).toEqual([null]));
  await client.request('session.close', { session: session.id });
  await vi.waitFor(() => expect(events.at(-1)).toEqual(['main', false]));
});

test('chat.commands lists what the harness runs, and the last list once its runner stopped', async () => {
  const { client, session, main, agent } = await compactions('listing');
  const list = async (target: { to: 'main' } | { to: 'agent'; name: string }) =>
    (await client.request('chat.commands', { session: session.id, target })).commands.map(
      (command) => command.name,
    );
  expect(await list({ to: 'main' })).toEqual([]);
  main.listed = [{ name: 'usage', description: 'Show usage' }];
  agent.listed = [{ name: 'shop:release', description: 'Release', args: '<version>' }];
  expect(await list({ to: 'main' })).toEqual(['usage']);
  expect(await list({ to: 'agent', name: 'look' })).toEqual(['shop:release']);
  main.listed = undefined;
  expect(await list({ to: 'main' })).toEqual(['usage']);
  await client.request('session.close', { session: session.id });
  expect(await list({ to: 'main' })).toEqual(['usage']);
  const { runners } = await client.request('state.snapshot', {});
  expect(runners).toEqual([]);
});

test('/clear is refused for every target, unless it names a command of the user', async () => {
  const { client, session, main, agent } = await compactions('clearing');
  const send = (text: string, target: ChatTarget = { to: 'main' }) =>
    client.request('chat.send', { session: session.id, target, text });
  const before = agent.sent.length;
  for (const target of [
    { to: 'main' },
    { to: 'all' },
    { to: 'agent', name: 'look' },
  ] satisfies ChatTarget[]) {
    await expect(send('/clear', target)).rejects.toThrow(/\/clear is not available.*\/compact/);
  }
  await expect(send('/new start over')).rejects.toBeInstanceOf(ProtocolError);
  expect(main.sent).toEqual([]);
  expect(agent.sent).toHaveLength(before);
  main.listed = [{ name: 'new', description: 'A command of the shop' }];
  await send('/new cart');
  await send('/clearance');
  expect(main.sent.map((input) => input.text)).toEqual(['/new cart', '/clearance']);
});

test('done and hide age a session by hand, kept over a restart until a resume or a message', async () => {
  const { server, env, harness } = await boot();
  const client = await connect(server);
  const listed = async (from: Client) => {
    const { sessions } = await from.request('session.list', { workspace: 'shop' });
    return sessions.find((entry) => entry.name === 'cache')!;
  };
  const created = await client.request('session.create', {
    workspace: 'shop',
    name: 'cache',
    kind: 'active',
  });
  expect(created.session.can).toMatchObject({ done: true, hide: false });
  await expect(client.request('session.hide', { session: 'cache' })).rejects.toMatchObject({
    data: { code: 'SESSION_AGE_INVALID' },
  });

  const done = await client.request('session.done', { session: 'cache' });
  expect(done.session).toMatchObject({ age: 'past', can: { done: false, hide: true } });
  const hidden = await client.request('session.hide', { session: 'cache' });
  expect(hidden.session).toMatchObject({ age: 'dormant', can: { done: false, hide: false } });
  const found = await client.request('find', { question: 'cache', workspace: 'shop' });
  expect(found.sessions.map((match) => match.session.id)).toContain(created.session.id);

  await server.stop();
  const again = await startServer(options(env, harness));
  stops.push(() => again.stop());
  const other = await connect(again);
  expect((await listed(other)).age).toBe('dormant');
  const resumed = await other.request('session.resume', { session: 'cache' });
  expect(resumed.session.age).toBe('recent');

  for (const hide of [false, true]) {
    await other.request('session.done', { session: 'cache' });
    if (hide) await other.request('session.hide', { session: 'cache' });
    const reply = next(other, 'chat.message', (payload) => payload.role === 'assistant');
    await other.request('chat.send', { session: 'cache', target: { to: 'main' }, text: 'hi' });
    await reply;
    await vi.waitFor(async () => expect((await listed(other)).activity).toBe('idle'));
    expect((await listed(other)).age).toBe('recent');
  }
});
