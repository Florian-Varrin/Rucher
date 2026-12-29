import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test, vi } from 'vite-plus/test';
import {
  type Carnet,
  createWorkspace,
  interactiveHolder,
  openCarnetStore,
  prepareServerNew,
  renderMainContext,
  renderStatusLine,
} from '@rucher/core';
import { connectOrSpawn } from '@rucher/protocol/node';
import {
  createMachineMonitor,
  machineBootId,
  machineBootTime,
  processStart,
  readAliveMark,
  writeAliveMark,
} from '@rucher/system';
import { agentResumer } from '../src/agent-stops.ts';
import { startServer } from '../src/index.ts';
import { INTERRUPTED_NOTE } from '../src/agent-runners.ts';
import { fakeHarness } from './fake-harness.ts';
import { roomy } from './roomy.ts';

const cleanups: (() => Promise<void> | void)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

function home() {
  const root = mkdtempSync(join(tmpdir(), 'rucher-stops-'));
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  const env: NodeJS.ProcessEnv = {
    RUCHER_HOME: root,
    HOME: root,
    CLAUDE_CONFIG_DIR: join(root, 'claude'),
  };
  mkdirSync(join(root, 'repos', 'shop-api'), { recursive: true });
  createWorkspace('shop', { repos: [join(root, 'repos', 'shop-api')], env });
  return { root, env };
}

function inCarnet<T>(env: NodeJS.ProcessEnv, run: (carnet: Carnet) => T): T {
  const store = openCarnetStore({ env });
  try {
    return run(store.workspace('shop'));
  } finally {
    store.close();
  }
}

// A session a server held, with agents at work that have a conversation.
function left(env: NodeJS.ProcessEnv, names: string[], sessionName = 'cart') {
  return inCarnet(env, (carnet) => {
    const { session } = prepareServerNew(carnet, {
      kind: 'active',
      name: sessionName,
      harness: 'claude-code',
      env,
    });
    carnet.sessions.attach(session.id, { kind: 'server' });
    for (const name of names) {
      const { agent } = carnet.agents.create(session.id, {
        name,
        task: 't',
        kind: 'research',
        cold: true,
        mission: 'Look.',
      });
      carnet.agents.setHarnessRef(agent.id, `ref-${name}`);
    }
    return session.id;
  });
}

const retry =
  'nothing retries it: send it on with agent_modify, close it with agent_drop, or pass it up';

const agentsOf = (env: NodeJS.ProcessEnv, session: string) =>
  inCarnet(env, (carnet) => carnet.agents.list(session));

async function serve(
  root: string,
  env: NodeJS.ProcessEnv,
  aliveMs = 30,
  extra: Partial<Parameters<typeof startServer>[0]> = { resumeCut: false },
  setup?: (harness: ReturnType<typeof fakeHarness>) => void,
) {
  const harness = fakeHarness();
  setup?.(harness);
  const server = await startServer({
    env,
    version: '0.0.0-test',
    harness: () => harness,
    history: () => Promise.resolve({ messages: [], start: 0, total: 0 }),
    socketPath: join(root, 'run', 'server.sock'),
    pollMs: 20,
    idleMinutes: 0,
    decider: roomy,
    closeTimeoutMs: 1_000,
    aliveMs,
    ...extra,
    machine: createMachineMonitor({ sysRoot: join(root, 'no-sys') }),
    log: { path: join(root, 'server.log'), write: () => undefined },
  });
  cleanups.unshift(() => server.stop());
  const client = await connectOrSpawn({
    socketPath: server.socketPath,
    clientInfo: { name: 'test' },
  });
  cleanups.unshift(() => client.close());
  return { harness, server, client };
}

async function until(check: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 200; i++) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`timed out waiting for ${what}`);
}

test('a server killed in the middle of 3 agents marks them down, and one gesture resumes them', async () => {
  const { root, env } = home();
  const names = ['one', 'two', 'three'];
  const session = left(env, names);
  writeAliveMark(env, { ...bootedAt(), at: Date.now(), clean: false });
  const { harness, client } = await serve(root, env);
  expect(agentsOf(env, session).map((agent) => agent.stopped?.cause)).toEqual(
    names.map(() => 'server crashed'),
  );
  // Held back by `resumeCut`.
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect(harness.runners).toHaveLength(0);

  const { agents } = await client.request('agent.resume', {});
  expect(agents).toEqual(names.map((agent) => ({ session, agent, started: true })));
  expect(harness.runners.filter((runner) => runner.opts.agent).map((r) => r.resumed)).toEqual(
    names.map((name) => `ref-${name}`),
  );
  const sent = harness.runners.find((runner) => runner.resumed === 'ref-one')!.sent[0]!.text;
  expect(sent).toContain('You were cut off: server crashed');
  expect(sent).toContain('check the files');
  expect(agentsOf(env, session).every((agent) => agent.stopped === null)).toBe(true);

  expect(await client.request('agent.resume', {})).toEqual({ agents: [], leftOut: [] });
  expect(await client.request('agent.resume', { session, agents: ['one'] })).toEqual({
    agents: [{ session, agent: 'one', started: false, reason: 'already running' }],
  });
});

test('a reboot says when the machine shut down, and how hot it was', async () => {
  const { root, env } = home();
  const session = left(env, ['one']);
  const at = Date.now() - 60_000;
  writeAliveMark(env, {
    ...earlierBoot(),
    at,
    clean: false,
    hottest: { name: 'board', temperature: 88, critical: 90 },
  });
  await serve(root, env);
  expect(agentsOf(env, session)[0]!.stopped?.cause).toMatch(
    /^machine shut down .*at \d\d:\d\d, at 88 °C$/,
  );
});

test('a clean stop marks the agents as it stops them, and says so to the next server', async () => {
  const { root, env } = home();
  const session = left(env, ['one']);
  const first = await serve(root, env);
  await first.client.request('agent.resume', {});
  await first.server.stop();
  expect(readAliveMark(env)?.clean).toBe(true);
  expect(agentsOf(env, session)[0]!.stopped?.cause).toBe('server stopped');
  const second = await serve(root, env);
  expect((await second.client.request('agent.resume', { preview: true })).agents).toHaveLength(1);
});

test('a runner that dies marks its agent down, and a resume that dies says why', async () => {
  const { root, env } = home();
  const session = left(env, ['one']);
  const { harness, client } = await serve(root, env);
  await client.request('agent.resume', {});
  await harness.runners.at(-1)!.close();
  await until(() => agentsOf(env, session)[0]!.stopped !== null, 'the mark');
  expect(agentsOf(env, session)[0]!.stopped?.cause).toBe('its process died');

  harness.streamError = new Error('no conversation found');
  const { agents } = await client.request('agent.resume', { session, agents: ['one'] });
  expect(agents[0]).toMatchObject({ started: false, reason: 'no conversation found' });
  await until(() => agentsOf(env, session)[0]!.stopped !== null, 'the second mark');
});

test('an agent whose worktree is gone does not start; resumed twice at once, one starts', async () => {
  const { root, env } = home();
  const session = left(env, ['gone', 'one']);
  inCarnet(env, (carnet) =>
    carnet.db
      .prepare('UPDATE agents SET isolated_space = ? WHERE name = ?')
      .run(join(root, 'removed'), 'gone'),
  );
  const { harness, client } = await serve(root, env);
  const [first, second] = await Promise.all([
    client.request('agent.resume', { session, agents: ['one'] }),
    client.request('agent.resume', { session, agents: ['one'] }),
  ]);
  expect([first, second].filter(({ agents }) => agents[0]!.started)).toHaveLength(1);
  expect(harness.runners.filter((runner) => runner.opts.agent)).toHaveLength(1);

  const { agents } = await client.request('agent.resume', { session, agents: ['gone'] });
  expect(agents).toEqual([
    { session, agent: 'gone', started: false, reason: expect.stringContaining('folder is gone') },
  ]);
});

function removeFolder(env: NodeJS.ProcessEnv, agent: string, folder: string) {
  inCarnet(env, (carnet) =>
    carnet.db.prepare('UPDATE agents SET isolated_space = ? WHERE name = ?').run(folder, agent),
  );
}

const counted = (leftOut: { reason: string; count: number }[] | undefined) =>
  Object.fromEntries((leftOut ?? []).map(({ reason, count }) => [reason, count]));

test('resume all takes what can come back, counts the rest, and starts what it counted', async () => {
  const { root, env } = home();
  const session = left(env, ['one', 'two', 'gone']);
  removeFolder(env, 'gone', join(root, 'removed'));
  const closed = left(env, ['shut', 'shut-too'], 'closed');
  const archived = left(env, ['old'], 'archived');
  inCarnet(env, (carnet) => {
    carnet.db
      .prepare('UPDATE sessions SET archived_at = ? WHERE id = ?')
      .run(new Date().toISOString(), archived);
    const row = carnet.sessions.create({
      id: randomUUID(),
      cwd: root,
      kind: 'active',
      name: 'term',
    });
    carnet.sessions.attach(row.id, {
      kind: 'interactive',
      pid: 2 ** 30,
      pidStart: 'gone',
      at: new Date().toISOString(),
    });
    for (const name of ['sub', 'sub-too', 'sub-three']) {
      carnet.agents.create(row.id, { name, task: 't', kind: 'research' });
    }
  });
  const { harness, client } = await serve(root, env);
  await client.request('session.close', { session: closed });
  expect(agentsOf(env, closed).map((agent) => agent.stopped?.cause)).toEqual([
    'session closed',
    'session closed',
  ]);

  const preview = await client.request('agent.resume', { preview: true });
  expect(preview.agents.map((entry) => entry.agent)).toEqual(['one', 'two']);
  expect(counted(preview.leftOut)).toEqual({
    'its folder is gone': 1,
    'its session was closed': 2,
    'its session is archived': 1,
    'its session runs in a terminal: resume it there': 3,
  });
  expect(harness.runners).toHaveLength(0);

  const resumed = await client.request('agent.resume', {});
  expect(resumed.agents).toEqual(preview.agents.map((entry) => ({ ...entry, started: true })));
  expect(resumed.leftOut).toEqual(preview.leftOut);
  expect(harness.runners.filter((runner) => runner.opts.agent)).toHaveLength(2);
  expect((await client.request('agent.resume', { session, preview: true })).agents).toEqual([]);

  // By name, a closed session's agent still comes back.
  const named = await client.request('agent.resume', { session: closed, agents: ['shut'] });
  expect(named.agents[0]).toMatchObject({ started: true });
});

test('on a copy, resume all leaves what predates it and what works outside it', async () => {
  const { root, env } = home();
  left(env, ['before'], 'old');
  await new Promise((resolve) => setTimeout(resolve, 5));
  writeFileSync(join(root, 'copy.json'), JSON.stringify({ copiedAt: new Date().toISOString() }));
  await new Promise((resolve) => setTimeout(resolve, 5));
  left(env, ['inside', 'outside']);
  const elsewhere = mkdtempSync(join(tmpdir(), 'rucher-elsewhere-'));
  cleanups.push(() => rmSync(elsewhere, { recursive: true, force: true }));
  removeFolder(env, 'outside', elsewhere);
  const { client } = await serve(root, env);
  const { agents, leftOut } = await client.request('agent.resume', {});
  expect(agents).toMatchObject([{ agent: 'inside', started: true }]);
  expect(counted(leftOut)).toEqual({
    'it was there before this copy of the data': 1,
    'it works outside this copy of the data': 1,
  });
});

test('a terminal session closed marks its agents down, and they resume there', async () => {
  const { root, env } = home();
  const terminal = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)']);
  cleanups.push(() => void terminal.kill('SIGKILL'));
  const session = inCarnet(env, (carnet) => {
    const row = carnet.sessions.create({
      id: randomUUID(),
      cwd: root,
      kind: 'active',
      name: 'term',
    });
    carnet.sessions.attach(row.id, interactiveHolder(terminal.pid!, new Date().toISOString()));
    carnet.agents.create(row.id, { name: 'sub', task: 't', kind: 'research' });
    return row.id;
  });
  const { client } = await serve(root, env);
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect(agentsOf(env, session)[0]!.stopped).toBeNull();

  terminal.kill('SIGKILL');
  await until(() => agentsOf(env, session)[0]!.stopped !== null, 'the mark');
  expect(agentsOf(env, session)[0]!.stopped?.cause).toBe('its terminal session closed');
  const { agents } = await client.request('agent.resume', { session, agents: ['sub'] });
  expect(agents[0]).toMatchObject({ started: false, reason: expect.stringContaining('terminal') });
});

const bootedAt = () => ({ boot: machineBootTime(), bootId: machineBootId() });
const earlierBoot = () => ({ boot: machineBootTime() - 86_400_000, bootId: 'an-earlier-boot' });
const pause = (ms = 100) => new Promise((resolve) => setTimeout(resolve, ms));
const agentRunners = (harness: ReturnType<typeof fakeHarness>) =>
  harness.runners.filter((runner) => runner.opts.agent);

// A terminal session held by a live process since `at`.
function terminalSession(
  root: string,
  env: NodeJS.ProcessEnv,
  { stamp = (start: string) => start } = {},
) {
  const terminal = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)']);
  cleanups.push(() => void terminal.kill('SIGKILL'));
  const session = inCarnet(env, (carnet) => {
    const row = carnet.sessions.create({
      id: randomUUID(),
      cwd: root,
      kind: 'active',
      name: 'term',
    });
    carnet.sessions.attach(row.id, {
      kind: 'interactive',
      pid: terminal.pid!,
      pidStart: stamp(processStart(terminal.pid!)!),
      at: new Date().toISOString(),
    });
    carnet.agents.create(row.id, { name: 'sub', task: 't', kind: 'research' });
    return row.id;
  });
  return { session, terminal };
}

test.runIf(process.platform === 'linux')(
  'a live terminal whose stamp moved with the clock keeps its agents',
  async () => {
    const { root, env } = home();
    const { session } = terminalSession(root, env, {
      stamp: (start) => {
        const [booted, ticks] = start.split('+');
        return `${Number(booted) + 5}+${ticks}`;
      },
    });
    await serve(root, env);
    await pause();
    expect(agentsOf(env, session)[0]!.stopped).toBeNull();
  },
);

test('a subagent seen again in a reopened terminal stays up', async () => {
  const { root, env } = home();
  const { session } = terminalSession(root, env);
  inCarnet(env, (carnet) => {
    carnet.agents.pairSubagent(session, 'id-sub', ['sub']);
    carnet.db
      .prepare('UPDATE agents SET updated_at = ?')
      .run(new Date(Date.now() - 60_000).toISOString());
  });
  await serve(root, env);
  await until(() => agentsOf(env, session)[0]!.stopped !== null, 'the mark');
  inCarnet(env, (carnet) => carnet.agents.confirmSubagent(session, 'id-sub', ['sub']));
  await pause();
  expect(agentsOf(env, session)[0]!.stopped).toBeNull();
});

test('a terminal session that ended with no known process has its agents down', async () => {
  const { root, env } = home();
  const session = inCarnet(env, (carnet) => {
    const row = carnet.sessions.create({ id: randomUUID(), cwd: root, kind: 'active', name: 'n' });
    carnet.agents.create(row.id, { name: 'sub', task: 't', kind: 'research' });
    carnet.sessions.setStatus(row.id, 'idle');
    return row.id;
  });
  await serve(root, env);
  expect(agentsOf(env, session)[0]!.stopped?.cause).toBe('its terminal session closed');
});

test('a session taken over from its terminal has that terminal’s agents down', async () => {
  const { root, env } = home();
  const session = inCarnet(env, (carnet) => {
    const id = randomUUID();
    carnet.sessions.create({
      id,
      cwd: carnet.workspace!.runDirectory,
      kind: 'active',
      name: 'moved',
    });
    carnet.sessions.setInterface(id, 'claude-code', 'claude-code');
    carnet.sessions.setStatus(id, 'running');
    carnet.agents.create(id, { name: 'sub', task: 't', kind: 'research' });
    return id;
  });
  // Before any periodic check could see the terminal gone.
  const { client } = await serve(root, env, 60_000);
  expect(agentsOf(env, session)[0]!.stopped).toBeNull();
  await client.request('session.resume', { session, takeOver: true });
  expect(agentsOf(env, session)[0]!.stopped?.cause).toBe('its terminal session closed');
});

test('an agent of a removed workspace is marked down once', async () => {
  const { root, env } = home();
  const session = left(env, ['one']);
  inCarnet(env, (carnet) => {
    carnet.db.prepare("UPDATE sessions SET workspace = 'gone' WHERE id = ?").run(session);
  });
  const { client } = await serve(root, env);
  const store = openCarnetStore({ env });
  cleanups.push(() => store.close());
  expect(store.workspace(null).agents.atWork()[0]!.stopped?.cause).toBe('server restarted');
  const { agents, leftOut } = await client.request('agent.resume', {});
  expect(agents).toEqual([]);
  expect(Object.keys(counted(leftOut))[0]).toContain('gone');
});

test('by name, an agent of an archived session is refused', async () => {
  const { root, env } = home();
  const session = left(env, ['one']);
  inCarnet(env, (carnet) => {
    carnet.db
      .prepare('UPDATE sessions SET archived_at = ? WHERE id = ?')
      .run(new Date().toISOString(), session);
  });
  const { harness, client } = await serve(root, env);
  const { agents } = await client.request('agent.resume', { session, agents: ['one'] });
  expect(agents[0]).toMatchObject({ started: false, reason: 'its session is archived' });
  expect(harness.runners).toHaveLength(0);
});

test('two start at a time while their processes start, and a late death is told', async () => {
  const { root, env } = home();
  const session = left(env, ['one', 'two', 'three', 'four']);
  const { harness, client } = await serve(root, env);
  harness.slowBoot = true;
  const answer = client.request('agent.resume', {});
  await until(() => agentRunners(harness).length === 2, 'two starts');
  await pause();
  expect(agentRunners(harness)).toHaveLength(2);

  await agentRunners(harness)[0]!.boot('No conversation found');
  await until(() => agentRunners(harness).length === 3, 'the third');
  await agentRunners(harness)[1]!.boot();
  await until(() => agentRunners(harness).length === 4, 'the fourth');
  await agentRunners(harness)[2]!.boot();
  await agentRunners(harness)[3]!.boot();
  const { agents } = await answer;
  expect(agents.map((entry) => entry.started)).toEqual([false, true, true, true]);
  expect(agents[0]!.reason).toBe('No conversation found');
  expect(agentsOf(env, session)[0]!.stopped?.cause).toBe('did not resume: No conversation found');
});

test('a session closed while its agents wait for a slot is not reopened', async () => {
  const { root, env } = home();
  left(env, ['one', 'two']);
  const second = left(env, ['three', 'four'], 'other');
  const { harness, client } = await serve(root, env);
  harness.slowBoot = true;
  const answer = client.request('agent.resume', {});
  await until(() => agentRunners(harness).length === 2, 'two starts');
  await client.request('session.close', { session: second });
  for (const runner of agentRunners(harness)) await runner.boot();
  const { agents } = await answer;
  expect(agents.slice(2)).toMatchObject([
    { started: false, reason: 'its session was closed' },
    { started: false, reason: 'its session was closed' },
  ]);
  expect(agentRunners(harness)).toHaveLength(2);
  expect(agentsOf(env, second).map((agent) => agent.stopped?.cause)).toEqual([
    'session closed',
    'session closed',
  ]);
});

test('a server that begins to stop starts none of those waiting', async () => {
  const { root, env } = home();
  left(env, ['one', 'two']);
  const second = left(env, ['three', 'four'], 'other');
  const { harness, server, client } = await serve(root, env);
  harness.slowBoot = true;
  void client.request('agent.resume', {}).catch(() => undefined);
  await until(() => agentRunners(harness).length === 2, 'two starts');
  await server.stop();
  expect(agentRunners(harness)).toHaveLength(2);
  // No main of the second session was opened.
  expect(harness.runners).toHaveLength(3);
  expect(inCarnet(env, (carnet) => carnet.sessions.require(second).attachedTo)).toBeNull();
});

test('a deferred fork is counted started, and takes one of the two slots', async () => {
  const { root, env } = home();
  const session = left(env, ['one', 'two', 'fork']);
  inCarnet(env, (carnet) => {
    const agent = carnet.agents.require(session, 'fork');
    carnet.agents.setHarnessRef(agent.id, null);
    carnet.agents.setDeferred(agent.id, true);
  });
  const { harness, client } = await serve(root, env);
  harness.slowBoot = true;
  const answer = client.request('agent.resume', {});
  await until(() => agentRunners(harness).length === 2, 'two starts');
  await pause();
  expect(agentRunners(harness)).toHaveLength(2);
  await agentRunners(harness)[0]!.boot();
  await agentRunners(harness)[1]!.boot();
  await until(() => agentRunners(harness).length === 3, 'the fork');
  await agentRunners(harness)[2]!.boot();
  expect((await answer).agents.map((entry) => entry.started)).toEqual([true, true, true]);
  await pause();
  expect(agentRunners(harness)).toHaveLength(3);
});

test('a machine that powers off reads so, a stop the user asked does not', async () => {
  for (const signal of [true, false]) {
    const { root, env } = home();
    const session = left(env, ['one', 'two']);
    const first = await serve(root, env);
    await first.client.request('agent.resume', { session, agents: ['one', 'two'] });
    // One process gets the signal before the server does.
    await agentRunners(first.harness)[0]!.close();
    await until(() => agentsOf(env, session)[0]!.stopped !== null, 'the mark');
    await first.server.stop({ signal });
    writeAliveMark(env, { ...readAliveMark(env)!, ...earlierBoot() });
    await serve(root, env);
    const causes = agentsOf(env, session).map((agent) => agent.stopped?.cause);
    if (signal) expect(causes.every((cause) => cause!.startsWith('machine shut down'))).toBe(true);
    else expect(causes).toEqual(['its process died', 'server stopped']);
    for (const cleanup of cleanups.splice(0)) await cleanup();
  }
});

test.runIf(!!machineBootId())('a clock set forward is no reboot', async () => {
  const { root, env } = home();
  const session = left(env, ['one']);
  writeAliveMark(env, {
    ...bootedAt(),
    boot: machineBootTime() - 3_600_000,
    at: Date.now(),
    clean: false,
  });
  await serve(root, env);
  expect(agentsOf(env, session)[0]!.stopped?.cause).toBe('server crashed');
});

test('a fork waiting for a slot does not reopen the session closed meanwhile', async () => {
  const { root, env } = home();
  const first = left(env, ['one', 'two']);
  const second = left(env, ['fork'], 'other');
  inCarnet(env, (carnet) => {
    const agent = carnet.agents.require(second, 'fork');
    carnet.agents.setHarnessRef(agent.id, null);
    carnet.agents.setDeferred(agent.id, true);
  });
  const { harness, client } = await serve(root, env);
  harness.slowBoot = true;
  const answer = client.request('agent.resume', { session: first, agents: ['one', 'two'] });
  await until(() => agentRunners(harness).length === 2, 'two starts');
  await client.request('session.resume', { session: second });
  await client.request('session.close', { session: second });
  for (const runner of agentRunners(harness)) await runner.boot();
  await answer;
  await pause();
  expect(agentRunners(harness)).toHaveLength(2);
  expect(inCarnet(env, (carnet) => carnet.sessions.require(second).attachedTo)).toBeNull();
});

test('an agent resumed by name does not reopen the session closed while it waited', async () => {
  const { root, env } = home();
  const first = left(env, ['one', 'two']);
  const second = left(env, ['three'], 'other');
  const { harness, client } = await serve(root, env);
  harness.slowBoot = true;
  const holding = client.request('agent.resume', { session: first, agents: ['one', 'two'] });
  await until(() => agentRunners(harness).length === 2, 'two starts');
  const waiting = client.request('agent.resume', { session: second, agents: ['three'] });
  await client.request('session.close', { session: second });
  for (const runner of agentRunners(harness)) await runner.boot();
  await holding;
  expect((await waiting).agents).toMatchObject([
    { started: false, reason: 'its session was closed' },
  ]);
  expect(agentRunners(harness)).toHaveLength(2);
  expect(inCarnet(env, (carnet) => carnet.sessions.require(second).attachedTo)).toBeNull();
});

test('the main is told once which agents went down and which came back, and resumes the rest', async () => {
  const { root, env } = home();
  const session = left(env, ['one', 'two', 'three']);
  writeAliveMark(env, { ...bootedAt(), at: Date.now(), clean: false });
  const { harness, client } = await serve(root, env);
  await client.request('agent.resume', { session, agents: ['one'] });
  expect(
    inCarnet(env, (carnet) =>
      renderStatusLine(carnet.status.session(carnet.sessions.require(session))),
    ),
  ).toContain('⏳1 · ⏹2');
  const say = (text: string) =>
    client.request('chat.send', { session, target: { to: 'main' }, text });
  await say('what went down and why?');
  const main = () => harness.runners.find((runner) => !runner.opts.agent)!;
  await until(() => (main()?.sent.length ?? 0) === 1, 'the first message');
  expect(main().sent[0]!.text).toContain(
    'agent one down: server crashed; then resumed by the human (test)\n' +
      'agent two down: server crashed\n' +
      'agent three down: server crashed\n',
  );

  const mcp = await main()['connect']();
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const result = await mcp.callTool({ name, arguments: args });
    return (result.content as { text: string }[])[0]!.text;
  };
  const listed = await call('agent_list');
  expect(listed).toContain('⏹ two research [down: server crashed]');
  expect(listed).toContain('⏳ one research [running]');
  expect(await call('session_resume_info')).toContain('down: server crashed');
  // An empty list is no list.
  expect(await call('agent_resume', { names: [] })).toBe('Resumed: two, three');
  expect(await call('agent_resume')).toBe('No agent is down');
  await say('thanks');
  await until(() => main().sent.length === 2, 'the second message');
  expect(main().sent[1]!.text).toBe('thanks');
});

test('a start that takes too long is answered as still on its way', async () => {
  const { env } = home();
  const session = left(env, ['one']);
  const store = openCarnetStore({ env });
  cleanups.push(() => store.close());
  const carnet = store.workspace('shop');
  const resume = agentResumer({
    log: () => undefined,
    store: () => store,
    resolve: () => ({ carnet, session: carnet.sessions.require(session) }),
    resume: () => new Promise(() => undefined),
  });
  expect(await resume({ session, agents: ['one'] }, { within: 10 })).toEqual({
    agents: [{ session, agent: 'one', started: false, reason: 'still starting', waiting: true }],
  });
});

// Every line queued for the main, read or not.
const toldOf = (env: NodeJS.ProcessEnv, session: string) =>
  inCarnet(env, (carnet) => renderMainContext(carnet.mainContext.list(session).toReversed()).lines);

test('a start that fails after the answer is told, unless the runner told it', async () => {
  const { env } = home();
  const session = left(env, ['refused', 'thrown', 'told', 'waits', 'runs']);
  const store = openCarnetStore({ env });
  cleanups.push(() => store.close());
  const carnet = store.workspace('shop');
  const agents = carnet.agents.list(session);
  const ends = new Map<number, () => void>();
  const resume = agentResumer({
    log: () => undefined,
    store: () => store,
    resolve: () => ({ carnet, session: carnet.sessions.require(session) }),
    resume: (id) =>
      new Promise((resolve, reject) => {
        const { name } = agents.find((agent) => agent.id === id)!;
        ends.set(id, () => {
          if (name === 'thrown') return reject(new Error('no runner'));
          if (name === 'told') {
            carnet.mainContext.enqueue(session, {
              kind: 'agent.failed',
              agentId: id,
              data: { name, cause: 'died' },
            });
          }
          if (name === 'waits') return resolve({ reason: 'no room', waiting: true });
          resolve(name === 'runs' ? {} : { reason: 'boom' });
        });
      }),
  });
  const answer = await resume(
    { session, agents: agents.map((agent) => agent.name) },
    { within: 10 },
  );
  expect(answer.agents.every((entry) => entry.reason === 'still starting')).toBe(true);
  expect(toldOf(env, session)).toEqual([]);

  for (const end of ends.values()) end();
  await pause(20);
  expect(toldOf(env, session).toSorted()).toEqual([
    'agent refused not resumed: boom',
    'agent thrown not resumed: no runner',
    'agent told failed: died · waits on the human',
  ]);
});

test('a deferred fork that starts by itself is never told down', async () => {
  const { root, env } = home();
  const session = left(env, ['fork', 'other']);
  inCarnet(env, (carnet) =>
    carnet.agents.setDeferred(carnet.agents.require(session, 'fork').id, true),
  );
  const { harness, client } = await serve(root, env);
  await client.request('chat.send', { session, target: { to: 'main' }, text: 'hi' });
  const main = () => harness.runners.find((runner) => !runner.opts.agent);
  await until(() => (main()?.sent.length ?? 0) === 1, 'the message');
  expect(main()!.sent[0]!.text).toContain('agent other down: server restarted');
  expect(main()!.sent[0]!.text).not.toContain('agent fork');
});

test('a take-over tells the agents the check had already marked down', async () => {
  const { root, env } = home();
  const session = inCarnet(env, (carnet) => {
    const id = randomUUID();
    carnet.sessions.create({
      id,
      cwd: carnet.workspace!.runDirectory,
      kind: 'active',
      name: 'moved',
    });
    carnet.sessions.setInterface(id, 'claude-code', 'claude-code');
    carnet.sessions.setStatus(id, 'idle');
    carnet.agents.create(id, { name: 'sub', task: 't', kind: 'research' });
    return id;
  });
  const { client } = await serve(root, env);
  await until(() => agentsOf(env, session)[0]!.stopped !== null, 'the mark');
  expect(toldOf(env, session)).toEqual([]);
  await client.request('session.resume', { session, takeOver: true });
  expect(toldOf(env, session)).toEqual(['agent sub down: its terminal session closed']);
});

test('a runner that fails tells it once', async () => {
  const { root, env } = home();
  const session = left(env, ['one', 'two']);
  const { harness, client } = await serve(root, env);
  harness.slowBoot = true;
  const answer = client.request('agent.resume', {});
  await until(() => agentRunners(harness).length === 2, 'two starts');
  await agentRunners(harness)[0]!.boot('No conversation found');
  await agentRunners(harness)[1]!.boot();
  await answer;
  await agentRunners(harness)[1]!.close();
  await until(() => agentsOf(env, session)[1]!.stopped !== null, 'the death');
  await pause();
  const [one, two] = toldOf(env, session).toSorted();
  expect(one).toBe(`agent one failed: No conversation found · ${retry} · waits on the human`);
  expect(two).toBe(
    `agent two down: server restarted; then resumed by the human (test); then failed: its process stopped · ${retry} · waits on the human`,
  );
});

test('a new cause for a stop already read adds no line', async () => {
  const { root, env } = home();
  const session = left(env, ['one']);
  const unread = left(env, ['two'], 'other');
  const { client } = await serve(root, env);
  inCarnet(env, (carnet) => carnet.mainContext.deliver(session, 'message'));
  await client.request('session.close', { session });
  await client.request('session.close', { session: unread });
  expect(agentsOf(env, session)[0]!.stopped?.cause).toBe('session closed');
  expect(toldOf(env, session)).toEqual(['agent one down: server restarted']);
  expect(toldOf(env, unread)).toEqual(['agent two down: session closed']);
});

test('each resume is told as it starts, before what happens to the agent next', async () => {
  const { root, env } = home();
  const session = left(env, ['one', 'two']);
  const { harness, client } = await serve(root, env);
  harness.slowBoot = true;
  const answer = client.request('agent.resume', {});
  await until(() => agentRunners(harness).length === 2, 'two starts');
  await agentRunners(harness)[0]!.boot();
  await until(() => toldOf(env, session).some((line) => line.includes('resumed')), 'the line');
  await client.request('agent.close', { session, agent: 'one' });
  await agentRunners(harness)[1]!.boot();
  await answer;
  expect(toldOf(env, session).find((line) => line.startsWith('agent one'))).toBe(
    'agent one down: server restarted; then resumed by the human (test); then closed by the human (test)',
  );
});

test('a second death after a resume is told, the first one still unread', async () => {
  const { root, env } = home();
  const session = left(env, ['one']);
  const { harness, client } = await serve(root, env);
  const die = async () => {
    await client.request('agent.resume', { session, agents: ['one'] });
    await agentRunners(harness).at(-1)!.close();
    await until(() => agentsOf(env, session)[0]!.stopped !== null, 'the death');
    await pause();
  };
  await die();
  await die();
  const failed = `failed: its process stopped · ${retry}`;
  const resumed = 'resumed by the human (test)';
  expect(toldOf(env, session)).toEqual([
    `agent one down: server restarted; then ${resumed}; then ${failed}; then ${resumed}; then ${failed} · waits on the human`,
  ]);
});

const running = (harness: ReturnType<typeof fakeHarness>) =>
  harness.runners.filter((runner) => runner.opts.agent).map((runner) => runner.resumed);

for (const [how, mark, cause] of [
  ['crashed', { clean: false }, 'server crashed'],
  ['stopped', { clean: true }, 'server stopped'],
] as const) {
  test(`after a server ${how}, what it was running goes on, not what a person stopped`, async () => {
    const { root, env } = home();
    const session = left(env, ['one', 'two']);
    const closed = left(env, ['three'], 'closed');
    inCarnet(env, (carnet) => {
      const two = carnet.agents.require(session, 'two');
      carnet.agents.update(session, 'two', { status: 'running', note: INTERRUPTED_NOTE });
      if (mark.clean) carnet.agents.markStopped(two.id, { kind: 'down', cause });
      for (const agent of carnet.agents.list(session)) {
        if (mark.clean && agent.name === 'one') {
          carnet.agents.markStopped(agent.id, { kind: 'down', cause });
        }
      }
      const three = carnet.agents.require(closed, 'three');
      carnet.agents.markStopped(three.id, { kind: 'down', cause: 'session closed' });
    });
    writeAliveMark(env, { ...bootedAt(), at: Date.now(), ...mark });
    const { harness } = await serve(root, env, 30, {});
    await until(() => running(harness).length > 0, 'the resume');
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(running(harness)).toEqual(['ref-one']);
    expect(agentsOf(env, session)[1]!.stopped?.cause).toBe(cause);
    expect(agentsOf(env, closed)[0]!.stopped?.cause).toBe('session closed');
  });
}

test('after a shutdown of the computer, nothing is resumed', async () => {
  const { root, env } = home();
  const session = left(env, ['one']);
  writeAliveMark(env, { ...earlierBoot(), at: Date.now(), clean: false });
  const { harness } = await serve(root, env, 30, {});
  await new Promise((resolve) => setTimeout(resolve, 200));
  expect(running(harness)).toEqual([]);
  expect(agentsOf(env, session)[0]!.stopped).not.toBeNull();
});

test('one an earlier resume did not get to is taken up however long ago it stopped', async () => {
  const { root, env } = home();
  const session = left(env, ['one', 'two']);
  const id = inCarnet(env, (carnet) => {
    for (const agent of carnet.agents.list(session)) {
      carnet.agents.markStopped(agent.id, { kind: 'down', cause: 'server crashed' });
    }
    return carnet.agents.require(session, 'one').id;
  });
  // Both stopped well before the last sign of life.
  writeAliveMark(env, { ...bootedAt(), at: Date.now() + 600_000, clean: false, owed: [id] });
  const { harness } = await serve(root, env, 60_000, {});
  await until(() => running(harness).length > 0, 'the resume');
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect(running(harness)).toEqual(['ref-one']);
});

test('a clean stop keeps owing the agent still waiting for a start', async () => {
  const { root, env } = home();
  left(env, ['one', 'two', 'three']);
  writeAliveMark(env, { ...bootedAt(), at: Date.now(), clean: false });
  const first = await serve(root, env, 60_000, {}, (harness) => (harness.slowBoot = true));
  await until(() => running(first.harness).length === 2, 'two starts');
  first.client.close();
  await first.server.stop();
  const mark = readAliveMark(env)!;
  expect(mark.owed?.length).toBeGreaterThan(0);
  writeAliveMark(env, { ...mark, at: Date.now() + 600_000 });
  const second = await serve(root, env, 60_000, {});
  await until(() => running(second.harness).includes('ref-three'), 'the third');
});

test('after two crashes soon after resuming, what was running is left to a person', async () => {
  const { root, env } = home();
  const session = left(env, ['one']);
  const now = Date.now();
  const mark = { ...bootedAt(), at: now, clean: false, resumedAt: now - 1_000, crashes: 1 };
  writeAliveMark(env, mark);
  const { harness, client } = await serve(root, env, 30, {});
  await new Promise((resolve) => setTimeout(resolve, 200));
  expect(running(harness)).toEqual([]);
  const { agents } = await client.request('agent.resume', {});
  expect(agents).toEqual([{ session, agent: 'one', started: true }]);
});

for (const [how, clean] of [
  ['stopped', true],
  ['crashed', false],
] as const) {
  test(`a session whose main alone was mid-turn is reopened after the server ${how}`, async () => {
    const { root, env } = home();
    const first = await serve(root, env, 60_000, {});
    const { session } = await first.client.request('session.create', {
      workspace: 'shop',
      name: 'cart',
      kind: 'active',
    });
    first.harness.runners[0]!.holding = true;
    await first.client.request('chat.send', {
      session: session.id,
      target: { to: 'main' },
      text: 'go',
    });
    first.client.close();
    // A crash leaves the turn as it stands.
    const holder = inCarnet(env, (carnet) => carnet.sessions.require(session.id).attachedTo);
    await first.server.stop();
    if (!clean) {
      inCarnet(env, (carnet) => {
        carnet.sessions.attach(session.id, holder!);
        carnet.turn.start(session.id);
      });
      writeAliveMark(env, { ...bootedAt(), at: Date.now(), clean });
    }
    const second = await serve(root, env, 60_000, {});
    await until(() => second.harness.runners.length === 1, 'the session');
    expect(second.harness.runners[0]!.sent).toEqual([]);
  });
}

test('cut sessions reopen one at a time, the rest still owed after a stop midway', async () => {
  const { root, env } = home();
  const ids = [left(env, [], 'cart'), left(env, [], 'pay')];
  const mark = { ...bootedAt(), at: Date.now(), clean: false, mains: ids };
  writeAliveMark(env, mark);
  const first = await serve(root, env, 60_000, {}, (harness) => {
    harness.mainsUp = new Promise(() => undefined);
  });
  await until(() => first.harness.runners.length === 1, 'the first session');
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect(first.harness.runners).toHaveLength(1);
  first.client.close();
  await first.server.stop();
  expect(readAliveMark(env)!.mains).toContain(ids[1]);
  const second = await serve(root, env, 60_000, {});
  await until(() => second.harness.runners.length === 2, 'both sessions');
});

for (const settled of [true, false]) {
  const then = settled ? 'settled, resumes again' : 'crashed soon, still resumes nothing';
  test(`a server that gave up, then ${then}`, async () => {
    const { root, env } = home();
    const session = left(env, ['one']);
    const now = Date.now();
    writeAliveMark(env, { ...bootedAt(), at: now, clean: false, resumedAt: now, crashes: 1 });
    if (settled) vi.useFakeTimers({ toFake: ['Date'], now });
    try {
      const first = await serve(root, env, 20, {});
      await until(() => readAliveMark(env)!.crashes === 2, 'the count');
      if (!settled) {
        const mark = readAliveMark(env)!;
        first.client.close();
        await first.server.stop();
        writeAliveMark(env, { ...mark, clean: false });
      } else {
        vi.setSystemTime(now + 11 * 60_000);
        await until(() => readAliveMark(env)!.crashes === undefined, 'the reset');
        await first.client.request('agent.resume', { session, agents: ['one'] });
        first.client.close();
        await first.server.stop();
      }
      const second = await serve(root, env, 20, {});
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(running(second.harness)).toEqual(settled ? ['ref-one'] : []);
    } finally {
      vi.useRealTimers();
    }
  });
}

test('a session owed that no longer exists holds nothing else back', async () => {
  const { root, env } = home();
  const mains = ['gone', left(env, ['one'])];
  writeAliveMark(env, { ...bootedAt(), at: Date.now(), clean: false, mains });
  const { harness } = await serve(root, env, 30, {});
  await until(() => running(harness).includes('ref-one'), 'the resume');
  await until(() => !readAliveMark(env)!.mains, 'nothing owed');
});
