import { reactive } from 'vue';
import {
  type Client,
  type ContextGaugeView,
  createClient,
  handshake,
  type MethodName,
  type MethodParams,
  type MethodResult,
  type SessionSummary,
} from '@rucher/protocol';
import type { Platform } from '../platform/index.ts';

export type Snapshot = MethodResult<'state.snapshot'>;

export interface Target {
  session: string;
  // null: the session's main.
  agent: string | null;
}

export interface DeskState {
  // reconnecting: the connection was lost and is retried; closed: stopped by the client.
  connection: 'connecting' | 'open' | 'reconnecting' | 'closed';
  error: string | null;
  snapshot: Snapshot | null;
  sessions: SessionSummary[];
  // The runner's activity line of each agent, by `session/agent`: Carnet does not hold it.
  activities: Record<string, string>;
  // The last context gauge of each runner, by `session/agent` (`session/` for the main): it outlives
  // the runner, which the snapshot does not.
  contexts: Record<string, ContextGaugeView>;
  selected: Target | null;
  compact: boolean;
  harnesses: string[];
  warning: string | null;
}

export interface DeskOptions {
  // Called once connected, before the subscription: the chat listens to the same client.
  attach?: (client: Client) => void;
}

export interface Desk {
  readonly state: DeskState;
  readonly platform: Platform;
  // Connects, and connects again with backoff whenever the connection is lost, until stop.
  start(): Promise<void>;
  stop(): void;
  select(target: Target): void;
  // An active server session, like `rucher new --interface rucher`, then selected; it throws, for
  // the view that asked to show the error.
  createSession(workspace: string, name?: string): Promise<SessionSummary>;
  // takeOver: a detached terminal session moves to the server for good.
  resumeSession(session: string, options?: { takeOver?: boolean }): Promise<void>;
  closeSession(session: string): Promise<void>;
  // Cleans an idle session for good: it leaves the lists and cannot be resumed.
  archiveSession(session: string): Promise<void>;
  pinWaiting(session: string, agents: string[]): Promise<void>;
  // answers: AskUserQuestion's, by question text. scope: 'session' also allows what the permission's
  // sessionGrants list, until the runner ends.
  resolvePermission(
    id: string,
    decision: 'allow' | 'deny',
    answers?: Record<string, string>,
    scope?: 'once' | 'session',
  ): Promise<void>;
  // A gesture's request; it throws, for the view that made it to show the error.
  request<M extends MethodName>(method: M, params: MethodParams<M>): Promise<MethodResult<M>>;
}

// A busy session first, a server one first among equals; dormant and archived ones never.
export function firstSession(sessions: SessionSummary[]): SessionSummary | undefined {
  const open = sessions.filter((session) => session.age === 'recent' || session.age === 'past');
  const busy = open.filter((session) => session.activity !== 'idle');
  return (
    busy.find((session) => session.mode === 'server') ??
    busy[0] ??
    open.find((session) => session.mode === 'server') ??
    open[0]
  );
}

export function activityKey(session: string, agent: string | null): string {
  return `${session}/${agent ?? ''}`;
}

const RECONNECT_MIN_MS = 500;
const RECONNECT_MAX_MS = 10_000;
export const HEARTBEAT_MS = 30_000;

// The server pushes changes, not states: each batch is followed by a fresh snapshot, and by a fresh
// session list when a session changed. A heartbeat compares the feed position, in case a batch was
// lost.
export function createDesk(platform: Platform, options: DeskOptions = {}): Desk {
  const state = reactive<DeskState>({
    connection: 'connecting',
    error: null,
    snapshot: null,
    sessions: [],
    activities: {},
    contexts: {},
    selected: null,
    compact: false,
    harnesses: [],
    warning: null,
  });
  let client: Client | undefined;
  let waitingSeen = new Set<string>();
  let waitingReady = false;

  function coalesced(read: () => Promise<void>): () => Promise<void> {
    let running: Promise<void> | undefined;
    let again = false;
    return () => {
      if (running) {
        again = true;
        return running;
      }
      running = (async () => {
        do {
          again = false;
          await read();
        } while (again);
      })().finally(() => {
        running = undefined;
      });
      return running;
    };
  }

  let stopped = false;
  let delay = RECONNECT_MIN_MS;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let heartbeat: ReturnType<typeof setInterval> | undefined;

  function connected(): Client {
    if (!client) throw new Error('Not connected to a Rucher server');
    return client;
  }

  const refresh = coalesced(async () => {
    state.snapshot = await connected().request('state.snapshot', {});
    notifyWaiting();
  });
  const refreshSessions = coalesced(async () => {
    state.sessions = (await connected().request('session.list', {})).sessions;
    if (!state.selected) selectFirst();
  });

  function listen(current: Client): void {
    // Activity and age move with agents, permissions and the journal, not only with the session row.
    current.on('changes', () => {
      void refresh().catch(fail);
      void refreshSessions().catch(fail);
    });
    for (const event of ['permission.requested', 'permission.resolved'] as const) {
      current.on(event, () => {
        void refresh().catch(fail);
        void refreshSessions().catch(fail);
      });
    }
    current.on('agent.status', (event) => {
      const key = activityKey(event.session, event.agent);
      if (event.activity) state.activities[key] = event.activity;
      else delete state.activities[key];
    });
    current.on('context', ({ session, agent, ...gauge }) => {
      state.contexts[activityKey(session, agent ?? null)] = gauge;
    });
  }

  // Activities and gauges come only as events: the new snapshot's runners say them again, and a
  // gauge of a runner gone keeps its last value.
  function forgetLive(): void {
    for (const key of Object.keys(state.activities)) delete state.activities[key];
    for (const runner of state.snapshot?.runners ?? []) {
      delete state.contexts[activityKey(runner.session, runner.agent ?? null)];
    }
  }

  async function readStatus(current: Client): Promise<void> {
    try {
      const status = await current.request('server.status', {});
      state.compact = status.compact === true;
      state.harnesses = status.harnesses ?? [];
      state.warning = status.harness?.warning ?? null;
    } catch {
      state.compact = false;
      state.harnesses = [];
      state.warning = null;
    }
  }

  async function connect(): Promise<void> {
    retry = undefined;
    const since = state.snapshot?.seq;
    state.connection = since === undefined ? 'connecting' : 'reconnecting';
    let current: Client | undefined;
    try {
      current = createClient(await platform.connect());
      const opened = current;
      opened.onClose(() => lost(opened));
      await handshake(opened, { name: 'rucher-gui' });
      if (stopped) {
        opened.close();
        return;
      }
      client = opened;
      options.attach?.(opened);
      listen(opened);
      if (since === undefined) {
        await Promise.all([refresh(), refreshSessions()]);
        const { resync } = await opened.request('state.subscribe', { since: state.snapshot!.seq });
        if (resync) await Promise.all([refresh(), refreshSessions()]);
      } else {
        // The backlog replays the changes missed to every store; the runners are not in the feed,
        // so the snapshot is read again either way.
        await opened.request('state.subscribe', { since });
        await Promise.all([refresh(), refreshSessions()]);
        forgetLive();
      }
      await readStatus(opened);
      if (client !== opened) return;
      state.connection = 'open';
      state.error = null;
      delay = RECONNECT_MIN_MS;
      heartbeat ??= setInterval(() => void beat(), HEARTBEAT_MS);
    } catch (error) {
      fail(error);
      if (current && client === current) client = undefined;
      current?.close();
      schedule();
    }
  }

  function schedule(): void {
    if (stopped || retry) return;
    state.connection = state.snapshot ? 'reconnecting' : 'connecting';
    retry = setTimeout(() => void connect(), delay);
    delay = Math.min(delay * 2, RECONNECT_MAX_MS);
  }

  function lost(which: Client): void {
    if (which !== client) return;
    client = undefined;
    clearInterval(heartbeat);
    heartbeat = undefined;
    if (stopped) state.connection = 'closed';
    else schedule();
  }

  async function beat(): Promise<void> {
    const current = client;
    if (!current || state.connection !== 'open') return;
    if (typeof document !== 'undefined' && document.hidden) return;
    try {
      const { seq } = await current.request('state.subscribe', {});
      if (seq !== state.snapshot?.seq) await Promise.all([refresh(), refreshSessions()]);
    } catch {
      // A connection that no longer answers is dropped, to be opened again.
      current.close();
      lost(current);
    }
  }

  function selectFirst(): void {
    const first = firstSession(state.sessions);
    if (first) state.selected = { session: first.id, agent: null };
  }

  function fail(error: unknown): void {
    state.error = (error as Error).message;
  }

  // A terminal session's waits are told in its terminal.
  function waitingKeys(): Set<string> {
    const keys = new Set<string>();
    for (const workspace of state.snapshot?.workspaces ?? []) {
      for (const session of workspace.sessions) {
        if (session.interface !== 'rucher') continue;
        for (const agent of session.waiting) keys.add(`${session.id}/${agent.name}`);
      }
    }
    return keys;
  }

  function notifyWaiting(): void {
    const now = waitingKeys();
    if (waitingReady) {
      for (const key of now) {
        if (!waitingSeen.has(key)) {
          const agent = key.slice(key.indexOf('/') + 1);
          platform.notify('Waiting on supervisor', agent);
        }
      }
    }
    waitingSeen = now;
    waitingReady = true;
  }

  return {
    state,
    platform,
    async start() {
      stopped = false;
      await connect();
    },
    stop() {
      stopped = true;
      clearTimeout(retry);
      retry = undefined;
      clearInterval(heartbeat);
      heartbeat = undefined;
      const current = client;
      client = undefined;
      current?.close();
      state.connection = 'closed';
    },
    select(target) {
      state.selected = target;
      const summary = state.sessions.find((session) => session.id === target.session);
      if (summary?.mode === 'server' && summary.attachedTo == null) {
        void this.resumeSession(target.session).catch(fail);
      }
    },
    async createSession(workspace, name) {
      if (!client) throw new Error('Not connected to a Rucher server');
      const { session } = await client.request('session.create', {
        workspace,
        ...(name ? { name } : {}),
        kind: 'active',
      });
      await refreshSessions();
      state.selected = { session: session.id, agent: null };
      return session;
    },
    async resumeSession(session, options = {}) {
      if (!client) throw new Error('Not connected to a Rucher server');
      await client.request('session.resume', {
        session,
        ...(options.takeOver ? { takeOver: true } : {}),
      });
      await Promise.all([refresh(), refreshSessions()]);
    },
    async closeSession(session) {
      if (!client) throw new Error('Not connected to a Rucher server');
      await client.request('session.close', { session });
      await Promise.all([refresh(), refreshSessions()]);
    },
    async archiveSession(session) {
      if (!client) throw new Error('Not connected to a Rucher server');
      await client.request('session.archive', { session });
      if (state.selected?.session === session) state.selected = null;
      await Promise.all([refresh(), refreshSessions()]);
    },
    async pinWaiting(session, agents) {
      if (!client) throw new Error('Not connected to a Rucher server');
      await client.request('queue.reorder', { session, agents });
      await refresh();
    },
    async resolvePermission(id, decision, answers, scope) {
      await connected().request('permission.resolve', {
        id,
        decision,
        ...(answers ? { answers } : {}),
        ...(scope ? { scope } : {}),
      });
      await refresh();
    },
    async request(method, params) {
      if (!client) throw new Error('Not connected to a Rucher server');
      return client.request(method, params);
    },
  };
}
