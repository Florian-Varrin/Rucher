// A real server on a fake harness, watched by the app's own stores. `check` compares what they hold,
// read again only on the events they listen to, with what a freshly opened app reads.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { createWorkspace } from '@rucher/core';
import { connectOrSpawn, connectSocket, socketTransport } from '@rucher/protocol/node';
import { startServer } from '@rucher/server';
import { type MachineMonitor, rucherPaths } from '../../system/src/index.ts';
import { expect, vi } from 'vite-plus/test';
import { isDeepStrictEqual } from 'node:util';
import { fakeHarness, type FakeRunner } from '../../server/tests/fake-harness.ts';
import { toggled } from '../../server/tests/roomy.ts';
import '../../server/tests/setup.ts';
import { createDesk, type Desk } from '../src/desk/store.ts';
import { contextOf, isCompacting } from '../src/chat/activity.ts';
import type { Platform } from '../src/platform/index.ts';
import { createReferences, type References } from '../src/references/store.ts';
import { createSpecs, type Specs } from '../src/specs/store.ts';

const QUIET_MS = 100;
const REPORT = '## For the main\n\n- done\n\n## Commit message\n\nChange a line\n';
const SOON = { timeout: 8_000, interval: 20 };

export interface App {
  desk: Desk;
  specs: Specs;
  references: References;
  // When a frame last went either way.
  heard: number;
}

export async function openApp(socketPath: string, session: string | undefined): Promise<App> {
  const app = { heard: Date.now() } as App;
  const platform: Platform = {
    id: 'web',
    async connect() {
      const transport = socketTransport(await connectSocket(socketPath));
      return {
        send: (line) => {
          app.heard = Date.now();
          return transport.send(line);
        },
        onLine: (listener) =>
          transport.onLine((line) => {
            app.heard = Date.now();
            listener(line);
          }),
        onClose: (listener) => transport.onClose(listener),
        close: () => transport.close(),
      };
    },
    startServer: async () => {},
    notify: () => {},
  };
  app.specs = createSpecs();
  app.references = createReferences();
  app.desk = createDesk(platform, {
    storage: undefined,
    attach: (client) => {
      app.specs.attach(client);
      app.references.attach(client);
    },
  });
  await app.desk.start();
  expect(app.desk.state.error).toBeNull();
  if (session) app.desk.select({ session, agent: null });
  await app.specs.load('shop');
  await app.references.show(session ?? null);
  return app;
}

export async function quiet(app: App, ms = QUIET_MS): Promise<void> {
  while (Date.now() - app.heard < ms) await sleep(QUIET_MS / 2);
}

// What the app's screens are drawn from, without what only tells when it was read.
export function view(app: App): unknown {
  const { state } = app.desk;
  const snapshot = state.snapshot;
  return JSON.parse(
    JSON.stringify(
      {
        workspaces: snapshot?.workspaces,
        room: snapshot?.room,
        runners: snapshot?.runners.map((runner) => ({
          ...runner,
          activity: state.activities[`${runner.session}/${runner.agent ?? ''}`] ?? runner.activity,
          context: contextOf(state, runner.session, runner.agent ?? null),
          compacting: isCompacting(state, runner.session, runner.agent ?? null),
        })),
        sessions: state.sessions,
        unviewed: state.unviewed,
        unviewedEntries: state.unviewedEntries,
        applies: state.applies.repos,
        stops: { agents: state.stops.agents, leftOut: state.stops.leftOut },
        specs: app.specs.state.folders,
        references: app.references.state.references,
      },
      // Read from the computer or the clock as the answer is made.
      function (this: Record<string, unknown>, key: string, value: unknown) {
        if (key === 'at' && 'workspace' in this) return undefined;
        const measured = ['seq', 'resources', 'machine', 'usage', 'contextTokens', 'startedAt'];
        return measured.includes(key) ? undefined : value;
      },
    ),
  );
}

// A computer whose heat the test sets.
function fakeMachine() {
  const listeners = new Set<() => void>();
  let temperature = 40;
  const monitor: MachineMonitor = {
    start: () => undefined,
    stop: () => undefined,
    sample: () => Promise.resolve(),
    reading: () => ({
      at: Date.now(),
      processors: 8,
      memory: { total: 100, available: 50 },
      sensors: [{ id: 'z', name: 'board', temperature, critical: 90 }],
    }),
    heldFor: () => 0,
    aboveFor: () => (temperature > 80 ? 60_000 : 0),
    track: () => undefined,
    usage: () => [],
    trackCommand: () => {},
    useOf: () => undefined,
    commands: () => [],
    onReading(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
  return {
    monitor,
    heat(value: number) {
      temperature = value;
      listeners.forEach((listener) => listener());
    },
  };
}

export type Host = Awaited<ReturnType<typeof bootHost>>;

export async function bootHost({
  config,
  resumeCut,
}: { config?: object; resumeCut?: boolean } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'rucher-mirror-'));
  const env: NodeJS.ProcessEnv = {
    RUCHER_HOME: root,
    HOME: root,
    CLAUDE_CONFIG_DIR: join(root, 'claude'),
  };
  const repo = join(root, 'repos', 'shop-api');
  mkdirSync(repo, { recursive: true });
  const git = (...args: string[]) =>
    execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  git('init', '-q', '-b', 'develop');
  git('config', 'user.name', 't');
  git('config', 'user.email', 't@t');
  const lines = Array.from({ length: 20 }, (_, at) => `line ${at + 1}`).join('\n') + '\n';
  writeFileSync(join(repo, 'mod.txt'), lines);
  git('add', '.');
  git('commit', '-q', '-m', 'first');
  createWorkspace('shop', { repos: [repo], env });
  mkdirSync(rucherPaths(env).config, { recursive: true });
  writeFileSync(
    join(rucherPaths(env).config, 'config.json'),
    JSON.stringify({
      autonomy: { gestures: { question: 'human', triage: 'human' } },
      waves: { launch: 'auto' },
      machine: { points: 8, brake: { seconds: 0 } },
      ...config,
    }),
  );
  const harness = fakeHarness();
  const machine = fakeMachine();
  const room = toggled();
  const socketPath = join(root, 'run', 'server.sock');
  const start = () =>
    startServer({
      env,
      version: '0.0.0-test',
      harness: () => harness,
      history: () => Promise.resolve({ messages: [], start: 0, total: 0 }),
      socketPath,
      pollMs: 20,
      idleMinutes: 0,
      decider: room.decider,
      closeTimeoutMs: 1_000,
      wakeDelayMs: 50,
      aliveMs: 200,
      ...(resumeCut === undefined ? {} : { resumeCut }),
      machine: machine.monitor,
      log: { path: join(root, 'server.log'), write: () => undefined },
    });
  let server = await start();
  const connect = () => connectOrSpawn({ socketPath, clientInfo: { name: 'test' } });
  let client = await connect();
  let app: App | undefined;
  let session = '';

  const request = ((method, params) => client.request(method, params)) as typeof client.request;

  const stop = async () => {
    app?.desk.stop();
    client.close();
    await server.stop();
    rmSync(root, { recursive: true, force: true });
  };

  async function watch(id: string): Promise<void> {
    session = id;
    app?.desk.stop();
    app = await openApp(socketPath, id);
  }

  // `still`: how long nothing may come before the two are compared.
  async function check(label: string, still?: number): Promise<void> {
    for (let attempt = 0; ; attempt++) {
      await quiet(app!, still);
      const mirrored = view(app!);
      const opened = await openApp(socketPath, app!.desk.state.selected?.session);
      await quiet(opened);
      const fresh = view(opened);
      opened.desk.stop();
      if (isDeepStrictEqual(mirrored, fresh)) return;
      // What is still moving settles; what stays different is stale.
      if (attempt === 6) expect(mirrored, `stale after ${label}`).toEqual(fresh);
      await sleep(150);
    }
  }

  const main = () => harness.runners.find((runner) => !runner.opts.agent && !runner.closed)!;
  const agentRow = async (name: string) => {
    const { agents } = await request('agent.list', { session });
    return agents.find((agent) => agent.name === name);
  };
  const runnerOf = (id: number): FakeRunner =>
    harness.runners.findLast((runner) => runner.opts.agent?.id === id)!;

  // Has a fake agent, or the session without `agent`, call a tool, and gives what it read.
  async function tool(name: string, args: object, agent?: string): Promise<string> {
    const replies: string[] = [];
    const off = client.on('chat.message', (message) => {
      if (message.agent === agent && message.role === 'assistant') replies.push(message.text);
    });
    await request('chat.send', {
      session,
      target: agent ? { to: 'agent', name: agent } : { to: 'main' },
      text: `call ${name} ${JSON.stringify(args)}`,
    });
    await vi.waitFor(() => expect(replies.length).toBeGreaterThan(0), SOON);
    off();
    const reply = replies.join('\n');
    expect(reply, name).not.toContain(`${name} failed`);
    return reply;
  }

  function write(name: string, text: string): string {
    const path = join(root, `${name}-${Math.random().toString(36).slice(2)}.md`);
    writeFileSync(path, text);
    return path;
  }

  // The agent hands in, and has ended its turn.
  async function handIn(name: string, extra: object = {}, report = REPORT): Promise<void> {
    await tool('agent_done', { name, report_path: write(name, report), ...extra }, name);
  }

  return {
    root,
    env,
    repo,
    git,
    harness,
    machine,
    room,
    socketPath,
    request,
    client: () => client,
    session: () => session,
    watch,
    check,
    stop,
    tool,
    handIn,
    write,
    main,
    agentRow,
    runnerOf,
    app: () => app!,
    async restart(): Promise<void> {
      client.close();
      await server.stop();
      server = await start();
      client = await connect();
    },
  };
}

export const soon = SOON;
