import { reactive, watch } from 'vue';
import {
  type ChangeData,
  type Client,
  type ContextGaugeView,
  createClient,
  handshake,
  invalidResultMethod,
  type MethodName,
  type MethodParams,
  type MethodResult,
  type PendingEntry,
  type PendingItem,
  PROTOCOL_VERSION,
  protocolMismatch,
  type ProtocolMismatchData,
  type RequestOptions,
  type SessionSummary,
} from '@rucher/protocol';
import { runnerOf } from '../chat/activity.ts';
import type { Platform } from '../platform/index.ts';
import {
  createEarly,
  type EarlyEffects,
  type EarlyState,
  earlyValue,
  type Effect,
  hasLeft,
  LOST,
  NOT_CONNECTED,
  type SessionChange,
  sessionSubject,
} from './early.ts';
import { type Applies, type AppliesState, createApplies } from './applies.ts';
import { createJobDone, emptyJobDone, type JobDone, type JobDoneState } from './job-done.ts';
import { createStops, type Stops, type StopsState } from './resume.ts';
import { createUpdates, type Updates, type UpdateView } from './update.ts';

export type Snapshot = MethodResult<'state.snapshot'>;

export interface Target {
  session: string;
  // null: the session's main.
  agent: string | null;
}

// Why the app and the server cannot talk. `restart`: the server is older and the human decides;
// `cli`: the installed CLI, which holds the server, is older than the app; `app`: the app is older.
export type VersionGate =
  | { kind: 'restart'; server: string; agents: number | null; declined: boolean }
  | { kind: 'cli'; cli: string; app: string }
  | { kind: 'app'; server: string; app: string };

export interface DeskState {
  // reconnecting: the connection was lost and is retried; closed: stopped by the client.
  connection: 'connecting' | 'open' | 'reconnecting' | 'closed';
  error: string | null;
  snapshot: Snapshot | null;
  sessions: SessionSummary[];
  // Whether the list was read once: until then, a session missing from it may exist.
  sessionsRead: boolean;
  // What waits in the sessions the snapshot leaves out, those with no agent, by session.
  unviewed: Record<string, PendingItem[]>;
  // Their entries, from a server that lists them.
  unviewedEntries: Record<string, PendingEntry[]>;
  // The runner's activity line of each agent, by `session/agent`: Carnet does not hold it.
  activities: Record<string, string>;
  // The last context gauge of each runner, by `session/agent` (`session/` for the main): it outlives
  // the runner, which the snapshot does not.
  contexts: Record<string, ContextGaugeView>;
  // Whether each runner compacts, once an event said it, by `session/agent`.
  compactions: Record<string, boolean>;
  // What gestures show before the server confirms them, by `session/item` or `session/grant:id`.
  early: EarlyState;
  stops: StopsState;
  jobDone: JobDoneState;
  // By session: the suggested message typed over, until the server says another.
  ignoredSuggestions: Record<string, string>;
  // The session in view. An agent is never the current chat.
  selected: (Target & { agent: null }) | null;
  // What the platform asked to open, until the app did.
  opening: Target | null;
  compact: boolean;
  applies: AppliesState;
  warning: string | null;
  // The server's data folder, when it is not the real one.
  testData: { folder: string; notice: string } | null;
  gate: VersionGate | null;
  update: UpdateView | null;
  // An update this app does not follow keeps the server down.
  beingUpdated: boolean;
}

const SELECTED_KEY = 'rucher.gui.session';

export interface DeskOptions {
  storage?: Pick<Storage, 'getItem' | 'setItem'> | undefined;
  // Called once connected, before the subscription: the chat listens to the same client.
  attach?: (client: Client) => void;
}

// What a new session is asked to run on; the server picks what is not said.
export type SessionRun = Pick<MethodParams<'session.create'>, 'harness' | 'model' | 'effort'>;

export interface Desk {
  readonly state: DeskState;
  readonly platform: Platform;
  // Connects, and connects again with backoff whenever the connection is lost, until stop.
  start(): Promise<void>;
  stop(): void;
  // Only shows the target: resuming a detached session is its own gesture.
  select(target: DeskState['selected']): void;
  // A server session, like `rucher new` or `rucher tmp` with `--interface rucher`, then selected; it
  // throws, for the view that asked to show the error.
  createSession(
    workspace: string,
    name: string,
    temp?: boolean,
    run?: SessionRun,
  ): Promise<SessionSummary>;
  // takeOver: a detached terminal session moves to the server.
  resumeSession(session: string, options?: { takeOver?: boolean }): Promise<void>;
  closeSession(session: string): Promise<void>;
  // Answers what it would interrupt, having done nothing, until confirmed.
  detachSession(session: string, confirmed?: boolean): Promise<string | undefined>;
  // Cleans an idle session for good: it leaves the lists and cannot be resumed.
  archiveSession(session: string): Promise<void>;
  renameSession(session: string, name: string): Promise<void>;
  // Makes a recent session past.
  doneSession(session: string): Promise<void>;
  // Makes a past session dormant; the one shown gives way to its neighbour.
  hideSession(session: string): Promise<void>;
  pinSession(session: string): Promise<void>;
  unpinSession(session: string): Promise<void>;
  find(params: MethodParams<'find'>): Promise<MethodResult<'find'>>;
  closeAgent(session: string, agent: string): Promise<void>;
  // Lets a stopped job go on, its orchestrator with it.
  resumeJob(session: string, job: number): Promise<void>;
  cancelPermission(session: string, id: number): Promise<void>;
  agentContext(session: string, agent: string): Promise<MethodResult<'agent.context'>>;
  dismissProposal(session: string, proposal: number): Promise<void>;
  // Reads the state again now, when a gesture's next step needs what it just changed.
  refresh(): Promise<void>;
  // Each batch of changes the server pushes; returns how to stop.
  onChanges(listener: (changes: ChangeData[]) => void): () => void;
  // Stops the older server and starts the installed one again, once the human agreed.
  restartServer(): Promise<void>;
  declineRestart(): void;
  readonly updates: Updates;
  readonly stops: Stops;
  readonly jobDone: JobDone;
  readonly applies: Applies;
  readonly early: EarlyEffects;
  // A gesture's request; it throws, for the view that made it to show the error.
  request<M extends MethodName>(
    method: M,
    params: MethodParams<M>,
    options?: RequestOptions,
  ): Promise<MethodResult<M>>;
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

const STOP_WAIT_MS = 10_000;
const RECONNECT_MIN_MS = 500;
const RECONNECT_MAX_MS = 10_000;
export const HEARTBEAT_MS = 30_000;
export const CLI_RECHECK_MS = 5_000;

// The server pushes changes, not states: each batch is followed by a fresh snapshot, and by a fresh
// session list when a session changed. A heartbeat compares the feed position, in case a batch was
// lost.
export function createDesk(platform: Platform, options: DeskOptions = {}): Desk {
  const storage = 'storage' in options ? options.storage : globalThis.localStorage;
  const state = reactive<DeskState>({
    connection: 'connecting',
    error: null,
    snapshot: null,
    sessions: [],
    sessionsRead: false,
    unviewed: {},
    unviewedEntries: {},
    activities: {},
    contexts: {},
    compactions: {},
    early: {},
    stops: { agents: [], leftOut: [], resuming: [], later: [] },
    jobDone: emptyJobDone(),
    ignoredSuggestions: {},
    selected: null,
    opening: null,
    compact: false,
    applies: { session: null, repos: [], reports: {}, held: {}, pending: {} },
    warning: null,
    testData: null,
    gate: null,
    update: null,
    beingUpdated: false,
  });
  const changeListeners = new Set<(changes: ChangeData[]) => void>();
  let client: Client | undefined;
  let unsubscribeOpen: (() => void) | undefined;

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
    if (!client) throw new Error(NOT_CONNECTED);
    return client;
  }

  const stops = createStops(
    state.stops,
    (method, params, options) => connected().request(method, params, options),
    () => state.snapshot,
  );

  const early = createEarly({
    state: state.early,
    online: () => state.connection === 'open',
    read: () => {
      // A lost connection reads again once it is back.
      void refresh().catch(() => undefined);
      void refreshSessions().catch(() => undefined);
    },
  });

  const applies: Applies = createApplies(
    state.applies,
    (method, params, options) => connected().request(method, params, options),
    early,
  );
  const jobDone = createJobDone(
    state.jobDone,
    (method, params, options) => connected().request(method, params, options),
    early,
    ({ session, job }) => {
      const done = viewOf(session)?.jobs.find((one) => one.id === job)?.can?.done;
      return done !== undefined && !done.underWay;
    },
  );
  const readApplies = () => applies.read(state.selected?.session ?? null);

  // Those already there when the app opens are not announced.
  let announced: Set<string> | undefined;
  function announcePermissions(snapshot: Snapshot): void {
    const first = announced === undefined;
    announced ??= new Set();
    for (const session of snapshot.workspaces.flatMap((item) => item.sessions)) {
      const all = [session, ...session.jobs].flatMap((holder) => holder.permissions ?? []);
      for (const { id, acts, words } of all) {
        const key = `${session.id}/${id}`;
        if (announced.has(key)) continue;
        announced.add(key);
        if (first) continue;
        platform.notify({
          title: `Permission given: ${acts.join(' and ')}`,
          body: words,
          target: { session: session.id, agent: null },
        });
      }
    }
  }

  const refresh = coalesced(async () => {
    const read = early.reading('state');
    // The applies are part of the state: what waits for a read waits for them too.
    let whole = false;
    try {
      const snapshot = await connected().request('state.snapshot', {});
      state.snapshot = snapshot;
      announcePermissions(snapshot);
      [, whole] = await Promise.all([stops.read(), readApplies()]);
    } finally {
      read(whole);
    }
  });
  async function readUnviewed(sessions: SessionSummary[]): Promise<void> {
    const viewed = new Set(
      (state.snapshot?.workspaces ?? []).flatMap((item) => item.sessions.map((one) => one.id)),
    );
    const waiting = sessions.filter((item) => item.waitingCount > 0 && !viewed.has(item.id));
    const lists = await Promise.all(
      waiting.map(async ({ id }) => ({
        id,
        ...(await connected().request('pending.list', { session: id })),
      })),
    );
    state.unviewed = Object.fromEntries(lists.map(({ id, items }) => [id, items]));
    state.unviewedEntries = Object.fromEntries(lists.map(({ id, entries }) => [id, entries ?? []]));
  }

  const refreshSessions = coalesced(async () => {
    const read = early.reading('sessions');
    let whole = false;
    try {
      const { sessions } = await connected().request('session.list', {});
      whole = await readUnviewed(sessions).then(
        () => true,
        (error: unknown) => (fail(error), false),
      );
      state.sessions = sessions;
      state.sessionsRead = true;
    } finally {
      read(whole);
    }
    if (!state.selected) selectFirst();
  });

  const leadsJob = (session: string, agent: string) =>
    (state.snapshot?.workspaces ?? [])
      .flatMap((item) => item.sessions)
      .some((one) => one.id === session && one.jobs.some((job) => job.leader?.name === agent));

  function listen(current: Client): void {
    // Activity and age move with agents, permissions and the journal, not only with the session row.
    current.on('changes', ({ changes }) => {
      for (const listener of changeListeners) listener(changes);
      void refresh().catch(fail);
      void refreshSessions().catch(fail);
    });
    for (const event of [
      'permission.requested',
      'permission.resolved',
      'pending.changed',
      'machine.changed',
    ] as const) {
      current.on(event, () => {
        void refresh().catch(fail);
        void refreshSessions().catch(fail);
      });
    }
    current.on('room.changed', ({ room }) => {
      if (state.snapshot) state.snapshot.room = room;
    });
    // A message released mid-turn is told by its queue alone.
    for (const event of ['apply.changed', 'apply.blocked'] as const) {
      current.on(event, () => void readApplies());
    }
    current.on('chat.queued', ({ agent }) => {
      if (!agent) void refresh().catch(fail);
    });
    current.on('attention', ({ session, agent, title, body }) => {
      platform.notify({ title, body, target: { session, agent: agent ?? null } });
    });
    current.on('agent.status', (event) => {
      // A runner gone is kept as idle: an older snapshot may still say it works.
      state.activities[activityKey(event.session, event.agent)] = event.activity ?? 'idle';
      // What a session allows depends on which of its agents are in a turn.
      void refreshSessions().catch(fail);
      // A job says whether its orchestrator is in a turn, which may write nothing.
      if (event.agent && leadsJob(event.session, event.agent)) void refresh().catch(fail);
    });
    current.on('chat.compacting', ({ session, agent, active }) => {
      state.compactions[activityKey(session, agent ?? null)] = active;
    });
    // Applied at once so a withdrawn one leaves the field; the read covers a runner not listed yet.
    current.on('prompt.suggestion', ({ session, text }) => {
      delete state.ignoredSuggestions[session];
      const runner = runnerOf(state, session, null);
      if (text === null) delete runner?.suggestion;
      else if (runner) runner.suggestion = text;
      void refresh().catch(fail);
    });
    current.on('harnesses.changed', ({ harnesses }) => {
      if (state.snapshot) state.snapshot.harnesses = harnesses;
    });
    current.on('context', ({ session, agent, ...gauge }) => {
      state.contexts[activityKey(session, agent ?? null)] = gauge;
    });
  }

  // What runners do comes only as events, which a lost connection leaves stale.
  function forgetActivities(): void {
    for (const key of Object.keys(state.activities)) delete state.activities[key];
    for (const key of Object.keys(state.compactions)) delete state.compactions[key];
  }

  // The new snapshot's runners give their gauges again; one of a runner gone keeps its last value.
  function forgetGauges(): void {
    for (const runner of state.snapshot?.runners ?? []) {
      delete state.contexts[activityKey(runner.session, runner.agent ?? null)];
    }
  }

  async function readStatus(current: Client): Promise<void> {
    try {
      const status = await current.request('server.status', {});
      state.compact = status.compact === true;
      state.warning = status.harness?.warning ?? null;
      const { data } = status;
      state.testData = data?.notice ? { folder: data.folder, notice: data.notice } : null;
    } catch {
      state.compact = false;
      state.warning = null;
    }
  }

  const updates = createUpdates(platform, state, () => {
    if (stopped || client || !retry) return;
    clearTimeout(retry);
    delay = RECONNECT_MIN_MS;
    void connect();
  });

  async function connect(): Promise<void> {
    retry = undefined;
    // Connecting would start a server in the middle of the install.
    if (platform.update && (await updates.waiting())) {
      schedule();
      return;
    }
    if (stopped) return;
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
        forgetActivities();
        await opened.request('state.subscribe', { since });
        await Promise.all([refresh(), refreshSessions()]);
        forgetGauges();
      }
      await readStatus(opened);
      if (client !== opened) return;
      state.connection = 'open';
      state.error = null;
      state.gate = null;
      state.beingUpdated = false;
      updates.forgetOffer();
      restarted = false;
      delay = RECONNECT_MIN_MS;
      heartbeat ??= setInterval(() => void beat(), HEARTBEAT_MS);
    } catch (error) {
      if (current && client === current) client = undefined;
      current?.close();
      const mismatch = protocolMismatch(error);
      // The CLI's words when it refuses to start a server during an update.
      state.beingUpdated =
        !mismatch && (error as Error).message.includes('Rucher is being updated');
      if (state.beingUpdated) {
        state.error = null;
        schedule();
        return;
      }
      if (mismatch) {
        await gateMismatch(mismatch);
        return;
      }
      fail(error);
      schedule();
    }
  }

  let restarted = false;
  let refused: ProtocolMismatchData | undefined;

  async function appVersion(): Promise<string> {
    return (await platform.version?.().catch(() => null)) ?? `protocol ${PROTOCOL_VERSION}`;
  }

  // A connection to a server of another protocol: it speaks its version, the app's is refused.
  async function openProbe(protocolVersion: number): Promise<Client> {
    const probe = createClient(await platform.connect());
    try {
      await probe.request('initialize', { protocolVersion, client: { name: 'rucher-gui' } });
    } catch (error) {
      probe.close();
      throw error;
    }
    return probe;
  }

  async function agentsOf(mismatch: ProtocolMismatchData): Promise<number | null> {
    if (mismatch.runners !== undefined) return mismatch.runners;
    if (mismatch.busy !== undefined) return mismatch.busy;
    try {
      const probe = await openProbe(mismatch.server);
      try {
        return (await probe.request('server.status', {})).runners;
      } finally {
        probe.close();
      }
    } catch {
      return null;
    }
  }

  // The app can stay open for days, so it must notice an updated CLI by itself.
  function gateCli(cli: string, app: string, seen: string | undefined): void {
    state.gate = { kind: 'cli', cli, app };
    void updates.look();
    if (!platform.cliVersion) return;
    const recheck = async (): Promise<void> => {
      retry = undefined;
      const installed = await platform.cliVersion!().catch(() => null);
      if (stopped) return;
      if (!installed || installed.version === seen) {
        retry = setTimeout(() => void recheck(), CLI_RECHECK_MS);
        return;
      }
      restarted = false;
      await connect();
    };
    retry = setTimeout(() => void recheck(), CLI_RECHECK_MS);
  }

  async function gateMismatch(mismatch: ProtocolMismatchData): Promise<void> {
    clearTimeout(retry);
    retry = undefined;
    state.connection = 'closed';
    state.error = null;
    const app = await appVersion();
    const server = mismatch.version ?? `on protocol ${mismatch.server}`;
    if (mismatch.server > mismatch.client) {
      state.gate = { kind: 'app', server, app };
      return;
    }
    // The server lives in the CLI: restarting with an older one would stop agents for nothing.
    const cli = await platform.cliVersion?.().catch(() => null);
    if (platform.cliVersion && !cli) {
      gateCli('unknown', app, undefined);
      return;
    }
    if (cli && cli.protocolVersion > PROTOCOL_VERSION) {
      state.gate = { kind: 'app', server: cli.version, app };
      return;
    }
    if (restarted || (cli && cli.protocolVersion < PROTOCOL_VERSION)) {
      gateCli(cli?.version ?? mismatch.version ?? 'unknown', app, cli?.version);
      return;
    }
    refused = mismatch;
    const agents = await agentsOf(mismatch);
    if (agents === 0) await restartServer();
    else state.gate = { kind: 'restart', server, agents, declined: false };
  }

  async function restartServer(): Promise<void> {
    const mismatch = refused;
    if (!mismatch || stopped) return;
    state.gate = null;
    state.connection = 'connecting';
    try {
      const probe = await openProbe(mismatch.server);
      const closed = new Promise<void>((resolve) => {
        probe.onClose(() => resolve());
        setTimeout(resolve, STOP_WAIT_MS);
      });
      await probe.request('server.stop', { force: true });
      await closed;
      probe.close();
      restarted = true;
      await platform.startServer();
    } catch (error) {
      state.connection = 'closed';
      fail(error);
      return;
    }
    await connect();
  }

  // Opening a connection clears the error shown: one thrown before would be lost.
  function whenOpen(): Promise<void> {
    if (state.connection === 'open') return Promise.resolve();
    return new Promise((resolve) => {
      const stop = watch(
        () => state.connection,
        (connection) => {
          if (connection !== 'open') return;
          stop();
          resolve();
        },
      );
    });
  }

  // Shows the change of a session at once; it throws when the server refuses.
  async function change(
    session: string,
    what: SessionChange,
    effect: Effect,
    request: (client: Client) => Promise<unknown>,
    // Said when the reply is lost and the session, read again, is still `unchanged`.
    lost: { reason: string; unchanged: (session: SessionSummary) => boolean },
  ): Promise<void> {
    const current = connected();
    const subject = sessionSubject(session, what);
    const unchanged = (): boolean => {
      const read = state.sessions.find((one) => one.id === session);
      return read !== undefined && lost.unchanged(read);
    };
    try {
      await early.sendOrSay(
        subject,
        effect,
        async () => request(current),
        unchanged,
        undefined,
        lost.reason,
      );
    } catch (error) {
      early.clear(subject);
      await whenOpen();
      throw error;
    }
  }

  const viewOf = (session: string) =>
    state.snapshot?.workspaces
      .flatMap((workspace) => workspace.sessions)
      .find((one) => one.id === session);

  const onItsWay = (session: string, what: SessionChange): boolean =>
    state.early[sessionSubject(session, what)]?.effect !== undefined;

  // The row after this one in its workspace's list, else the one before.
  function beside(session: string): SessionSummary | undefined {
    const workspace = state.sessions.find((item) => item.id === session)?.workspace;
    const pinned = (item: SessionSummary): number =>
      Number(earlyValue(state.early, sessionSubject(item.id, 'pin')) ?? item.pinned === true);
    const rows = (['recent', 'past'] as const).flatMap((age) =>
      state.sessions
        .filter(
          (item) =>
            item.workspace === workspace &&
            item.age === age &&
            (item.id === session || !hasLeft(state.early, sessionSubject(item.id, 'hide'))),
        )
        .toSorted((a, b) => pinned(b) - pinned(a)),
    );
    const at = rows.findIndex((item) => item.id === session);
    return at < 0 ? rows[0] : (rows[at + 1] ?? rows[at - 1]);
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
    early.lost();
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

  // The session shown last, while it is still listed.
  function selectFirst(): void {
    const kept = storage?.getItem(SELECTED_KEY);
    const first =
      state.sessions.find((session) => session.id === kept) ?? firstSession(state.sessions);
    if (first) state.selected = { session: first.id, agent: null };
  }

  watch(
    () => state.selected?.session,
    (session) => {
      if (session) storage?.setItem(SELECTED_KEY, session);
      if (client) void readApplies();
    },
  );

  function fail(error: unknown): void {
    const method = invalidResultMethod(error);
    if (method) {
      console.error(error);
      state.error = `${method}: server and app versions differ, restart the server or update`;
      return;
    }
    state.error = (error as Error).message;
  }

  return {
    state,
    platform,
    async start() {
      stopped = false;
      unsubscribeOpen ??= platform.onOpen?.((target) => {
        state.opening = target;
        this.select({ session: target.session, agent: null });
      });
      await updates.resume();
      await connect();
    },
    stop() {
      updates.stop();
      stopped = true;
      unsubscribeOpen?.();
      unsubscribeOpen = undefined;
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
    },
    async createSession(workspace, name, temp = false, run = {}) {
      if (!client) throw new Error('Not connected to a Rucher server');
      const { session } = await client.request('session.create', {
        workspace,
        ...(name ? { name } : {}),
        kind: temp ? 'temp' : 'active',
        ...run,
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
    async detachSession(session, confirmed) {
      if (!client) throw new Error('Not connected to a Rucher server');
      const { confirm } = await client.request('session.detach', {
        session,
        ...(confirmed ? { confirmed } : {}),
      });
      if (confirm === undefined) await Promise.all([refresh(), refreshSessions()]);
      return confirm;
    },
    async archiveSession(session) {
      if (!client) throw new Error('Not connected to a Rucher server');
      await client.request('session.archive', { session });
      if (state.selected?.session === session) state.selected = null;
      await Promise.all([refresh(), refreshSessions()]);
    },
    async renameSession(session, name) {
      await change(
        session,
        'name',
        { type: 'value', value: name },
        (current) => current.request('session.rename', { session, name }),
        { reason: LOST.rename, unchanged: (read) => read.name !== name },
      );
    },
    async doneSession(session) {
      if (onItsWay(session, 'done')) return;
      await change(
        session,
        'done',
        { type: 'works', text: 'Done' },
        (current) => current.request('session.done', { session }),
        { reason: LOST.done, unchanged: (read) => read.age === 'recent' },
      );
    },
    async pinSession(session) {
      await change(
        session,
        'pin',
        { type: 'value', value: true },
        (current) => current.request('session.pin', { session }),
        { reason: LOST.pin, unchanged: (read) => read.pinned !== true },
      );
    },
    async unpinSession(session) {
      await change(
        session,
        'pin',
        { type: 'value', value: false },
        (current) => current.request('session.unpin', { session }),
        { reason: LOST.unpin, unchanged: (read) => read.pinned === true },
      );
    },
    async hideSession(session) {
      if (onItsWay(session, 'hide')) return;
      const next = beside(session);
      const was = state.selected;
      const sending = change(
        session,
        'hide',
        { type: 'leaves' },
        (current) => current.request('session.hide', { session }),
        { reason: LOST.hide, unchanged: (read) => read.age === 'past' },
      );
      const selected =
        was?.session === session ? (next ? { session: next.id, agent: null } : null) : undefined;
      if (selected !== undefined) state.selected = selected;
      try {
        await sending;
      } catch (error) {
        // Back on it, unless the user went elsewhere meanwhile.
        if (selected !== undefined && state.selected?.session === selected?.session) {
          state.selected = was;
        }
        throw error;
      }
    },
    async find(params) {
      return connected().request('find', params);
    },
    async closeAgent(session, agent) {
      await connected().request('agent.close', { session, agent });
    },
    async resumeJob(session, job) {
      await connected().request('job.resume', { session, job });
      await refresh();
    },
    async cancelPermission(session, id) {
      await early.sendOrSay(
        `${session}/grant:${id}`,
        { type: 'leaves' },
        async () => connected().request('permission.cancel', { session, id }),
        () => {
          const view = viewOf(session);
          return [view, ...(view?.jobs ?? [])].some((holder) =>
            holder?.permissions?.some((one) => one.id === id),
          );
        },
      );
    },
    async agentContext(session, agent) {
      return connected().request('agent.context', { session, agent });
    },
    async dismissProposal(session, proposal) {
      await early.sendOrSay(
        `${session}/proposal:${proposal}`,
        { type: 'leaves' },
        async () => connected().request('launch.dismiss', { session, proposal }),
        () => viewOf(session)?.proposals.some((one) => one.id === proposal) === true,
      );
    },
    onChanges(listener) {
      changeListeners.add(listener);
      return () => changeListeners.delete(listener);
    },
    refresh: async () => {
      await refresh();
    },
    restartServer,
    updates,
    stops,
    jobDone,
    applies,
    early,
    declineRestart() {
      if (state.gate?.kind === 'restart') state.gate.declined = true;
    },
    async request(method, params, options) {
      if (!client) throw new Error('Not connected to a Rucher server');
      return client.request(method, params, options);
    },
  };
}
