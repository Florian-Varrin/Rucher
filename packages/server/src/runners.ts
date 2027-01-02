import { randomUUID } from 'node:crypto';
import {
  type ActivityOverlay,
  archiveSession,
  COMPACT_LABEL,
  confirmMainContext,
  gitCleanup,
  type ActionNote,
  type AgentRuntime,
  type AskedPermission,
  type LaunchHost,
  type PendingList,
  pendingList,
  promptSuggestionsSetting,
  type Carnet,
  type CarnetStore,
  type EnqueueMainContextInput,
  contextSettings,
  interfaceById,
  launchRequestLabel,
  journalPermission,
  listWorkspaces,
  type AgentEnd,
  endsWakeText,
  VERIFY_HELD,
  type VerifyHeldLine,
  isEndsWake,
  isPassOn,
  passOnText,
  type PassOn,
  replyLineView,
  type MainContextDelivery,
  type SessionVia,
  type QueuedMessage as QueuedRow,
  chooseSessionRun,
  sessionRunChoices,
  type HarnessCatalogue,
  restateDue,
  sessionContext,
  setRestateDue,
  prepareServerNew,
  prepareServerResume,
  queueRemovedWorkflows,
  prepareServerTakeOver,
  type ServerStart,
  type RoomEntry,
  type Session,
  type SessionView,
  type SessionKind,
  type SessionState,
  doneBlockers,
  sessionExtras,
  sessionFiles,
  contextFiles,
  takeMainContext,
  wakeLabel,
  agentFence,
  type Agent,
  sessionLeaders,
  sessionOwed,
  sessionHeld,
  setSessionHeld,
  noteJobReady,
  runsAgents,
  LIMIT_GO_ON,
  DETACH_WAIT_MS,
  detachConfirmation,
  detachFacts,
  detachHolder,
  leftInTerminal,
  detachStuck,
  detachTerminal,
  localProcesses,
  terminalInterface,
  passUpUndecided,
  passUpReviewed,
  type AgentEffect,
  applyEffects,
  asksUser,
  pendingItems,
  serveHarnesses,
  resolvedConfig,
  harnessOffText,
  type TokenLimit,
  failedTurnNotice,
  lateQuestionText,
  type PendingAnswer,
  QUESTION_CANCELLED,
  questionAnswersText,
  questionSkippedText,
  registerRucherQuestions,
  commandEndedText,
  pausedOnRequest,
} from '@rucher/core';
import {
  type Effort,
  ERROR_CODES,
  HARNESS_IDS,
  isEffort,
  type ChatCommandsParams,
  type ChatTarget,
  type ContextGaugeView,
  type Harness,
  type HarnessCommand,
  type HarnessId,
  type HarnessInfo,
  type InterfaceId,
  type LaunchRequest,
  type PendingItem,
  ProtocolError,
  RucherError,
  type PermissionQuestion,
  type PermissionScope,
  QUESTION_TOOL,
  type QueuedMessage,
  type Runner,
  type RunnerEvent,
  type RunnerInfo,
  type RunnerInput,
  type SessionSummary,
  slashName,
  type MethodParams,
  type MethodResult,
  type ModelInfo,
  type SendMoment,
} from '@rucher/protocol';
import {
  AgentRunners,
  emergencyRefusal,
  FORCED_WARNING,
  type MainState,
  type Resumed,
  type IdleDelays,
  refuseFocus,
} from './agent-runners.ts';
import type { MachineMonitor } from '@rucher/system';
import type { PausableAgents } from './pauser.ts';
import type { Room } from './room.ts';
import { TERMINAL_CLOSED_CAUSE } from './agent-stops.ts';
import { harnessInfo } from './harness-info.ts';
import {
  type Asker,
  type CompactionState,
  type Emit,
  endProgress,
  forwardCompaction,
  forwardProgress,
  forwardStream,
  gaugeView,
  type ProgressState,
  harnessPermissionMode,
  Permissions,
  noteTools,
  setCompacting,
  setSuggestion,
  type SuggestionState,
  isWorkSign,
} from './runner-events.ts';
import { noteAction } from './note-action.ts';
import { commandStart, type EndedCommand, type HeavyCommands } from './heavy-commands.ts';
import { SessionWakes, WAKE_DELAY_MS } from './session-wakes.ts';
import { Leaders } from './leaders.ts';
import { conversationKey, type NumberedConversation, ImageNumbering } from './image-numbers.ts';
import { imageCount, Outbox, shownText } from './outbox.ts';
import { HISTORY_MAX, type HistoryReader, historyReader } from './history.ts';
import { noticeOf, type TimingFacts, timingOf } from './send-moment.ts';
import { type Started, TokenLimits } from './token-limits.ts';
import { type QueueState, queueState, rowInput, SessionQueue } from './session-queue.ts';
import type { Tokens } from './tokens.ts';

export type { Emit } from './runner-events.ts';

export type SendState = 'sent' | 'queued' | 'forced';

// Lines for the main, with the session's state when a compaction lost it.
type Delivery = MainContextDelivery & { restated?: boolean };

interface SendOptions {
  mode?: 'queue' | 'steer' | undefined;
  // A text of the server's own, with the line a client shows for it.
  server?: { label: string } | undefined;
}

// A compaction waiting its turn; its text is the focus asked.
const isCompaction = (row: QueuedRow) => row.kind === 'server' && row.label === COMPACT_LABEL;
// Only what woke the session is not the user's: their own messages and the requests they click are.
const originOf = (row: QueuedRow) => (row.kind === 'wake' ? 'server' : 'user');

interface HeldQuestion {
  // Its call no longer waits: the answer goes as a message.
  dropped: boolean;
  cancel(): void;
}

interface QuestionCall {
  id: string;
  asks: string;
  // Set by the question that takes this call's id.
  taken: boolean;
}

// How long a question waits to learn its call's id before it shows without it.
const CALL_WAIT_MS = 1_000;
const LATE_ANSWER_LABEL = 'Late answer';

// What a call asks, to match the harness's account of it with the tool's own input.
function asksOf(input: unknown): string {
  const { args, questions } = (input ?? {}) as { args?: unknown; questions?: unknown };
  if (!Array.isArray(questions)) return args === undefined ? '' : asksOf(args);
  return JSON.stringify(questions.map((item: { question?: unknown }) => item.question));
}

interface Live extends CompactionState, ProgressState, SuggestionState {
  // The harness was asked for suggestions when the runner started.
  suggests: boolean;
  // The mode asked of the harness; the one it runs comes with its first run event.
  permissionMode: string;
  session: string;
  // The session's own, for as long as it lives.
  harness: Harness;
  // The context was read since the last compaction, so it may ask for another.
  measured?: boolean;
  // The turn under way is a compaction: its end asks for none, whatever it read.
  compactionTurn?: boolean;
  // The message that carries the session's state, until read.
  restating?: string;
  // The start or resume whose context no message has brought yet.
  opening?: 'startup' | 'resume';
  runner: Runner;
  token: string;
  activity: RunnerInfo['activity'];
  // The calls under way.
  tools: Set<string>;
  // Set from the close request until the runner has stopped: its late events are dropped.
  closing?: Promise<Session>;
  // Told to close for a detach: held until it has.
  detaching?: boolean;
  // A new session that has done and received nothing: it is removed if its runner dies now.
  unstarted: boolean;
  // Its conversation exists on the harness: an agent can fork it.
  conversed: boolean;
  // Its turn ended, but a forced message the harness holds opens the next one.
  goesOn: boolean;
  queue: QueueState;
  // The lines a wake went out for: one it could not take is not woken for again.
  wokenFor: Set<number>;
  // The server's texts the running turn has read.
  acting: Set<string>;
  // Whether the turn under way was opened by a message of the user; none opened it when absent.
  origin?: 'user' | 'server';
  // By agent, when the end it was woken for was written, until that turn ends.
  given: Map<string, string>;
  // A queued message whose send has not settled: it stays queued until then.
  sending?: string;
  // What to tell once the model reads the message of that id.
  receipts: Map<string, () => void>;
  // Returned by a hook: read once the model writes something after it.
  hooked: MainContextDelivery[];
  // The questions waiting that no runner holds, by permission id.
  questions: Map<string, HeldQuestion>;
  // The main's `QUESTION_TOOL` calls under way.
  questionCalls: QuestionCall[];
  // The questions waiting to learn their call's id.
  unmatched: { asks: string; show(toolCallId: string): void }[];
  // Settles what an earlier runner left forced.
  reconciled: Promise<void>;
  // When it last read a message, and when the one it did something about was read.
  readAt?: string;
  proved?: string | undefined;
  // Its turn failed for a token limit.
  limited?: boolean;
  context?: ContextGaugeView;
}

export interface RunnersOptions {
  store: CarnetStore;
  env: NodeJS.ProcessEnv;
  harness: Harness;
  others?: readonly Harness[] | undefined;
  tokens: Tokens;
  mcpUrl: () => string;
  emit: Emit;
  // After a Carnet write, so subscribers see it without waiting for the next poll.
  changed: () => void;
  // Writes the agents' log as it stands, so what the session is told can be tied to its lines.
  settle: (session: string) => void;
  log: (line: string) => void;
  history: HistoryReader;
  // How long a read of a harness is waited for.
  harnessReadTimeoutMs?: number | undefined;
  room: Room;
  machine: MachineMonitor;
  commands: HeavyCommands;
  thaw: (agent: number) => void;
  spare: (agent: number) => void;
  emergency: () => string | undefined;
  pauseToolWaitMs?: number | undefined;
  // An orchestrator's answer on who the machine takes first.
  pick: (lead: number, names: readonly string[]) => string;
  closeTimeoutMs?: number | undefined;
  compactTimeoutMs?: number | undefined;
  // How long an agent's end waits for others before it wakes its session.
  wakeDelayMs?: number | undefined;
  // Whether agents of the session cut by a restart are still on their way back.
  resuming?: ((session: string) => boolean) | undefined;
}

export function sessionSummary(
  session: Session,
  state: SessionState,
  extras: Pick<
    SessionSummary,
    'title' | 'runTag' | 'runLabel' | 'waitingCount' | 'can' | 'holder' | 'contextTokens'
  >,
): SessionSummary {
  return {
    ...extras,
    id: session.id,
    name: session.name,
    workspace: session.workspace,
    kind: session.kind,
    activity: state.activity,
    age: state.age,
    archivedAt: session.archivedAt,
    pinned: session.pinnedAt !== null,
    interface: session.interface as InterfaceId,
    mode: session.mode,
    harness:
      session.harness && (HARNESS_IDS as readonly string[]).includes(session.harness)
        ? (session.harness as HarnessId)
        : null,
    model: session.model,
    effort: isEffort(session.effort) ? session.effort : null,
    attachedTo: session.attachedTo,
    lastActiveAt: session.lastActiveAt,
  };
}

function isModelOutput(event: RunnerEvent): boolean {
  switch (event.type) {
    case 'delta':
    case 'reasoning':
      return true;
    case 'message':
      return event.role === 'assistant';
    case 'tool':
      return event.status === 'started';
    default:
      return false;
  }
}

// The harness names its model before any turn, and reports a death as an error and a failed turn.
function isStartupOrDeath(event: RunnerEvent): boolean {
  if (event.type === 'turn-end') return event.reason === 'failed';
  return event.type === 'run' || event.type === 'error';
}

function closingError(session: Session): ProtocolError {
  return new ProtocolError(
    ERROR_CODES.INVALID_PARAMS,
    `Session ${session.name ?? session.id} is closing: session.resume once it is closed`,
  );
}

function refuseClosing(live: Live, session: Session): void {
  if (live.closing || live.detaching) throw closingError(session);
}

// The sessions this server drives: one runner per session for its main, and one per working agent.
// How many cut sessions are sent on at once.
const SESSION_STARTS = 2;
const HARNESS_READ_TIMEOUT_MS = 5_000;
const HARNESS_REREAD_MS = 10_000;

export class Runners {
  private readonly live = new Map<string, Live>();
  // Until the main has stopped too: an agent started meanwhile would outlive its session.
  private readonly closings = new Map<string, Promise<SessionSummary>>();
  private readonly detaching = new Map<string, Promise<SessionSummary>>();
  private stopping = false;
  private readonly permissions: Permissions;
  private readonly agents: AgentRunners;
  private readonly outbox: Outbox;
  private readonly queue: SessionQueue;
  // The last choice of a send moment being made, by session.
  private readonly choosing = new Map<string, Promise<void>>();
  private readonly numbering: ImageNumbering;
  private readonly reconciling = new Map<string, Promise<void>>();
  // The last list each conversation's harness gave, for one whose runner has stopped.
  private readonly known = new Map<string, HarnessCommand[]>();
  // The effort each main was seen running at; its row keeps what was asked.
  private readonly observed = new Map<string, string>();
  // Outlives the runner; `tokens` is null when the transcript had none.
  private readonly lastTokens = new Map<string, { tokens: number | null; at: string | null }>();
  private readonly wakes: SessionWakes;
  // The agent whose commit a queued wake hands over, by row.
  private readonly handovers = new Map<string, string>();
  private readonly leaders: Leaders;
  private readonly limits: TokenLimits;
  // Sessions a limit cut, sent on and yet to show they work.
  private readonly goingOn = new Set<string>();

  constructor(private readonly options: RunnersOptions) {
    this.permissions = new Permissions(
      options.emit,
      {
        journal: (call, verdict) => {
          journalPermission(options.store.forSession(call.session), call, verdict);
        },
      },
      options.log,
      (id) => {
        const { session } = this.resolve(id);
        return session.name ?? session.id.slice(0, 8);
      },
    );
    this.numbering = new ImageNumbering(options.harness, options.log);
    for (const harness of this.all()) {
      if (harness.asksThroughRucher) registerRucherQuestions(harness.id);
    }
    this.outbox = new Outbox(options.emit, {
      unsent: ({ session, agent }, id) =>
        this.numbering.forget(conversationKey(session, agent), id),
      settled: ({ session, agent }, id, unread) => {
        if (agent !== undefined) this.agents.settled(session, agent, id, unread);
      },
      keeps: (session, agent, id) => this.agents.keepsUnread(session, agent!, id!),
    });
    this.queue = new SessionQueue(
      options.emit,
      (session, id) => this.numbering.forget(conversationKey(session), id),
      (carnet, row, behind) => this.sendingOf(carnet, row, behind),
    );
    this.wakes = new SessionWakes(options.wakeDelayMs ?? WAKE_DELAY_MS, (key) => {
      const lead = Leaders.keyed(key);
      if (lead === undefined) void this.wakeForEnds(key);
      else this.leaders.wake(lead);
    });
    serveHarnesses(
      this.all().map((harness) => ({
        id: harness.id,
        models: () => this.catalogues.get(harness.id),
        efforts: (model) => harness.capabilities.effort(model),
        unusable: () => this.refusalReason(harness.id),
        forks: harness.capabilities.fork && !!harness.fork,
      })),
    );
    this.limits = new TokenLimits(
      {
        store: options.store,
        harness: options.harness.id,
        changed: options.changed,
        readModels: () => void this.readCatalogues(),
        log: options.log,
      },
      {
        start: (subject, trial) => this.startHeld(subject, trial),
        queued: (subject) => this.heldQueued(subject),
        running: (subject) => this.heldRunning(subject),
        substitute: (subject, limit) => this.substituteHeld(subject, limit),
        replaceable: (subject, limit) => this.replaceableHeld(subject, limit),
        over: () => this.limitOver(),
      },
    );
    this.agents = new AgentRunners({
      ...options,
      unusable: (harness) => this.refusalReason(harness),
      limits: this.limits,
      limitHit: (limit) => this.agents.pauseForLimit(limit),
      leadCut: (id) => this.leaders.cut(id),
      leadSlot: (id, run) => this.leaders.start(id, run),
      ended: (agent) => this.lead(agent.session),
      stopped: (session) => {
        // Not from within the stop: what was to be read goes once its runner is gone.
        setImmediate(() => this.lead(session));
      },
      leadTurnEnded: (carnet, agent) => this.leaders.turnEnded(carnet, agent),
      leadFailed: (agent) => this.leaders.failed(agent),
      leadLaunch: (id) => this.leaders.launch(id),
      outbox: this.outbox,
      permissions: this.permissions,
      main: (session) => this.mainState(session),
      detaching: (session) => this.detaching.has(session),
      closing: (session) => this.leaving(session),
      openMain: (session) => {
        if (this.stopping || session.mode !== 'server') return;
        // Work given to an agent is work of the session, held or not.
        if (this.live.has(session.id)) {
          this.resolve(session.id).carnet.sessions.clearChosenAge(session.id);
          return;
        }
        try {
          this.resume(session.id);
        } catch (error) {
          this.options.log(`session ${session.id} did not reopen: ${(error as Error).message}`);
        }
      },
    });
    this.leaders = new Leaders({
      store: options.store,
      agents: this.agents,
      wakes: this.wakes,
      isOpen: (session) => this.isOpen(session),
      resuming: (session) => !!options.resuming?.(session),
      blocked: (model, harness) => !!this.limits.blocking(model, undefined, harness ?? undefined),
      changed: options.changed,
      log: options.log,
    });
  }

  askLead(lead: number, text: string): boolean {
    return this.leaders.ask(lead, text);
  }

  /** Starts or wakes the orchestrators of a session that have something to read. */
  lead(session: string): void {
    if (this.stopping) return;
    try {
      this.leaders.run(session);
      this.followSession(session);
    } catch (error) {
      this.options.log(`session ${session} orchestrators not run: ${(error as Error).message}`);
    }
  }

  /** Whether the session runs here: one that is not starts nothing. */
  isOpen(session: string): boolean {
    const live = this.live.get(session);
    return !!live && !live.closing && !this.leaving(session) && !this.stopping;
  }

  /** A person starts a heavy command that waits, without room for it. */
  startCommand(key: string): { started: boolean; reason?: string; warning?: string } {
    const { emergency, room, spare } = this.options;
    const brake = emergency();
    if (brake) return { started: false, reason: emergencyRefusal(brake) };
    const forced = room.force(key);
    if (!forced) return { started: false, reason: 'it does not wait for room' };
    const { owner, check } = forced;
    // A check is none of its agent's processes: no pause of the agent ends it.
    if (owner.agent !== undefined && !check) spare(owner.agent);
    return { started: true, warning: FORCED_WARNING };
  }

  /** Tells whoever left a heavy command in the background that it ended, unless its harness does. */
  commandEnded(command: EndedCommand): void {
    const { session, agent } = command.owner;
    if (agent !== undefined) return this.agents.commandEnded(agent, command);
    const live = this.isOpen(session) ? this.live.get(session) : undefined;
    if (!command.recovered) {
      if (!live || live.harness.capabilities.tellsCommandEnd || live.tools.size > 0) return;
    }
    try {
      const { carnet } = this.resolve(session);
      if (carnet.sessions.require(session).archivedAt || !runsAgents(carnet, session)) return;
      const text = commandEndedText(command);
      this.queue.add(carnet, session, { id: randomUUID(), text }, 'wake');
      // One not open yet keeps it queued.
      if (live?.activity === 'idle') this.dispatch(carnet, live);
    } catch (error) {
      this.options.log(`session ${session} not told: ${(error as Error).message}`);
    }
  }

  // The jobs the session leads are told finished, and what it is owed arms its wake.
  private followSession(session: string): void {
    if (!this.isOpen(session)) return;
    const carnet = this.options.store.forSession(session);
    if (!runsAgents(carnet, session)) return;
    for (const job of carnet.steps.planJobs(session)) {
      if (carnet.jobs.require(session, job).owner !== 'orchestrator') {
        noteJobReady(carnet, session, job);
      }
    }
    const woken = this.live.get(session)!.wokenFor;
    if (sessionOwed(carnet, session).some((item) => !woken.has(item.id))) this.wakes.add(session);
  }

  agentStarting(agent: number): boolean {
    return this.agents.isStarting(agent);
  }

  private async wakeForEnds(session: string): Promise<void> {
    const live = this.live.get(session);
    if (!live) return;
    try {
      await live.reconciled;
      if (!this.wakes.due(session)) return;
      const carnet = this.options.store.forSession(session);
      // Busy, held or with something waiting: the end of a later turn asks again.
      const busy =
        this.live.get(session) !== live ||
        live.closing !== undefined ||
        this.leaving(session) ||
        live.activity !== 'idle' ||
        live.queue.held ||
        !!this.limits.blocking(
          carnet.sessions.require(session).model,
          undefined,
          live.harness.id,
        ) ||
        live.sending !== undefined ||
        live.compacting === true ||
        live.goesOn ||
        this.outbox.unread({ session }) ||
        carnet.queue.list(session).length > 0;
      if (busy) return;
      const ends = this.endsToTell(carnet, live);
      this.wakes.settle(session);
      if (ends.length === 0) return;
      this.queue.add(carnet, session, { id: randomUUID(), text: endsWakeText(ends) }, 'wake');
      for (const { name, at } of ends) live.given.set(name, at);
      live.unstarted = false;
      this.dispatch(carnet, live);
    } catch (error) {
      this.options.log(`session ${session} not woken: ${(error as Error).message}`);
    }
  }

  // What an agent closed or set back to work left wakes nobody.
  private endsToTell(carnet: Carnet, live: Live): (AgentEnd & { at: string })[] {
    // What a compaction gave is read only once the model writes after it.
    const unread = new Set(
      live.hooked.flatMap((delivery) => (delivery.via === 'compaction' ? delivery.ids : [])),
    );
    const ends = new Map<string, AgentEnd & { at: string }>();
    for (const item of sessionOwed(carnet, live.session, unread)) {
      if (live.wokenFor.has(item.id)) continue;
      const at = item.createdAt;
      if (item.kind === VERIFY_HELD) {
        const name = (item.data as VerifyHeldLine).agent;
        ends.set(name, { name, how: 'held', at, yours: true });
        live.given.set(`job ${(item.data as VerifyHeldLine).job}`, at);
        live.wokenFor.add(item.id);
      }
      if (item.agentId === null) {
        const { job } = (item.data ?? {}) as { job?: number };
        if (item.kind === VERIFY_HELD || job === undefined) continue;
        const how = item.kind === 'job.ready' ? 'finished' : 'stuck';
        live.wokenFor.add(item.id);
        ends.set(`job ${job}`, { name: `job ${job}`, how, at });
        continue;
      }
      const agent = carnet.agents.byId(item.agentId);
      if (!agent || agent.status === 'closed') continue;
      const failed = item.kind === 'agent.failed' || item.kind === 'agent.unresumed';
      const atWork = this.agents.atWork(agent.id);
      // One that set itself blocked may still be finishing that turn: it is asked again once it
      // stops, as one set back to work is.
      const resumed = failed
        ? atWork
        : agent.status === 'running' || (atWork && !this.agents.toldBlock(agent.id));
      if (resumed) continue;
      live.wokenFor.add(item.id);
      const view = carnet.status.agent(agent);
      // An end its plan's approval came after leaves nothing to decide.
      const approvedAt = view.planApproved && carnet.plans.latest(agent.id)?.frozenAt;
      if (!failed && approvedAt && at < approvedAt) continue;
      const stuck = agent.status === 'blocked' || item.kind === 'apply.moved';
      const how = failed ? 'failed' : stuck ? 'blocked' : 'ended';
      const yours = (view.expected ?? carnet.failedExpected(agent)) === 'session';
      const asks = asksUser(carnet, live.session, agent);
      ends.set(agent.name, {
        name: agent.name,
        how,
        at,
        ...(yours ? { yours } : {}),
        ...(asks ? { asks } : {}),
      });
    }
    return [...ends.values()];
  }

  get size(): number {
    return this.live.size + this.agents.size;
  }

  get busy(): number {
    return (
      [...this.live.values()].filter((live) => live.activity === 'working').length +
      this.agents.busy
    );
  }

  private mainState(session: Session): MainState {
    const live = this.live.get(session.id);
    return {
      working: live !== undefined && live.activity !== 'idle',
      conversed: live?.conversed ?? this.hasConversation(session),
    };
  }

  // A harness with no files to look for has one as soon as it named it.
  private hasConversation(session: Session): boolean {
    const files = sessionFiles(session);
    return files ? files.hasConversation(session, this.options.env) : session.harnessRef !== null;
  }

  // The models of each harness, so that what a name stands for is known.
  private readonly catalogues = new Map<string, readonly ModelInfo[]>();
  // Why each harness that cannot run an agent cannot.
  private readonly unusable = new Map<string, string>();

  private all(): Harness[] {
    return [this.options.harness, ...(this.options.others ?? [])];
  }

  private reads = 0;
  private readonly kept = new Map<string, number>();
  private rereadAt = 0;
  private announced = '';

  // Waited for so long only: a late answer is still kept, unless a newer one came first.
  private async read<T>(
    what: string,
    read: () => Promise<T>,
    keep: (value: T) => void,
  ): Promise<void> {
    const turn = ++this.reads;
    const done = Promise.resolve()
      .then(read)
      .then((value) => {
        if ((this.kept.get(what) ?? 0) > turn) return;
        this.kept.set(what, turn);
        keep(value);
        this.announceHarnesses();
      })
      .catch((error: Error) => this.options.log(`${what} not read: ${error.message}`));
    await new Promise<void>((resolve) => {
      const late = setTimeout(() => {
        this.options.log(`${what} not read in time`);
        resolve();
      }, this.options.harnessReadTimeoutMs ?? HARNESS_READ_TIMEOUT_MS);
      late.unref();
      void done.then(() => {
        clearTimeout(late);
        resolve();
      });
    });
  }

  private async readHarness(harness: Harness): Promise<void> {
    await Promise.all([
      this.read(
        `${harness.id} models`,
        () => harness.models(),
        (models) => {
          this.catalogues.set(harness.id, models);
        },
      ),
      this.read(
        `${harness.id} availability`,
        async () => harness.unusable?.().catch((error: Error) => error.message),
        (reason) => {
          if (reason) this.unusable.set(harness.id, reason);
          else this.unusable.delete(harness.id);
        },
      ),
    ]);
  }

  announceHarnesses(): void {
    const harnesses = this.harnesses();
    const said = JSON.stringify(harnesses);
    if (said === this.announced) return;
    this.announced = said;
    this.options.emit('harnesses.changed', { harnesses });
  }

  private async readCatalogues(): Promise<void> {
    await this.readModels();
    this.options.changed();
  }

  /** Reads every harness again. */
  async readModels(): Promise<void> {
    await Promise.all(this.all().map((harness) => this.readHarness(harness)));
  }

  /** Why this harness cannot run an agent, as last read. */
  unusableReason(harness: string): string | undefined {
    try {
      if (
        resolvedConfig(this.options.env, null, { strict: false }).values.get(
          `harness.${harness}.enabled`,
        ) === false
      ) {
        return harnessOffText(harness);
      }
    } catch {
      // A broken global config keeps the last valid copy; a missing one leaves the harness on.
    }
    return this.unusable.get(harness);
  }

  // Asking why reads the harnesses again, so that the next try sees what changed meanwhile. Many
  // ask with nothing refused, so reads are spaced out.
  private refusalReason(harness: string): string | undefined {
    const reason = this.unusableReason(harness);
    if (reason && Date.now() - this.rereadAt >= HARNESS_REREAD_MS) {
      this.rereadAt = Date.now();
      void this.readModels();
    }
    return reason;
  }

  // Undefined for a harness this server does not hold.
  private harnessNamed(id: string | null | undefined): Harness | undefined {
    return id ? this.all().find((harness) => harness.id === id) : this.options.harness;
  }

  // A session's, to show; a start refuses one this server does not hold.
  private harnessFor(session: Pick<Session, 'harness'>): Harness {
    return this.harnessNamed(session.harness) ?? this.options.harness;
  }

  historyOf(harness: string | null | undefined): HistoryReader {
    return historyReader(this.harnessNamed(harness), this.options.harness, this.options.history);
  }

  // What core gestures ask of the agents; its close is an agent's, Runners' own a session's.
  readonly runtime: AgentRuntime = {
    woken: (session) => {
      const live = this.live.get(session);
      return live !== undefined && live.origin !== 'user';
    },
    heard: (agent) => this.agents.heardUser(agent),
    ask: (session, question, input) => this.ask(session, question, input),
    launch: (agent, closed) => this.agents.launch(agent, closed),
    wake: (agent, message, compact, closed) => this.agents.wake(agent, message, compact, closed),
    closeMark: (agent) => this.agents.closeMark(agent),
    held: (agent, line) => this.agents.tellHeld(agent, line),
    restart: (agent, message, compact, closed) =>
      this.agents.restart(agent, message, compact, closed),
    close: (agent) => this.agents.close(agent),
    interrupt: (agent, options) => this.agents.interrupt(agent, options),
    interruptEach: (agents, stop) => this.agents.interruptEach(agents, stop),
    unpause: (agent, mark) => this.agents.unpause(agent, mark),
    pauseMark: (agent) => this.agents.pauseMark(agent),
    compact: (agent, focus) => this.agents.compact(agent, focus),
    passOn: (passed) => this.passOn(passed),
    noted: (session, note) => this.noted(session, note),
    pick: (lead, names) => this.options.pick(lead, names),
    blocked: (agent, blocked) => this.agents.blocked(agent, blocked),
    enqueueMain: (session: string, input: EnqueueMainContextInput) => {
      this.options.store.forSession(session).mainContext.enqueue(session, input);
    },
    forkUnavailable: (session) => this.forkUnavailable(this.resolve(session).session),
    efforts: (session, model) =>
      this.harnessFor(this.resolve(session).session).capabilities.effort(model),
    models: (session) => this.launchHost(this.resolve(session).session).models ?? [],
    atWork: (agent) => this.agents.atWork(agent),
    waits: (agent) => this.agents.waits(agent),
    inTurn: (agent) => this.agents.inTurn(agent),
    goesOn: (agent) => this.agents.goesOn(agent),
    resources: (agent) => this.agents.resources(agent),
    refreshResources: (agent) => this.agents.refresh(agent),
  };

  private noted(session: string, note: ActionNote) {
    const carnet = this.options.store.forSession(session);
    const lead = note.lead === undefined ? undefined : carnet.agents.get(session, note.lead);
    const turn = lead ? this.agents.turnOf(lead.id) : carnet.turn.startedAt(session);
    const fail = noteAction(carnet, this.options.emit, session, {
      ...note,
      ...(turn === undefined ? {} : { turn }),
    });
    this.closeWorked(session, note);
    return fail;
  }

  // A line told once its agent is already at work is not one a later death corrects.
  closeWorked(session: string, { action, agents, failed }: ActionNote): void {
    if (failed || action === 'stop' || action === 'pause') return;
    const carnet = this.options.store.forSession(session);
    for (const name of agents) {
      const agent = carnet.agents.get(session, name);
      if (!agent) continue;
      // An orchestrator rests once resumed: nothing more is expected of it.
      const done = action === 'resume' && agent.role === 'orchestrator';
      if (done || this.agents.worked(agent.id)) carnet.agentLines.started(session, name);
    }
  }

  idleDue(delays?: IdleDelays): Promise<void> {
    return this.agents.idleDue(delays);
  }

  /** Once the session's process answers, or at once when it has none. */
  async up(session: string): Promise<void> {
    await this.live
      .get(session)
      ?.runner.commands?.()
      .catch(() => undefined);
  }

  /** Goes on with what a token limit stopped, once the user waits for it. */
  limitsDue(): void {
    if (this.stopping) return;
    // Called from the server's timer, which nothing must break.
    try {
      this.limits.due();
    } catch (error) {
      this.options.log(`limits not checked: ${(error as Error).message}`);
    }
  }

  get awaitingLimit(): boolean {
    return this.limits.awaited;
  }

  private startHeld(subject: string, trial: boolean): Started {
    const [kind, id] = subject.split(':') as [string, string];
    const limit = this.limitHolding(subject);
    if (kind === 'agent') return this.agents.goOnHeld(Number(id), limit.id, trial);
    const session = this.options.store.workspace(null).sessions.get(id);
    if (!session) return 'gone';
    if (this.limits.blocking(session.model, limit.id, this.harnessFor(session).id)) return 'later';
    return this.goOnSession(id, trial);
  }

  // A session's conversation cannot move: only an agent is replaced.
  private substituteHeld(subject: string, limit: TokenLimit): 'replacing' | 'no' {
    const [kind, id] = subject.split(':') as [string, string];
    return kind === 'agent' ? this.agents.substitute(Number(id), limit) : 'no';
  }

  private replaceableHeld(subject: string, limit: TokenLimit): boolean {
    const [kind, id] = subject.split(':') as [string, string];
    return kind === 'agent' && this.agents.replaceable(Number(id), limit);
  }

  private limitHolding(subject: string): { id: number } {
    const holds = this.options.store.workspace(null).tokenLimits.holds();
    return { id: holds.find((hold) => hold.subject === subject)!.limit };
  }

  private heldQueued(subject: string): boolean {
    const [kind, id] = subject.split(':') as [string, string];
    return kind === 'agent' && this.agents.waitsToStart(Number(id));
  }

  private heldRunning(subject: string): boolean {
    const [kind, id] = subject.split(':') as [string, string];
    if (kind === 'agent') return this.agents.trying(Number(id));
    const live = this.live.get(id);
    return this.goingOn.has(id) || (!!live && live.activity !== 'idle');
  }

  private limitOver(): void {
    for (const session of this.live.keys()) void this.wakeForEnds(session);
  }

  private mayGoOn(session: string): boolean {
    const carnet = this.options.store.forSession(session);
    const { archivedAt } = carnet.sessions.require(session);
    return !archivedAt && runsAgents(carnet, session) && !this.leaving(session);
  }

  // Sends it on, ahead of what it keeps queued, a few sessions at a time. Its hold stays until it
  // shows it works, so that a server that stops meanwhile tries it again.
  private goOnSession(session: string, trial: boolean): Started {
    const live = this.live.get(session);
    if (this.goingOn.has(session) || (live && live.activity !== 'idle')) return 'later';
    if (!trial && this.goingOn.size >= SESSION_STARTS) return 'later';
    try {
      if (!this.mayGoOn(session)) return 'gone';
      if (!live) this.resume(session);
      const started = this.live.get(session)!;
      this.goingOn.add(session);
      void started.reconciled
        .then(() => {
          if (this.live.get(session) !== started || started.closing) return;
          if (started.activity !== 'idle') return;
          const carnet = this.options.store.forSession(session);
          const row =
            carnet.queue.list(session).find((one) => one.text === LIMIT_GO_ON) ??
            this.queue.add(carnet, session, { id: randomUUID(), text: LIMIT_GO_ON }, 'wake');
          this.setHeld(carnet, started, false);
          this.dispatch(carnet, started, row);
        })
        .catch((error: unknown) => {
          this.options.log(`session ${session} not resumed: ${(error as Error).message}`);
          this.goingOn.delete(session);
        });
      return 'started';
    } catch (error) {
      this.options.log(`session ${session} not resumed: ${(error as Error).message}`);
      return 'gone';
    }
  }

  resumeAgent(
    agent: number,
    cut: () => string,
    options?: { refusal?: (() => string | undefined) | undefined; force?: boolean },
  ): Promise<Resumed> {
    return this.agents.resume(agent, cut, options);
  }

  /** Back in the queue: an agent a previous server left in it. */
  restoreQueued(agent: Agent, entry: RoomEntry): void {
    this.agents.restore(agent, entry);
  }

  rejoin(agent: Agent): boolean {
    return this.agents.rejoin(agent);
  }

  waitReason(agent: number): string | undefined {
    return this.agents.waitReason(agent);
  }

  /** Sends the agents what a previous server, or a detach, left unread. */
  recoverMessages(): void {
    this.agents.recover();
  }

  get waitingForRoom(): number {
    return this.agents.waitingForRoom;
  }

  /** From now on nothing opens or starts for an agent. */
  shuttingDown(): void {
    this.stopping = true;
    this.wakes.stop();
    this.leaders.stop();
    this.agents.shuttingDown();
  }

  readonly pausable: PausableAgents = {
    inTurn: (agent) => this.agents.inTurn(agent),
    runStart: (agent) => this.agents.runStart(agent),
    handedIn: (agent) => this.agents.handedIn(agent),
    waiting: () => this.agents.queuedIds,
    pause: (agent, cause, emergency) => this.agents.pause(agent, cause, emergency),
    exempt: (agent) => this.agents.exempt(agent),
  };

  isQueued(agent: number): boolean {
    return this.agents.isQueued(agent);
  }

  agentPausing(agent: number): boolean {
    return this.agents.pausing(agent);
  }

  agentToolDone(agent: number): string | undefined {
    return this.agents.toolDone(agent);
  }

  conversationRef(agent: Agent): string | null {
    return this.agents.conversationRef(agent);
  }

  compactingAtStart(agent: number): boolean {
    return this.agents.compactingAtStart(agent);
  }

  inThread(agent: number): boolean {
    return this.agents.isAnsweringThread(agent);
  }

  /** An agent's last known context; undefined when it never had one. */
  contextTokens(agent: number): number | undefined {
    return this.agents.contextTokens(agent);
  }

  /** The context a main last held, its runner stopped or not; its transcript is read once. */
  sessionContextTokens(session: Session): number | undefined {
    const live = this.live.get(session.id);
    if (live?.context) return live.context.tokens;
    // A terminal writes its transcript unseen.
    if (session.attachedTo && session.attachedTo.kind !== 'server') {
      this.lastTokens.delete(session.id);
      return undefined;
    }
    // A terminal may also have come and gone since the last read.
    const at = session.mode === 'server' ? null : session.lastActiveAt;
    const known = this.lastTokens.get(session.id);
    if (known && known.at === at) return known.tokens ?? undefined;
    // Not kept: the conversation it has yet to open will hold one.
    if (live && !live.conversed) return undefined;
    let tokens: number | null = null;
    try {
      tokens = this.transcriptTokens(session) ?? null;
    } catch (error) {
      this.options.log(`session ${session.id} context not read: ${(error as Error).message}`);
    }
    this.lastTokens.set(session.id, { tokens, at });
    return tokens ?? undefined;
  }

  private transcriptTokens(session: Session): number | undefined {
    const files = contextFiles(session);
    const transcript = files
      ?.transcriptFiles({ ...session, id: session.harnessRef ?? session.id }, this.options.env)
      .find((path) => path.endsWith('.jsonl'));
    return transcript ? files?.lastContext?.(transcript) : undefined;
  }

  /** The effort a main, or an agent, was last seen running at. */
  readonly observedEfforts = {
    session: (session: string): string | undefined => this.observed.get(session),
    agent: (agent: number): string | undefined => this.agents.effort(agent),
  };

  /** The main's last gauge; undefined until its runner ends a turn. */
  context(session: string): ContextGaugeView | undefined {
    return this.live.get(session)?.context;
  }

  /**
   * The main's queued context, marked delivered, for a route that reaches it anyway: never a
   * message of its own, which would make it answer.
   */
  mainContext(session: string, via: SessionVia): string | undefined {
    const delivery = this.takeContext(session, via);
    if (delivery) {
      this.tellContext(session, delivery);
      this.live.get(session)?.hooked.push(delivery);
    }
    return delivery?.text;
  }

  private tellContext(
    session: string,
    { lines, via, at }: MainContextDelivery,
    messageId?: string,
  ): void {
    // The session's state alone is no line.
    if (lines.length === 0) return;
    this.options.emit('main.context', {
      session,
      lines,
      via,
      at,
      ...(messageId === undefined ? {} : { messageId }),
    });
  }

  // The conversation has the session's state.
  private restated(carnet: Carnet, session: string): void {
    delete this.live.get(session)?.opening;
    setRestateDue(carnet, session, false);
  }

  // Only once the model has read it: the line's mark, and what woke the session.
  private tellReceived(
    session: string,
    context: Delivery | undefined,
    wake?: { id: string; text: string },
  ): void {
    try {
      if (context?.restated) {
        this.restated(this.options.store.forSession(session), session);
      }
      const lines = context
        ? confirmMainContext(this.options.store.forSession(session), session, context)
        : [];
      if (wake) lines.push({ ...wake, at: new Date().toISOString() });
      if (lines.length > 0) this.options.emit('line.received', { session, lines });
    } catch (error) {
      this.options.log(`session ${session} receipt not told: ${(error as Error).message}`);
    }
  }

  private expect(live: Live, id: string, text: string, context?: Delivery): void {
    const wake = wakeLabel(text) === undefined ? undefined : { id, text };
    if (context || wake) {
      live.receipts.set(id, () => this.tellReceived(live.session, context, wake));
    }
  }

  private received(live: Live, id: string): void {
    const receipt = live.receipts.get(id);
    live.receipts.delete(id);
    receipt?.();
  }

  private takeContext(session: string, via: SessionVia): MainContextDelivery | undefined {
    try {
      this.options.settle(session);
      return takeMainContext(this.options.store.forSession(session), session, via);
    } catch (error) {
      this.options.log(`session ${session} context not delivered: ${(error as Error).message}`);
      return undefined;
    }
  }

  asked(session: string): AskedPermission[] {
    return this.permissions.asked(session);
  }

  askedById(id: string): (AskedPermission & { session: string }) | undefined {
    for (const session of this.permissions.sessions()) {
      const found = this.asked(session).find((permission) => permission.id === id);
      if (found) return { ...found, session };
    }
    return undefined;
  }

  /** What waits on the supervisor in a session, as one ordered list. */
  pending(carnet: Carnet, session: Session): PendingItem[] {
    return this.waiting(carnet, session).items;
  }

  waiting(carnet: Carnet, session: Session, view?: SessionView): PendingList {
    return pendingList(
      carnet,
      session.id,
      this.asked(session.id),
      { ...this.launchHost(session), closed: !this.isOpen(session.id) },
      this.acting(carnet, session.id),
      view,
    );
  }

  /** The texts the running turn has read, and those that follow it on their own. */
  acting(carnet: Carnet, session: string): string[] {
    const live = this.live.get(session);
    if (!live) return [];
    if (live.activity === 'idle' || live.queue.held) return [...live.acting];
    // What opened a turn and is not read yet follows nothing: its turn runs, or was cut.
    const following = carnet.queue
      .list(session)
      .filter((row) => row.id === live.sending || this.queue.opener(row.id) === undefined);
    return [...live.acting, ...following.map((row) => row.text)];
  }

  withdrawServerText(session: string, text: string): void {
    const { carnet } = this.resolve(session);
    for (const row of carnet.queue.list(session)) {
      if (row.kind === 'server' && row.text === text && this.queue.opener(row.id) === undefined) {
        this.queue.remove(carnet, row, 'withdrawn');
      }
    }
  }

  launchHost(session: Session): LaunchHost & { models: readonly ModelInfo[] } {
    const harness = this.harnessFor(session);
    return {
      forkUnavailable: this.forkUnavailable(session),
      efforts: (model) => harness.capabilities.effort(model),
      models: this.catalogues.get(harness.id) ?? [],
    };
  }

  // Why this session's main cannot be forked now; null when it can.
  forkUnavailable(session: Session): string | null {
    const harness = this.harnessFor(session);
    if (!harness.capabilities.fork || !harness.fork) {
      return `the ${harness.id} harness cannot fork`;
    }
    if (!this.mainState(session).conversed) return 'the session has no conversation yet';
    return null;
  }

  /** Without a session, the server's main harness. */
  compactAvailable(session?: Pick<Session, 'harness'>): boolean {
    return this.harnessFor(session ?? { harness: null }).capabilities.compact;
  }

  /** Why a session this server holds cannot go to a terminal. */
  detachBlocked(session: Session): string | undefined {
    if (session.attachedTo?.kind !== 'server') return undefined;
    try {
      terminalInterface(session);
      return undefined;
    } catch (error) {
      return (error as Error).message;
    }
  }

  harnesses(): HarnessInfo[] {
    return this.all().map((harness) =>
      harnessInfo(harness, {
        models: this.catalogues.get(harness.id),
        unusable: this.unusableReason(harness.id),
      }),
    );
  }

  held(id: string): Harness | undefined {
    return this.all().find((harness) => harness.id === id);
  }

  ids(): string[] {
    return [...this.live.keys()];
  }

  sessions(): { id: string; name: string | null }[] {
    return this.ids().map((id) => ({ id, name: this.resolve(id).session.name }));
  }

  info(): RunnerInfo[] {
    return [
      ...[...this.live.values()].map((live) => ({
        session: live.session,
        agent: null,
        harness: live.harness.id,
        activity: live.activity,
        permissions: this.permissions.of(live.session, undefined),
        ...(live.context ? { context: live.context } : {}),
        compact: live.harness.capabilities.compact && typeof live.runner.compact === 'function',
        images: live.harness.capabilities.images,
        ...(live.compacting ? { compacting: true } : {}),
        ...(live.queue.held ? { held: true } : {}),
        ...(live.suggestion === undefined ? {} : { suggestion: live.suggestion }),
      })),
      ...this.agents.info(),
    ];
  }

  resolve(reference: string): { carnet: Carnet; session: Session } {
    const { store, env } = this.options;
    try {
      const carnet = store.forSession(reference);
      return { carnet, session: carnet.sessions.require(reference) };
    } catch (error) {
      if (!(error instanceof RucherError) || error.code !== 'SESSION_NOT_FOUND') throw error;
    }
    for (const workspace of listWorkspaces(env)) {
      const carnet = store.workspace(workspace);
      try {
        return { carnet, session: carnet.sessions.find(reference) };
      } catch (error) {
        if (!(error instanceof RucherError) || error.code !== 'SESSION_NOT_FOUND') throw error;
      }
    }
    throw new RucherError('SESSION_NOT_FOUND', `Unknown session ${reference}`, 'rucher sessions');
  }

  choices(params: MethodParams<'session.choices'>): MethodResult<'session.choices'> {
    return sessionRunChoices(this.options.store.workspace(params.workspace), {
      harness: params.harness,
      model: params.model,
      effort: params.effort,
      env: this.options.env,
      catalogue: (id) => this.catalogueOf(id),
    });
  }

  create(params: {
    workspace: string;
    name?: string | undefined;
    kind: SessionKind;
    harness?: HarnessId | undefined;
    model?: string | undefined;
    effort?: Effort | undefined;
  }): SessionSummary {
    const carnet = this.options.store.workspace(params.workspace);
    const run = chooseSessionRun(carnet, {
      harness: params.harness,
      model: params.model,
      effort: params.effort,
      env: this.options.env,
      catalogue: (id) => this.catalogueOf(id),
    });
    const start = prepareServerNew(carnet, {
      kind: params.kind,
      name: params.name,
      ...run,
      env: this.options.env,
    });
    return this.start(carnet, start, true);
  }

  private catalogueOf(id: string): HarnessCatalogue {
    const harness = this.harnessNamed(id);
    if (!harness) return { unavailable: 'the server does not run it' };
    return {
      models: this.catalogues.get(harness.id),
      efforts: (model) => harness.capabilities.effort(model),
      unavailable: this.refusalReason(harness.id),
    };
  }

  // takeOver moves a detached terminal session to the server first, and what waited there goes out,
  // unless `waiting` is false.
  resume(
    reference: string,
    options: { takeOver?: boolean | undefined; waiting?: boolean } = {},
  ): SessionSummary {
    const { carnet, session } = this.resolve(reference);
    const live = this.live.get(session.id);
    if (live) {
      refuseClosing(live, session);
      carnet.sessions.clearChosenAge(session.id);
      this.options.changed();
      return this.summarize(carnet, carnet.sessions.require(session.id));
    }
    if (!options.takeOver || interfaceById(session.interface).mode === 'server') {
      return this.start(carnet, prepareServerResume(carnet, session, this.options.env), false);
    }
    try {
      const start = prepareServerTakeOver(carnet, session, {
        harness: this.harnessFor(session).id,
        env: this.options.env,
      });
      // A Stop made before it went to the terminal is over.
      setSessionHeld(carnet, session.id, false);
      const summary = this.start(carnet, start, false);
      this.leftByTerminal(carnet, session.id);
      if (options.waiting !== false) this.sendWaiting(carnet, session.id);
      return summary;
    } catch (error) {
      // The move holds only once the server runs it: the terminal keeps it otherwise.
      try {
        carnet.sessions.setInterface(session.id, session.interface as InterfaceId, session.harness);
      } catch (restore) {
        this.options.log(
          `session ${session.id} interface not restored: ${(restore as Error).message}`,
        );
      }
      this.options.changed();
      throw error;
    }
  }

  private sendWaiting(carnet: Carnet, session: string): void {
    const live = this.live.get(session);
    void live?.reconciled
      .then(() => {
        const free =
          this.live.get(session) === live &&
          !this.leaving(session) &&
          live.activity === 'idle' &&
          !live.queue.held &&
          !this.outbox.unread({ session });
        if (free) this.dispatch(carnet, live);
      })
      .catch((error: unknown) => {
        this.options.log(`session ${session} queue not sent: ${(error as Error).message}`);
      });
  }

  // Agents of a terminal session ran in its process, which is gone once the server takes it over.
  private leftByTerminal(carnet: Carnet, session: string): void {
    for (const agent of carnet.agents.list(session)) {
      if (agent.status !== 'running' || agent.deferred || this.agents.runs(agent.id)) continue;
      carnet.agents.markStopped(agent.id, { kind: 'down', cause: TERMINAL_CLOSED_CAUSE });
      // One the check found closed before this take-over keeps its cause and is told now.
      carnet.agents.tellDown(agent.id);
    }
    this.options.changed();
  }

  // created: the row was made for this start, so a failure leaves nothing behind.
  private start(carnet: Carnet, start: ServerStart, created: boolean): SessionSummary {
    const { tokens } = this.options;
    const { session } = start;
    const harness = this.harnessNamed(session.harness);
    const refused = harness ? this.refusalReason(harness.id) : 'the server does not run it';
    if (!harness || refused) {
      if (created) carnet.sessions.discard(session.id);
      throw new RucherError(
        'HARNESS_UNAVAILABLE',
        `${session.harness} cannot run session ${session.name ?? session.id.slice(0, 8)}: ${refused}`,
      );
    }
    // Refused while an interactive process or another server holds it.
    const attached = carnet.sessions.attach(session.id, { kind: 'server' });
    this.limits.reopened(session.id);
    try {
      queueRemovedWorkflows(carnet, session.id);
    } catch (error) {
      this.options.log(
        `session ${session.id} not told of removed workflows: ${(error as Error).message}`,
      );
    }
    const token = tokens.mint({ session: session.id, agent: null });
    this.observed.delete(session.id);
    const { compactAt, harnessMemory } = contextSettings(carnet);
    const suggests =
      harness.capabilities.promptSuggestions === true && promptSuggestionsSetting(carnet);
    const opts = {
      cwd: start.cwd,
      dirs: start.dirs,
      ...(session.model ? { model: session.model } : {}),
      ...(isEffort(session.effort) ? { effort: session.effort } : {}),
      sessionId: session.id,
      systemAppend: start.systemAppend,
      ...commandStart(
        this.options.commands,
        { session: session.id },
        {
          RUCHER_SESSION_ID: session.id,
          ...(session.name ? { RUCHER_SESSION_NAME: session.name } : {}),
        },
      ),
      mcp: { url: this.options.mcpUrl(), token },
      access: 'main' as const,
      roots: start.roots,
      permissionMode: harnessPermissionMode(carnet, harness, this.options.log),
      ...(compactAt && harness.capabilities.setCompactAt ? { compactAt } : {}),
      ...(suggests ? { suggest: true } : {}),
      ...(harnessMemory ? { harnessMemory: true } : {}),
    };
    // The conversation gets its whole map with its next message.
    carnet.specs.forgetMapGiven(session.id);
    let runner: Runner;
    try {
      runner = start.resume
        ? harness.resume(session.harnessRef ?? session.id, opts)
        : harness.start(opts);
    } catch (error) {
      tokens.revoke(token);
      const label = session.name ?? session.id.slice(0, 8);
      try {
        if (created) carnet.sessions.discard(session.id);
        else carnet.sessions.detachServer(session.id);
      } catch (cleanup) {
        this.options.log(`session ${session.id} cleanup failed: ${(cleanup as Error).message}`);
      }
      this.options.changed();
      throw new RucherError(
        'HARNESS_UNAVAILABLE',
        `Session ${label} did not start: ${(error as Error).message}`,
        created
          ? 'nothing was kept: fix the cause, then create it again'
          : `fix the cause, then resume it: rucher server chat ${label}`,
      );
    }
    const live: Live = {
      permissionMode: opts.permissionMode,
      suggests,
      session: session.id,
      harness,
      runner,
      token,
      activity: 'idle',
      unstarted: created,
      tools: new Set(),
      conversed: start.resume,
      ...(harness.givesSessionState ? {} : { opening: start.resume ? 'resume' : 'startup' }),
      goesOn: false,
      queue: { ...queueState(), held: sessionHeld(carnet, session.id) },
      wokenFor: new Set(),
      acting: new Set(),
      given: new Map(),
      receipts: new Map(),
      hooked: [],
      questions: new Map(),
      questionCalls: [],
      unmatched: [],
      reconciled: Promise.resolve(),
    };
    this.live.set(session.id, live);
    if (!created) live.reconciled = this.reconcile(carnet, session);
    void runner.harnessRef.then((ref) => {
      // With no files to look for, the ref is what says the conversation exists.
      if ((ref !== session.id || !sessionFiles(session)) && this.live.get(session.id) === live) {
        carnet.sessions.setHarnessRef(session.id, ref);
      }
    });
    this.options.changed();
    void this.consume(carnet, live);
    this.options.log(`session ${session.id} ${start.resume ? 'resumed' : 'started'}`);
    if (!created) {
      this.agents.resumeDeferred(session.id);
      this.agents.recover(session.id);
      void live.reconciled!.then(() => this.lead(session.id));
    }
    return this.summarize(carnet, attached);
  }

  private reconcile(carnet: Carnet, session: Session): Promise<void> {
    let reconciling = this.reconciling.get(session.id);
    if (!reconciling) {
      reconciling = this.settleForced(carnet, session).finally(() =>
        this.reconciling.delete(session.id),
      );
      this.reconciling.set(session.id, reconciling);
    }
    return reconciling;
  }

  // What the transcript holds was read; the rest waits again, first. The transcript is read
  // before anything moves: a row put back first would be sent again if this stopped midway.
  private async settleForced(carnet: Carnet, session: Session): Promise<void> {
    const forced = this.queue.unread(carnet, session.id);
    const ends = carnet.queue
      .list(session.id)
      .filter((row) => row.kind === 'wake' && isEndsWake(row.text));
    if (forced.length === 0 && ends.length === 0) return;
    let read = new Set<string>();
    try {
      if (session.cwd) {
        const ref = session.harnessRef ?? session.id;
        const history = this.historyOf(session.harness);
        const page = await history(ref, session.cwd, { limit: HISTORY_MAX });
        read = new Set(page.messages.map((message) => message.id));
      }
    } catch (error) {
      this.options.log(`session ${session.id} transcript not read: ${(error as Error).message}`);
    }
    this.dropUnread(
      carnet,
      session.id,
      ends.filter((row) => !read.has(row.id)),
    );
    const left = forced.filter((row) => carnet.queue.get(row.id)?.state === 'forced');
    for (const row of left.toReversed()) {
      if (read.has(row.id)) continue;
      this.queue.unhand(row.id);
      carnet.queue.requeueFirst(row.id);
    }
    for (const row of left) {
      if (read.has(row.id)) this.queue.read(carnet, session.id, row.id);
      else this.queue.announce(carnet, row.id);
    }
  }

  // Ends wakes nothing read: taken out, with their lines unread again, to be woken for afresh.
  private dropUnread(carnet: Carnet, session: string, rows: readonly QueuedRow[]): void {
    const gone = rows.filter((row) => this.queue.waiting(carnet, session, row.id));
    if (gone.length === 0) return;
    const since = gone.map((row) => row.createdAt).sort()[0]!;
    const sent = carnet.mainContext
      .list(session, { delivered: true })
      .filter((item) => item.via === 'message' && item.text === null && item.deliveredAt! >= since);
    carnet.mainContext.restore(
      session,
      sent.map((item) => item.id),
    );
    for (const row of gone) {
      this.queue.unhand(row.id);
      this.queue.remove(carnet, row, 'failed');
    }
  }

  private async consume(carnet: Carnet, live: Live): Promise<void> {
    const { emit } = this.options;
    const session = live.session;
    try {
      for await (const event of live.runner.events()) {
        if (!isStartupOrDeath(event)) live.unstarted = false;
        if (live.closing || live.detaching) {
          // What it read before it went must not wait again.
          if (event.type === 'delivered') this.delivered(carnet, live, event.id, event.before);
          continue;
        }
        // A turn the harness opens on its own may only show through its output.
        if (isModelOutput(event) || event.type === 'progress') this.outdate(live);
        if (isModelOutput(event)) {
          for (const delivery of live.hooked.splice(0)) this.tellReceived(session, delivery);
        }
        if (live.readAt !== live.proved && !live.limited && isWorkSign(event)) {
          live.proved = live.readAt;
          this.goingOn.delete(session);
          const { model } = carnet.sessions.require(session);
          this.limits.answered(model, live.readAt, `session:${session}`, live.harness.id);
        }
        if (event.type === 'tool') this.noteQuestionCall(live, event);
        noteTools(live.tools, event);
        if (forwardStream(emit, session, undefined, event)) continue;
        switch (event.type) {
          case 'permission':
            this.permissions.request(live.runner, session, undefined, event);
            break;
          case 'permission-cancelled':
            this.permissions.cancel(event.id);
            break;
          case 'activity':
            this.setActivity(carnet, live, event.activity);
            break;
          case 'error':
            this.options.log(`session ${session} error: ${event.message}`);
            break;
          case 'out-of-tokens':
            live.limited = true;
            this.agents.pauseForLimit(this.limits.report(session, event, true, live.harness.id));
            break;
          case 'compacting':
          case 'compacted':
            this.outdate(live);
            if (event.type === 'compacted') {
              this.options.log(`session ${session} compacted (${event.trigger})`);
              live.measured = false;
              delete live.context;
              this.lastTokens.set(session, { tokens: null, at: null });
              if (!live.harness.givesSessionState) {
                delete live.restating;
                setRestateDue(carnet, session, true);
              }
            }
            forwardCompaction(emit, live, session, undefined, event);
            break;
          case 'suggestion':
            if (this.suggestable(carnet, live)) setSuggestion(emit, live, session, event.text);
            break;
          case 'progress':
            forwardProgress(emit, live, session, undefined, event);
            break;
          case 'run':
            // A model is named as a turn begins; an effort alone may come as one ends.
            if (event.model) this.outdate(live);
            if (event.permissionMode && event.permissionMode !== live.permissionMode) {
              this.options.log(
                `session ${session}: asked ${live.permissionMode}, harness runs ${event.permissionMode}`,
              );
            }
            if (
              carnet.sessions.recordRun(session, {
                model: event.model,
                keepModel: true,
              })
            ) {
              this.options.changed();
            }
            if (event.effort) this.observed.set(session, event.effort);
            break;
          case 'context': {
            const { type: _type, ...gauge } = event;
            live.context = gaugeView(gauge, contextSettings(carnet).compactAbove);
            live.measured = true;
            const { tokens } = live.context;
            const { mode, lastActiveAt } = carnet.sessions.require(session);
            this.lastTokens.set(session, {
              tokens,
              at: mode === 'server' ? null : lastActiveAt,
            });
            emit('context', { session, ...live.context });
            break;
          }
          case 'turn-end':
            this.cancelQuestions(live);
            live.questionCalls = [];
            // A cut turn may not have kept what the hook returned.
            if (event.reason !== 'done') live.hooked = [];
            await live.reconciled;
            live.conversed = true;
            endProgress(emit, live);
            setCompacting(emit, live, session, undefined, false);
            this.goingOn.delete(session);
            if (event.reason === 'done') {
              const { model } = carnet.sessions.require(session);
              this.limits.answered(model, live.readAt, `session:${session}`, live.harness.id);
            }
            // A turn that ends otherwise than refused leaves nothing to go on with.
            if (!live.limited) this.limits.release(`session:${session}`);
            this.outbox.turnEnded({ session });
            // As the outbox does: a turn that ends well has read what opened it.
            if (event.reason === 'done') this.readOpeners(carnet, live);
            if (!live.closing) await this.afterTurn(carnet, live, event.reason);
            break;
          case 'delivered':
            live.readAt = this.limits.now();
            live.goesOn = false;
            this.received(live, event.id);
            if (live.sending === event.id) delete live.sending;
            this.delivered(carnet, live, event.id, event.before);
            this.readAhead(carnet, live, event.id);
            break;
        }
      }
    } catch (error) {
      this.options.log(`session ${session} runner failed: ${(error as Error).message}`);
    }
    if (live.closing || live.detaching || this.live.get(session) !== live) return;
    try {
      const discard =
        live.unstarted &&
        carnet.agents.list(session, { includeClosed: true }).length === 0 &&
        carnet.references.list(session, { all: true }).length === 0;
      if (discard) this.options.log(`session ${session} never started: removed`);
      // An owner that dies has failed: the user is called, unlike for one that was closed.
      else if (!this.stopping) {
        this.closeTurn(carnet, live, true);
        if (live.activity !== 'idle') this.tellFailedTurn(carnet, session);
      }
      this.release(carnet, live, { discard });
    } catch (error) {
      this.options.log(`session ${session} release failed: ${(error as Error).message}`);
    }
  }

  // A suggestion follows the last turn: none is told once something newer has started or waits.
  private suggestable(carnet: Carnet, live: Live): boolean {
    return (
      live.suggests &&
      live.activity === 'idle' &&
      !live.compacting &&
      !this.outbox.unread({ session: live.session }) &&
      carnet.queue.list(live.session).length === 0
    );
  }

  private outdate(live: Live): void {
    setSuggestion(this.options.emit, live, live.session, null);
  }

  private delivered(carnet: Carnet, live: Live, id: string, before?: string): void {
    const { session } = live;
    if (this.queue.waiting(carnet, session, id)) this.readRow(carnet, live, id, { before });
    // One sent to an idle main has no row left to read, or had one for this alone.
    this.outbox.read({ session }, id, before);
  }

  private readRow(
    carnet: Carnet,
    live: Live,
    id: string,
    options?: { kept?: boolean; before?: string | undefined },
  ): void {
    const row = this.queue.waiting(carnet, live.session, id);
    // One already shown was added as its turn began, which may be over.
    if (row?.kind === 'server' && this.queue.opener(id) !== false) live.acting.add(row.text);
    const context = options?.kept ? undefined : live.queue.contexts.get(id);
    if (context) live.queue.contexts.delete(id);
    // A steered message is read here; one that opens a turn has its receipt awaiting.
    if (context && this.queue.opener(id) === undefined) {
      this.tellContext(live.session, context, id);
      this.tellReceived(live.session, context);
    }
    this.queue.read(carnet, live.session, id, options);
  }

  private readOpeners(carnet: Carnet, live: Live): void {
    for (const row of this.queue.unread(carnet, live.session)) {
      if (this.queue.opener(row.id) !== undefined) this.readRow(carnet, live, row.id);
    }
  }

  private async afterTurn(
    carnet: Carnet,
    live: Live,
    reason: 'done' | 'interrupted' | 'failed',
  ): Promise<void> {
    const compaction = live.compactionTurn === true;
    live.compactionTurn = false;
    // A failed compaction is told and leaves the conversation as it was: nothing waits on it.
    const stopped = reason === 'failed' && (!compaction || live.limited === true);
    // Out of tokens is no failure of the session: it keeps its queue until the user writes.
    const failed = stopped && !live.limited;
    this.closeTurn(carnet, live, failed);
    if (stopped) {
      live.limited = false;
      this.hold(live);
      this.setHeld(carnet, live, true);
      await this.unforce(carnet, live);
      this.goOn(carnet, live, failed);
      return;
    }
    // The harness still holds it and opens the next turn with it: sending it again would double it.
    const [next] = this.queue.forced(carnet, live.session);
    if (next) {
      live.origin = originOf(next);
      live.goesOn = true;
      live.activity = 'working';
      return;
    }
    if (reason === 'done' && !compaction && this.compactBetweenTurns(carnet, live)) return;
    this.goOn(carnet, live);
  }

  // For a harness that leaves it to the server.
  private compactBetweenTurns(carnet: Carnet, live: Live): boolean {
    if (!live.harness.serverCompacts || !live.runner.compact) return false;
    const { compactAt, tokens = 0 } = live.context ?? {};
    if (!live.measured || compactAt === undefined || tokens <= compactAt) return false;
    // One already waiting does it.
    const next = this.queue.head(carnet, live.session);
    if (next && isCompaction(next)) return false;
    this.startCompaction(carnet, live);
    return true;
  }

  // The turn stays open: the compaction's own end lets what waits go on.
  private startCompaction(carnet: Carnet, live: Live, focus?: string): void {
    live.measured = false;
    live.compactionTurn = true;
    live.acting.clear();
    void live.runner.compact!(focus).catch((error: Error) => {
      this.options.log(`session ${live.session} not compacted: ${error.message}`);
      this.goOn(carnet, live);
    });
  }

  // Kept in Carnet, so that a restart does not lift it.
  private setHeld(carnet: Carnet, live: Live, held: boolean): void {
    live.queue.held = held;
    setSessionHeld(carnet, live.session, held);
  }

  private hold(live: Live): void {
    live.queue.held = true;
    live.queue.now = undefined;
    live.queue.released = undefined;
  }

  // The next queued message goes out, unless the queue is held: else the turn is over.
  private goOn(carnet: Carnet, live: Live, failed = false): void {
    live.acting.clear();
    if (live.queue.held || !this.dispatch(carnet, live)) this.endTurn(carnet, live, failed);
  }

  private working(carnet: Carnet, live: Live): void {
    this.outdate(live);
    const woken = live.activity === 'idle';
    live.activity = 'working';
    if (woken) this.queue.announceAll(carnet, live.session, live.sending);
    live.conversed = true;
    carnet.turn.start(live.session);
    this.options.changed();
  }

  // Behind the context block, the harness would read a command as plain text.
  private contextFor(live: Live, id: string, text: string): Delivery | undefined {
    if (slashName(text) !== null) return undefined;
    // Before the lines, so that the spec map it gives is not also told as news.
    const state = this.stateFor(live, id);
    const delivery = this.takeContext(live.session, 'message');
    if (!state) return delivery;
    live.restating = id;
    const base = delivery ?? {
      ids: [],
      lines: [],
      read: [],
      via: 'compaction' as const,
      at: new Date().toISOString(),
    };
    return {
      ...base,
      text: delivery ? `${state}\n\n${delivery.text}` : state,
      restated: true,
    };
  }

  private stateFor(live: Live, id: string): string | undefined {
    // Another message already carries it.
    const { restating } = live;
    if (restating !== undefined && restating !== id && live.queue.contexts.has(restating)) {
      return undefined;
    }
    try {
      const carnet = this.options.store.forSession(live.session);
      const source = restateDue(carnet, live.session) ? 'compact' : live.opening;
      if (!source) return undefined;
      const parts = sessionContext(carnet, carnet.sessions.require(live.session), source);
      if (parts.length === 0) {
        this.restated(carnet, live.session);
        return undefined;
      }
      return `<rucher-context>\n${parts.join('\n\n')}\n</rucher-context>`;
    } catch (error) {
      this.options.log(`session ${live.session} state not given: ${(error as Error).message}`);
      return undefined;
    }
  }

  // Sends a queued message as the next turn, the first one unless told; false when none waits.
  private dispatch(
    carnet: Carnet,
    live: Live,
    row = this.queue.head(carnet, live.session),
  ): boolean {
    if (live.sending) return true;
    if (!row) return false;
    live.goesOn = false;
    if (isCompaction(row)) {
      if (!this.queue.read(carnet, live.session, row.id)) return false;
      live.origin = originOf(row);
      this.working(carnet, live);
      this.startCompaction(carnet, live, row.text || undefined);
      return true;
    }
    live.sending = row.id;
    const handed = this.handovers.get(row.id);
    if (handed !== undefined) {
      this.handovers.delete(row.id);
      live.given.set(handed, new Date().toISOString());
    }
    live.origin = originOf(row);
    this.working(carnet, live);
    const context = this.contextFor(live, row.id, row.text);
    if (context) this.tellContext(live.session, context, row.id);
    this.expect(live, row.id, row.text, context);
    const input = rowInput(row);
    const { delivery } = live.harness.capabilities;
    if (delivery) {
      this.queue.hand(carnet, row.id, true);
      if (context) live.queue.contexts.set(row.id, context);
    }
    live.runner
      .send({ ...input, text: context ? `${context.text}\n\n${input.text}` : input.text })
      .then(() => {
        if (live.sending === row.id) delete live.sending;
        if (this.queue.waiting(carnet, live.session, row.id)) {
          this.readRow(carnet, live, row.id, { kept: delivery });
        }
        if (!delivery) this.received(live, row.id);
      })
      .catch((error: unknown) => {
        if (live.sending === row.id) delete live.sending;
        live.receipts.delete(row.id);
        this.options.log(`session ${live.session} message not sent: ${(error as Error).message}`);
        live.queue.contexts.delete(row.id);
        if (context) carnet.mainContext.restore(live.session, context.ids);
        if (delivery) {
          this.queue.unhand(row.id);
          if (carnet.queue.get(row.id)?.state === 'forced') carnet.queue.requeueFirst(row.id);
        }
        // Its lines ride on the next message: sent again, it would only repeat them.
        if (isEndsWake(row.text)) this.queue.remove(carnet, row, 'failed');
        // Sent on after a limit, it is not tried over and over.
        if (this.goingOn.delete(live.session)) this.limits.release(`session:${live.session}`);
        if (this.live.get(live.session) !== live) return;
        this.hold(live);
        this.setHeld(carnet, live, true);
        this.endTurn(carnet, live, true);
      });
    return true;
  }

  private canSteer(live: Live, row: QueuedRow): boolean {
    const { steer } = live.harness.capabilities;
    if (row.kind === 'wake' || isCompaction(row)) return false;
    // A command of the server's own takes a turn to itself.
    if (row.kind === 'server' && slashName(row.text) !== null) return false;
    return !!live.runner.steer && (steer === 'full' || (steer === 'text' && !row.images));
  }

  // Adds a queued message to the running turn, or puts it back to wait.
  private async steer(
    carnet: Carnet,
    live: Live,
    row: QueuedRow,
    keepPlace = false,
  ): Promise<SendState> {
    const requeue = (): SendState => {
      if (keepPlace) carnet.queue.move(row.id, 'queued');
      else carnet.queue.requeueFirst(row.id);
      this.queue.announce(carnet, row.id);
      return 'queued';
    };
    if (!this.canSteer(live, row)) return requeue();
    const context = this.contextFor(live, row.id, row.text);
    if (context) live.queue.contexts.set(row.id, context);
    carnet.queue.move(row.id, 'forced');
    this.queue.announce(carnet, row.id);
    const input = rowInput(row);
    let outcome: 'delivered' | 'requeue';
    try {
      outcome = await live.runner.steer!({
        ...input,
        text: context ? `${context.text}\n\n${input.text}` : input.text,
      });
    } catch (error) {
      this.queue.restoreContext(carnet, live.session, live.queue, row.id);
      this.queue.remove(carnet, row, 'failed');
      throw error;
    }
    if (outcome === 'requeue') {
      this.queue.restoreContext(carnet, live.session, live.queue, row.id);
      return requeue();
    }
    if (live.harness.capabilities.delivery) return 'forced';
    this.readRow(carnet, live, row.id);
    return 'sent';
  }

  // Takes the forced messages back from the harness; one it has read already stays with it.
  private async unforce(carnet: Carnet, live: Live): Promise<void> {
    for (const row of this.queue.forced(carnet, live.session).toReversed()) {
      try {
        if (!(await live.runner.withdraw?.(row.id))) continue;
      } catch (error) {
        this.options.log(`session ${live.session} message kept: ${(error as Error).message}`);
        continue;
      }
      if (!carnet.queue.requeueFirst(row.id)) continue;
      this.queue.restoreContext(carnet, live.session, live.queue, row.id);
      this.queue.announce(carnet, row.id);
    }
    const { held, released } = live.queue;
    // A steered one is with the harness already.
    if (!held && released && carnet.queue.get(released)?.state === 'queued') {
      carnet.queue.requeueFirst(released);
    }
  }

  private endTurn(carnet: Carnet, live: Live, failed = false): void {
    live.goesOn = false;
    live.acting.clear();
    live.activity = 'idle';
    if (failed) carnet.turn.fail(live.session);
    else carnet.turn.end(live.session);
    this.queue.announceAll(carnet, live.session);
    this.closeTurn(carnet, live, failed);
    if (failed) this.tellFailedTurn(carnet, live.session);
    this.options.changed();
    this.agents.mainIdle(live.session);
    if (!failed) void this.wakeForEnds(live.session);
  }

  private tellFailedTurn(carnet: Carnet, session: string): void {
    this.options.emit('attention', failedTurnNotice(carnet, session));
  }

  // What it was woken to judge and left waiting becomes the user's.
  private closeTurn(carnet: Carnet, live: Live, failed: boolean): void {
    delete live.origin;
    try {
      const { session, given } = live;
      const atWork = (agent: number) => this.agents.atWork(agent);
      const effects: AgentEffect[] = [];
      if (given.size || failed) {
        const items = pendingItems(carnet, session, []);
        effects.push(...passUpUndecided(carnet, session, items, given, 'session', failed, atWork));
      }
      if (!failed) {
        const since = carnet.turn.startedAt(session);
        effects.push(...passUpReviewed(carnet, session, 'session', given, since, atWork));
      }
      given.clear();
      void applyEffects(this.runtime, effects).catch((error: Error) =>
        this.options.log(`session ${session} reports not closed: ${error.message}`),
      );
    } catch (error) {
      this.options.log(`session ${live.session} items not passed up: ${(error as Error).message}`);
    }
  }

  // alive: its process may still write, so the next start settles what it was handed.
  private release(carnet: Carnet, live: Live, { discard = false, alive = false } = {}): Session {
    this.live.delete(live.session);
    if (this.goingOn.delete(live.session) && !this.stopping) {
      this.limits.release(`session:${live.session}`);
    }
    this.wakes.settle(live.session);
    endProgress(this.options.emit, live);
    setCompacting(this.options.emit, live, live.session, undefined, false);
    this.outdate(live);
    this.outbox.stopped({ session: live.session });
    for (const id of live.queue.contexts.keys()) {
      this.queue.restoreContext(carnet, live.session, live.queue, id);
    }
    this.options.tokens.revoke(live.token);
    this.options.commands.close({ session: live.session });
    this.permissions.forget(live.runner);
    this.cancelQuestions(live, { dropped: true });
    this.agents.mainIdle(live.session);
    // Whoever frees a session being detached leaves it to the terminal: a close, a server stop.
    const to = live.detaching ? leftInTerminal(carnet.sessions.require(live.session)) : undefined;
    const released = carnet.sessions.detachServer(live.session, to);
    try {
      if (discard) carnet.sessions.discard(live.session);
    } catch (error) {
      this.options.log(`session ${live.session} not removed: ${(error as Error).message}`);
    }
    this.options.changed();
    // A stopping server leaves it to the next one, which reads the transcript at the resume.
    if (!discard && !alive && !this.stopping) {
      void this.reconcile(carnet, released).catch((error: unknown) => {
        this.options.log(`session ${live.session} not settled: ${(error as Error).message}`);
      });
    }
    return released;
  }

  private mainConversation(carnet: Carnet, session: Session): NumberedConversation {
    return {
      key: conversationKey(session.id),
      ref: session.harnessRef ?? session.id,
      cwd: session.cwd,
      harness: this.harnessFor(session),
      queue: { carnet, session: session.id },
    };
  }

  private agentConversation(carnet: Carnet, agent: Agent): NumberedConversation {
    let cwd: string | null = null;
    try {
      cwd = agentFence(carnet, agent).cwd;
    } catch (error) {
      this.options.log(`agent ${agent.name} directory not read: ${(error as Error).message}`);
    }
    const harness = this.harnessNamed(agent.harness);
    return {
      key: conversationKey(agent.session, agent.name),
      ref: this.agents.conversationRef(agent),
      cwd,
      harness,
    };
  }

  private conversations(reference: string, target: ChatTarget): NumberedConversation[] {
    const { carnet, session } = this.resolve(reference);
    const main = () => this.mainConversation(carnet, session);
    switch (target.to) {
      case 'main':
        return [main()];
      case 'agent':
        return [this.agentConversation(carnet, carnet.agents.require(session.id, target.name))];
      case 'thread': {
        const { agent } = carnet.discussions.requireThread(session.id, target.id);
        return [this.agentConversation(carnet, agent)];
      }
      case 'all': {
        const working = new Set(this.agents.working(session.id));
        const agents = carnet.agents.list(session.id).filter((agent) => working.has(agent.id));
        return [main(), ...agents.map((agent) => this.agentConversation(carnet, agent))];
      }
    }
  }

  /** The message with its images numbered as the conversations it goes to will know them. */
  numbered<T extends RunnerInput & { id: string }>(
    reference: string,
    target: ChatTarget,
    input: T,
  ): T {
    if (!input.images?.length) return input;
    return this.numbering.number(this.conversations(reference, target), input);
  }

  forgetImages(messageId: string): void {
    this.numbering.drop(messageId);
  }

  nextImage(reference: string, agent?: string): number {
    const target: ChatTarget = agent === undefined ? { to: 'main' } : { to: 'agent', name: agent };
    return this.numbering.last(this.conversations(reference, target)[0]!) + 1;
  }

  /** A message to the main, an agent of the session, or the main and every agent at work. */
  async send(
    reference: string,
    message: string | RunnerInput,
    target: ChatTarget = { to: 'main' },
    mode: 'queue' | 'steer' = 'queue',
    // A thread's message is kept and nothing refused it at once.
    accepted?: () => void,
  ): Promise<SendState> {
    const input = typeof message === 'string' ? { text: message } : message;
    for (const { harness, agent } of this.harnessesOf(reference, target)) {
      this.refuseImages(input.images, harness, agent);
    }
    const state = (): SendState =>
      input.id !== undefined && this.outbox.waiting(input.id) ? 'queued' : 'sent';
    const command = slashName(input.text);
    const clears = this.harnessesOf(reference, target).some(
      ({ harness }) => command !== null && harness.clearCommands?.includes(command),
    );
    if (clears) await this.refuseClear(reference, target, command!);
    switch (target.to) {
      case 'main':
        return this.sendMain(reference, input, { mode });
      case 'agent': {
        const { carnet, session } = this.resolve(reference);
        const agent = carnet.agents.require(session.id, target.name);
        this.agents.refuseDuringThread(agent);
        if (agent.role === 'orchestrator') this.agents.awaitAnswer(agent.id);
        const mark = this.agents.pauseMark(agent.id);
        await this.agents.send(agent.id, input);
        await this.agents.unpause(agent.id, mark);
        return state();
      }
      case 'all': {
        const { carnet, session } = this.resolve(reference);
        const working = this.agents.working(session.id);
        // Refused before anything is sent: a broadcast reaches everyone or nobody.
        for (const agent of carnet.agents.list(session.id)) this.agents.refuseDuringThread(agent);
        const sent = await this.sendMain(session.id, input, { mode });
        // A thread may have opened while the main took it.
        for (const id of working) {
          if (!this.agents.isAnsweringThread(id)) await this.agents.send(id, input);
        }
        return sent;
      }
      case 'thread': {
        const { carnet, session } = this.resolve(reference);
        const { discussion, agent } = carnet.discussions.requireThread(session.id, target.id);
        const mark = this.agents.pauseMark(agent.id);
        await this.agents.sendThread(carnet, agent, discussion, input, accepted);
        await this.agents.unpause(agent.id, mark);
        return state();
      }
    }
  }

  // Who a message to `target` reaches, `agent` naming all but the main.
  private harnessesOf(
    reference: string,
    target: ChatTarget,
  ): { harness: Harness; agent?: string }[] {
    const { carnet, session } = this.resolve(reference);
    const main = { harness: this.harnessFor(session) };
    if (target.to === 'main') return [main];
    const of = (agent: Agent) => ({
      harness: this.harnessNamed(agent.harness) ?? this.options.harness,
      agent: agent.name,
    });
    switch (target.to) {
      case 'agent':
        return [of(carnet.agents.require(session.id, target.name))];
      case 'thread':
        return [of(carnet.discussions.requireThread(session.id, target.id).agent)];
      case 'all':
        return [
          main,
          ...this.agents.working(session.id).flatMap((id) => {
            const agent = carnet.agents.byId(id);
            return agent ? [of(agent)] : [];
          }),
        ];
    }
  }

  private refuseImages(images: RunnerInput['images'], harness: Harness, agent?: string): void {
    if (images?.length && !harness.capabilities.images) {
      throw new ProtocolError(
        ERROR_CODES.INVALID_PARAMS,
        agent
          ? `${agent} runs on ${harness.id}, which does not take images`
          : `${harness.id} does not take images`,
      );
    }
  }

  /** A text of the server's own for the main; it waits like any message, and cannot be edited. */
  async sendServerText(reference: string, text: string, label: string): Promise<void> {
    await this.sendMain(reference, { id: randomUUID(), text }, { server: { label } });
  }

  /** Wakes the session for the commit its job's orchestrator left to it. */
  async handOver(reference: string, agent: string, text: string): Promise<void> {
    const { carnet, session } = this.resolve(reference);
    const row = this.queue.add(carnet, session.id, { id: randomUUID(), text }, 'wake');
    const running = this.live.get(session.id);
    if (running) this.outdate(running);
    // Left waiting at the end of the turn that reads it, it is the user's.
    this.handovers.set(row.id, agent);
    await this.wakeWith(carnet, session.id, row.id);
  }

  /**
   * What an agent hands its session: it goes out after the supervisor's messages, never into a
   * turn, and waits with them while the queue is held.
   */
  private async passOn({ session: id, from, text, replies, line }: PassOn): Promise<void> {
    const { carnet, session } = this.resolve(id);
    let row = carnet.queue
      .list(session.id)
      .find(
        (waiting) =>
          waiting.kind === 'wake' && waiting.state === 'queued' && isPassOn(waiting.text),
      );
    if (row) carnet.queue.edit(row.id, passOnText(from, text, replies, row.text));
    else {
      const wake = { id: randomUUID(), text: passOnText(from, text, replies) };
      row = this.queue.add(carnet, session.id, wake, 'wake');
    }
    const running = this.live.get(session.id);
    if (running) this.outdate(running);
    const marked = carnet.replies.update(line, { state: 'passed-on' });
    if (marked) {
      this.options.emit('reply.changed', { session: session.id, line: replyLineView(marked) });
    }
    await this.wakeWith(carnet, session.id, row.id);
  }

  private async wakeWith(carnet: Carnet, id: string, row: string): Promise<void> {
    const { session } = this.resolve(id);
    try {
      if (!this.live.has(session.id) && !this.leaving(session.id)) this.resume(session.id);
      const live = this.live.get(session.id);
      await live?.reconciled;
      const free =
        live &&
        !live.closing &&
        !this.leaving(session.id) &&
        live.activity === 'idle' &&
        !live.queue.held &&
        !this.outbox.unread({ session: session.id });
      // A message left by a close goes first: this one follows at the end of its turn.
      const first = free ? this.queue.head(carnet, session.id) : undefined;
      if (live && first) {
        this.dispatch(carnet, live, first);
        if (first.id === row) return;
      }
    } catch (error) {
      this.options.log(`session ${session.id} not woken: ${(error as Error).message}`);
    }
    // Another pass-on may have sent it meanwhile.
    if (this.queue.waiting(carnet, session.id, row)) this.queue.announce(carnet, row);
  }

  /** The harness's commands a message to the main or an agent may call; it starts no runner. */
  async commands(
    reference: string,
    target: ChatCommandsParams['target'],
  ): Promise<HarnessCommand[]> {
    const { carnet, session } = this.resolve(reference);
    const agent =
      target.to === 'agent' ? carnet.agents.require(session.id, target.name) : undefined;
    const key = `${session.id}/${agent?.id ?? ''}`;
    const runner = agent ? this.agents.runner(agent.id) : this.live.get(session.id)?.runner;
    const read = await runner?.commands?.();
    if (read) this.known.set(key, read);
    return read ?? this.known.get(key) ?? [];
  }

  // A command of the user's own may bear one of these names, and then runs.
  private async refuseClear(reference: string, target: ChatTarget, command: string): Promise<void> {
    const own = await this.commands(reference, target.to === 'agent' ? target : { to: 'main' });
    if (own.some(({ name }) => name === command)) return;
    throw new ProtocolError(
      ERROR_CODES.INVALID_PARAMS,
      `/${command} is not available in a server session: /compact frees context, a new session starts afresh`,
    );
  }

  /** Stores the human's launch request, then has the main prepare its proposal. */
  async request(reference: string, request: LaunchRequest): Promise<number> {
    const { carnet, session } = this.resolve(reference);
    const { proposal, text } = carnet.launchProposals.request(session.id, request);
    try {
      await this.sendServerText(
        session.id,
        text,
        launchRequestLabel(proposal.id, request.instruction),
      );
    } catch (error) {
      carnet.launchProposals.dismiss(session.id, proposal.id);
      throw error;
    }
    return proposal.id;
  }

  private async sendMain(
    reference: string,
    input: RunnerInput,
    { mode, server }: SendOptions = {},
  ): Promise<SendState> {
    // Read ahead of the turn, whose launches compare model names.
    void this.readModels();
    const { carnet, session } = this.resolve(reference);
    if (!this.live.has(session.id)) this.resume(session.id);
    const live = this.live.get(session.id)!;
    refuseClosing(live, session);
    // What was written to it is never discarded.
    live.unstarted = false;
    this.outdate(live);
    const conversation = { session: session.id };
    const released = !server && live.queue.held;
    if (!server) this.setHeld(carnet, live, false);
    const message = { ...input, id: input.id ?? randomUUID() };
    if (live.activity !== 'idle' || this.outbox.unread(conversation)) {
      const row = this.queue.add(
        carnet,
        session.id,
        message,
        server ? 'server' : 'message',
        server?.label,
      );
      // It goes ahead of the held ones, as it would have on an idle session.
      if (released) {
        live.queue.released = row.id;
        carnet.queue.requeueFirst(row.id);
      }
      if (mode === 'steer') return this.steer(carnet, live, row);
      this.queue.announce(carnet, row.id);
      return 'queued';
    }
    live.origin = 'user';
    this.working(carnet, live);
    const context = this.contextFor(live, message.id, message.text);
    if (context) this.tellContext(session.id, context, message.id);
    const kept = live.harness.capabilities.delivery && !carnet.queue.get(message.id);
    if (kept) {
      const kind = server ? 'server' : 'message';
      this.queue.add(carnet, session.id, message, kind, server?.label);
      this.queue.hand(carnet, message.id, false);
      if (context) live.queue.contexts.set(message.id, context);
    }
    this.expect(live, message.id, message.text, context);
    if (server) {
      live.acting.add(message.text);
      this.queue.show(session.id, message, server.label);
    } else {
      const at = new Date().toISOString();
      this.outbox.add(
        {
          ...conversation,
          messageId: message.id,
          text: shownText(message),
          ...imageCount(message),
          at,
        },
        false,
      );
    }
    try {
      await live.runner.send({
        ...message,
        text: context ? `${context.text}\n\n${message.text}` : message.text,
      });
      if (!live.harness.capabilities.delivery) this.received(live, message.id);
    } catch (error) {
      live.receipts.delete(message.id);
      this.outbox.remove(conversation, message.id, 'failed');
      if (kept) {
        this.queue.unhand(message.id);
        carnet.queue.move(message.id, 'withdrawn');
      }
      live.queue.contexts.delete(message.id);
      if (context) carnet.mainContext.restore(session.id, context.ids);
      if (this.live.get(session.id) === live) {
        this.setHeld(carnet, live, true);
        this.endTurn(carnet, live, true);
      }
      throw error;
    }
    return 'sent';
  }

  /** What waits for the model to read it, in the main, an agent or a thread. */
  queued(session: string, agent?: string, thread?: number): QueuedMessage[] {
    if (agent === undefined && thread === undefined) {
      return this.queue.views(this.resolve(session).carnet, session);
    }
    return this.outbox.queued({ session, agent }, thread);
  }

  /** Takes back a message still waiting; false when the model has read it, or is about to. */
  async withdraw(
    reference: string,
    agent: string | undefined,
    messageId: string,
  ): Promise<boolean> {
    const { carnet, session } = this.resolve(reference);
    if (agent !== undefined) {
      return this.agents.withdraw(carnet.agents.require(session.id, agent), messageId);
    }
    const live = this.live.get(session.id);
    // With no runner, only the transcript says whether a forced message was read.
    await (live ? live.reconciled : this.reconcile(carnet, session));
    const row = this.queue.waiting(carnet, session.id, messageId);
    if (!row) return false;
    if (this.queue.opener(messageId) !== undefined) return false;
    if (row.state === 'forced' && !(await live?.runner.withdraw?.(messageId))) return false;
    if (!this.queue.remove(carnet, row, 'withdrawn')) return false;
    if (live) {
      this.queue.restoreContext(carnet, session.id, live.queue, messageId);
      if (live.goesOn && this.queue.forced(carnet, session.id).length === 0) {
        await this.afterTurn(carnet, live, 'done');
      }
    }
    this.options.changed();
    return true;
  }

  /** Rewrites a queued message of the main; false once it no longer waits in the queue. */
  async edit(
    reference: string,
    messageId: string,
    text: string,
    images?: RunnerInput['images'],
  ): Promise<boolean> {
    const { carnet, session } = this.resolve(reference);
    const harness = this.harnessFor(session);
    this.refuseImages(images, harness);
    const command = slashName(text);
    if (command !== null && harness.clearCommands?.includes(command)) {
      await this.refuseClear(session.id, { to: 'main' }, command);
    }
    await this.live.get(session.id)?.reconciled;
    const row = this.queue.waiting(carnet, session.id, messageId);
    if (row?.kind !== 'message') return false;
    const message: { text: string; images?: RunnerInput['images'] } =
      images === undefined
        ? { text }
        : this.numbering.number(
            [this.mainConversation(carnet, session)],
            { id: messageId, text, images },
            row.images,
          );
    if (!carnet.queue.edit(messageId, message.text, message.images)) return false;
    this.queue.announce(carnet, messageId);
    return true;
  }

  /**
   * Sends a queued message into the running turn; one already there, or one the harness cannot
   * add, interrupts the turn to open the next.
   */
  async force(reference: string, messageId?: string): Promise<'forced' | 'interrupted' | 'none'> {
    const { carnet, session } = this.resolve(reference);
    const find = () =>
      messageId === undefined
        ? this.queue.head(carnet, session.id)
        : this.queue.waiting(carnet, session.id, messageId);
    if (!find()) return 'none';
    if (!this.live.has(session.id)) this.resume(session.id);
    const live = this.live.get(session.id)!;
    refuseClosing(live, session);
    await live.reconciled;
    const row = find();
    if (!row) return 'none';
    const idle = live.activity === 'idle';
    // What woke the session never joins or cuts a turn.
    if (row.kind === 'wake' && !idle) return 'none';
    this.setHeld(carnet, live, false);
    if (row.state === 'forced') {
      if (live.goesOn) return 'forced';
      if (idle) return 'none';
    } else if (idle) {
      carnet.queue.requeueFirst(row.id);
      return this.dispatch(carnet, live) ? 'forced' : 'none';
    } else if (this.canSteer(live, row)) {
      return (await this.steer(carnet, live, row)) === 'queued' ? 'none' : 'forced';
    }
    return (await this.sendNow(carnet, live, row)) === undefined ? 'interrupted' : 'none';
  }

  /**
   * Changes when one waiting message is sent; the sentence says why it kept its moment. Choices on
   * a session are made one at a time.
   */
  moment(reference: string, messageId: string, moment: SendMoment): Promise<string | undefined> {
    const { carnet, session } = this.resolve(reference);
    const chosen = (this.choosing.get(session.id) ?? Promise.resolve()).then(() =>
      this.choose(carnet, session, messageId, moment),
    );
    const settled = chosen.then(
      () => {},
      () => {},
    );
    this.choosing.set(session.id, settled);
    void settled.then(() => {
      if (this.choosing.get(session.id) === settled) this.choosing.delete(session.id);
    });
    return chosen;
  }

  private async choose(
    carnet: Carnet,
    session: Session,
    id: string,
    moment: SendMoment,
  ): Promise<string | undefined> {
    const gone = () =>
      carnet.queue.get(id)?.state === 'read'
        ? 'The model has already read this message'
        : 'That message no longer waits in the queue';
    if (!this.queue.waiting(carnet, session.id, id)) return gone();
    if (moment === 'now' && !this.live.has(session.id)) {
      this.resume(session.id, { takeOver: true, waiting: false });
    }
    const live = this.live.get(session.id);
    if (live) refuseClosing(live, session);
    await (live ? live.reconciled : this.reconcile(carnet, session));
    const row = this.queue.waiting(carnet, session.id, id);
    if (!row) return gone();
    const { chosen, options } = timingOf(row, this.timingFacts(carnet, row));
    const unavailable = options.find((option) => option.moment === moment)?.unavailable;
    if (unavailable || chosen === moment) return unavailable;
    // Without a runner, `call` is unavailable and a message always waits for its turn.
    if (!live) return undefined;
    if (moment === 'now') return this.sendNow(carnet, live, row);
    if (moment === 'call') {
      if ((await this.steer(carnet, live, row, true)) === 'queued') {
        return 'This harness did not take it into the running turn';
      }
    } else {
      if (!(await this.takeBack(carnet, live, row.id))) {
        return 'Too late: the model has already read this message';
      }
      if (live.goesOn && this.queue.forced(carnet, session.id).length === 0) {
        await this.afterTurn(carnet, live, 'done');
      }
    }
    return undefined;
  }

  // The message alone goes out: the turn stops, and whatever was slipped into it waits again.
  // Returns why it keeps the moment it had.
  private async sendNow(carnet: Carnet, live: Live, row: QueuedRow): Promise<string | undefined> {
    if (this.queue.dropStale(carnet, row)) return 'That message no longer waits in the queue';
    this.setHeld(carnet, live, false);
    if (live.activity === 'idle') {
      carnet.queue.requeueFirst(row.id);
      this.dispatch(carnet, live, this.queue.waiting(carnet, live.session, row.id));
      return undefined;
    }
    live.queue.now = row.id;
    live.queue.owed = false;
    // Taken back to be sent afresh: the harness may already be opening the next turn with it, and
    // the interrupt would cut that turn.
    if (row.state === 'forced' && !(await this.takeBack(carnet, live, row.id))) {
      this.dropNow(carnet, live);
      return 'Too late: the model has already read this message';
    }
    // First, so that a turn ending meanwhile sends this one.
    carnet.queue.requeueFirst(row.id);
    this.queue.announce(carnet, row.id);
    const tried = new Set([row.id]);
    let held = false;
    for (;;) {
      const other = this.queue.forced(carnet, live.session).find((each) => !tried.has(each.id));
      if (!other) break;
      tried.add(other.id);
      if (!(await this.takeBack(carnet, live, other.id))) held = true;
    }
    // Gone out already, or a Stop or a close came first.
    if (!this.queue.waiting(carnet, live.session, row.id) || live.sending === row.id) return;
    if (live.queue.held || this.live.get(live.session) !== live) return;
    // The harness keeps one and may open a turn with it: that one is cut once it is read.
    if (held && this.queue.forced(carnet, live.session).length > 0) {
      live.queue.owed = true;
      return undefined;
    }
    // No turn runs, and the harness holds nothing to open one with.
    if (live.goesOn) this.goOn(carnet, live);
    else if ((live.activity as Live['activity']) !== 'idle') await this.cutTurn(carnet, live);
    return undefined;
  }

  private async cutTurn(carnet: Carnet, live: Live): Promise<void> {
    try {
      const interrupted = live.runner.interrupt();
      this.cancelQuestions(live);
      await interrupted;
    } catch (error) {
      this.dropNow(carnet, live);
      throw error;
    }
  }

  private dropNow(carnet: Carnet, live: Live): void {
    const { now } = live.queue;
    live.queue.now = undefined;
    live.queue.owed = false;
    if (now !== undefined) this.queue.announce(carnet, now);
  }

  // Another message is read while one waits to be sent now: its turn is the one to cut, else Now
  // can be chosen again.
  private readAhead(carnet: Carnet, live: Live, read: string): void {
    const { now, owed } = live.queue;
    if (now === undefined || now === read || live.sending === now) return;
    if (!this.queue.waiting(carnet, live.session, now)) return;
    if (!owed) return this.dropNow(carnet, live);
    if (this.queue.forced(carnet, live.session).length > 0) return;
    live.queue.owed = false;
    void this.cutTurn(carnet, live).catch((error: unknown) => {
      this.options.log(`session ${live.session} turn not cut: ${(error as Error).message}`);
    });
  }

  // False once the model has read it, or is about to.
  private async takeBack(carnet: Carnet, live: Live, id: string): Promise<boolean> {
    try {
      if (!(await live.runner.withdraw?.(id))) return false;
    } catch (error) {
      this.options.log(`session ${live.session} message kept: ${(error as Error).message}`);
      return false;
    }
    if (!carnet.queue.move(id, 'queued')) return false;
    this.queue.restoreContext(carnet, live.session, live.queue, id);
    this.queue.announce(carnet, id);
    return true;
  }

  private timingFacts(carnet: Carnet, row: QueuedRow): TimingFacts {
    const live = this.live.get(row.session);
    const harness = live?.harness ?? this.harnessFor(this.resolve(row.session).session);
    const { steer } = harness.capabilities;
    return {
      open: !!live,
      running: !!live && live.activity !== 'idle',
      steer: live && !live.runner.steer ? 'none' : steer,
      withdraws: !live || !!live.runner.withdraw,
      forced: this.queue.forced(carnet, row.session).map((each) => each.id),
      now: live?.queue.now,
    };
  }

  private sendingOf(carnet: Carnet, row: QueuedRow, behind: boolean) {
    const facts = this.timingFacts(carnet, row);
    const held = this.live.get(row.session)?.queue.held ?? sessionHeld(carnet, row.session);
    const notice = noticeOf(row, facts, { held, behind });
    return { timing: timingOf(row, facts), ...(notice ? { notice } : {}) };
  }

  /** The agents a message to all reaches besides the main. */
  workingAgents(session: string): string[] {
    const { carnet } = this.resolve(session);
    return this.agents.working(session).flatMap((id) => carnet.agents.byId(id)?.name ?? []);
  }

  /** Pauses the named agents; one that fails leaves the others to pause. */
  async pauseAgents(
    reference: string,
    names: readonly string[],
    stopped: (agent: string) => void = () => {},
    failed: (agent: string, error: Error) => void = () => {},
  ): Promise<string[]> {
    const { carnet, session } = this.resolve(reference);
    const agents = names.map((name) => carnet.agents.require(session.id, name));
    const paused: string[] = [];
    const failures: unknown[] = [];
    await this.agents.interruptEach(
      agents.map(({ id }) => id),
      async (id) => {
        const { name } = agents.find((agent) => agent.id === id)!;
        try {
          if (!(await this.agents.interrupt(id))) return;
          paused.push(name);
          stopped(name);
        } catch (error) {
          failures.push(error);
          failed(name, error as Error);
        }
      },
    );
    if (failures.length) throw failures[0];
    return paused;
  }

  async interrupt(
    reference: string,
    target: ChatTarget = { to: 'main' },
    // Told each agent as it is stopped, or why it could not be.
    stopped: (agent: string) => void = () => {},
    failed: (agent: string, error: Error) => void = () => {},
  ): Promise<boolean> {
    const { carnet, session } = this.resolve(reference);
    const failures: unknown[] = [];
    const stop = async (id: number): Promise<boolean> => {
      const name = carnet.agents.byId(id)?.name;
      try {
        const cut = await this.agents.interrupt(id);
        if (cut && name) stopped(name);
        return cut;
      } catch (error) {
        failures.push(error);
        if (name) failed(name, error as Error);
        return false;
      }
    };
    // One that fails leaves the others to stop.
    const done = (interrupted: boolean): boolean => {
      if (failures.length) throw failures[0];
      return interrupted;
    };
    switch (target.to) {
      case 'agent':
        return done(await stop(carnet.agents.require(session.id, target.name).id));
      case 'all': {
        // Orchestrators first, at rest too: the end of a turn cut here must wake none.
        let interrupted = false;
        for (const lead of sessionLeaders(carnet, session.id)) {
          interrupted = (await stop(lead.id)) || interrupted;
        }
        const atTask = (): number[] =>
          carnet.agents
            .list(session.id)
            .filter((agent) => agent.status === 'running' && agent.role !== 'orchestrator')
            .map((agent) => agent.id);
        const stopEach = (ids: number[]): Promise<void> =>
          this.agents.interruptEach([...new Set(ids)], async (id) => {
            const cut = await stop(id);
            interrupted ||= cut;
          });
        // The end of the main's turn starts the forks that wait for it.
        await stopEach(atTask().filter((id) => !this.agents.isLive(id)));
        interrupted =
          (this.live.has(session.id) && (await this.interruptMain(session))) || interrupted;
        // One that handed in may be in a turn still.
        await stopEach([...atTask(), ...this.agents.working(session.id)]);
        this.agents.leavePaused(session.id);
        return done(interrupted);
      }
      case 'thread':
        // A thread's Stop ends its answer, not the agent's task.
        return done(
          await this.agents.cut(carnet.discussions.requireThread(session.id, target.id).agent.id),
        );
      case 'main':
        return this.interruptMain(session);
    }
  }

  async compact(
    reference: string,
    target: ChatTarget = { to: 'main' },
    focus?: string,
  ): Promise<boolean> {
    const { carnet, session } = this.resolve(reference);
    const harness = this.harnessFor(session);
    const refused = new ProtocolError(
      ERROR_CODES.NOT_SUPPORTED,
      `The ${harness.id} harness cannot compact`,
    );
    if (target.to === 'main' && !this.compactAvailable(session)) throw refused;
    // Before anything is resumed or compacted.
    if (target.to === 'main' || target.to === 'all') refuseFocus(harness, focus);
    if (target.to === 'all') {
      for (const agent of this.agents.workingHarnesses(session.id)) refuseFocus(agent, focus);
    }
    switch (target.to) {
      case 'agent':
        return this.agents.compact(carnet.agents.require(session.id, target.name).id, focus);
      case 'all': {
        let compacted =
          this.compactAvailable(session) &&
          this.live.has(session.id) &&
          (await this.compactMain(session, focus));
        for (const id of this.agents.working(session.id)) {
          compacted = (await this.agents.compact(id, focus)) || compacted;
        }
        return compacted;
      }
      case 'thread':
        throw new ProtocolError(
          ERROR_CODES.NOT_SUPPORTED,
          'A thread cannot be compacted: compact its agent',
        );
      case 'main':
        return this.compactMain(session, focus);
    }
  }

  private async compactMain(session: Session, focus?: string): Promise<boolean> {
    if (!this.live.has(session.id)) this.resume(session.id);
    const live = this.live.get(session.id)!;
    refuseClosing(live, session);
    if (!live.runner.compact) {
      throw new ProtocolError(
        ERROR_CODES.NOT_SUPPORTED,
        `The ${live.harness.id} harness cannot compact`,
      );
    }
    // Sent into a turn at work, its own turn end would send a queued message too early.
    if (live.activity !== 'idle' || this.outbox.unread({ session: session.id })) {
      const { carnet } = this.resolve(session.id);
      const input = { text: focus ?? '' };
      const row = this.queue.add(carnet, session.id, input, 'server', COMPACT_LABEL);
      this.queue.announce(carnet, row.id);
      return true;
    }
    this.outdate(live);
    live.compactionTurn = true;
    await live.runner.compact(focus);
    return true;
  }

  private async interruptMain(session: Session): Promise<boolean> {
    const live = this.live.get(session.id);
    if (!live) {
      throw new ProtocolError(
        ERROR_CODES.INVALID_PARAMS,
        `Session ${session.name ?? session.id} is not open in this server: session.resume first`,
      );
    }
    this.options.commands.dropWaiting({ session: session.id });
    await live.reconciled;
    if (live.activity === 'idle') return false;
    const carnet = this.resolve(session.id).carnet;
    this.hold(live);
    this.setHeld(carnet, live, true);
    await this.unforce(carnet, live);
    if (live.goesOn && this.queue.forced(carnet, session.id).length === 0) {
      // No turn runs: a message sent meanwhile opens one, which the Stop does not concern.
      this.goOn(carnet, live);
      return true;
    }
    // The turn may have ended meanwhile, and an interrupt of nothing would mark the next one.
    if ((live.activity as Live['activity']) === 'idle') return true;
    const interrupted = live.runner.interrupt();
    // At once: a call the interrupt drops must not read as one that only gave up.
    this.cancelQuestions(live);
    await interrupted;
    return true;
  }

  // Held as a permission of the session's main, so clients answer it as the harness's own.
  private ask(
    reference: string,
    question: PermissionQuestion,
    input: unknown,
  ): { answer: Promise<PendingAnswer>; dropped(): void } {
    const { carnet, session } = this.resolve(reference);
    const live = this.live.get(session.id);
    if (!live || live.closing) {
      throw new RucherError('HARNESS_UNAVAILABLE', 'The session is not running');
    }
    // A call that comes after its turn ended: nothing would end the wait it opens.
    if (live.activity === 'idle' || live.detaching) {
      return { answer: Promise.resolve({ text: QUESTION_CANCELLED }), dropped: () => {} };
    }
    const id = randomUUID();
    const resume = () => {
      const running = this.live.get(session.id) === live && !live.closing;
      const awaited = [...live.questions.values()].some((held) => !held.dropped);
      if (running && !awaited && live.activity === 'waiting') {
        this.setActivity(carnet, live, 'working');
      }
    };
    const answer = new Promise<PendingAnswer>((resolve) => {
      const settle = (text: string) => {
        live.questions.delete(id);
        resume();
        resolve({ text });
      };
      const asker: Asker = {
        resolvePermission: (_id, allow, reason, answers) => {
          const late = live.questions.get(id)?.dropped;
          const text = allow ? questionAnswersText(question, answers) : questionSkippedText(reason);
          settle(text);
          if (late) this.sendLate(session.id, lateQuestionText(question, text));
          return true;
        },
        cancelled: () => settle(QUESTION_CANCELLED),
      };
      const show = (toolCallId: string) => {
        if (!live.questions.has(id)) return;
        this.permissions.request(asker, session.id, undefined, {
          type: 'permission',
          id,
          tool: QUESTION_TOOL,
          line: 'asks a question',
          category: 'other',
          raw: input,
          toolCallId,
          question,
          cause: 'question',
        });
        live.questions.set(id, {
          dropped: live.questions.get(id)!.dropped,
          cancel: () => this.permissions.cancel(id),
        });
      };
      live.questions.set(id, { dropped: false, cancel: () => settle(QUESTION_CANCELLED) });
      this.showWithCall(live, asksOf(input), id, show);
    });
    this.setActivity(carnet, live, 'waiting');
    return {
      answer,
      dropped: () => {
        const held = live.questions.get(id);
        if (!held) return;
        held.dropped = true;
        resume();
      },
    };
  }

  private sendLate(session: string, text: string): void {
    this.sendServerText(session, text, LATE_ANSWER_LABEL).catch((error: Error) =>
      this.options.log(`session ${session} late answer not sent: ${error.message}`),
    );
  }

  // The harness tells of a call and makes it in no set order: `show` gets the call's id, or
  // `fallback` when none is told in time.
  private showWithCall(
    live: Live,
    asks: string,
    fallback: string,
    show: (toolCallId: string) => void,
  ): void {
    const call = live.questionCalls.find((one) => !one.taken && one.asks === asks);
    if (call) {
      call.taken = true;
      return show(call.id);
    }
    const waiting = { asks, show };
    live.unmatched.push(waiting);
    setTimeout(() => {
      const index = live.unmatched.indexOf(waiting);
      if (index < 0) return;
      live.unmatched.splice(index, 1);
      show(fallback);
    }, CALL_WAIT_MS).unref();
  }

  private noteQuestionCall(live: Live, event: Extract<RunnerEvent, { type: 'tool' }>): void {
    if (event.status !== 'started') {
      live.questionCalls = live.questionCalls.filter((call) => call.id !== event.id);
      return;
    }
    // Named bare, or as an MCP tool of its server.
    if (event.name !== QUESTION_TOOL && !event.name.endsWith(`__${QUESTION_TOOL}`)) return;
    const asks = asksOf(event.raw);
    const index = live.unmatched.findIndex((waiting) => waiting.asks === asks);
    live.questionCalls.push({ id: event.id, asks, taken: index >= 0 });
    if (index >= 0) live.unmatched.splice(index, 1)[0]!.show(event.id);
  }

  // Those a call still waits on; `dropped` takes the others too.
  private cancelQuestions(live: Live, { dropped = false } = {}): void {
    for (const held of live.questions.values()) {
      if (dropped || !held.dropped) held.cancel();
    }
  }

  private setActivity(carnet: Carnet, live: Live, activity: Live['activity']): void {
    const woken = live.activity === 'idle';
    live.activity = activity;
    if (woken) this.queue.announceAll(carnet, live.session, live.sending);
    this.outdate(live);
    if (activity === 'working') carnet.turn.start(live.session);
    else carnet.turn.wait(live.session);
    this.options.changed();
  }

  resolvePermission(
    id: string,
    allow: boolean,
    reason?: string,
    answers?: Record<string, string | string[]>,
    scope?: PermissionScope,
  ): boolean {
    return this.permissions.resolve(id, allow, reason, answers, scope);
  }

  /** Refuses what would start an agent of a session that is closing. */
  refuseWhileClosing(session: Session): void {
    if (this.leaving(session.id)) throw closingError(session);
  }

  // Closing, or being detached: nothing of it may start.
  private leaving(session: string): boolean {
    return (
      this.closings.has(session) ||
      this.detaching.has(session) ||
      this.live.get(session)?.detaching === true
    );
  }

  /** Lets a session go so that a terminal, or the server again, can resume it. */
  async detach(
    reference: string,
    confirmed = false,
  ): Promise<{ session: SessionSummary; confirm?: string }> {
    const { carnet, session } = this.resolve(reference);
    const running = this.detaching.get(session.id);
    if (running) return { session: await running };
    if (this.closings.has(session.id)) throw closingError(session);
    const probe = localProcesses(this.options.env);
    const holder = detachHolder(session, probe);
    const served = holder?.kind === 'server';
    if (served) terminalInterface(session);
    if (holder && !confirmed) {
      const facts = detachFacts(carnet, session);
      if (served) {
        const live = this.live.get(session.id);
        facts.turn = live !== undefined && live.activity !== 'idle';
        const inTurn = carnet.agents
          .list(session.id)
          .filter((agent) => this.agents.inTurn(agent.id))
          .map((agent) => agent.name);
        facts.agents = [...new Set([...facts.agents, ...inTurn])];
        facts.unread = carnet.agents.list(session.id).flatMap(({ name: agent }) => {
          const unread = this.outbox.unreadTexts({ session: session.id, agent });
          return unread.map((text) => ({ agent, text }));
        });
      }
      const confirm = detachConfirmation(session, facts);
      if (confirm) return { session: this.summarize(carnet, session), confirm };
    }
    let done: Promise<void>;
    if (served) done = this.detachServed(carnet, session);
    else if (holder) {
      done = detachTerminal(carnet, session, holder, {
        probe,
        waitMs: this.options.closeTimeoutMs,
      });
    } else {
      // Its holder died: only the row is left to free.
      const gone = session.attachedTo!;
      done = Promise.resolve();
      if (gone.kind === 'server') {
        carnet.sessions.detachServer(session.id, leftInTerminal(session));
      } else carnet.sessions.freeDetached(session.id, gone);
    }
    return { session: await this.detachingUntil(carnet, session.id, done) };
  }

  private detachingUntil(
    carnet: Carnet,
    session: string,
    done: Promise<void>,
  ): Promise<SessionSummary> {
    const detached = done
      .then(() => {
        this.options.changed();
        return this.summarize(carnet, carnet.sessions.require(session));
      })
      .finally(() => this.detaching.delete(session));
    this.detaching.set(session, detached);
    return detached;
  }

  // Unlike a close, a runner that does not stop keeps the session.
  private async detachServed(carnet: Carnet, session: Session): Promise<void> {
    const live = this.live.get(session.id);
    if (live?.closing) throw closingError(session);
    // Before anything closes: a server killed from here on leaves it to the terminal.
    carnet.sessions.askDetach(session.id);
    this.closedByUser(session.id);
    if (!live) return this.letGo(carnet, session, live);
    this.outdate(live);
    live.detaching = true;
    // Nothing more goes out: a Now being made stops here.
    this.hold(live);
    const stopped = live.runner.close().then(
      () => true,
      (error: unknown) => {
        this.options.log(`session ${session.id} close failed: ${(error as Error).message}`);
        return false;
      },
    );
    const limit = this.options.closeTimeoutMs ?? DETACH_WAIT_MS;
    let timer: NodeJS.Timeout | undefined;
    const outcome = await Promise.race([
      stopped,
      new Promise<'late'>((resolve) => {
        timer = setTimeout(() => resolve('late'), limit);
      }),
    ]);
    clearTimeout(timer);
    if (outcome === true) return this.letGo(carnet, session, live);
    if (outcome === false) throw detachStuck(session, 'its process failed to close');
    // Freed once it does go: it was asked to.
    void stopped
      .then(async (closed) => {
        if (!closed || this.live.get(session.id) !== live || this.detaching.has(session.id)) return;
        await this.detachingUntil(carnet, session.id, this.letGo(carnet, session, live));
      })
      .catch((error: unknown) => {
        this.options.log(`session ${session.id} not detached: ${(error as Error).message}`);
      });
    const seconds = Math.round(limit / 1000);
    throw detachStuck(session, `its process did not close within ${seconds} s`);
  }

  private async letGo(carnet: Carnet, session: Session, live: Live | undefined): Promise<void> {
    await this.agents.closeSession(carnet, session.id);
    this.closedByUser(session.id);
    // A close may have released it meanwhile.
    if (this.live.get(session.id) !== live) return;
    // The process is gone: what the transcript does not hold waits again.
    await live?.reconciled;
    await this.reconcile(carnet, session);
    if (this.live.get(session.id) !== live) return;
    if (live) this.release(carnet, live);
    else carnet.sessions.detachServer(session.id, leftInTerminal(session));
    this.options.log(`session ${session.id} detached`);
  }

  async close(reference: string): Promise<SessionSummary> {
    const { carnet, session } = this.resolve(reference);
    let closing = this.closings.get(session.id);
    if (!closing) {
      this.closedByUser(session.id);
      closing = this.stopSession(carnet, session).finally(() => {
        this.closings.delete(session.id);
        // Again, for what the close itself left held.
        this.closedByUser(session.id);
      });
      this.closings.set(session.id, closing);
    }
    return closing;
  }

  // A server that stops closes its sessions too, and keeps what the user chose.
  private closedByUser(session: string): void {
    if (!this.stopping) this.limits.closed(session);
  }

  private async stopSession(carnet: Carnet, session: Session): Promise<SessionSummary> {
    const live = this.live.get(session.id);
    if (!live) {
      await this.agents.closeSession(carnet, session.id);
      return this.summarize(carnet, carnet.sessions.require(session.id));
    }
    this.outdate(live);
    // Together, under one limit: a session takes as long as its slowest process.
    live.closing ??= (async () => {
      const limit = this.options.closeTimeoutMs ?? 10_000;
      let timer: NodeJS.Timeout | undefined;
      const main = Promise.race([
        live.runner.close().then(
          () => true,
          (error: unknown) => {
            this.options.log(`session ${session.id} close failed: ${(error as Error).message}`);
            return true;
          },
        ),
        new Promise<false>((resolve) => {
          timer = setTimeout(() => resolve(false), limit);
        }),
      ]);
      const [stopped] = await Promise.all([main, this.agents.closeSession(carnet, session.id)]);
      clearTimeout(timer);
      // A runner that never stops must not keep the session from being sent to or resumed.
      if (!stopped) this.options.log(`session ${session.id} did not stop in ${limit} ms`);
      this.options.log(`session ${session.id} closed`);
      return this.release(carnet, live, { alive: !stopped });
    })();
    return this.summarize(carnet, await live.closing);
  }

  // A permission waiting on a runner is known to this server only.
  summaries(carnet: Carnet, sessions: readonly Session[]): SessionSummary[] {
    const waiting = new Map(
      sessions.map((session) => [session.id, carnet.status.waitingCount(session)]),
    );
    const agentSessions = this.agents.sessions();
    const overlays = new Map(
      sessions.map((session) => [
        session.id,
        {
          ...this.overlayOf(session.id, agentSessions),
          agentWaiting: waiting.get(session.id)! > 0,
        },
      ]),
    );
    const states = carnet.sessions.states(sessions, overlays);
    return sessions.map((row) => {
      const session = { ...row, effort: this.observedEfforts.session(row.id) ?? row.effort };
      const state = states.get(session.id)!;
      const view = carnet.status.session(row);
      const blockers = doneBlockers(view, this.asked(row.id), (id) => this.agents.inTurn(id));
      const capabilities = {
        compact: this.compactAvailable(row),
        detachBlocked: this.detachBlocked(row),
      };
      return sessionSummary(session, state, {
        ...sessionExtras(session, state, capabilities, blockers),
        waitingCount: this.waiting(carnet, session, view).entries.length,
        contextTokens: state.age === 'archived' ? null : (this.sessionContextTokens(row) ?? null),
      });
    });
  }

  // What only this server knows of a session's activity.
  overlays(): Map<string, ActivityOverlay> {
    const agentSessions = this.agents.sessions();
    const known = new Set([...this.permissions.sessions(), ...agentSessions]);
    return new Map([...known].map((id) => [id, this.overlayOf(id, agentSessions)]));
  }

  private overlayOf(session: string, agentSessions = this.agents.sessions()): ActivityOverlay {
    return {
      permissionPending: this.permissions.pending(session),
      agentRunner: agentSessions.has(session),
    };
  }

  summarize(carnet: Carnet, session: Session): SessionSummary {
    return this.summaries(carnet, [session])[0]!;
  }

  refuseRename(carnet: Carnet, session: Session): void {
    if (this.summarize(carnet, session).can.rename) return;
    const label = session.name ?? session.id;
    if (session.archivedAt !== null) {
      throw new RucherError('SESSION_ARCHIVED', `Session ${label} is archived`);
    }
    throw new RucherError(
      'SESSION_RUNNING',
      `Session ${label} runs in its terminal: rename it once it has ended`,
    );
  }

  rename(reference: string, name: string): SessionSummary {
    const { carnet, session } = this.resolve(reference);
    this.refuseRename(carnet, session);
    const renamed = carnet.sessions.name(session.id, name);
    this.options.changed();
    return this.summarize(carnet, renamed);
  }

  done(reference: string): SessionSummary {
    const { carnet, session } = this.resolve(reference);
    const done = carnet.sessions.done(session.id, this.overlayOf(session.id));
    this.options.changed();
    return this.summarize(carnet, done);
  }

  hide(reference: string): SessionSummary {
    const { carnet, session } = this.resolve(reference);
    const hidden = carnet.sessions.hide(session.id, this.overlayOf(session.id));
    this.options.changed();
    return this.summarize(carnet, hidden);
  }

  pin(reference: string): SessionSummary {
    const { carnet, session } = this.resolve(reference);
    const pinned = carnet.sessions.pin(session.id);
    this.options.changed();
    return this.summarize(carnet, pinned);
  }

  unpin(reference: string): SessionSummary {
    const { carnet, session } = this.resolve(reference);
    const unpinned = carnet.sessions.unpin(session.id);
    this.options.changed();
    return this.summarize(carnet, unpinned);
  }

  /** Interrupts the job's agents that are in a turn; they stay open. */
  atWork(agent: number): boolean {
    return this.agents.atWork(agent);
  }

  async stopJob(
    reference: string,
    job: number,
    failed: (agent: string, error: Error) => void = () => {},
    stopped: (agents: readonly string[]) => void = () => {},
  ): Promise<MethodResult<'job.stop'>> {
    const { carnet, session } = this.resolve(reference);
    carnet.jobs.require(session.id, job);
    // Before the turns are cut: their end must start nothing.
    if (carnet.steps.frozen(job).length) carnet.steps.hold(session.id, job, true);
    // The orchestrator first, at rest too: the end of a turn cut here must not wake it.
    const own = carnet.agents
      .list(session.id)
      .filter((agent) => agent.job === job)
      .toSorted((a, b) => Number(b.role === 'orchestrator') - Number(a.role === 'orchestrator'));
    const waiting = own.filter(
      (agent) => agent.status === 'running' && agent.deferred && agent.role !== 'orchestrator',
    );
    const interrupted: string[] = [];
    const goesOn: string[] = [];
    const failures: Error[] = [];
    const stop = async (id: number): Promise<void> => {
      const { name } = own.find((agent) => agent.id === id)!;
      const queued = this.agents.inTurn(id) && this.agents.goesOn(id);
      try {
        if (!(await this.agents.interrupt(id))) return;
      } catch (error) {
        failures.push(error as Error);
        failed(name, error as Error);
        return;
      }
      interrupted.push(name);
      // A paused one keeps its messages for its resume.
      if (queued && !pausedOnRequest(carnet.agents.byId(id)!)) goesOn.push(name);
    };
    const leads = own.filter((agent) => agent.role === 'orchestrator');
    for (const lead of leads) await stop(lead.id);
    await this.agents.interruptEach(
      own.filter((agent) => !leads.includes(agent)).map((agent) => agent.id),
      stop,
    );
    // Listed as the job lists them, whatever order they were stopped in.
    const order = own.map((agent) => agent.name);
    for (const names of [interrupted, goesOn]) {
      names.sort((a, b) => order.indexOf(a) - order.indexOf(b));
    }
    stopped(interrupted);
    if (failures.length) throw failures[0];
    const toStart = waiting
      .map((agent) => agent.name)
      .filter((name) => !interrupted.includes(name));
    return { interrupted, waiting: toStart, goesOn };
  }

  // A live session must be idle: its runner is closed first. One that is not live archives as is.
  async archive(reference: string, purge = false): Promise<SessionSummary> {
    const { carnet, session } = this.resolve(reference);
    const live =
      this.live.has(session.id) || session.status === 'running' || session.attachedTo !== null;
    if (live) {
      const overlay = { permissionPending: this.permissions.pending(session.id) };
      const state = carnet.sessions.states([session], new Map([[session.id, overlay]]));
      if (state.get(session.id)?.activity !== 'idle') {
        throw new RucherError(
          'SESSION_NOT_IDLE',
          `Session ${session.name ?? session.id} is not idle: archive it once it is`,
        );
      }
    }
    if (this.live.has(session.id)) await this.close(session.id);
    const archived = archiveSession(carnet, session.id, { purge });
    setImmediate(() => {
      try {
        gitCleanup(carnet, (line) => this.options.log(line));
      } catch (error) {
        this.options.log(`git cleanup after archive failed: ${(error as Error).message}`);
      }
    });
    return this.summarize(carnet, archived);
  }

  async closeAll(): Promise<void> {
    this.shuttingDown();
    await Promise.all([...this.ids().map((id) => this.close(id)), this.agents.closeAll()]);
  }
}
