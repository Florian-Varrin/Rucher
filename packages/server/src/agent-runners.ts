import { randomUUID } from 'node:crypto';
import {
  type Agent,
  agentFence,
  ARCHIVED_REASON,
  type Carnet,
  type CarnetStore,
  type AgentLiveResources,
  contextSettings,
  contextWarning,
  copyRefusal,
  type Discussion,
  endedContext,
  failedContext,
  prepareAgentStart,
  refuseOutsideCopy,
  SESSION_CLOSED_CAUSE,
  SESSION_CLOSED_REASON,
  type RoomEntry,
  type Session,
  sessionFiles,
  waitingContext,
  type TranscriptUsage,
  untoldPromotion,
} from '@rucher/core';
import {
  type ContextGauge,
  type ContextGaugeView,
  ERROR_CODES,
  type Effort,
  type Harness,
  isEffort,
  ProtocolError,
  type QueuedMessage,
  RucherError,
  type Runner,
  type RunnerEvent,
  type RunnerInfo,
  type RunnerInput,
  type StartOpts,
} from '@rucher/protocol';
import { exists, removeEmptyFolder } from '@rucher/system';
import {
  type CompactionState,
  type Emit,
  endProgress,
  forwardCompaction,
  forwardProgress,
  forwardStream,
  gaugeView,
  type ProgressState,
  harnessPermissionMode,
  type Permissions,
  setCompacting,
} from './runner-events.ts';
import { imageCount, type Outbox, shownText } from './outbox.ts';
import type { HistoryReader } from './history.ts';
import type { Tokens } from './tokens.ts';
import type { Room } from './room.ts';

const STOPPED_BY_SHUTDOWN = 'server stopped';
const PROCESS_DIED = 'its process died';
const DEFERRED_REASON = "it starts when the main's turn ends";
export const ALREADY_RUNNING = 'already running';
const STOPPING_REASON = 'the server is stopping';
const WAITING_NOTE = 'waiting for room';
// What heads a later message of a thread, in place of its opening.
const FOLLOW_UP = /<rucher-context>\nRe [^\n]*\n<\/rucher-context>\n\n/;
const FORCED_WARNING = 'started without room: the machine may overheat or run out of memory';
// Past this, a runner that says nothing no longer holds its slot.
const BOOT_WAIT_MS = 60_000;
// What only its process sends: an adapter reports it at work as soon as a message is queued.
const BOOT_SIGNS: ReadonlySet<RunnerEvent['type']> = new Set([
  'delivered',
  'delta',
  'reasoning',
  'message',
  'tool',
  'permission',
  'progress',
  'usage',
  'turn-end',
]);
const NOTE_LIMIT = 60;
const GAUGE_READ_MS = 30_000;

interface AgentLive extends CompactionState, ProgressState {
  // The mode asked of the harness; the one it runs comes with its first run event.
  permissionMode: string;
  session: string;
  id: number;
  name: string;
  runner: Runner;
  // The effort asked of it, at its start or since.
  effort?: Effort | undefined;
  effortChange?: Promise<void> | undefined;
  token: string;
  temporary?: string | undefined;
  activity: RunnerInfo['activity'];
  since: string;
  usage: TranscriptUsage | undefined;
  // The turn in progress, until its usage event.
  turnTokens?: number | undefined;
  // Its turn ended, but it goes on with a message it holds: the end is told once none is left.
  goesOn: boolean;
  context?: ContextGaugeView;
  compactions: number;
  // The gauge predates the last compaction.
  gaugeStale?: boolean;
  // Whether Carnet already answered for the warning since the last compaction.
  warned?: boolean;
  gaugeReadAt?: number;
  gaugeReading?: boolean;
  closing?: Promise<void>;
  // A new conversation that has received nothing: there is none to resume.
  unsent: boolean;
  // How it started, what its process said of a failure, and whether a turn of it ended.
  how: How;
  failure?: string | undefined;
  turned?: boolean;
  // Since the last message it was sent.
  toldFailure?: boolean;
  toldBlock?: boolean;
  // Settles once its process showed a sign of life, or the runner is gone.
  booted: { promise: Promise<void>; resolve: () => void };
  // Until the first messages are sent, so none overtakes the brief.
  briefing?: { done: Promise<void>; settle: () => void } | undefined;
}

/** The main as the server sees it: mid-turn, and whether it has a conversation to fork. */
export interface MainState {
  working: boolean;
  conversed: boolean;
}

export interface Resumed {
  // Why it did not start.
  reason?: string | undefined;
  // It starts by itself once there is room.
  waiting?: true | undefined;
  warning?: string | undefined;
}

// An agent waiting for room, with what it starts from.
interface Queued {
  session: string;
  since: number;
  boot: boolean;
  messages: RunnerInput[];
  // Resuming: what it is told first.
  cut?: string | undefined;
  refusal?: (() => string | undefined) | undefined;
  settle?: ((result: Resumed) => void) | undefined;
  // Its own note, under the one that says why it waits.
  note: string | null;
  told: boolean;
}

// What of an agent's place in the queue survives the server.
interface KeptEntry extends RoomEntry {
  since: number;
  boot: boolean;
  messages: RunnerInput[];
  // Those of them a client shows as queued.
  shown: QueuedMessage[];
  cut?: string | undefined;
  note: string | null;
  // The thread it answers, where its turn began, and the wakes held behind that answer.
  thread?: number | undefined;
  turn?: string | undefined;
  held?: string[] | undefined;
}

interface SendOptions {
  // A text of the server's own.
  silent?: boolean;
  // Read after something else; worked out when it is sent if absent.
  waits?: boolean | undefined;
}

export interface AgentRunnersOptions {
  store: CarnetStore;
  harness: Harness;
  tokens: Tokens;
  mcpUrl: () => string;
  emit: Emit;
  permissions: Permissions;
  outbox: Outbox;
  changed: () => void;
  log: (line: string) => void;
  main: (session: Session) => MainState;
  closing: (session: string) => boolean;
  openMain: (session: Session) => void;
  history: HistoryReader;
  env: NodeJS.ProcessEnv;
  closeTimeoutMs?: number | undefined;
  room: Room;
  // An agent of the session stopped, its main context line queued.
  ended: (agent: Agent, line: number) => void;
  // Its runner is gone.
  stopped: (session: string, agent: number) => void;
}

type How = 'fork' | 'cold' | 'resume';

function addUsage(
  total: TranscriptUsage | undefined,
  event: Extract<RunnerEvent, { type: 'usage' }>,
): TranscriptUsage {
  return {
    turns: (total?.turns ?? 0) + 1,
    input: (total?.input ?? 0) + event.inputTokens,
    cacheRead: (total?.cacheRead ?? 0) + (event.cacheReadTokens ?? 0),
    cacheCreation: total?.cacheCreation ?? 0,
    output: (total?.output ?? 0) + event.outputTokens,
    // Zero until a turn says what a call read: the turn's totals would overstate it.
    firstContext: total?.firstContext || (event.firstContextTokens ?? 0),
    lastContext: event.lastContextTokens ?? total?.lastContext ?? 0,
  };
}

function settleable(): AgentLive['booted'] {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => (resolve = done));
  return { promise, resolve };
}

async function booting(live: AgentLive): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  await Promise.race([
    live.booted.promise,
    new Promise<void>((resolve) => (timer = setTimeout(resolve, BOOT_WAIT_MS))),
  ]);
  clearTimeout(timer);
}

function shortNote(text: string): string {
  const line = text.replace(/\s+/g, ' ').trim();
  return line.length > NOTE_LIMIT ? `${line.slice(0, NOTE_LIMIT - 1)}…` : line;
}

/**
 * Agents a runner no longer runs wait for a gesture to resume them: a pending end is published,
 * else they are marked down. A close on purpose replaces the cause of those already down.
 */
export function stopRunningAgents(
  carnet: Carnet,
  session: string,
  cause: string,
  {
    keepDeferred = false,
    keepWaiting = false,
  }: { keepDeferred?: boolean; keepWaiting?: boolean } = {},
): Agent[] {
  const ended: Agent[] = [];
  for (const agent of carnet.agents.list(session)) {
    if (agent.pendingStatus) {
      const after = carnet.agents.turnEnded(agent.id);
      if (after) ended.push(after);
    } else if (agent.status !== 'running' || (keepWaiting && agent.waitingForRoomSince)) continue;
    else {
      const { stopped } = agent;
      if (cause === SESSION_CLOSED_CAUSE && stopped?.kind === 'down' && stopped.cause !== cause) {
        carnet.agents.clearStop(agent.id);
      }
      carnet.agents.markStopped(agent.id, { kind: 'down', cause });
    }
    if (agent.deferred && !keepDeferred) carnet.agents.setDeferred(agent.id, false);
  }
  return ended;
}

// The agents of the sessions this server drives: one runner per agent while it works.
export class AgentRunners {
  private readonly live = new Map<number, AgentLive>();
  // Forks launched while their main was in a turn: they start from the whole turn once it ends.
  // The deferred flag is on the agent row; the waiting messages stay in memory.
  private readonly deferred = new Map<number, { session: string; messages: RunnerInput[] }>();
  // The thread an agent's turn answers, until that turn ends.
  private readonly threads = new Map<number, number>();
  // Where the turn of that thread began, to take it back if its message never reaches the agent.
  private readonly turns = new Map<number, string>();
  // Wakes held while that turn runs, so they do not join it. In memory only.
  private readonly held = new Map<number, { session: string; messages: string[] }>();
  private readonly delivering = new Set<number>();
  private readonly starting = new Map<number, Promise<void>>();
  private readonly closingSessions = new Map<string, Promise<void>>();
  // How often each was closed: what waited through a close must not reopen it.
  private readonly closes = new Map<string, number>();
  // Outlives the runner; null when the transcript had none.
  private readonly lastTokens = new Map<number, number | null>();
  private readonly lastEffort = new Map<number, string>();
  private stopCause = SESSION_CLOSED_CAUSE;
  private stopping = false;
  private readonly queued = new Map<number, Queued>();
  // Given room, until their start reads it.
  private readonly admitted = new Set<number>();

  constructor(private readonly options: AgentRunnersOptions) {
    options.room.running = () => [...this.live.values()].map((live) => this.levelOf(live.id));
    options.room.idle = () => this.waitingForHuman();
  }

  // Their turn ended with no hand-in: nothing moves them but a message.
  private waitingForHuman(): string[] {
    return [...this.live.values()]
      .filter((live) => live.activity === 'idle' && live.turned && !live.closing && !live.briefing)
      .filter((live) => {
        const agent = this.options.store.workspace(null).agents.byId(live.id);
        return agent?.status === 'running' && !agent.pendingStatus;
      })
      .map((live) => live.name);
  }

  get waitingForRoom(): number {
    return this.queued.size;
  }

  get size(): number {
    return this.live.size;
  }

  get busy(): number {
    return [...this.live.values()].filter((live) => live.activity === 'working').length;
  }

  // The sessions with an agent running, or waiting for its main's turn to end.
  sessions(): Set<string> {
    return new Set(
      [...this.live.values(), ...this.deferred.values(), ...this.queued.values()].map(
        (runner) => runner.session,
      ),
    );
  }

  info(): RunnerInfo[] {
    return [...this.live.values()].map((live) => ({
      session: live.session,
      agent: live.name,
      harness: this.options.harness.id,
      activity: live.activity,
      permissions: this.options.permissions.of(live.session, live.name),
      ...(live.context ? { context: live.context } : {}),
      compact:
        this.options.harness.capabilities.compact && typeof live.runner.compact === 'function',
      images: this.options.harness.capabilities.images,
      ...(live.compacting ? { compacting: true } : {}),
    }));
  }

  resources(id: number): AgentLiveResources | undefined {
    const live = this.live.get(id);
    if (!live) return undefined;
    const done = live.usage && live.usage.input + live.usage.output;
    return {
      tokens: live.turnTokens ? (done ?? 0) + live.turnTokens : done,
      context: live.context,
    };
  }

  /** The effort it was last seen running at. */
  effort(id: number): string | undefined {
    return this.lastEffort.get(id);
  }

  /** The context it last held, its runner stopped or not; its transcript is read once. */
  contextTokens(id: number): number | undefined {
    const live = this.live.get(id)?.context;
    if (live) return live.tokens;
    let known = this.lastTokens.get(id);
    if (known === undefined) {
      try {
        const { carnet, agent } = this.locate(id);
        // Not kept: the conversation it has yet to open may hold one.
        if (!agent.harnessRef) return undefined;
        known = this.transcriptTokens(carnet, agent, agent.harnessRef) ?? null;
      } catch (error) {
        this.options.log(`agent ${id} context not read: ${(error as Error).message}`);
        known = null;
      }
      this.lastTokens.set(id, known);
    }
    return known ?? undefined;
  }

  private transcriptTokens(carnet: Carnet, agent: Agent, ref: string): number | undefined {
    const main = carnet.sessions.require(agent.session);
    const files = sessionFiles(main);
    const transcript = files
      ?.transcriptFiles({ ...main, id: ref, cwd: agentFence(carnet, agent).cwd }, this.options.env)
      .find((path) => path.endsWith('.jsonl'));
    return transcript ? files?.lastContext?.(transcript) : undefined;
  }

  /** Reads its runner now: between turns' ends, nothing else updates its resources. */
  async refresh(id: number): Promise<void> {
    const live = this.live.get(id);
    if (!live?.runner.readUsage || live.closing) return;
    const { compactions } = live;
    try {
      const usage = await live.runner.readUsage();
      if (this.live.get(id) !== live) return;
      live.turnTokens = usage.turnTokens;
      // Read across a compaction, it may hold what came before.
      if (usage.context && live.compactions === compactions) {
        this.setContext(this.locate(id).carnet, live, usage.context);
      }
    } catch (error) {
      this.options.log(`agent ${live.name} usage not read: ${(error as Error).message}`);
    }
  }

  private setContext(carnet: Carnet, live: AgentLive, gauge: ContextGauge): void {
    live.context = gaugeView(gauge, contextSettings(carnet).compactAbove);
    live.gaugeStale = false;
    this.lastTokens.set(live.id, live.context.tokens);
    this.options.emit('context', { session: live.session, agent: live.name, ...live.context });
  }

  /**
   * Answers from the last gauge and reads a new one behind: a hook holds the agent's tool result.
   */
  toolDone(id: number): string | undefined {
    const live = this.live.get(id);
    if (!live || live.closing) return undefined;
    const warning = this.warning(live);
    const now = Date.now();
    if (!live.gaugeReading && now - (live.gaugeReadAt ?? -Infinity) >= GAUGE_READ_MS) {
      live.gaugeReading = true;
      live.gaugeReadAt = now;
      void this.refresh(id).finally(() => (live.gaugeReading = false));
    }
    return warning;
  }

  private warning(live: AgentLive): string | undefined {
    if (live.warned || live.gaugeStale || !live.context?.compactSuggested) return undefined;
    try {
      const { carnet, agent } = this.locate(live.id);
      // Its hand-in is done: the turn is ending.
      if (agent.pendingStatus) return undefined;
      const first = carnet.events.contextWarned(agent);
      live.warned = true;
      return first ? contextWarning(carnet.workspace, agent) : undefined;
    } catch (error) {
      this.options.log(`agent ${live.name} context warning failed: ${(error as Error).message}`);
      return undefined;
    }
  }

  isLive(id: number): boolean {
    return this.live.has(id);
  }

  runner(id: number): Runner | undefined {
    const live = this.live.get(id);
    return live?.closing ? undefined : live?.runner;
  }

  // The agents of a session a runner works for now: `@all` reaches them.
  working(session: string): number[] {
    return [...this.live.values()]
      .filter((live) => live.session === session && !live.closing)
      .map((live) => live.id);
  }

  private locate(id: number): { carnet: Carnet; agent: Agent } {
    const found = this.options.store.workspace(null).agents.byId(id);
    if (!found) throw new RucherError('AGENT_NOT_FOUND', `No agent ${id}`);
    const carnet = this.options.store.forSession(found.session);
    return { carnet, agent: carnet.agents.byId(id) ?? found };
  }

  private canFork(main: Session): boolean {
    const { harness } = this.options;
    return harness.capabilities.fork && !!harness.fork && this.options.main(main).conversed;
  }

  // A gesture's effect never fails the gesture: the write is done, the agent's note tells why
  // nothing runs it.
  private async guarded(id: number, failure: string, run: () => Promise<void>): Promise<void> {
    try {
      await run();
    } catch (error) {
      const message = (error as Error).message;
      this.options.log(`agent ${id} ${failure}: ${message}`);
      try {
        const { carnet, agent } = this.locate(id);
        if (agent.status === 'running') {
          const note = shortNote(`${failure}: ${message}`);
          carnet.agents.moveStatus(id, 'running', note);
          this.markDown(carnet, id, note);
          this.options.changed();
          this.failed(agent, `${failure}: ${message}`);
        }
      } catch (note) {
        this.options.log(`agent ${id} note not set: ${(note as Error).message}`);
      }
    }
  }

  private markDown(carnet: Carnet, id: number, cause: string): void {
    if (this.live.has(id) || this.deferred.has(id) || this.queued.has(id)) return;
    carnet.agents.markStopped(id, { kind: 'down', cause });
  }

  /** Whether something runs it, or is about to. */
  runs(id: number): boolean {
    return (
      this.live.has(id) ||
      this.deferred.has(id) ||
      this.queued.has(id) ||
      this.delivering.has(id) ||
      this.starting.has(id)
    );
  }

  /**
   * Continues an agent nothing runs, telling it `cut()`, once there is room; `force` starts it
   * without. `refusal` is asked once its turn to start comes.
   */
  async resume(
    id: number,
    cut: () => string,
    {
      refusal,
      force = false,
    }: { refusal?: (() => string | undefined) | undefined; force?: boolean } = {},
  ): Promise<Resumed> {
    const { session } = this.locate(id).agent;
    const closes = this.closes.get(session);
    for (let live = this.live.get(id); live?.closing; live = this.live.get(id)) {
      await live.closing;
    }
    const check = () => {
      if (this.stopping) return STOPPING_REASON;
      if (this.closes.get(session) !== closes) return SESSION_CLOSED_REASON;
      const refused = refusal?.();
      if (refused !== undefined) return refused;
      const { carnet, agent } = this.locate(id);
      if (carnet.sessions.require(agent.session).archivedAt) return ARCHIVED_REASON;
      if (agent.status === 'closed') return 'it is closed';
      if (agent.status !== 'running' || agent.pendingStatus) return 'it is not stopped';
      if (this.live.has(id)) return ALREADY_RUNNING;
      return this.deferred.has(id) ? DEFERRED_REASON : undefined;
    };
    const refused = check();
    if (refused !== undefined) return { reason: refused };
    if (force) return this.force(id, cut());
    const held = this.queued.get(id);
    if (held) {
      return { reason: this.locate(id).agent.note ?? 'waiting for room', waiting: true };
    }
    return new Promise<Resumed>((resolve) => {
      // Told now: the cause of its stop is cleared once it waits.
      const queued = { cut: cut(), boot: true, refusal: check, settle: resolve };
      this.hold(this.locate(id).agent, queued);
    });
  }

  private async force(id: number, cut: string): Promise<Resumed> {
    const brake = this.options.room.braking();
    if (brake) return { reason: `the machine is at an emergency level: ${brake}` };
    const { agent } = this.locate(id);
    const held = this.queued.get(id);
    // One not yet told it waits only waits for a boot slot.
    const hasRoom = held ? !held.told : this.options.room.fits(agent.level);
    held?.settle?.({});
    let result: Resumed = {};
    const queued = held ?? this.queuedFor(agent, { cut });
    queued.settle = (settled) => (result = settled);
    this.queued.set(id, queued);
    this.options.room.drop(String(id));
    await this.startQueued(id);
    return { ...result, ...(hasRoom || result.reason ? {} : { warning: FORCED_WARNING }) };
  }

  private levelOf(id: number): Agent['level'] {
    try {
      return this.locate(id).agent.level;
    } catch {
      // Its row or its workspace is gone: what is left of it takes the least.
      return 1;
    }
  }

  private queuedFor(agent: Agent, queued: Partial<Queued>): Queued {
    return {
      session: agent.session,
      since: Date.now(),
      boot: false,
      messages: [],
      note: agent.note,
      told: false,
      ...queued,
    };
  }

  private hold(agent: Agent, queued: Partial<Queued>, { later = false } = {}): void {
    const { id } = agent;
    const entry = this.queuedFor(agent, queued);
    this.queued.set(id, entry);
    this.options.room.request(
      {
        key: String(id),
        level: () => this.levelOf(id),
        since: entry.since,
        boot: entry.boot,
        start: () => this.startQueued(id),
        held: (reason) => this.heldBack(id, reason),
      },
      { later },
    );
    if (entry.messages.length > 0) this.keep(id);
  }

  // Written once it waits for room, or holds what was sent to it.
  private keep(id: number): void {
    const queued = this.queued.get(id);
    if (!queued || (!queued.told && queued.messages.length === 0)) return;
    try {
      const { carnet, agent } = this.locate(id);
      const thread = this.threads.get(id);
      const conversation = { session: agent.session, agent: agent.name };
      const entry: KeptEntry = {
        ...(queued.told ? { waitsSince: new Date(queued.since).toISOString() } : {}),
        since: queued.since,
        boot: queued.boot,
        messages: queued.messages,
        shown: this.options.outbox.queued(conversation, thread),
        ...(queued.cut === undefined ? {} : { cut: queued.cut }),
        note: queued.note,
        ...(thread === undefined ? {} : { thread, turn: this.turns.get(id) }),
        held: this.held.get(id)?.messages,
      };
      carnet.agents.keepRoomEntry(id, entry);
    } catch (error) {
      this.options.log(`agent ${id} place in the queue not kept: ${(error as Error).message}`);
    }
  }

  private heldBack(id: number, reason: string): void {
    const queued = this.queued.get(id);
    if (!queued) return;
    try {
      const { carnet, agent } = this.locate(id);
      const note = shortNote(`${WAITING_NOTE}: ${reason}`);
      if (agent.status === 'running') {
        carnet.agents.waitForRoom(id);
        carnet.agents.clearStop(id);
      }
      carnet.agents.moveStatus(id, agent.status, note);
      if (!queued.told) {
        queued.told = true;
        this.options.log(`agent ${agent.name} of ${agent.session} ${note}`);
        carnet.mainContext.enqueue(agent.session, waitingContext(agent, reason));
      }
      this.keep(id);
      queued.settle?.({ reason: note, waiting: true });
      queued.settle = undefined;
      this.options.changed();
    } catch (error) {
      this.options.log(`agent ${id} wait not noted: ${(error as Error).message}`);
    }
  }

  // Out of the queue, its own note back.
  private unqueue(id: number): Queued | undefined {
    const queued = this.queued.get(id);
    if (!queued) return undefined;
    this.queued.delete(id);
    this.options.room.drop(String(id));
    try {
      const { carnet, agent } = this.locate(id);
      carnet.agents.leaveRoom(id);
      carnet.agents.keepRoomEntry(id, null);
      if (agent.note?.startsWith(WAITING_NOTE)) {
        carnet.agents.moveStatus(id, agent.status, queued.note);
      }
    } catch {
      // The row may already be gone.
    }
    this.options.changed();
    return queued;
  }

  private async startQueued(id: number): Promise<void> {
    const queued = this.queued.get(id);
    if (!queued) return;
    const refused = queued.refusal?.();
    this.unqueue(id);
    if (refused !== undefined) {
      this.abandon(id);
      return queued.settle?.({ reason: refused });
    }
    const { messages, cut } = queued;
    const turn = this.openTurn(id);
    let reached = false;
    const settle = (result: Resumed) => {
      queued.settle?.(result);
      queued.settle = undefined;
    };
    const failure = cut === undefined ? 'did not start' : 'did not resume';
    await this.guarded(id, failure, async () => {
      const { carnet, agent } = this.locate(id);
      if (agent.status === 'closed' || this.live.has(id) || this.deferred.has(id)) return;
      this.admitted.add(id);
      try {
        if (cut !== undefined) {
          const reason = await this.continue(carnet, agent, cut);
          settle({ reason });
          for (const message of messages) await this.forward(id, message);
        } else if (agent.harnessRef) {
          const main = carnet.sessions.require(agent.session);
          await this.start(carnet, agent, main, 'resume', messages);
        } else {
          await this.begin(carnet, agent, messages);
        }
        reached = true;
      } catch (error) {
        this.options.outbox.stopped({ session: agent.session, agent: agent.name });
        throw error;
      } finally {
        this.admitted.delete(id);
      }
    });
    if (!this.live.has(id) && !this.deferred.has(id) && !this.queued.has(id)) {
      this.abandon(id, reached ? null : turn);
    }
    settle({});
  }

  private openTurn(id: number): { thread: number; ref: string } | null {
    const thread = this.threads.get(id);
    const ref = this.turns.get(id);
    return thread === undefined || ref === undefined ? null : { thread, ref };
  }

  // It left the queue with no runner: nothing will end the turn of the thread it was to answer.
  // One whose message never reached it is taken back, so the next one still opens the thread.
  private abandon(id: number, unread = this.openTurn(id)): void {
    if (this.live.has(id)) return;
    this.discardHeld(id);
    if (!unread) return this.endThread(id);
    this.threads.delete(id);
    this.turns.delete(id);
    try {
      this.locate(id).carnet.discussions.undoTurn(unread.thread, unread.ref);
    } catch (error) {
      this.options.log(`agent ${id} thread turn not undone: ${(error as Error).message}`);
    }
  }

  // The opening of a thread was withdrawn: the message now first takes it over.
  private reopen(id: number, withdrawn: RunnerInput | undefined): void {
    const next = this.queued.get(id)?.messages[0];
    const thread = this.threads.get(id);
    if (!next || thread === undefined || !withdrawn || FOLLOW_UP.test(withdrawn.text)) return;
    const { carnet } = this.locate(id);
    const discussion = carnet.discussions.byId(thread);
    if (!discussion) return;
    const opening = carnet.discussions.message({ ...discussion, startedAtRef: null }, '');
    next.text = next.text.replace(FOLLOW_UP, () => opening);
  }

  /** Puts an agent back where a previous server left it in the queue. */
  restore(agent: Agent, kept: RoomEntry): void {
    const { id, session, name } = agent;
    const entry = kept as KeptEntry;
    const { since, boot, messages, shown, cut, note, thread, turn, held, waitsSince } = entry;
    if (thread !== undefined) this.threads.set(id, thread);
    if (turn !== undefined) this.turns.set(id, turn);
    if (held) this.held.set(id, { session, messages: held });
    for (const { state: _state, ...message } of shown) {
      this.options.outbox.add({ session, agent: name, thread, ...message }, true);
    }
    const told = waitsSince !== undefined;
    this.hold(agent, { since, boot, messages, cut, note, told }, { later: true });
  }

  private async continue(carnet: Carnet, agent: Agent, cut: string): Promise<string | undefined> {
    const { id } = agent;
    try {
      const { cwd } = agentFence(carnet, agent);
      if (!exists(cwd)) throw new Error(`its folder is gone: ${cwd}`);
      // Nothing is awaited before the runner is listed: a second call finds it running.
      const sent = this.send(id, { id: randomUUID(), text: cut }, { silent: true });
      const live = this.live.get(id);
      await sent;
      if (this.deferred.has(id)) return DEFERRED_REASON;
      if (!live) return undefined;
      await booting(live);
      if (live.turned) return undefined;
      if (live.failure) return live.failure;
      if (this.live.get(id) === live) return undefined;
      return carnet.agents.byId(id)?.stopped?.cause;
    } catch (error) {
      const { message } = error as Error;
      this.options.log(`agent ${agent.name} did not resume: ${message}`);
      this.markDown(carnet, id, shortNote(`did not resume: ${message}`));
      this.options.changed();
      return message;
    }
  }

  /** The sessions closed from now on are closed by the server stopping. */
  shuttingDown(): void {
    this.stopping = true;
    this.stopCause = STOPPED_BY_SHUTDOWN;
  }

  launch(id: number): Promise<void> {
    return this.guarded(id, 'did not start', async () => {
      const { carnet, agent } = this.locate(id);
      if (agent.status === 'closed' || this.live.has(id)) return;
      if (this.deferred.has(id) || this.queued.has(id)) return;
      await this.begin(carnet, agent, []);
    });
  }

  private refuseClosing(carnet: Carnet, agent: Agent): void {
    if (!this.closingSessions.has(agent.session) && !this.options.closing(agent.session)) return;
    const { name, id } = carnet.sessions.require(agent.session);
    throw new ProtocolError(
      ERROR_CODES.INVALID_PARAMS,
      `Session ${name ?? id} is closing: session.resume once it is closed`,
    );
  }

  // A fork of a main in its turn waits for the turn's end, so it sees the whole turn.
  private async begin(carnet: Carnet, agent: Agent, messages: RunnerInput[]): Promise<void> {
    this.refuseClosing(carnet, agent);
    refuseOutsideCopy(copyRefusal(carnet, agent));
    const main = carnet.sessions.require(agent.session);
    const fork = agent.context !== 'cold' && this.canFork(main);
    if (fork && this.options.main(main).working) {
      this.deferred.set(agent.id, { session: agent.session, messages });
      carnet.agents.setDeferred(agent.id, true);
      this.options.log(`agent ${agent.name} starts when the main's turn ends`);
      return;
    }
    if (agent.deferred) carnet.agents.setDeferred(agent.id, false);
    if (!this.admits(agent)) return this.hold(agent, { messages });
    await this.start(carnet, agent, main, fork ? 'fork' : 'cold', messages);
  }

  // May this start? Asked right before its process is made.
  private admits(agent: Agent): boolean {
    return this.admitted.delete(agent.id) || this.options.room.fits(agent.level);
  }

  /** After a restart, a deferred fork starts when its session is opened: the main is idle. */
  resumeDeferred(session: string): void {
    const carnet = this.options.store.forSession(session);
    for (const agent of carnet.agents.list(session)) {
      if (agent.status !== 'running' || !agent.deferred) continue;
      // The start that opened the session lists its runner first.
      queueMicrotask(() => {
        // One already asked to resume keeps its own place.
        if (!this.queued.has(agent.id)) {
          this.options.room.request(this.deferredTicket(carnet, agent.id));
        }
      });
    }
  }

  // A deferred fork of a previous server, started a few at a time like a resume.
  private deferredTicket(carnet: Carnet, id: number) {
    const waits = () => {
      // A close of the session clears the flag.
      const row = carnet.agents.byId(id);
      return !this.stopping && row?.status === 'running' && row.deferred ? row : undefined;
    };
    return {
      key: String(id),
      level: () => this.levelOf(id),
      since: Date.now(),
      boot: true,
      start: async () => {
        if (!waits()) return;
        this.admitted.add(id);
        await this.launch(id);
        this.admitted.delete(id);
        const live = this.live.get(id);
        if (live) await booting(live);
      },
      held: () => {
        const row = waits();
        if (!row) return;
        // From waiting for its main to waiting for room.
        carnet.agents.setDeferred(id, false);
        this.hold(row, {});
      },
    };
  }

  /** The main's turn ended, or its runner stopped: the forks waiting for it start. */
  mainIdle(session: string): void {
    if (this.stopping) return;
    for (const [id, waiting] of this.deferred) {
      if (waiting.session !== session) continue;
      this.deferred.delete(id);
      void this.guarded(id, 'did not start', async () => {
        const { carnet, agent } = this.locate(id);
        if (agent.status === 'closed') return;
        try {
          await this.begin(carnet, agent, waiting.messages);
        } catch (error) {
          this.options.outbox.stopped({ session, agent: agent.name });
          throw error;
        }
      });
    }
  }

  // An effort the model does not take is not passed on.
  private takenEffort(agent: Agent): Effort | undefined {
    const { effort, model } = agent;
    if (!isEffort(effort)) return undefined;
    const takes = model ? this.options.harness.capabilities.effort(model) : undefined;
    return !takes || takes.includes(effort) ? effort : undefined;
  }

  private async start(
    carnet: Carnet,
    agent: Agent,
    main: Session,
    how: How,
    messages: readonly RunnerInput[],
  ): Promise<void> {
    const { harness, tokens } = this.options;
    if (agent.harness && agent.harness !== harness.id) {
      throw new RucherError(
        'HARNESS_UNAVAILABLE',
        `${agent.name} runs on ${agent.harness}, this server on ${harness.id}`,
      );
    }
    if (this.stopping) throw new RucherError('COMMAND_FAILED', STOPPING_REASON);
    // Opening the main resumes its conversation.
    refuseOutsideCopy(copyRefusal(carnet, agent));
    this.options.openMain(main);
    const cold = how === 'cold' || (how === 'resume' && agent.context === 'cold');
    const prepared = prepareAgentStart(carnet, agent, main, { cold });
    const token = tokens.mint({ session: agent.session, agent: agent.id });
    const effort = this.takenEffort(agent);
    this.lastEffort.delete(agent.id);
    const sessionId = how === 'resume' ? undefined : randomUUID();
    const { compactAt } = contextSettings(carnet);
    const opts: StartOpts = {
      cwd: prepared.cwd,
      dirs: prepared.dirs,
      ...(agent.model ? { model: agent.model } : {}),
      ...(effort ? { effort } : {}),
      ...(sessionId ? { sessionId } : {}),
      systemAppend: prepared.systemAppend,
      env: {
        RUCHER_SESSION_ID: agent.session,
        ...(main.name ? { RUCHER_SESSION_NAME: main.name } : {}),
      },
      agent: { session: agent.session, id: agent.id },
      mcp: { url: this.options.mcpUrl(), token },
      access: prepared.access,
      roots: prepared.roots,
      permissionMode: harnessPermissionMode(carnet, harness, this.options.log),
      ...(compactAt && harness.capabilities.setCompactAt ? { compactAt } : {}),
    };
    let runner: Runner;
    try {
      if (how === 'resume') runner = harness.resume(agent.harnessRef ?? '', opts);
      else if (how === 'fork') runner = harness.fork!(prepared.forkOf ?? main.id, opts);
      else runner = harness.start(opts);
    } catch (error) {
      tokens.revoke(token);
      throw error;
    }
    // Known before its first message, so its agent_done waits for the end of its turn.
    if (sessionId) carnet.agents.setHarnessRef(agent.id, sessionId);
    const live: AgentLive = {
      permissionMode: opts.permissionMode,
      session: agent.session,
      id: agent.id,
      name: agent.name,
      runner,
      effort,
      token,
      temporary: prepared.temporary,
      activity: 'idle',
      since: new Date().toISOString(),
      usage: undefined,
      unsent: sessionId !== undefined,
      goesOn: false,
      compactions: 0,
      how,
      booted: settleable(),
    };
    let settle!: () => void;
    const done = new Promise<void>((resolve) => (settle = resolve));
    live.briefing = { done, settle };
    this.live.set(agent.id, live);
    void runner.harnessRef.then(
      (ref) => {
        if (ref !== (sessionId ?? agent.harnessRef) && this.live.get(agent.id) === live) {
          carnet.agents.setHarnessRef(agent.id, ref);
        }
      },
      () => undefined,
    );
    void this.consume(carnet, live);
    this.options.log(
      `agent ${agent.name} of ${agent.session} ${how === 'resume' ? 'resumed' : `started (${how})`}`,
    );
    let sent = false;
    try {
      // Before the first message, the gauge holds what the agent starts with: a cold brief shows
      // it.
      if (how !== 'resume') await this.refresh(agent.id);
      const first = how === 'resume' ? [] : [prepared.firstMessage(this.resources(agent.id))];
      const inputs = [...first.map((text) => ({ text })), ...messages];
      for (const input of how === 'resume' ? this.telling(carnet, agent, inputs) : inputs) {
        if (live.closing || this.live.get(agent.id) !== live) {
          if (messages.length === 0) break;
          throw new ProtocolError(
            ERROR_CODES.INVALID_PARAMS,
            `${agent.name} stopped before it read the message`,
          );
        }
        await this.sendTo(live, input);
        sent = true;
        live.unsent = false;
      }
      // A runner already gone has marked it again.
      if (sent && this.live.get(agent.id) === live) carnet.agents.clearStop(agent.id);
    } catch (error) {
      if (!sent && this.live.get(agent.id) === live) await this.stop(agent.id);
      throw error;
    } finally {
      live.briefing = undefined;
      settle();
    }
    this.options.changed();
  }

  // A promotion it never read, its runner having failed, goes ahead of what resumes it.
  private telling(carnet: Carnet, agent: Agent, inputs: RunnerInput[]): RunnerInput[] {
    const message = untoldPromotion(carnet, agent);
    if (!message || inputs.some((input) => input.text.includes(message))) return inputs;
    const [head, ...rest] = inputs;
    // A command must stay at the head of its own message.
    if (!head || head.text.startsWith('/')) return [{ text: message }, ...inputs];
    return [{ ...head, text: `${message}\n\n${head.text}` }, ...rest];
  }

  // Whether a message sent now is read after something else: its turn, its brief or a message.
  private mustWait(agent: Agent): boolean {
    if (!this.options.harness.capabilities.delivery) return false;
    if (this.deferred.has(agent.id) || this.queued.has(agent.id)) return true;
    if (this.options.outbox.unread({ session: agent.session, agent: agent.name })) return true;
    const live = this.live.get(agent.id);
    if (live && !live.closing) return live.activity !== 'idle' || live.briefing !== undefined;
    // Held for room, it is read once its agent starts.
    return !agent.harnessRef || !this.options.room.fits(agent.level);
  }

  // A message with an id is followed until the agent reads it.
  private async tracked(
    agent: Agent,
    input: RunnerInput,
    thread: number | undefined,
    send: () => Promise<void>,
    { silent = false, waits, onRead }: SendOptions & { onRead?: (() => void) | undefined } = {},
  ): Promise<void> {
    if (input.id === undefined) return send();
    const conversation = { session: agent.session, agent: agent.name };
    const at = new Date().toISOString();
    this.options.outbox.add(
      {
        ...conversation,
        thread,
        silent,
        onRead,
        messageId: input.id,
        text: shownText(input),
        ...imageCount(input),
        at,
      },
      waits ?? this.mustWait(agent),
    );
    try {
      await send();
    } catch (error) {
      this.options.outbox.remove(conversation, input.id, 'failed');
      throw error;
    }
  }

  /** A message to the agent: sent to its runner, or resuming its conversation. */
  async send(id: number, message: string | RunnerInput, options: SendOptions = {}): Promise<void> {
    const input = typeof message === 'string' ? { text: message } : message;
    // Followed only once a closing runner is gone: its release forgets what it was given.
    for (let live = this.live.get(id); live?.closing; live = this.live.get(id)) await live.closing;
    const { carnet, agent } = this.locate(id);
    const conversation = { session: agent.session, agent: agent.name };
    // What the agent has not read of its plan goes ahead of the message, once. A command must
    // stay at the head of its own.
    const update =
      input.text.startsWith('/') || this.options.outbox.carriesPlan(conversation)
        ? undefined
        : carnet.plans.update(agent);
    const sent = update ? { ...input, text: `${update.text}\n\n${input.text}` } : input;
    const read = update && (() => this.planRead(carnet, agent, update.version));
    if (input.id === undefined) {
      await this.forward(id, sent);
      read?.();
      return;
    }
    await this.tracked(agent, input, undefined, () => this.forward(id, sent), {
      ...options,
      onRead: read,
    });
  }

  private planRead(carnet: Carnet, agent: Agent, version: number): void {
    try {
      carnet.plans.sent(agent, version);
    } catch (error) {
      this.options.log(`agent ${agent.name} plan not marked read: ${(error as Error).message}`);
    }
  }

  atWork(id: number): boolean {
    if (this.deferred.has(id) || this.queued.has(id) || this.delivering.has(id)) return true;
    const live = this.live.get(id);
    if (live && !live.closing && (live.activity !== 'idle' || live.briefing)) return true;
    const { agent } = this.locate(id);
    return this.options.outbox.unread({ session: agent.session, agent: agent.name });
  }

  /** Takes back a message still waiting; false when the agent has read it, or is about to. */
  async withdraw(agent: Agent, messageId: string): Promise<boolean> {
    const { outbox } = this.options;
    const conversation = { session: agent.session, agent: agent.name };
    if (!outbox.has(conversation, messageId)) return false;
    const waiting = this.deferred.get(agent.id) ?? this.queued.get(agent.id);
    if (waiting) {
      const withdrawn = waiting.messages.find((message) => message.id === messageId);
      waiting.messages = waiting.messages.filter((message) => message.id !== messageId);
      outbox.remove(conversation, messageId, 'withdrawn');
      this.reopen(agent.id, withdrawn);
      this.dropIfEmpty(agent.id);
      return true;
    }
    const live = this.live.get(agent.id);
    if (!live?.runner.withdraw || !(await live.runner.withdraw(messageId))) return false;
    outbox.remove(conversation, messageId, 'withdrawn');
    if (live.goesOn && !outbox.waits(conversation)) {
      this.endTurn(this.locate(agent.id).carnet, live);
    }
    return true;
  }

  // Queued for messages that are all withdrawn, it has nothing to start for.
  private dropIfEmpty(id: number): void {
    const queued = this.queued.get(id);
    if (!queued) return;
    const { carnet, agent } = this.locate(id);
    if (queued.messages.length > 0 || queued.cut !== undefined || !agent.harnessRef) {
      return this.keep(id);
    }
    this.unqueue(id);
    this.abandon(id);
    if (agent.status === 'running') this.markDown(carnet, id, 'its message was withdrawn');
  }

  // The change of effort a message waits for, shared by those that arrive meanwhile.
  private effortChange(live: AgentLive): Promise<void> | undefined {
    if (live.effortChange) return live.effortChange;
    const effort = this.takenEffort(this.locate(live.id).agent);
    if (!effort || effort === live.effort || !live.runner.setEffort) return undefined;
    live.effortChange = live.runner
      .setEffort(effort)
      .then(
        () => {
          live.effort = effort;
        },
        (error: Error) => {
          this.options.log(`agent ${live.name} effort not set: ${error.message}`);
        },
      )
      .finally(() => {
        live.effortChange = undefined;
      });
    return live.effortChange;
  }

  // At work from the send on, which the runner only reports later: a message that follows waits,
  // and its runner is not closed with it unread.
  private async sendTo(live: AgentLive, input: RunnerInput): Promise<void> {
    const idle = live.activity === 'idle';
    live.activity = 'working';
    live.toldFailure = false;
    live.toldBlock = false;
    try {
      await live.runner.send(input);
    } catch (error) {
      if (idle) live.activity = 'idle';
      throw error;
    }
  }

  private async forward(id: number, input: RunnerInput): Promise<void> {
    // Looked up again after each wait: another message may have started the runner meanwhile. A
    // start lists its runner before it first yields, so none starts twice.
    let changed = false;
    for (;;) {
      const waiting = this.deferred.get(id) ?? this.queued.get(id);
      if (waiting) {
        waiting.messages.push(input);
        this.keep(id);
        return;
      }
      const live = this.live.get(id);
      if (!live) break;
      if (live.closing) await live.closing;
      else if (live.briefing) await live.briefing.done;
      else {
        // Once per message: a change that failed is tried again with the next one.
        const change = changed ? undefined : this.effortChange(live);
        if (change) {
          changed = true;
          await change;
          continue;
        }
        await this.sendTo(live, input);
        return;
      }
    }
    const { carnet, agent } = this.locate(id);
    if (agent.status === 'closed') {
      throw new RucherError('INVALID_STATUS', `${agent.name} is closed`);
    }
    this.refuseClosing(carnet, agent);
    if (!agent.harnessRef) {
      await this.begin(carnet, agent, [input]);
      return;
    }
    if (!this.admits(agent)) return this.hold(agent, { messages: [input] });
    await this.start(carnet, agent, carnet.sessions.require(agent.session), 'resume', [input]);
  }

  /** A message of the supervisor in a thread: it resumes the agent, which stays discussing. */
  async sendThread(
    carnet: Carnet,
    agent: Agent,
    discussion: Discussion,
    input: RunnerInput,
  ): Promise<void> {
    if (!this.live.has(agent.id) && !agent.harnessRef) {
      throw new ProtocolError(
        ERROR_CODES.NOT_SUPPORTED,
        `${agent.name} cannot be resumed: it has no conversation to continue`,
      );
    }
    const answering = this.threads.get(agent.id);
    if (answering !== undefined && answering !== discussion.id) {
      throw new RucherError(
        'THREAD_BUSY',
        `${agent.name} is answering thread ${answering}: wait for its turn to end`,
      );
    }
    const live = this.live.get(agent.id);
    const busy =
      this.delivering.has(agent.id) ||
      this.queued.has(agent.id) ||
      (live && live.activity !== 'idle');
    if (answering === undefined && busy) {
      throw new RucherError(
        'THREAD_BUSY',
        `${agent.name} is in a turn outside any thread: wait for it to end`,
      );
    }
    // Taken before any await, so two first messages to different threads cannot both pass.
    this.threads.set(agent.id, discussion.id);
    const fresh = answering === undefined;
    await this.tracked(agent, input, discussion.id, () =>
      this.answerIn(carnet, agent, discussion, input, fresh),
    );
  }

  private async answerIn(
    carnet: Carnet,
    agent: Agent,
    discussion: Discussion,
    input: RunnerInput,
    fresh: boolean,
  ): Promise<void> {
    let ref: string | undefined;
    try {
      // A message while the thread's own turn runs joins that turn, once its start is recorded.
      if (fresh) {
        const start = (async () => {
          ref = await this.transcriptEnd(carnet, agent);
          carnet.discussions.startTurn(discussion.id, ref);
          this.turns.set(agent.id, ref);
        })();
        this.starting.set(agent.id, start);
        await start;
      } else {
        await this.starting.get(agent.id);
      }
      const current = fresh ? discussion : (carnet.discussions.byId(discussion.id) ?? discussion);
      const text = carnet.discussions.message(current, input.text);
      await this.forward(agent.id, { ...input, text });
    } catch (error) {
      if (fresh) {
        if (ref !== undefined) carnet.discussions.undoTurn(discussion.id, ref);
        this.threads.delete(agent.id);
        this.turns.delete(agent.id);
        void this.deliver(agent.id, this.takeHeld(agent.id));
      }
      throw error;
    } finally {
      if (fresh) this.starting.delete(agent.id);
    }
  }

  private endThread(id: number): void {
    const thread = this.threads.get(id);
    if (thread === undefined) return;
    this.threads.delete(id);
    this.turns.delete(id);
    try {
      this.locate(id).carnet.discussions.endTurn(thread);
    } catch (error) {
      this.options.log(`agent ${id} thread turn not ended: ${(error as Error).message}`);
    }
  }

  private takeHeld(id: number): string[] {
    const messages = this.held.get(id)?.messages ?? [];
    this.held.delete(id);
    return messages;
  }

  private discardHeld(id: number): void {
    const count = this.takeHeld(id).length;
    if (count > 0) this.options.log(`agent ${id}: ${count} held message(s) discarded`);
  }

  // One message, so no thread message can come between two of them; none passes while it is on
  // its way, a runner still closing included.
  private deliver(id: number, messages: string[], before?: () => Promise<void>): Promise<void> {
    if (messages.length === 0) return Promise.resolve();
    this.delivering.add(id);
    // Read before the runner is marked working: a text it takes while idle opens its next turn.
    const waits = before ? undefined : this.waitsBehind(id);
    // Taken before any await, so a thread message cannot pass before the runner reports it.
    const live = this.live.get(id);
    if (live && !live.closing) live.activity = 'working';
    return this.guarded(id, before ? 'did not restart' : 'did not resume', async () => {
      await before?.();
      if (this.locate(id).agent.status === 'closed') return this.stop(id);
      try {
        await this.send(
          id,
          { id: randomUUID(), text: messages.join('\n\n') },
          { silent: true, waits },
        );
      } catch (error) {
        const failed = this.live.get(id);
        if (failed) failed.activity = 'idle';
        throw error;
      }
    }).finally(() => this.delivering.delete(id));
  }

  private waitsBehind(id: number): boolean | undefined {
    try {
      return this.mustWait(this.locate(id).agent);
    } catch {
      // The row may be gone: the delivery itself says so.
      return undefined;
    }
  }

  isAnsweringThread(id: number): boolean {
    return this.threads.has(id);
  }

  /** A message outside any thread would join the turn that answers one. */
  refuseDuringThread(agent: Agent): void {
    const answering = this.threads.get(agent.id);
    if (answering !== undefined) {
      throw new RucherError(
        'THREAD_BUSY',
        `${agent.name} is answering thread ${answering}: wait for its turn to end`,
      );
    }
  }

  private async transcriptEnd(carnet: Carnet, agent: Agent): Promise<string> {
    if (!agent.harnessRef) return '';
    try {
      const page = await this.options.history(agent.harnessRef, agentFence(carnet, agent).cwd, {
        limit: 1,
      });
      return page.messages.at(-1)?.id ?? '';
    } catch (error) {
      this.options.log(`agent ${agent.name} transcript not read: ${(error as Error).message}`);
      return '';
    }
  }

  wake(id: number, message: string): Promise<void> {
    if (!this.threads.has(id)) return this.deliver(id, [message]);
    return this.guarded(id, 'did not resume', async () => {
      const held = this.held.get(id) ?? { session: this.locate(id).agent.session, messages: [] };
      held.messages.push(message);
      this.held.set(id, held);
      this.keep(id);
      this.options.log(`agent ${id}: message held until its thread turn ends`);
    });
  }

  // Where it runs changed: its runner stops, and its conversation resumes there.
  restart(id: number, message: string): Promise<void> {
    return this.deliver(id, [...this.takeHeld(id), message], () => this.stop(id));
  }

  async compact(id: number, focus?: string): Promise<boolean> {
    const live = this.live.get(id);
    if (!live || live.closing) {
      throw new ProtocolError(ERROR_CODES.INVALID_PARAMS, `Agent ${id} is not running`);
    }
    if (!live.runner.compact) {
      throw new ProtocolError(
        ERROR_CODES.NOT_SUPPORTED,
        `The ${this.options.harness.id} harness cannot compact`,
      );
    }
    await live.runner.compact(focus);
    return true;
  }

  async close(id: number): Promise<void> {
    this.deferred.delete(id);
    this.discardHeld(id);
    const queued = this.unqueue(id);
    if (queued) this.abandon(id);
    queued?.settle?.({ reason: 'it is closed' });
    try {
      const { carnet, agent } = this.locate(id);
      if (agent.deferred) carnet.agents.setDeferred(id, false);
      if (!this.live.has(id)) {
        this.options.outbox.stopped({ session: agent.session, agent: agent.name });
      }
    } catch {
      // The row may already be gone.
    }
    await this.stop(id);
  }

  inTurn(id: number): boolean {
    const live = this.live.get(id);
    return live !== undefined && !live.closing && live.activity !== 'idle';
  }

  goesOn(id: number): boolean {
    if (this.held.has(id)) return true;
    const { agent } = this.locate(id);
    return this.options.outbox.waits({ session: agent.session, agent: agent.name });
  }

  async interrupt(id: number): Promise<boolean> {
    if (!this.inTurn(id)) return false;
    await this.live.get(id)!.runner.interrupt();
    return true;
  }

  /** Stops the session's agents; those still working wait for Modify to resume them. */
  closeSession(carnet: Carnet, session: string): Promise<void> {
    this.closes.set(session, (this.closes.get(session) ?? 0) + 1);
    let closing = this.closingSessions.get(session);
    if (!closing) {
      closing = this.stopSession(carnet, session).finally(() =>
        this.closingSessions.delete(session),
      );
      this.closingSessions.set(session, closing);
    }
    return closing;
  }

  private async stopSession(carnet: Carnet, session: string): Promise<void> {
    for (const [id, waiting] of this.deferred) {
      if (waiting.session !== session) continue;
      this.deferred.delete(id);
      try {
        const agent = carnet.agents.byId(id);
        if (agent) this.options.outbox.stopped({ session, agent: agent.name });
        carnet.agents.setDeferred(id, false);
      } catch {
        // The row may already be gone.
      }
    }
    for (const [id, queued] of this.queued) {
      if (queued.session !== session) continue;
      const agent = carnet.agents.byId(id);
      if (agent) this.options.outbox.stopped({ session, agent: agent.name });
      // A server that stops keeps their place for the next one.
      if (this.stopping) {
        this.queued.delete(id);
        this.options.room.drop(String(id));
      } else {
        this.unqueue(id);
        this.abandon(id);
      }
      queued.settle?.({ reason: this.stopping ? STOPPING_REASON : SESSION_CLOSED_REASON });
    }
    for (const [id, held] of this.held) {
      if (held.session === session) this.discardHeld(id);
    }
    const stopping = [...this.live.values()].filter((live) => live.session === session);
    await Promise.all(stopping.map((live) => this.stop(live.id)));
    const ended = stopRunningAgents(carnet, session, this.stopCause, {
      keepWaiting: this.stopping,
    });
    for (const agent of ended) this.done(agent);
    this.options.changed();
  }

  async closeAll(): Promise<void> {
    const sessions = new Set([
      ...[...this.live.values()].map((live) => live.session),
      ...[...this.deferred.values()].map((waiting) => waiting.session),
      ...[...this.queued.values()].map((queued) => queued.session),
    ]);
    for (const session of sessions) {
      await this.closeSession(this.options.store.forSession(session), session);
    }
  }

  private stop(id: number): Promise<void> {
    const live = this.live.get(id);
    if (!live) return Promise.resolve();
    // Its turn ends here: a reply taken while it closes opens the next one.
    if (!live.closing) this.endThread(id);
    live.closing ??= (async () => {
      const limit = this.options.closeTimeoutMs ?? 10_000;
      let timer: NodeJS.Timeout | undefined;
      const stopped = await Promise.race([
        live.runner.close().then(
          () => true,
          (error: unknown) => {
            this.options.log(`agent ${live.name} close failed: ${(error as Error).message}`);
            return true;
          },
        ),
        new Promise<false>((resolve) => {
          timer = setTimeout(() => resolve(false), limit);
        }),
      ]);
      clearTimeout(timer);
      if (!stopped) this.options.log(`agent ${live.name} did not stop in ${limit} ms`);
      this.release(live);
    })();
    return live.closing;
  }

  private release(live: AgentLive): void {
    if (this.live.get(live.id) === live) this.live.delete(live.id);
    endProgress(this.options.emit, live);
    setCompacting(this.options.emit, live, live.session, live.name, false);
    this.options.outbox.stopped({ session: live.session, agent: live.name });
    if (live.unsent) this.forgetConversation(live);
    // Closing, stop() ended its turn already; else its process died.
    if (!live.closing) this.endThread(live.id);
    this.options.tokens.revoke(live.token);
    if (live.temporary) removeEmptyFolder(live.temporary);
    this.options.permissions.forget(live.runner);
    live.activity = 'idle';
    this.status(live, null);
    // A start that never comes back must not keep its waiting messages.
    live.briefing?.settle();
    live.booted.resolve();
    this.options.stopped(live.session, live.id);
    // Its room is free: not from within the stop that freed it.
    setImmediate(() => this.options.room.pump());
  }

  private forgetConversation(live: AgentLive): void {
    this.lastTokens.delete(live.id);
    try {
      this.locate(live.id).carnet.agents.setHarnessRef(live.id, null);
    } catch (error) {
      this.options.log(`agent ${live.name} conversation kept: ${(error as Error).message}`);
    }
  }

  private status(live: AgentLive, activity: string | null = live.activity): void {
    live.since = new Date().toISOString();
    this.options.emit('agent.status', {
      session: live.session,
      agent: live.name,
      activity,
      since: live.since,
    });
  }

  /** Whether it is still blocked as it set itself since the last message it was sent. */
  toldBlock(id: number): boolean {
    return this.live.get(id)?.toldBlock === true;
  }

  // Its own status update: blocked, or not any more.
  async blocked(id: number, blocked: boolean): Promise<void> {
    const live = this.live.get(id);
    const told = live?.toldBlock === true;
    if (live) live.toldBlock = blocked;
    if (!blocked || told) return;
    try {
      this.queueEnd(this.locate(id).agent, true);
    } catch (error) {
      this.options.log(`agent ${id} block not queued: ${(error as Error).message}`);
    }
  }

  // Once per end: to clients now, to the main with what next reaches it. `wakes` is false when the
  // session already heard of this block.
  private done(agent: Agent, wakes = true): void {
    this.options.emit('agent.done', {
      session: agent.session,
      agent: agent.name,
      status: agent.status,
      produced: agent.produced ?? [],
      ...(agent.recommendedThen ? { recommendedThen: agent.recommendedThen } : {}),
      ...(agent.status === 'blocked' && agent.blockedCause
        ? { blocked: { cause: agent.blockedCause } }
        : {}),
    });
    this.queueEnd(agent, wakes);
  }

  private queueEnd(agent: Agent, wakes: boolean): void {
    try {
      const carnet = this.options.store.forSession(agent.session);
      const line = carnet.mainContext.enqueue(agent.session, endedContext(carnet, agent));
      if (wakes) this.options.ended(agent, line.id);
    } catch (error) {
      this.options.log(`agent ${agent.name} end not queued: ${(error as Error).message}`);
    }
  }

  // It stopped working without handing in.
  private failed(agent: Agent, cause: string): void {
    if (this.stopping) return;
    if (this.options.closing(agent.session) || this.closingSessions.has(agent.session)) return;
    try {
      const carnet = this.options.store.forSession(agent.session);
      // A line still unread stands for this failure too, which wakes anew.
      const line =
        carnet.mainContext
          .pending(agent.session)
          .find((item) => item.kind === 'agent.failed' && item.agentId === agent.id) ??
        carnet.mainContext.enqueue(agent.session, failedContext(agent, cause));
      this.options.ended(agent, line.id);
    } catch (error) {
      this.options.log(`agent ${agent.name} failure not queued: ${(error as Error).message}`);
    }
  }

  // Once per runner: a failed turn is often followed by the death of its process.
  private runnerFailed(live: AgentLive, agent: Agent | undefined, cause: string): void {
    if (live.toldFailure || agent?.status !== 'running') return;
    live.toldFailure = true;
    this.failed(agent, live.failure ?? cause);
  }

  // agent_done left its end pending: the end of the turn publishes it, once.
  private turnEnded(carnet: Carnet, live: AgentLive): void {
    const before = carnet.agents.byId(live.id);
    const after = carnet.agents.turnEnded(live.id, live.usage) ?? carnet.agents.byId(live.id);
    this.options.changed();
    if (before?.pendingStatus && after)
      this.done(after, !(after.status === 'blocked' && live.toldBlock));
    // Waiting on the human, it needs no process: a gesture resumes it.
    if (!after || after.status !== 'running') void this.stop(live.id);
  }

  private noteTold(carnet: Carnet, live: AgentLive): void {
    try {
      const agent = carnet.agents.byId(live.id);
      if (agent && carnet.agents.untold(agent.id)) carnet.agents.told(live.session, agent);
    } catch (error) {
      this.options.log(`agent ${live.name} promotion not marked told: ${(error as Error).message}`);
    }
  }

  private noteCompaction(
    carnet: Carnet,
    live: AgentLive,
    { id, trigger, preTokens, postTokens }: Extract<RunnerEvent, { type: 'compacted' }>,
  ): void {
    live.compactions++;
    live.gaugeStale = true;
    live.warned = false;
    try {
      const agent = carnet.agents.byId(live.id);
      if (agent) carnet.events.compacted(agent, [{ uuid: id, trigger, preTokens, postTokens }]);
    } catch (error) {
      this.options.log(`agent ${live.name} compaction not counted: ${(error as Error).message}`);
    }
  }

  private endTurn(carnet: Carnet, live: AgentLive, failed = false): void {
    live.goesOn = false;
    live.activity = 'idle';
    this.endThread(live.id);
    this.status(live);
    // Held messages continue its work: this end is not the agent's.
    if (this.held.has(live.id)) {
      void this.deliver(live.id, this.takeHeld(live.id));
      return;
    }
    try {
      this.turnEnded(carnet, live);
      if (failed) this.runnerFailed(live, carnet.agents.byId(live.id), 'its turn failed');
    } catch (error) {
      this.options.log(`agent ${live.name} turn end failed: ${(error as Error).message}`);
    }
  }

  private async consume(carnet: Carnet, live: AgentLive): Promise<void> {
    const { emit, permissions, log } = this.options;
    try {
      for await (const event of live.runner.events()) {
        if (live.closing) continue;
        if (BOOT_SIGNS.has(event.type)) live.booted.resolve();
        // A turn that ends on a runner no longer listed is not the agent's turn.
        if (event.type === 'turn-end' && this.live.get(live.id) !== live) continue;
        if (event.type === 'usage') {
          live.usage = addUsage(live.usage, event);
          live.turnTokens = undefined;
        }
        if (forwardStream(emit, live.session, live.name, event, this.threads.get(live.id)))
          continue;
        switch (event.type) {
          case 'permission':
            permissions.request(live.runner, live.session, live, event);
            break;
          case 'permission-cancelled':
            permissions.cancel(event.id);
            break;
          case 'activity':
            live.activity = event.activity;
            this.status(live);
            break;
          case 'error':
            live.failure = event.message;
            log(`agent ${live.name} error: ${event.message}`);
            break;
          case 'compacting':
          case 'compacted':
            if (event.type === 'compacted') {
              log(`agent ${live.name} compacted (${event.trigger})`);
              this.noteCompaction(carnet, live, event);
            }
            forwardCompaction(
              emit,
              live,
              live.session,
              live.name,
              event,
              this.threads.get(live.id),
            );
            break;
          case 'progress':
            forwardProgress(emit, live, live.session, live.name, event, this.threads.get(live.id));
            break;
          case 'run':
            if (event.permissionMode && event.permissionMode !== live.permissionMode) {
              log(
                `agent ${live.name}: asked ${live.permissionMode}, harness runs ${event.permissionMode}`,
              );
            }
            if (carnet.agents.recordRun(live.id, { model: event.model, keepModel: true })) {
              this.options.changed();
            }
            if (event.effort) this.lastEffort.set(live.id, event.effort);
            break;
          case 'context': {
            const { type: _type, ...gauge } = event;
            this.setContext(carnet, live, gauge);
            break;
          }
          case 'turn-end': {
            if (event.reason !== 'failed') {
              live.turned = true;
              this.noteTold(carnet, live);
            }
            const conversation = { session: live.session, agent: live.name };
            endProgress(emit, live);
            setCompacting(emit, live, live.session, live.name, false);
            this.options.outbox.turnEnded(conversation);
            if (this.options.outbox.waits(conversation)) live.goesOn = true;
            else this.endTurn(carnet, live, event.reason === 'failed');
            break;
          }
          case 'delivered':
            live.goesOn = false;
            this.options.outbox.read({ session: live.session, agent: live.name }, event.id);
            break;
        }
      }
    } catch (error) {
      live.failure = (error as Error).message;
      log(`agent ${live.name} runner failed: ${live.failure}`);
    }
    if (live.closing || this.live.get(live.id) !== live) return;
    // The process stopped by itself.
    this.release(live);
    if (this.held.has(live.id)) {
      void this.deliver(live.id, this.takeHeld(live.id));
      return;
    }
    try {
      const before = carnet.agents.byId(live.id);
      const after = carnet.agents.turnEnded(live.id, live.usage);
      if (before?.pendingStatus && after)
        this.done(after, !(after.status === 'blocked' && live.toldBlock));
      else {
        if (after?.status === 'running') {
          let cause = PROCESS_DIED;
          if (!live.turned && live.failure) {
            const failed = live.how === 'resume' ? 'did not resume' : 'did not start';
            cause = shortNote(`${failed}: ${live.failure}`);
            carnet.agents.moveStatus(live.id, 'running', cause);
          }
          this.markDown(carnet, live.id, cause);
        }
        this.runnerFailed(live, after ?? before, 'its process stopped');
      }
      this.options.changed();
    } catch (error) {
      log(`agent ${live.name} release failed: ${(error as Error).message}`);
    }
  }
}
