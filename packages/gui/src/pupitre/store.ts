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

export interface PupitreState {
  connection: 'connecting' | 'open' | 'closed';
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

export interface PupitreOptions {
  // Called once connected, before the subscription: the chat listens to the same client.
  attach?: (client: Client) => void;
}

export interface Pupitre {
  readonly state: PupitreState;
  readonly platform: Platform;
  start(): Promise<void>;
  select(target: Target): void;
  // An active server session, like `rucher new --interface rucher`, then selected; it throws, for
  // the view that asked to show the error.
  createSession(workspace: string, name?: string): Promise<SessionSummary>;
  resumeSession(session: string): Promise<void>;
  closeSession(session: string): Promise<void>;
  pinWaiting(session: string, agents: string[]): Promise<void>;
  // answers: AskUserQuestion's, by question text.
  resolvePermission(
    id: string,
    decision: 'allow' | 'deny',
    answers?: Record<string, string>,
  ): Promise<void>;
  // A gesture's request; it throws, for the view that made it to show the error.
  request<M extends MethodName>(method: M, params: MethodParams<M>): Promise<MethodResult<M>>;
}

export function activityKey(session: string, agent: string | null): string {
  return `${session}/${agent ?? ''}`;
}

// The server pushes changes, not states: each batch is followed by a fresh snapshot, and by a fresh
// session list when a session changed.
export function createPupitre(platform: Platform, options: PupitreOptions = {}): Pupitre {
  const state = reactive<PupitreState>({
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

  const refresh = coalesced(async () => {
    state.snapshot = await client!.request('state.snapshot', {});
    notifyWaiting();
  });
  const refreshSessions = coalesced(async () => {
    state.sessions = (await client!.request('session.list', {})).sessions;
    if (!state.selected) selectFirst();
  });

  function selectFirst(): void {
    const sessions = state.sessions.filter((session) => session.status !== 'archived');
    const first = sessions.find((session) => session.mode === 'server') ?? sessions[0];
    if (first) state.selected = { session: first.id, agent: null };
  }

  function fail(error: unknown): void {
    state.error = (error as Error).message;
  }

  function waitingKeys(): Set<string> {
    const keys = new Set<string>();
    for (const workspace of state.snapshot?.workspaces ?? []) {
      for (const session of workspace.sessions) {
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
          platform.notify('Waiting on you', agent);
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
      try {
        client = createClient(await platform.connect());
        client.onClose(() => {
          state.connection = 'closed';
        });
        await handshake(client, { name: 'rucher-gui' });
        options.attach?.(client);
        await Promise.all([refresh(), refreshSessions()]);
        try {
          const status = await client.request('server.status', {});
          state.compact = status.compact === true;
          state.harnesses = status.harnesses ?? [];
          state.warning = status.harness?.warning ?? null;
        } catch {
          state.compact = false;
          state.harnesses = [];
          state.warning = null;
        }
        client.on('changes', ({ changes }) => {
          void refresh().catch(fail);
          if (changes.some((change) => change.entity === 'session')) {
            void refreshSessions().catch(fail);
          }
        });
        for (const event of ['permission.requested', 'permission.resolved'] as const) {
          client.on(event, () => void refresh().catch(fail));
        }
        client.on('agent.status', (event) => {
          const key = activityKey(event.session, event.agent);
          if (event.activity) state.activities[key] = event.activity;
          else delete state.activities[key];
        });
        client.on('context', ({ session, agent, ...gauge }) => {
          state.contexts[activityKey(session, agent ?? null)] = gauge;
        });
        const { resync } = await client.request('state.subscribe', { since: state.snapshot!.seq });
        if (resync) await Promise.all([refresh(), refreshSessions()]);
        state.connection = 'open';
      } catch (error) {
        state.connection = 'closed';
        fail(error);
      }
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
    async resumeSession(session) {
      if (!client) throw new Error('Not connected to a Rucher server');
      await client.request('session.resume', { session });
      await Promise.all([refresh(), refreshSessions()]);
    },
    async closeSession(session) {
      if (!client) throw new Error('Not connected to a Rucher server');
      await client.request('session.close', { session });
      await Promise.all([refresh(), refreshSessions()]);
    },
    async pinWaiting(session, agents) {
      if (!client) throw new Error('Not connected to a Rucher server');
      await client.request('queue.reorder', { session, agents });
      await refresh();
    },
    async resolvePermission(id, decision, answers) {
      await client!.request('permission.resolve', {
        id,
        decision,
        ...(answers ? { answers } : {}),
      });
      await refresh();
    },
    async request(method, params) {
      if (!client) throw new Error('Not connected to a Rucher server');
      return client.request(method, params);
    },
  };
}
