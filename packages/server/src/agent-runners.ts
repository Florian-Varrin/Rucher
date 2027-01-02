import { randomUUID } from 'node:crypto';
import {
  type Agent,
  agentFence,
  ARCHIVED_REASON,
  type Carnet,
  type CarnetStore,
  type AgentLiveResources,
  afterCompactText,
  compactionBrief,
  compactionBriefText,
  contextSettings,
  contextWarning,
  hasSpecs,
  pastCompactAtShare,
  pastSoftCompact,
  copyRefusal,
  type Discussion,
  endedContext,
  failedContext,
  noteTurnFailed,
  noteTurnRecovered,
  OUT_OF_TOKENS,
  leadStays,
  leadState,
  noteAnswer,
  noteRoundRead,
  moveLead,
  pausedContext,
  prepareAgentStart,
  refuseOutsideCopy,
  replacedContext,
  runsAgents,
  SESSION_CLOSED_CAUSE,
  SESSION_CLOSED_REASON,
  type RoomEntry,
  type Session,
  sessionFiles,
  conversationFiles,
  contextFiles,
  substituteFor,
  temporaryPlace,
  askedSince,
  runName,
  type ModelRun,
  waitingContext,
  type TranscriptUsage,
  untoldPromotion,
  specNews,
  type SpecNews,
  PAUSED_NOTE,
  PAUSED_ON_REQUEST,
  pausedOnRequest,
  type TokenLimit,
  WAITING_NOTE,
  servedHarness,
  commandEndedText,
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
  slashName,
} from '@rucher/protocol';
import {
  endProcesses,
  exists,
  type MachineMonitor,
  type ProcessRef,
  removeEmptyFolder,
  removeFolderIn,
} from '@rucher/system';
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
  noteTools,
  setCompacting,
  isWorkSign,
} from './runner-events.ts';
import { noteAction } from './note-action.ts';
import { imageCount, type Outbox, shownText } from './outbox.ts';
import { HISTORY_MAX, type HistoryReader, historyReader } from './history.ts';
import { commandStart, type EndedCommand, type HeavyCommands } from './heavy-commands.ts';
import type { Tokens } from './tokens.ts';
import type { Room } from './room.ts';
import type { Started, TokenLimits } from './token-limits.ts';

export const STOPPED_BY_SHUTDOWN = 'server stopped';
const PROCESS_DIED = 'its process died';
export const IDLE_CAUSE = 'ended its turn without handing in';
// Kept as its note: a later server must not take it up again.
export const INTERRUPTED_NOTE = 'stopped on request';
const IDLE_DELAYS = { quietMs: 2 * 60_000, busyMs: 30 * 60_000 };
export type IdleDelays = typeof IDLE_DELAYS;
const DEFERRED_REASON = "it starts when the main's turn ends";
// A mission past it is cut: the agent reads its brief whole right after.
const FOCUS_MISSION_MAX = 2000;
// How long a runner at rest is kept for a compaction asked of it.
const COMPACT_WAIT_MS = 5 * 60_000;
export const ALREADY_RUNNING = 'already running';
const STOPPING_REASON = 'the server is stopping';
// What heads a later message of a thread, in place of its opening.
const FOLLOW_UP = /<rucher-context>\nRe [^\n]*\n<\/rucher-context>\n\n/;
export const FORCED_WARNING = 'started without room: the machine may overheat or run out of memory';
export const emergencyRefusal = (brake: string) => `the machine is at an emergency level: ${brake}`;
// Past this, a runner that says nothing no longer holds its slot.
const BOOT_WAIT_MS = 60_000;
// What only its process sends: an adapter reports it at work as soon as a message is queued.
// What only a model at work sends.
const WORK_SIGNS: ReadonlySet<RunnerEvent['type']> = new Set([
  'delta',
  'reasoning',
  'message',
  'tool',
  'permission',
]);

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
  // Its start slot must not last as long as a compaction.
  'compacting',
]);
const NOTE_LIMIT = 60;
const GAUGE_READ_MS = 30_000;
// How long a pause lets the tool call in progress run.
const PAUSE_TOOL_WAIT_MS = 2 * 60_000;

interface AgentLive extends CompactionState, ProgressState {
  // It has sent something only a model at work sends.
  worked?: boolean;
  turns?: number;
  // The mode asked of the harness; the one it runs comes with its first run event.
  permissionMode: string;
  session: string;
  id: number;
  name: string;
  runner: Runner;
  harness: Harness;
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
  // The last thing it said.
  said?: string;
  context?: ContextGaugeView;
  compactions: number;
  // The gauge predates the last compaction.
  gaugeStale?: boolean;
  // Whether Carnet already answered for the warning since the last compaction.
  warned?: boolean;
  gaugeReadAt?: number;
  gaugeReading?: boolean;
  closing?: Promise<void>;
  // A compaction asked: behind the turn under way, running as a turn of its own, or running with a
  // message to read after it.
  compaction?: 'queued' | 'running' | 'followed' | undefined;
  // At rest, its runner kept for that compaction until this limit.
  resting?: NodeJS.Timeout | undefined;
  // A new conversation that has received nothing: there is none to resume.
  unsent: boolean;
  // A fork's compaction ahead of its first message.
  startCompaction?: boolean;
  // Its conversation, kept off its row until it works on its brief: a start cut before that,
  // the server's included, makes a new one.
  heldRef?: string | undefined;
  // Its last turn was interrupted.
  interrupted?: boolean;
  // Since when it was seen idle, owing its hand-in, and after which turn.
  idle?: { turns: number; since: number } | undefined;
  // Whoever leads its job stopped it, so it is not told.
  untold?: boolean | undefined;
  // A job's orchestrator: it rests between turns.
  lead: boolean;
  // How it started, what its process said of a failure, and whether a turn of it ended.
  how: How;
  // The model itself did something.
  answered?: boolean;
  failure?: string | undefined;
  turned?: boolean;
  // Since the last message it was sent.
  toldFailure?: boolean;
  // Undefined: not known yet whether a failure of its agent is still open.
  recovers?: boolean;
  toldBlock?: boolean;
  // Settles once its process showed a sign of life, or the runner is gone.
  booted: { promise: Promise<void>; resolve: () => void };
  // When this runner started, in milliseconds since the epoch.
  startedAt: number;
  tools: Set<string>;
  // Marked messages its start has still to send.
  toSend?: Input[] | undefined;
  // Marked working for a wake, while no turn of it was under way.
  claimed?: boolean | undefined;
  // Set while it is paused; `toolsDone` ends its wait for the call in progress.
  pausing?: Promise<void> | undefined;
  // The pause is an emergency's: it takes what a hand in left too.
  urgent?: boolean;
  toolsDone?: (() => void) | undefined;
  // A person's pause joined it: nothing waits for the call.
  hurried?: boolean | undefined;
  // Its turn is being cut: what it says of it is not the agent's end.
  cutting?: boolean;
  // Those sent with an id it has not said it read.
  sent: Map<string, Input>;
  // The spec changes a sent message carries, until it is read.
  news: Map<string, SpecNews>;
  // Those of them a pause keeps for the next runner.
  carried?: ReadonlySet<string>;
  // Until the first messages are sent, so none overtakes the brief.
  briefing?: { done: Promise<void>; settle: () => void } | undefined;
  // When it last read a message, and when the one it did something about was read.
  readAt?: string;
  proved?: string | undefined;
  // Its turn failed for a token limit.
  limited?: boolean;
  // The limit its pause is for.
  limit?: TokenLimit;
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
  // Why it has no room, as last said.
  reason?: string | undefined;
  // Why it was paused; it then starts only once the machine is calm.
  paused?: string | undefined;
  // What it held when the machine paused it.
  points?: number | undefined;
  // Out of tokens: kept out of the queue for room until a person starts it.
  limit?: boolean | undefined;
  byHand?: boolean | undefined;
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
  paused?: string | undefined;
  points?: number | undefined;
  limit?: boolean | undefined;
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
  // Once the agent has read it.
  onRead?: (() => void) | undefined;
  // Sent by the server by itself, no person behind it.
  automatic?: boolean;
  // Made again by what restarts the agent: not kept for a later server.
  volatile?: boolean;
  // The session's close count when the message was asked for.
  since?: number | undefined;
  // Its sender was answered before it was sent.
  answered?: boolean | undefined;
  // Set aside by a close, sent ahead of another.
  earlier?: boolean;
}

// An unread message as Carnet keeps it.
interface Kept {
  input: RunnerInput;
  thread?: number | undefined;
  silent?: boolean | undefined;
  // A wake waiting for the turn of a thread.
  held?: boolean | undefined;
  // The plan version it carries.
  plan?: number | undefined;
  // Where the thread turn it opened began.
  opens?: string | undefined;
  // Its sender was answered before it was sent.
  answered?: boolean | undefined;
  // Left by a close of its session.
  aside?: boolean | undefined;
}

interface Row {
  id: string;
  kept: Kept;
  // The session's close count when it was taken to be sent: a close since owns it.
  since: number;
}

// `compact` names the type whose brief a compaction ahead of it takes; no runner sees it.
type Input = RunnerInput & { compact?: string | undefined };

interface Wake extends Input {
  id: string;
}

export interface AgentRunnersOptions {
  store: CarnetStore;
  harness: Harness;
  // Those an agent can also run on, its session keeping `harness`.
  others?: readonly Harness[] | undefined;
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
  // Why a harness cannot run an agent for now.
  unusable: (harness: string) => string | undefined;
  env: NodeJS.ProcessEnv;
  closeTimeoutMs?: number | undefined;
  compactTimeoutMs?: number | undefined;
  room: Room;
  machine: MachineMonitor;
  commands: HeavyCommands;
  // Lets the frozen processes of an agent run again.
  thaw: (agent: number) => void;
  // A human started it: no close limit pauses it again.
  spare: (agent: number) => void;
  // Why an emergency is on; nothing is then started by hand.
  emergency: () => string | undefined;
  pauseToolWaitMs?: number | undefined;
  // The session goes to a terminal: its agents' unread messages wait for its return.
  detaching: (session: string) => boolean;
  // An agent of the session stopped, its main context line queued.
  ended: (agent: Agent, line: number, held?: boolean) => void;
  // Its runner is gone.
  stopped: (session: string, agent: number) => void;
  // An orchestrator's turn ended well, or failed.
  leadTurnEnded: (carnet: Carnet, agent: Agent) => void;
  leadFailed: (agent: Agent) => void;
  // Its turn was cut by a token limit, which is no failure of it.
  leadCut: (id: number) => void;
  limits: TokenLimits;
  // A turn of an agent failed for a token limit.
  limitHit: (limit: TokenLimit) => void;
  leadLaunch: (id: number) => Promise<void>;
  // Runs a start of an orchestrator through its slots.
  leadSlot: (id: number, run: () => Promise<void>) => Promise<void>;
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

export function refuseFocus(harness: Harness, focus: string | undefined): void {
  if (focus && harness.capabilities.compactFocus === false) {
    throw new ProtocolError(
      ERROR_CODES.NOT_SUPPORTED,
      `The ${harness.id} harness takes no compaction focus`,
    );
  }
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
    // Stopped for a person to lift: a close of the session does not change why.
    else if (agent.role === 'orchestrator' && leadStays(agent)) continue;
    else if (pausedOnRequest(agent)) continue;
    else {
      const { stopped, deferred } = agent;
      if (cause === SESSION_CLOSED_CAUSE && stopped?.kind === 'down' && stopped.cause !== cause) {
        // A deferred one was never told: it no longer starts by itself.
        if (deferred) carnet.agents.clearStop(agent.id);
        else carnet.agents.recause(agent.id, cause);
      }
      if (deferred && !keepDeferred) carnet.agents.setDeferred(agent.id, false);
      if (agent.role === 'orchestrator') moveLead(carnet, agent.id, { to: 'close', cause });
      else carnet.agents.markStopped(agent.id, { kind: 'down', cause });
      continue;
    }
    if (agent.deferred && !keepDeferred) carnet.agents.setDeferred(agent.id, false);
  }
  return ended;
}

function atTask({ status, pendingStatus }: Pick<Agent, 'status' | 'pendingStatus'>): boolean {
  return !pendingStatus && (status === 'running' || status === 'discussing');
}

// Nothing tells its sender that it was not read.
function owed({ silent, answered }: Kept): boolean {
  return !!silent || !!answered;
}

function closedDown({ role, stopped }: Agent): boolean {
  return (
    role !== 'orchestrator' && stopped?.kind === 'down' && stopped.cause === SESSION_CLOSED_CAUSE
  );
}

const PAUSED_OPENING = 'You were paused';
const ENDED_TEXT =
  'What you had left running was ended for the computer, such as background commands or a dev server: start again what you need.';

// A command of a tool cut short may have left a file half written.
function resumeText(cause: string, cut: boolean, asked: string | undefined): string {
  const half = cut
    ? ' A tool call was cut: check the files you were changing before you go on.'
    : '';
  const then =
    asked === undefined
      ? ''
      : `\n\nYou were answering this message of a thread, answer it now:\n\n${asked}`;
  let why = ` because the computer was reaching its limits (${cause})`;
  if (cause.startsWith(OUT_OF_TOKENS)) why = ` because the account was ${cause}`;
  else if (cause === PAUSED_ON_REQUEST) why = '';
  return `${PAUSED_OPENING}${why}, and can now go on with your task. What you had left running, such as background commands or a dev server, was ended: start again what you need.${half}${then}`;
}

// The agents of the sessions this server drives: one runner per agent while it works.
export class AgentRunners {
  private readonly live = new Map<number, AgentLive>();
  // Orchestrators a message of the user reached since their last turn ended.
  private readonly heard = new Set<number>();
  // Forks launched while their main was in a turn: they start from the whole turn once it ends.
  // The deferred flag is on the agent row.
  private readonly deferred = new Map<number, { session: string; messages: RunnerInput[] }>();
  // The thread an agent's turn answers, until that turn ends.
  private readonly threads = new Map<number, number>();
  // Orchestrators the user wrote to, until a turn of theirs ends.
  private readonly awaited = new Set<number>();
  // Where the turn of that thread began, to take it back if its message never reaches the agent.
  private readonly turns = new Map<number, string>();
  // The last message of that thread, as sent to the agent.
  private readonly asked = new Map<number, string>();
  // Wakes held while that turn runs, so they do not join it.
  private readonly held = new Map<number, { session: string; messages: Wake[] }>();
  // Kept messages this server already has in hand, as `agent:id`.
  private readonly inHand = new Set<string>();
  // What a resume waits for, so that an unread message is not sent by both.
  private readonly recovering = new Map<number, Promise<void>>();
  // Left by an earlier run: a send that fails keeps them.
  private readonly recovered = new Set<string>();
  // Those that wait for the end of the turn under way.
  private readonly later = new Map<number, Row[]>();
  // How often a stop was asked of each.
  private readonly pausesAsked = new Map<number, number>();
  // The sessions whose agents are being closed.
  private readonly ending = new Set<string>();
  // Until what a close set aside for an agent, and the message that took it, are sent.
  private readonly catchingUp = new Map<number, Promise<void>>();
  // The pauses by hand not over yet.
  private readonly pauses = new Map<number, Promise<void>>();
  private readonly delivering = new Set<number>();
  // Commands of an earlier server that ended before their agent was back.
  private readonly endedAway = new Map<number, EndedCommand[]>();
  private readonly starting = new Map<number, Promise<void>>();
  private readonly closingSessions = new Map<string, Promise<void>>();
  // How often each was closed: what waited through a close must not reopen it.
  private readonly closes = new Map<string, number>();
  // Outlives the runner; null when the transcript had none.
  private readonly lastTokens = new Map<number, number | null>();
  // Sent behind a compaction to a process that died before reading it: the next start sends it.
  private readonly cutOff = new Map<number, Input[]>();
  // Compacted, and still to be told what its harness does not give again.
  private readonly restate = new Set<number>();
  private readonly lastEffort = new Map<number, string>();
  private stopCause = SESSION_CLOSED_CAUSE;
  private stopping = false;
  private readonly queued = new Map<number, Queued>();
  // Out of the queue, their start under way.
  private readonly dequeued = new Set<number>();
  // Given room, until their start reads it.
  private readonly admitted = new Set<number>();

  // Being put in place of one a limit holds.
  private readonly replacing = new Set<number>();
  // Waited for like the others, until the next server tries again.
  private readonly unreplaced = new Set<number>();

  private harnessOf(id: string | null | undefined): Harness {
    return this.options.others?.find((harness) => harness.id === id) ?? this.options.harness;
  }

  private historyOf(agent: Agent): HistoryReader {
    const { harness, history } = this.options;
    const own = this.harnessOf(agent.harness);
    const known = !agent.harness || own.id === agent.harness;
    return historyReader(known ? own : undefined, harness, history);
  }

  // The limit that keeps this one from starting now.
  private limitOn({ model, harness }: Agent, besides?: number): TokenLimit | undefined {
    return this.options.limits.blocking(model, besides, harness ?? this.options.harness.id);
  }

  constructor(private readonly options: AgentRunnersOptions) {
    // An orchestrator takes no room: asking it must not change what there is to share.
    options.room.running = () =>
      [...this.live.values()]
        .filter((live) => !live.lead)
        .map(({ id, session, name }) => ({ id, session, name, level: this.levelOf(id) }));
    options.room.idle = () => this.waitingForHuman();
  }

  private noteInterrupted(id: number): void {
    try {
      const { carnet, agent } = this.locate(id);
      if (agent.status !== 'running' || agent.pendingStatus) return;
      const input = { status: agent.status, note: INTERRUPTED_NOTE };
      carnet.agents.update(agent.session, agent.name, input);
    } catch (error) {
      this.options.log(`agent ${id} interrupt not noted: ${(error as Error).message}`);
    }
  }

  // Sent something to work on, it is no longer stopped.
  private liftInterrupt(live: AgentLive, { text }: RunnerInput): void {
    if (live.lead || slashName(text) === 'compact') return;
    live.interrupted = false;
    try {
      const { carnet, agent } = this.locate(live.id);
      if (agent.status !== 'running' || agent.note !== INTERRUPTED_NOTE) return;
      carnet.agents.update(agent.session, agent.name, { status: agent.status, note: null });
    } catch (error) {
      this.options.log(`agent ${live.name} interrupt not lifted: ${(error as Error).message}`);
    }
  }

  // The agent, while nothing but a message would move it.
  private stalled(live: AgentLive): Agent | undefined {
    const { id } = live;
    if (live.lead || live.activity !== 'idle' || !live.turned || live.interrupted) return;
    if (live.closing || live.briefing || live.resting || live.compaction) return;
    if (this.held.has(id) || this.queued.has(id) || this.threads.has(id)) return;
    if (this.options.permissions.of(live.session, live.name).length > 0) return;
    if (this.commanding(live)) return;
    const agent = this.options.store.workspace(null).agents.byId(id);
    if (agent?.status !== 'running' || agent.pendingStatus || agent.stopped) return;
    return agent;
  }

  /** Marks down the agents idle too long without a hand-in, and tells who leads them. */
  async idleDue({ quietMs, busyMs }: IdleDelays = IDLE_DELAYS): Promise<void> {
    for (const live of this.live.values()) {
      if (!this.stalled(live)) {
        live.idle = undefined;
        continue;
      }
      const turns = live.turns ?? 0;
      if (live.idle?.turns !== turns) live.idle = { turns, since: Date.now() };
      const { since } = live.idle;
      if (Date.now() - since < quietMs) continue;
      if (Date.now() - since < busyMs && (await this.processesOf(live.id)).length > 0) continue;
      // It may have moved while the processes were read.
      const agent = this.stalled(live);
      if (!agent || this.stopping || live.idle?.since !== since) continue;
      try {
        const carnet = this.options.store.forSession(agent.session);
        // A failed turn is told already: its own error stays the cause.
        const told = live.toldFailure;
        const cause = told ? shortNote(live.failure ?? 'its turn failed') : IDLE_CAUSE;
        carnet.agents.markStopped(agent.id, { kind: 'down', cause });
        this.options.log(`agent ${agent.name} of ${agent.session} down: ${cause}`);
        if (told) carnet.mainContext.dropDown(agent.session, agent.id);
        else this.failed(agent, cause);
        await this.stop(agent.id);
      } catch (error) {
        this.options.log(`agent ${agent.name} idle not told: ${(error as Error).message}`);
      }
    }
  }

  // A heavy command of its own waits or runs: its end moves it.
  private commanding({ session, id }: AgentLive): boolean {
    return this.options.commands.busy({ session, agent: id });
  }

  /** Tells an agent that a heavy command it left in the background ended. */
  commandEnded(id: number, command: EndedCommand): void {
    const live = this.live.get(id);
    if (!live || live.closing) {
      if (command.recovered) this.endedAway.set(id, [...(this.endedAway.get(id) ?? []), command]);
      return;
    }
    // One stopped stays so.
    if (live.interrupted) return;
    // One that a call still waits for ends with that call.
    const told = live.harness.capabilities.tellsCommandEnd || live.tools.size > 0;
    if (told && !command.recovered) return;
    void this.send(id, commandEndedText(command), { silent: true, automatic: true }).catch(
      (error: Error) => this.options.log(`agent ${live.name} not told: ${error.message}`),
    );
  }

  // Their turn ended with no hand-in: nothing moves them but a message.
  private waitingForHuman(): { id: number; name: string }[] {
    return [...this.live.values()]
      .filter((live) => live.activity === 'idle' && live.turned && !live.closing && !live.briefing)
      .filter((live) => !this.commanding(live))
      .filter((live) => {
        const agent = this.options.store.workspace(null).agents.byId(live.id);
        return agent?.status === 'running' && !agent.pendingStatus;
      })
      .map(({ id, name }) => ({ id, name }));
  }

  get waitingForRoom(): number {
    return this.waiting().length;
  }

  // One paused by a person waits for no room, and starts nothing by itself.
  private waiting(): Queued[] {
    return [...this.queued.values()].filter(({ paused }) => paused !== PAUSED_ON_REQUEST);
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
      [...this.live.values(), ...this.deferred.values(), ...this.waiting()].map(
        (runner) => runner.session,
      ),
    );
  }

  info(): RunnerInfo[] {
    return [...this.live.values()].map((live) => ({
      session: live.session,
      agent: live.name,
      harness: live.harness.id,
      activity: live.activity,
      permissions: this.options.permissions.of(live.session, live.name),
      ...(live.context ? { context: live.context } : {}),
      compact: live.harness.capabilities.compact && typeof live.runner.compact === 'function',
      images: live.harness.capabilities.images,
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
    const own = agent.harness && agent.harness !== main.harness ? undefined : contextFiles(main);
    const { files, transcript } = this.agentTranscript(carnet, agent, ref, own);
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
    const news = this.specNewsOf(live);
    news?.told();
    const restated = this.takeRestate(live);
    const now = Date.now();
    if (!live.gaugeReading && now - (live.gaugeReadAt ?? -Infinity) >= GAUGE_READ_MS) {
      live.gaugeReading = true;
      live.gaugeReadAt = now;
      void this.refresh(id).finally(() => (live.gaugeReading = false));
    }
    return [restated, warning, news?.text].filter(Boolean).join('\n\n') || undefined;
  }

  private specNewsOf(live: AgentLive): SpecNews | undefined {
    try {
      const { carnet, agent } = this.locate(live.id);
      // Its hand-in is done: the turn is ending.
      if (agent.pendingStatus) return undefined;
      return specNews(carnet, agent.session, agent.name);
    } catch (error) {
      this.options.log(`agent ${live.name} spec changes not told: ${(error as Error).message}`);
      return undefined;
    }
  }

  private unsay(live: AgentLive, messageId: string): void {
    try {
      live.news.get(messageId)?.untold();
    } catch (error) {
      this.options.log(`agent ${live.name} spec changes not untold: ${(error as Error).message}`);
    }
    live.news.delete(messageId);
  }

  private warning(live: AgentLive): string | undefined {
    const gauge = live.context;
    const compactAt = gauge?.compactAt;
    if (
      live.warned ||
      live.gaugeStale ||
      gauge === undefined ||
      compactAt === undefined ||
      !pastCompactAtShare(gauge.tokens, compactAt)
    ) {
      return undefined;
    }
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
      .filter((live) => live.session === session && !live.closing && !live.resting)
      .map((live) => live.id);
  }

  workingHarnesses(session: string): Harness[] {
    return this.working(session).map((id) => this.live.get(id)!.harness);
  }

  private locate(id: number): { carnet: Carnet; agent: Agent } {
    const found = this.options.store.workspace(null).agents.byId(id);
    if (!found) throw new RucherError('AGENT_NOT_FOUND', `No agent ${id}`);
    const carnet = this.options.store.forSession(found.session);
    return { carnet, agent: carnet.agents.byId(id) ?? found };
  }

  private canFork(main: Session): boolean {
    const harness = this.harnessOf(main.harness);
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
          // It did not start: nothing starts it later.
          if (agent.deferred) carnet.agents.setDeferred(id, false);
          this.failStarts(carnet, id, note);
          this.markDown(carnet, id, note);
          this.options.changed();
          this.failed(agent, `${failure}: ${message}`);
        }
      } catch (note) {
        this.options.log(`agent ${id} note not set: ${(note as Error).message}`);
      }
    }
  }

  private persist(id: number, messageId: string, kept: Kept, replaces: string[] = []): void {
    this.inHand.add(`${id}:${messageId}`);
    try {
      this.locate(id).carnet.agents.keepMessage(id, messageId, kept, replaces);
    } catch (error) {
      this.options.log(`agent ${id} message not kept: ${(error as Error).message}`);
    }
  }

  private forget(id: number, messageId: string): void {
    this.inHand.delete(`${id}:${messageId}`);
    this.recovered.delete(`${id}:${messageId}`);
    try {
      this.locate(id).carnet.agents.dropMessage(id, messageId);
    } catch (error) {
      this.options.log(`agent ${id} message not forgotten: ${(error as Error).message}`);
    }
  }

  /** What an agent at work is owed outlives a close of its session. */
  outlives({ session, status, pendingStatus }: Agent): boolean {
    if (this.keeps(session)) return false;
    if (!this.ending.has(session) && !this.options.closing(session)) return false;
    return atTask({ status, pendingStatus });
  }

  // Left for the agent's resume, and shown as queued.
  private setAside(agent: Agent, id: string, kept: Kept): void {
    const aside = { ...kept, aside: true };
    this.persist(agent.id, id, aside);
    this.inHand.delete(`${agent.id}:${id}`);
    this.recovered.delete(`${agent.id}:${id}`);
    this.showAway(agent, [{ id, kept: aside }]);
  }

  /** Whether what its agents have not read waits for a later server, or for the session. */
  keeps(session: string): boolean {
    return this.stopping || this.options.detaching(session);
  }

  keepsUnread(session: string, name: string, messageId: string): boolean {
    if (this.keeps(session)) return true;
    const carnet = this.options.store.forSession(session);
    const agent = carnet.agents.get(session, name);
    if (!agent || !this.outlives(agent)) return false;
    return carnet.agents
      .keptMessages()
      .some((row) => row.id === messageId && owed(row.entry as Kept));
  }

  settled(session: string, name: string, messageId: string, unread: boolean): void {
    const agent = this.options.store.forSession(session).agents.get(session, name);
    if (!agent) return;
    if (unread) this.giveUp(agent.id, messageId);
    else this.forget(agent.id, messageId);
  }

  // It did not reach the agent. One left by an earlier run waits for the next chance.
  private giveUp(id: number, messageId: string): void {
    // The next start sends it.
    if (this.cutOff.get(id)?.some((input) => input.id === messageId)) return;
    if (this.recovered.has(`${id}:${messageId}`)) this.inHand.delete(`${id}:${messageId}`);
    else this.forget(id, messageId);
  }

  // Nothing here holds its kept messages any more.
  private letGo(id: number): void {
    for (const keys of [this.inHand, this.recovered]) {
      for (const key of keys) if (key.startsWith(`${id}:`)) keys.delete(key);
    }
    this.later.delete(id);
  }

  private forgetAll(carnet: Carnet, id: number): void {
    this.letGo(id);
    try {
      carnet.agents.dropMessages(id);
    } catch (error) {
      this.options.log(`agent ${id} messages not forgotten: ${(error as Error).message}`);
    }
  }

  /** Sends what agents have not read and nothing here holds: after a restart, or a detach. */
  recover(session?: string, agent?: number, byHand = false): void {
    const agents = new Map<number, Row[]>();
    for (const row of this.options.store.workspace(null).agents.keptMessages()) {
      if (session !== undefined && row.session !== session) continue;
      if (agent !== undefined && row.agentId !== agent) continue;
      const key = `${row.agentId}:${row.id}`;
      if (this.inHand.has(key)) continue;
      this.inHand.add(key);
      const rows = agents.get(row.agentId) ?? [];
      const since = this.closeCount(row.session);
      rows.push({ id: row.id, kept: row.entry as Kept, since });
      agents.set(row.agentId, rows);
    }
    for (const [id, rows] of agents) {
      const recovery = this.recoverAgent(id, rows, byHand)
        .catch((error: unknown) => {
          this.options.log(`agent ${id} unread messages not sent: ${(error as Error).message}`);
        })
        .finally(() => {
          if (this.recovering.get(id) === recovery) this.recovering.delete(id);
        });
      this.recovering.set(id, recovery);
    }
  }

  private async recoverAgent(id: number, rows: Row[], byHand: boolean): Promise<void> {
    const release = () => rows.forEach((row) => this.inHand.delete(`${id}:${row.id}`));
    const { carnet, agent } = this.locate(id);
    const { archivedAt } = carnet.sessions.require(agent.session);
    if (agent.status === 'closed' || archivedAt) return this.forgetAll(carnet, id);
    // Kept until the server may run it: a terminal holds it, or it belongs to copied data.
    if (!runsAgents(carnet, agent.session) || copyRefusal(carnet, agent)) return release();
    if (agent.role === 'orchestrator') {
      // Its messages are shown as queued while a token limit keeps it from reading them.
      const held = leadState(agent) === 'held';
      if (leadStays(agent) && !held) return release();
      if (held || (!byHand && this.limitOn(agent))) {
        this.showAway(agent, rows);
        return release();
      }
    }
    const read = await this.transcriptIds(carnet, agent);
    if (this.stopping || rows.some((row) => row.since !== this.closeCount(agent.session))) return;
    let unread = rows.filter((row) => {
      if (!read.has(row.id)) return true;
      const { input, plan } = row.kept;
      noteRoundRead(carnet, id, input.text);
      if (plan !== undefined) this.planRead(carnet, agent, plan);
      this.forget(id, row.id);
      return false;
    });
    // What a close of its session set aside waits for its resume.
    const waits = !byHand && closedDown(agent) ? unread.filter((row) => row.kept.aside) : [];
    if (waits.length > 0) {
      this.showAway(agent, waits);
      for (const row of waits) this.inHand.delete(`${id}:${row.id}`);
      unread = unread.filter((row) => !waits.includes(row));
    }
    if (unread.length === 0) return;
    // A start cut before the agent got to work left no conversation: it is briefed again.
    if (read.size === 0 && agent.harnessRef && !carnet.events.hasAgentEvent(id, 'launched')) {
      carnet.agents.setHarnessRef(id, null);
    }
    for (const row of unread) this.recovered.add(`${id}:${row.id}`);
    await this.replay(id, this.ordered(carnet, agent, unread));
  }

  private showAway({ session, name }: Agent, rows: Pick<Row, 'id' | 'kept'>[]): void {
    const conversation = { session, agent: name };
    for (const { id, kept } of rows) {
      const { input, thread, silent } = kept;
      if (silent || this.options.outbox.isAway(conversation, id)) continue;
      const at = new Date().toISOString();
      const message = { messageId: id, text: shownText(input), ...imageCount(input), at };
      this.options.outbox.add({ ...conversation, thread, ...message }, true);
    }
    this.options.outbox.setAway(conversation);
  }

  // Threads first, as what waited behind their turn still does. A resume puts an unread round or
  // promotion ahead of what it sends: the parts kept of it go first, as that one message.
  private ordered(carnet: Carnet, agent: Agent, rows: Row[]): Row[] {
    const untold = untoldPromotion(carnet, agent);
    const parts = rows.filter(
      ({ kept }) => kept.silent && kept.thread === undefined && untold?.includes(kept.input.text),
    );
    const others = rows.filter((row) => !parts.includes(row));
    const sorted = [
      ...others.filter((row) => row.kept.thread !== undefined),
      ...others.filter((row) => row.kept.thread === undefined),
    ];
    const [first, ...rest] = parts;
    if (!first || !untold) return sorted;
    // The text that resumes a paused agent carries it.
    if (this.queued.get(agent.id)?.cut !== undefined) {
      for (const part of parts) this.forget(agent.id, part.id);
      return sorted;
    }
    const kept = { input: { ...first.kept.input, text: untold }, silent: true };
    this.persist(
      agent.id,
      first.id,
      kept,
      rest.map((row) => row.id),
    );
    return [{ ...first, kept }, ...sorted];
  }

  private async replay(id: number, rows: Row[]): Promise<void> {
    const postpone = (row: Row) => this.later.set(id, [...(this.later.get(id) ?? []), row]);
    for (const row of rows) {
      if (this.stopping) return;
      const { input, thread, silent, opens, answered } = row.kept;
      const { since } = row;
      const closed = () => this.closeCount(this.locate(id).agent.session) !== since;
      if (closed()) continue;
      const answering = this.threads.get(id);
      if (answering !== undefined && answering !== thread) {
        postpone(row);
        continue;
      }
      await this.guarded(id, 'did not resume', async () => {
        if (closed()) return;
        const { carnet, agent } = this.locate(id);
        const open = thread === undefined ? undefined : carnet.discussions.byId(thread);
        try {
          if (open && open.settledAt === null) {
            // Its turn never had it: the thread opens again, with all its opening says.
            if (opens !== undefined && answering === undefined) {
              carnet.discussions.undoTurn(open.id, opens);
            }
            const again = carnet.discussions.byId(open.id)!;
            // Still owed to whoever was answered for it.
            const accepted = answered ? () => {} : undefined;
            await this.sendThread(carnet, agent, again, input, accepted, since);
          } else await this.send(id, input, { silent: silent === true, answered, since });
        } catch (error) {
          if (closed()) return;
          if ((error as RucherError).code === 'THREAD_BUSY') return void postpone(row);
          this.giveUp(id, row.id);
          throw error;
        }
      });
    }
  }

  private sendLater(id: number): boolean {
    const rows = this.later.get(id);
    if (!rows) return false;
    this.later.delete(id);
    void this.replay(id, rows).catch((error: unknown) => {
      this.options.log(`agent ${id} unread messages not sent: ${(error as Error).message}`);
    });
    return true;
  }

  private async transcriptIds(carnet: Carnet, agent: Agent): Promise<Set<string>> {
    if (!agent.harnessRef) return new Set();
    try {
      const { cwd } = agentFence(carnet, agent);
      const page = await this.historyOf(agent)(agent.harnessRef, cwd, { limit: HISTORY_MAX });
      return new Set(page.messages.map((message) => message.id));
    } catch (error) {
      this.options.log(`agent ${agent.name} transcript not read: ${(error as Error).message}`);
      return new Set();
    }
  }

  // For a start that broke: one somebody stopped corrects no line.
  private failStarts(carnet: Carnet, id: number, cause: string): void {
    const agent = carnet.agents.byId(id);
    if (!agent || agent.status === 'closed' || agent.stopped) return;
    if (this.deferred.has(id) || this.queued.has(id)) return;
    carnet.agentLines.failStarts(agent.session, agent.name, cause);
  }

  private markDown(carnet: Carnet, id: number, cause: string): void {
    if (this.live.has(id) || this.deferred.has(id) || this.queued.has(id)) return;
    if (carnet.agents.byId(id)?.role === 'orchestrator') {
      moveLead(carnet, id, { to: 'close', cause });
    } else carnet.agents.markStopped(id, { kind: 'down', cause });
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
    options: { refusal?: (() => string | undefined) | undefined; force?: boolean } = {},
  ): Promise<Resumed> {
    const { agent } = this.locate(id);
    const wasDown = closedDown(agent);
    const resumed = await this.continueStopped(id, cut, options);
    // What a close of its session set aside follows.
    if (wasDown && (!resumed.reason || resumed.waiting)) this.recover(agent.session, id, true);
    return resumed;
  }

  private async continueStopped(
    id: number,
    cut: () => string,
    {
      refusal,
      force = false,
    }: { refusal?: (() => string | undefined) | undefined; force?: boolean },
  ): Promise<Resumed> {
    const { session } = this.locate(id).agent;
    const closes = this.closeCount(session);
    const recovery = this.recovering.get(id);
    if (recovery) await recovery;
    for (let under; (under = this.underWay(id));) await under;
    // A close of its session took its place in the queue.
    if (!this.live.has(id) && !this.queued.has(id) && pausedOnRequest(this.locate(id).agent)) {
      this.holdOnRequest(id);
    }
    // Held for a token limit, it may have handed in or be in a thread.
    const parked = this.queued.get(id);
    if (parked?.limit) return this.unpark(id, parked, cut, force);
    const check = () => {
      if (this.stopping) return STOPPING_REASON;
      if (this.closeCount(session) !== closes) return SESSION_CLOSED_REASON;
      const refused = refusal?.();
      if (refused !== undefined) return refused;
      const { carnet, agent } = this.locate(id);
      if (carnet.sessions.require(agent.session).archivedAt) return ARCHIVED_REASON;
      if (agent.status === 'closed') return 'it is closed';
      if (agent.status !== 'running' || agent.pendingStatus) return 'it is not stopped';
      const live = this.live.get(id);
      if (live && (live.activity !== 'idle' || live.briefing || !live.interrupted))
        return ALREADY_RUNNING;
      return this.deferred.has(id) ? DEFERRED_REASON : undefined;
    };
    const refused = check();
    if (refused !== undefined) return { reason: refused };
    // Nothing to tell it: it is woken with what it missed.
    const { carnet, agent } = this.locate(id);
    if (agent.role === 'orchestrator') {
      // As for any resume, its session opens.
      this.options.openMain(carnet.sessions.require(agent.session));
      if (leadState(agent) === 'held') this.wakeHeld(id);
      else moveLead(carnet, id, { to: 'resume' }, (other) => this.comingBack(other));
      this.options.limits.release(`agent:${id}`);
      this.options.changed();
      return {};
    }
    // Paused with its runner up: it goes on there, never in a second one.
    if (this.live.has(id)) {
      await this.forward(id, { text: cut() });
      return {};
    }
    if (force) return this.force(id, cut());
    const held = this.queued.get(id);
    if (held) {
      return { reason: this.locate(id).agent.note ?? 'waiting for room', waiting: true };
    }
    return new Promise<Resumed>((resolve) => {
      // Told now: the cause of its stop is cleared once it waits.
      const queued = { cut: cut(), boot: true, byHand: true, refusal: check, settle: resolve };
      this.hold(this.locate(id).agent, queued);
    });
  }

  // A person starts one kept for a token limit: it now only waits for room.
  private unpark(id: number, held: Queued, cut: () => string, force: boolean): Promise<Resumed> {
    const { agent } = this.locate(id);
    // One never started has no conversation to go on with, one that handed in no task.
    const atTask = agent.status === 'running' && !agent.pendingStatus;
    if (agent.harnessRef && (atTask || held.messages.length === 0)) {
      held.cut ??=
        held.paused === PAUSED_ON_REQUEST ? resumeText(PAUSED_ON_REQUEST, false, undefined) : cut();
    }
    // Refused before the pause is lifted: it would be left neither paused nor started.
    const brake = force ? this.options.emergency() : undefined;
    if (brake) return Promise.resolve({ reason: emergencyRefusal(brake) });
    this.unmark(id, held);
    held.refusal = this.gone(id, this.closeCount(agent.session));
    if (force) return this.force(id, held.cut ?? '');
    this.options.limits.release(`agent:${id}`);
    held.limit = undefined;
    held.paused = undefined;
    held.byHand = true;
    held.told = false;
    return new Promise<Resumed>((resolve) => {
      held.settle = resolve;
      this.ask(id, held);
    });
  }

  private async force(id: number, cut: string): Promise<Resumed> {
    const brake = this.options.emergency();
    if (brake) return { reason: emergencyRefusal(brake) };
    const { agent } = this.locate(id);
    const held = this.queued.get(id);
    // One not yet told it waits only waits for a boot slot.
    const hasRoom =
      held && held.paused === undefined && !held.limit
        ? !held.told
        : this.options.room.fits(agent.level, agent.id);
    this.options.spare(id);
    held?.settle?.({});
    let result: Resumed = {};
    const queued = held ?? this.queuedFor(agent, { cut });
    queued.settle = (settled) => (result = settled);
    queued.limit = undefined;
    queued.byHand = true;
    this.queued.set(id, queued);
    this.options.room.drop(String(id), 'forced');
    this.unmark(id, queued);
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
    this.ask(id, entry, { later });
    if (entry.messages.length > 0) this.keep(id);
  }

  private ask(id: number, entry: Queued, { later = false } = {}): void {
    const byHand = this.pauses.has(id) && !this.handedIn(id);
    if (byHand || entry.paused === PAUSED_ON_REQUEST) return void this.holdOnRequest(id, entry);
    if (!entry.byHand) {
      const agent = this.agentOf(id);
      const limit = agent && this.limitOn(agent);
      if (limit || entry.limit) return this.park(id, entry, limit);
    }
    this.options.room.request(
      {
        key: String(id),
        owner: { session: entry.session, agent: id },
        level: () => this.levelOf(id),
        points: entry.points,
        since: entry.since,
        boot: entry.boot,
        paused: entry.paused !== undefined,
        start: () => this.startQueued(id),
        held: (reason) => this.heldBack(id, reason),
      },
      { later },
    );
  }

  private agentOf(id: number): Agent | undefined {
    return this.options.store.workspace(null).agents.byId(id);
  }

  private modelOf(id: number): string | null | undefined {
    return this.agentOf(id)?.model;
  }

  // Out of the queue for room, which it would block, until a person starts it.
  private park(id: number, entry: Queued, limit: TokenLimit | undefined): void {
    if (entry.paused === PAUSED_ON_REQUEST) return void this.holdOnRequest(id, entry);
    this.options.room.drop(String(id));
    if (limit && this.options.limits.leftAlone(`agent:${id}`, limit)) limit = undefined;
    const known = entry.limit === true;
    entry.limit = true;
    entry.told = true;
    // Only an entry a stop holds keeps it: a token limit clears it.
    const paused = limit ? undefined : entry.paused;
    let cause = limit ? this.options.limits.cause(limit) : (paused ?? OUT_OF_TOKENS);
    try {
      const { carnet, agent } = this.locate(id);
      if (!limit) cause = paused ?? agent.stopped?.cause ?? OUT_OF_TOKENS;
      if (limit) entry.paused = undefined;
      entry.reason = cause;
      // Put back by a restart, it has its mark and note.
      if (!known || limit || !agent.note?.startsWith(PAUSED_NOTE)) {
        if (agent.status === 'running') {
          carnet.agents.markStopped(id, { kind: 'paused', cause });
          carnet.agents.waitForRoom(id);
        }
        carnet.agents.moveStatus(id, agent.status, shortNote(`${PAUSED_NOTE}: ${cause}`));
      }
      if (limit) this.options.limits.hold(`agent:${id}`, agent.session, limit);
      this.keep(id);
    } catch (error) {
      this.options.log(`agent ${id} not held: ${(error as Error).message}`);
    }
    entry.settle?.({ reason: `${PAUSED_NOTE}: ${cause}`, waiting: true });
    entry.settle = undefined;
    this.options.changed();
  }

  /** Pauses what runs or waits on the models a limit covers. */
  pauseForLimit(limit: TokenLimit): void {
    const { limits } = this.options;
    const cause = limits.cause(limit);
    for (const live of this.live.values()) {
      // A refused one is paused whatever its recorded model says.
      if (live.closing) continue;
      if (live.harness.id !== limit.harness) continue;
      if (!live.limited && !limits.covers(limit, this.modelOf(live.id))) continue;
      const atWork =
        live.limited ||
        live.activity !== 'idle' ||
        live.briefing !== undefined ||
        this.options.outbox.unread({ session: live.session, agent: live.name });
      if (!atWork) continue;
      // An orchestrator is only cut: what woke it waits in Carnet.
      if (live.lead) {
        live.cutting = true;
        limits.joined(limit, live.session);
        this.holdLead(live.id, limit);
        this.options.leadCut(live.id);
        // What it has not read stays in Carnet, to be sent again.
        for (const id of live.sent.keys()) this.recovered.add(`${live.id}:${id}`);
        const conversation = { session: live.session, agent: live.name };
        for (const id of this.options.outbox.setAway(conversation)) {
          this.inHand.delete(`${live.id}:${id}`);
        }
        void this.stop(live.id);
      } else void this.pause(live.id, cause, false, limit);
    }
    for (const [id, entry] of this.queued) {
      const agent = this.agentOf(id);
      const harness = agent?.harness ?? this.options.harness.id;
      if (entry.byHand || harness !== limit.harness) continue;
      if (!limits.covers(limit, agent?.model)) continue;
      this.park(id, entry, limit);
    }
  }

  private holdLead(id: number, limit: TokenLimit): void {
    try {
      const { carnet, agent } = this.locate(id);
      if (leadStays(agent) && leadState(agent) !== 'held') return;
      if (this.options.limits.leftAlone(`agent:${id}`, limit)) return;
      this.options.limits.hold(`agent:${id}`, agent.session, limit);
      const cause = this.options.limits.cause(limit);
      if (agent.stopped) carnet.agents.recause(id, cause);
      else carnet.agents.markStopped(id, { kind: 'paused', cause });
      carnet.agents.moveStatus(id, agent.status, shortNote(`${PAUSED_NOTE}: ${cause}`));
    } catch (error) {
      this.options.log(`orchestrator ${id} not held: ${(error as Error).message}`);
    }
  }

  // Lifts the hold and tells it to go on; what it has not read follows.
  private wakeHeld(id: number): boolean {
    const { carnet, agent } = this.locate(id);
    const { archivedAt } = carnet.sessions.require(agent.session);
    if (archivedAt || !runsAgents(carnet, agent.session)) return false;
    this.dequeued.add(id);
    const run = async () => {
      // A stop may have come while it waited for its slot.
      if (leadState(this.locate(id).agent) !== 'held') return;
      if (this.options.limits.isClosed(`agent:${id}`)) return;
      this.options.openMain(carnet.sessions.require(agent.session));
      const text = resumeText(OUT_OF_TOKENS, false, undefined);
      await this.send(id, { id: randomUUID(), text }, { silent: true, volatile: true });
    };
    void this.options
      .leadSlot(id, run)
      .catch((error: unknown) => {
        this.options.log(`orchestrator ${agent.name} not resumed: ${(error as Error).message}`);
        this.options.limits.release(`agent:${id}`);
        this.options.leadFailed(agent);
      })
      .finally(() => this.dequeued.delete(id));
    return true;
  }

  /** Lets one a limit holds go on, unless another limit holds it too. */
  goOnHeld(id: number, limit: number, trial: boolean): Started {
    const agent = this.options.store.workspace(null).agents.byId(id);
    if (!agent) return 'gone';
    const lead = agent.role === 'orchestrator';
    const entry = this.queued.get(id);
    if (entry?.paused === PAUSED_ON_REQUEST) return 'gone';
    // Already on its way through its slots.
    if (lead && this.dequeued.has(id)) return 'later';
    if (lead ? leadState(agent) !== 'held' : !entry?.limit) {
      // Its pause may still be under way.
      return this.live.get(id)?.pausing ? 'later' : 'gone';
    }
    if (this.limitOn(agent, limit)) return 'later';
    if (lead) return this.wakeHeld(id) ? 'started' : 'gone';
    this.letGoOn(id, entry!, trial);
    return 'started';
  }

  /** Whether a new agent is to take its place under this limit, or is doing so. */
  replaceable(id: number, limit: TokenLimit): boolean {
    if (this.replacing.has(id)) return true;
    const agent = this.agentOf(id);
    if (!agent || agent.status === 'closed' || this.unreplaced.has(id)) return false;
    if (pausedOnRequest(agent)) return false;
    const { carnet } = this.locate(id);
    // One put there for this limit goes on by itself until it has started once.
    if (carnet.agents.takeover(id)?.limit === limit.id) return agent.harnessRef === null;
    // Handed in and asked nothing since, it only waits.
    return askedSince(carnet, agent) && 'run' in substituteFor(carnet, limit, agent);
  }

  /** Puts a new agent in its place, then lets that one go on. */
  substitute(id: number, limit: TokenLimit): 'replacing' | 'no' {
    if (this.replacing.has(id)) return 'replacing';
    if (!this.replaceable(id, limit)) return 'no';
    const { carnet, agent } = this.locate(id);
    // Already in its place, started as soon as nothing else holds it.
    if (carnet.agents.takeover(id)?.limit === limit.id) {
      if (this.goOnHeld(id, limit.id, false) === 'gone') this.options.limits.release(`agent:${id}`);
      return 'replacing';
    }
    // Its pause may still be under way.
    const lead = agent.role === 'orchestrator';
    const paused = lead ? leadState(agent) === 'held' : !!this.queued.get(id)?.limit;
    if (!paused || this.live.get(id)?.pausing) return 'replacing';
    const found = substituteFor(carnet, limit, agent);
    if (!('run' in found)) return 'no';
    this.replacing.add(id);
    void this.replace(id, limit, found.run)
      .catch((error: unknown) => {
        this.unreplaced.add(id);
        this.options.log(`agent ${agent.name} not replaced: ${(error as Error).message}`);
      })
      .finally(() => this.replacing.delete(id));
    return 'replacing';
  }

  // Two never write in one place: the old one and all it started end before the new one is made.
  private async replace(id: number, limit: TokenLimit, run: ModelRun): Promise<void> {
    await this.stop(id);
    await endProcesses(await this.processesOf(id));
    // Tried again at the next tick while anything of it runs.
    const left = await this.processesOf(id);
    if (left.length > 0) return;
    // A person may have started it meanwhile.
    if (this.stopping || this.live.has(id) || !this.options.limits.isHeld(`agent:${id}`)) return;
    const { carnet, agent } = this.locate(id);
    const { archivedAt } = carnet.sessions.require(agent.session);
    if (agent.status === 'closed' || archivedAt || !runsAgents(carnet, agent.session)) return;
    if (this.options.limits.isClosed(`agent:${id}`) || this.closingSessions.has(agent.session)) {
      return;
    }
    const next = carnet.agents.successorName(agent.session, agent.name);
    carnet.agents.replace(agent.session, agent.name, {
      name: next,
      harness: run.harness,
      model: run.model ?? null,
      takeover: {
        limit: limit.id,
        transcript: this.transcriptOf(carnet, agent),
        handedIn: agent.doneAt !== null,
        cut: this.queued.get(id)?.cut !== undefined,
      },
    });
    this.options.outbox.rename({ session: agent.session, agent: agent.name }, next);
    this.startThreadsAnew(carnet, id);
    this.lastEffort.delete(id);
    this.asked.delete(id);
    const entry = this.queued.get(id);
    if (entry) {
      // It cut a conversation the new one never had.
      entry.cut = undefined;
      this.keep(id);
    }
    this.options.log(
      `agent ${agent.name} of ${agent.session} replaced by ${next} on ${runName(run)}`,
    );
    carnet.mainContext.enqueue(agent.session, replacedContext(agent, next, runName(run)));
    this.options.changed();
    if (this.goOnHeld(id, limit.id, false) === 'gone') this.options.limits.release(`agent:${id}`);
  }

  // Its conversation is new: the turn it answers begins where that one does.
  private startThreadsAnew(carnet: Carnet, id: number): void {
    if (this.turns.has(id)) this.turns.set(id, '');
    for (const { agentId, id: messageId, entry } of carnet.agents.keptMessages()) {
      const kept = entry as Kept;
      if (agentId !== id || kept.opens === undefined) continue;
      carnet.agents.keepMessage(id, messageId, { ...kept, opens: '' });
    }
  }

  private transcriptOf(carnet: Carnet, agent: Agent): string | undefined {
    const ref = agent.harnessRef;
    return ref ? this.agentTranscript(carnet, agent, ref).transcript : undefined;
  }

  // In the files of the agent's own harness, which may not be its session's.
  private agentTranscript(
    carnet: Carnet,
    agent: Agent,
    ref: string,
    own?: ReturnType<typeof conversationFiles>,
  ) {
    const main = carnet.sessions.require(agent.session);
    const files =
      own ??
      (agent.harness && agent.harness !== main.harness
        ? conversationFiles(agent.harness)
        : sessionFiles(main));
    const transcript = files
      ?.transcriptFiles({ ...main, id: ref, cwd: agentFence(carnet, agent).cwd }, this.options.env)
      .find((path) => path.endsWith('.jsonl'));
    return { files, transcript };
  }

  /** Whether one let go on still waits for room. */
  waitsToStart(id: number): boolean {
    const queued = this.queued.get(id);
    return !!queued && !queued.limit;
  }

  /** Whether one that was tried is still on its way or at work. */
  trying(id: number): boolean {
    const live = this.live.get(id);
    return (
      this.dequeued.has(id) ||
      (!!live && !live.closing && (live.activity !== 'idle' || live.briefing !== undefined))
    );
  }

  private letGoOn(id: number, entry: Queued, byHand: boolean): void {
    this.options.limits.release(`agent:${id}`);
    try {
      const { agent } = this.locate(id);
      const atTask = agent.status === 'running' && !agent.pendingStatus;
      if (agent.harnessRef && (atTask || entry.messages.length === 0)) {
        entry.cut ??= resumeText(OUT_OF_TOKENS, false, this.asked.get(id));
      }
      entry.refusal = this.gone(id, this.closeCount(agent.session));
      entry.limit = undefined;
      entry.byHand = byHand;
      entry.boot = true;
      this.ask(id, entry);
      this.keep(id);
    } catch (error) {
      this.options.log(`agent ${id} not resumed: ${(error as Error).message}`);
    }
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
        // Paused by a person, it waits for no room.
        ...(queued.told && queued.paused !== PAUSED_ON_REQUEST
          ? { waitsSince: new Date(queued.since).toISOString() }
          : {}),
        since: queued.since,
        boot: queued.boot,
        messages: queued.messages,
        shown: this.options.outbox.queued(conversation, thread),
        ...(queued.cut === undefined ? {} : { cut: queued.cut }),
        ...(queued.paused === undefined ? {} : { paused: queued.paused }),
        ...(queued.points === undefined ? {} : { points: queued.points }),
        ...(queued.limit ? { limit: true } : {}),
        note: queued.note,
        ...(thread === undefined ? {} : { thread, turn: this.turns.get(id) }),
      };
      carnet.agents.keepRoomEntry(id, entry);
    } catch (error) {
      this.options.log(`agent ${id} place in the queue not kept: ${(error as Error).message}`);
    }
  }

  /** Why an agent has no room, unless it was paused. */
  waitReason(id: number): string | undefined {
    const queued = this.queued.get(id);
    return queued?.paused === undefined ? queued?.reason : undefined;
  }

  private heldBack(id: number, reason: string): void {
    const queued = this.queued.get(id);
    if (!queued) return;
    queued.reason = reason;
    try {
      const { carnet, agent } = this.locate(id);
      const note = shortNote(
        queued.paused === undefined
          ? `${WAITING_NOTE}: ${reason}`
          : `${PAUSED_NOTE}: ${queued.paused}`,
      );
      if (agent.status === 'running' && queued.paused === undefined) {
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
    this.options.limits.release(`agent:${id}`);
    try {
      const { carnet, agent } = this.locate(id);
      carnet.agents.leaveRoom(id);
      carnet.agents.keepRoomEntry(id, null);
      if (agent.note?.startsWith(WAITING_NOTE) || agent.note?.startsWith(PAUSED_NOTE)) {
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
    // The turn a pause cut had reached the agent.
    const turn = queued.paused === undefined ? this.openTurn(id) : null;
    let reached = false;
    const settle = (result: Resumed) => {
      queued.settle?.(result);
      queued.settle = undefined;
    };
    const failure = cut === undefined ? 'did not start' : 'did not resume';
    this.dequeued.add(id);
    this.options.room.begin(id, this.levelOf(id), queued.points);
    await this.guarded(id, failure, async () => {
      const { carnet, agent } = this.locate(id);
      if (agent.status === 'closed' || this.live.has(id) || this.deferred.has(id)) return;
      this.admitted.add(id);
      try {
        if (cut !== undefined) {
          const unasked = !queued.settle;
          const reason = await this.continue(carnet, agent, cut, unasked);
          settle({ reason });
          for (const message of messages) await this.forward(id, message);
        } else if (agent.harnessRef) {
          const main = carnet.sessions.require(agent.session);
          await this.start(carnet, agent, main, 'resume', messages);
        } else {
          await this.place(carnet, agent, messages);
        }
        reached = true;
      } catch (error) {
        this.options.outbox.stopped({ session: agent.session, agent: agent.name });
        throw error;
      } finally {
        this.admitted.delete(id);
      }
    });
    this.dequeued.delete(id);
    if (!this.live.has(id)) this.options.room.end(id);
    // One the machine paused and takes up again by itself.
    if (queued.paused !== undefined && !queued.settle) {
      const { carnet, agent } = this.locate(id);
      if (this.live.has(id)) this.notePause(carnet, agent, 'resume');
      else if (agent.stopped?.kind === 'down') {
        this.notePause(carnet, agent, 'resume', agent.stopped.cause, true);
      }
    }
    if (!this.live.has(id) && !this.deferred.has(id) && !this.queued.has(id)) {
      this.abandon(id, reached ? null : turn);
    }
    settle({});
  }

  private notePause(
    carnet: Carnet,
    agent: Agent,
    action: 'pause' | 'resume',
    reason?: string,
    failed?: boolean,
  ) {
    noteAction(carnet, this.options.emit, agent.session, {
      action,
      by: 'rucher',
      agents: [agent.name],
      ...(reason === undefined ? {} : { reason }),
      ...(failed ? { failed } : {}),
    });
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
    const { since, boot, messages, shown, cut, note, paused, thread, turn, held, limit } = entry;
    const { waitsSince, points } = entry;
    if (thread !== undefined) this.threads.set(id, thread);
    if (turn !== undefined) this.turns.set(id, turn);
    // An entry of an older server holds the wakes themselves.
    if (held) {
      const wakes = held.map((text) => ({ id: randomUUID(), text }));
      for (const wake of wakes) {
        this.persist(id, wake.id, { input: wake, silent: true, held: true });
      }
      this.held.set(id, { session, messages: wakes });
    }
    for (const { id: messageId } of messages) {
      if (messageId !== undefined) this.inHand.add(`${id}:${messageId}`);
    }
    for (const { state: _state, ...message } of shown) {
      this.options.outbox.add({ session, agent: name, thread, ...message }, true);
    }
    const told = waitsSince !== undefined;
    // The calm it waits for is counted from now.
    if (paused !== undefined) this.options.room.troubled();
    this.hold(
      agent,
      { since, boot, messages, cut, note, told, paused, points, limit },
      { later: true },
    );
  }

  /**
   * Queues again an agent whose pause said it would not go on; false for one that was stopped.
   */
  rejoin({ id, session, status, pendingStatus, harnessRef, stopped }: Agent): boolean {
    // With no conversation yet too: marked down, a restart would start it.
    if (pausedOnRequest({ stopped })) return this.holdOnRequest(id);
    if (status !== 'running' || pendingStatus || !harnessRef) return false;
    if (stopped?.kind !== 'paused' || stopped.cause.startsWith(OUT_OF_TOKENS)) return false;
    const { carnet, agent } = this.locate(id);
    if (carnet.sessions.require(session).archivedAt) return false;
    const line = carnet.mainContext
      .list(session)
      .findLast(
        (item) =>
          item.kind === 'agent.paused' && item.agentId === id && item.createdAt >= stopped.since,
      );
    const told = line?.data as { resumes: boolean; halted?: boolean } | undefined;
    if (!told || told.resumes || told.halted) return false;
    const { cause } = stopped;
    this.options.room.troubled();
    carnet.agents.waitForRoom(id);
    this.hold(
      agent,
      {
        cut: resumeText(cause, false, undefined),
        boot: true,
        told: true,
        paused: cause,
        refusal: this.gone(id, this.closeCount(session)),
      },
      { later: true },
    );
    this.keep(id);
    carnet.mainContext.enqueue(session, pausedContext(agent, cause, true));
    return true;
  }

  // `unasked`: no one waits for the answer, so a failure is told to whoever leads it.
  private async continue(
    carnet: Carnet,
    agent: Agent,
    cut: string,
    unasked: boolean,
  ): Promise<string | undefined> {
    const { id } = agent;
    try {
      const { cwd } = agentFence(carnet, agent);
      if (!exists(cwd)) throw new Error(`its folder is gone: ${cwd}`);
      // Nothing is awaited before the runner is listed: a second call finds it running.
      const resume = { id: randomUUID(), text: cut };
      const sent = this.send(id, resume, { silent: true, volatile: true });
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
      this.failStarts(carnet, id, shortNote(`did not resume: ${message}`));
      this.markDown(carnet, id, shortNote(`did not resume: ${message}`));
      if (unasked) this.failed(agent, `did not resume: ${message}`);
      this.options.changed();
      return message;
    }
  }

  /** The sessions closed from now on are closed by the server stopping. */
  shuttingDown(): void {
    this.stopping = true;
    this.stopCause = STOPPED_BY_SHUTDOWN;
    for (const live of this.live.values()) this.holdNow(live);
  }

  // A pause for a token limit still under way is written now: nothing is once the server stops.
  private holdNow(live: AgentLive): void {
    const { id, limit } = live;
    if (!limit || !live.pausing || this.queued.has(id)) return;
    try {
      const { carnet, agent } = this.locate(id);
      const running = agent.status === 'running' && !agent.pendingStatus;
      const why = this.options.limits.cause(limit);
      if (running) {
        carnet.agents.markStopped(id, { kind: 'paused', cause: why });
        carnet.agents.waitForRoom(id);
      }
      this.options.limits.hold(`agent:${id}`, agent.session, limit);
      this.queued.set(
        id,
        this.queuedFor(this.locate(id).agent, {
          // Its messages are kept in Carnet, and join it from there.
          cut: running ? resumeText(why, false, this.asked.get(id)) : undefined,
          boot: true,
          told: true,
          limit: true,
        }),
      );
      this.keep(id);
    } catch (error) {
      this.options.log(`agent ${id} not held: ${(error as Error).message}`);
    }
  }

  launch(id: number, since = this.closeMark(id)): Promise<void> {
    if (since !== this.closeMark(id)) return Promise.resolve(this.leaveDown(id));
    // An orchestrator starts through its own limit.
    if (this.locate(id).agent.role === 'orchestrator') return this.options.leadLaunch(id);
    return this.begin(id);
  }

  // Never started, and its session closed since it was asked for: a resume starts it.
  private leaveDown(id: number): void {
    const { carnet, agent } = this.locate(id);
    if (agent.role === 'orchestrator' || agent.stopped || !atTask(agent)) return;
    carnet.agents.markStopped(id, { kind: 'down', cause: this.stopCause });
    this.options.changed();
  }

  /** Starts it now, on a conversation of its own. */
  begin(id: number): Promise<void> {
    return this.guarded(id, 'did not start', async () => {
      const { carnet, agent } = this.locate(id);
      if (agent.status === 'closed' || this.live.has(id)) return;
      if (this.deferred.has(id) || this.queued.has(id)) return;
      await this.place(carnet, agent, []);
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
  private async place(carnet: Carnet, agent: Agent, messages: RunnerInput[]): Promise<void> {
    this.refuseClosing(carnet, agent);
    refuseOutsideCopy(copyRefusal(carnet, agent));
    const main = carnet.sessions.require(agent.session);
    const fork =
      agent.context !== 'cold' &&
      this.harnessOf(agent.harness) === this.harnessOf(main.harness) &&
      this.canFork(main);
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
    if (this.admitted.delete(agent.id)) return true;
    // An orchestrator starts by itself only when its leader says so, which a limit holds back.
    if (agent.role === 'orchestrator') return true;
    if (this.limitOn(agent)) return false;
    return this.options.room.fits(agent.level, agent.id);
  }

  /** After a restart, a deferred fork starts when its session is opened: the main is idle. */
  resumeDeferred(session: string): void {
    const carnet = this.options.store.forSession(session);
    for (const agent of carnet.agents.list(session)) {
      if (agent.status !== 'running' || !agent.deferred) continue;
      // The start that opened the session lists its runner first.
      queueMicrotask(() => {
        // An orchestrator never waits for room.
        if (agent.role === 'orchestrator') void this.launch(agent.id);
        // One already asked to resume keeps its own place.
        else if (!this.queued.has(agent.id)) {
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
      owner: { session: this.locate(id).agent.session, agent: id },
      level: () => this.levelOf(id),
      since: Date.now(),
      boot: true,
      start: async () => {
        const row = waits();
        if (!row) return;
        if (this.limitOn(row)) {
          carnet.agents.setDeferred(id, false);
          return this.hold(row, {});
        }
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
          // Through its own limit, unless a message waits for its start.
          if (agent.role === 'orchestrator' && waiting.messages.length === 0) await this.launch(id);
          else await this.place(carnet, agent, waiting.messages);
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
    const harness = this.harnessOf(agent.harness);
    // One on a conversation of its own with no model named runs the account's default one.
    const runs =
      model ??
      (agent.context === 'cold'
        ? servedHarness(harness.id)
            ?.models()
            ?.find((one) => one.default)?.id
        : undefined);
    const takes = runs ? harness.capabilities.effort(runs) : undefined;
    return !takes || takes.includes(effort) ? effort : undefined;
  }

  private async start(
    carnet: Carnet,
    agent: Agent,
    main: Session,
    how: How,
    messages: readonly Input[],
  ): Promise<void> {
    const { tokens } = this.options;
    const toSend = messages.filter((message) => message.compact);
    // Until it has a runner, a start that fails leaves them to the next.
    const before = this.cutOff.get(agent.id) ?? [];
    if (toSend.length > 0 && agent.role !== 'orchestrator') {
      const ids = new Set(toSend.map((message) => message.id));
      this.cutOff.set(agent.id, [...before.filter((kept) => !ids.has(kept.id)), ...toSend]);
    }
    const harness = this.harnessOf(agent.harness);
    if (agent.harness && agent.harness !== harness.id) {
      throw new RucherError(
        'HARNESS_UNAVAILABLE',
        `${agent.name} runs on ${agent.harness}, this server on ${this.options.harness.id}`,
      );
    }
    const unusable = this.options.unusable(harness.id);
    if (unusable) {
      throw new RucherError('HARNESS_UNAVAILABLE', `${harness.id} cannot run: ${unusable}`);
    }
    if (this.stopping) throw new RucherError('COMMAND_FAILED', STOPPING_REASON);
    if (agent.role === 'orchestrator' && !moveLead(carnet, agent.id, { to: 'reopen' })) {
      throw new RucherError('INVALID_STATUS', `${agent.name} is stopped`);
    }
    // Opening the main resumes its conversation.
    refuseOutsideCopy(copyRefusal(carnet, agent));
    this.options.openMain(main);
    const cold = how === 'cold' || (how === 'resume' && agent.context === 'cold');
    const prepared = prepareAgentStart(carnet, agent, main, { cold });
    const token = tokens.mint({ session: agent.session, agent: agent.id });
    const effort = this.takenEffort(agent);
    this.lastEffort.delete(agent.id);
    const sessionId = how === 'resume' ? undefined : randomUUID();
    if (sessionId) this.restate.delete(agent.id);
    const { compactAt, harnessMemory } = contextSettings(carnet);
    const owner = { session: agent.session, agent: agent.id };
    const opts: StartOpts = {
      cwd: prepared.cwd,
      dirs: prepared.dirs,
      ...(agent.model ? { model: agent.model } : {}),
      ...(effort ? { effort } : {}),
      ...(sessionId ? { sessionId } : {}),
      systemAppend: prepared.systemAppend,
      ...commandStart(this.options.commands, owner, {
        RUCHER_SESSION_ID: agent.session,
        ...(main.name ? { RUCHER_SESSION_NAME: main.name } : {}),
      }),
      agent: { session: agent.session, id: agent.id },
      ...(carnet.workspace ? { runDirectory: carnet.workspace.runDirectory } : {}),
      mcp: { url: this.options.mcpUrl(), token },
      access: prepared.access,
      roots: prepared.roots,
      permissionMode: harnessPermissionMode(carnet, harness, this.options.log),
      ...(compactAt && harness.capabilities.setCompactAt ? { compactAt } : {}),
      ...(harnessMemory ? { harnessMemory: true } : {}),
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
      harness,
      effort,
      token,
      temporary: prepared.temporary,
      activity: 'idle',
      since: new Date().toISOString(),
      usage: undefined,
      unsent: sessionId !== undefined,
      goesOn: false,
      compactions: 0,
      lead: agent.role === 'orchestrator',
      how,
      booted: settleable(),
      startedAt: Date.now(),
      tools: new Set(),
      sent: new Map(),
      news: new Map(),
      toSend,
    };
    let settle!: () => void;
    const done = new Promise<void>((resolve) => (settle = resolve));
    live.briefing = { done, settle };
    this.live.set(agent.id, live);
    if (before.length > 0) this.cutOff.set(agent.id, before);
    else this.cutOff.delete(agent.id);
    void runner.harnessRef.then(
      (ref) => {
        if (ref !== (sessionId ?? agent.harnessRef) && this.live.get(agent.id) === live) {
          if (live.heldRef !== undefined) live.heldRef = ref;
          else carnet.agents.setHarnessRef(agent.id, ref);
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
      // A runner already gone leaves them to the next.
      const current = this.live.get(agent.id) === live && !live.closing;
      const lost = current ? (this.cutOff.get(agent.id) ?? []) : [];
      if (current) this.cutOff.delete(agent.id);
      // One it is given again, as after a pause, goes once.
      const again = lost.filter((input) => !messages.some((message) => message.id === input.id));
      for (const input of again) {
        const conversation = { session: agent.session, agent: agent.name };
        const { id: messageId, text } = input;
        const at = new Date().toISOString();
        this.options.outbox.add(
          { ...conversation, silent: true, messageId: messageId!, text, at },
          true,
        );
      }
      const inputs: Input[] = [...first.map((text) => ({ text })), ...again, ...messages];
      const ended = this.endedAway.get(agent.id);
      const told = how === 'resume' ? this.telling(carnet, agent, inputs) : inputs;
      if (current) live.toSend = told.filter((input: Input) => input.compact);
      if (how === 'fork' && current) await this.compactFork(live, agent);
      for (const input of told) {
        await this.compactBefore(live, input);
        if (live.closing || this.live.get(agent.id) !== live) {
          if (messages.length === 0) break;
          throw new ProtocolError(
            ERROR_CODES.INVALID_PARAMS,
            `${agent.name} stopped before it read the message`,
          );
        }
        await this.sendTo(live, input);
        live.toSend = live.toSend?.filter((one) => one.id !== input.id);
        // Another may have ended as it closes.
        if (this.endedAway.get(agent.id) === ended) this.endedAway.delete(agent.id);
        // The first one of a start is its brief, which a resume never sends.
        if (!sent && how !== 'resume') prepared.delivered?.();
        sent = true;
        if (!live.closing && live.heldRef === undefined) live.unsent = false;
      }
      // Until then, a server that stops leaves an agent that never got to work.
      if (sent && how !== 'resume') {
        carnet.events.log(agent.session, {
          type: 'launched',
          agent: agent.name,
          agentId: agent.id,
        });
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
    // A paused one the queue does not resume: a message wakes it.
    const ended =
      agent.stopped?.kind === 'paused' &&
      !inputs.some((input) => input.text.includes(PAUSED_OPENING));
    const commands = agent.status === 'running' ? (this.endedAway.get(agent.id) ?? []) : [];
    const notes = [
      ended ? ENDED_TEXT : undefined,
      untoldPromotion(carnet, agent),
      ...commands.map(commandEndedText),
    ];
    const message = notes.filter(Boolean).join('\n\n');
    if (!message || inputs.some((input) => input.text.includes(message))) return inputs;
    const [head, ...rest] = inputs;
    // A command must stay at the head of its own message.
    if (!head || head.text.startsWith('/')) return [{ text: message }, ...inputs];
    return [{ ...head, text: `${message}\n\n${head.text}` }, ...rest];
  }

  // Whether a message sent now is read after something else: its turn, its brief or a message.
  private mustWait(agent: Agent): boolean {
    if (!this.harnessOf(agent.harness).capabilities.delivery) return false;
    if (this.deferred.has(agent.id) || this.queued.has(agent.id)) return true;
    if (this.options.outbox.unread({ session: agent.session, agent: agent.name })) return true;
    const live = this.live.get(agent.id);
    if (live && !live.closing) return live.activity !== 'idle' || live.briefing !== undefined;
    // Held for room, it is read once its agent starts.
    if (!agent.harnessRef) return true;
    return agent.role !== 'orchestrator' && !this.options.room.fits(agent.level, agent.id);
  }

  // A message with an id is followed until the agent reads it.
  private async tracked(
    agent: Agent,
    input: RunnerInput,
    thread: number | undefined,
    send: () => Promise<void>,
    { silent = false, waits, onRead, answered, since }: SendOptions = {},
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
      // What a close took over is not one that failed.
      if ((silent || answered) && this.closeCount(agent.session) !== since) {
        if (!this.options.outbox.isAway(conversation, input.id)) {
          this.options.outbox.discard(conversation, input.id);
        }
      } else this.options.outbox.remove(conversation, input.id, 'failed');
      throw error;
    }
  }

  /** A message to the agent: sent to its runner, or resuming its conversation. */
  async send(id: number, message: string | Input, options: SendOptions = {}): Promise<void> {
    const input = typeof message === 'string' ? { text: message } : message;
    const messageId = input.id ?? randomUUID();
    // Written before anything is awaited. What the server sends by itself it works out again.
    const kept: Kept | undefined =
      options.automatic || options.volatile
        ? undefined
        : {
            input: { ...input, id: messageId },
            silent: options.silent,
            ...(options.answered ? { answered: true } : {}),
          };
    const { session } = this.locate(id).agent;
    const since = options.since ?? this.closeCount(session);
    // Asked for before a close, reached only now: no copy of it was ever sent.
    if (kept && owed(kept) && this.closeCount(session) !== since) {
      return this.leave(id, messageId, kept);
    }
    const ahead = options.earlier ? undefined : this.catchingUp.get(id);
    const earlier = ahead || options.earlier ? [] : this.takeAside(id, since);
    if (kept) this.persist(id, messageId, kept);
    let caughtUp: (() => void) | undefined;
    if (earlier.length > 0) {
      this.catchingUp.set(id, new Promise((resolve) => (caughtUp = resolve)));
    }
    try {
      // No wait without one: a start must list its runner before this yields.
      if (ahead) await ahead;
      for (const row of earlier) {
        if (this.closeCount(session) !== since) break;
        const { input: before, silent, answered } = row.kept;
        const again = { silent: silent === true, answered, since, earlier: true };
        await this.send(id, before, again).catch((error: Error) =>
          this.options.log(`agent ${id} unread message not sent: ${error.message}`),
        );
      }
      // A close since took what is owed: nothing here queues or starts it.
      if (this.closeCount(session) !== since) {
        if (kept && owed(kept)) return;
        this.refuseClosed(this.locate(id).carnet, session);
      }
      // Behind the thread it was paused in answering, whose turn it must not join.
      if (kept && this.threads.has(id) && pausedOnRequest(this.locate(id).agent)) {
        this.later.set(id, [...(this.later.get(id) ?? []), { id: messageId, kept, since }]);
        return;
      }
      await this.dispatch(id, input, messageId, kept, { ...options, since });
    } catch (error) {
      if (kept) {
        const { agent } = this.locate(id);
        const closed = this.closeCount(session) !== since;
        // The close set it aside, or will.
        if (owed(kept) && closed) return;
        if (owed(kept) && this.outlives(agent)) return this.setAside(agent, messageId, kept);
        if (!this.keeps(agent.session)) this.giveUp(id, messageId);
      }
      throw error;
    } finally {
      if (caughtUp) {
        this.catchingUp.delete(id);
        caughtUp();
      }
    }
  }

  private leave(id: number, messageId: string, kept: Kept): void {
    const { agent } = this.locate(id);
    if (this.keeps(agent.session)) {
      this.persist(id, messageId, kept);
      this.inHand.delete(`${id}:${messageId}`);
    } else if (atTask(agent)) this.setAside(agent, messageId, kept);
    else this.forget(id, messageId);
  }

  private closeCount(session: string): number {
    return this.closes.get(session) ?? 0;
  }

  private refuseClosed(carnet: Carnet, session: string): never {
    const { name, id } = carnet.sessions.require(session);
    const closing = this.closingSessions.has(session) || this.options.closing(session);
    throw new ProtocolError(
      ERROR_CODES.INVALID_PARAMS,
      closing
        ? `Session ${name ?? id} is closing: session.resume once it is closed`
        : `Session ${name ?? id} was closed: session.resume, then send it again`,
    );
  }

  // What a close of its session set aside goes ahead of what reaches the agent next.
  private takeAside(id: number, since: number): Row[] {
    const { carnet, agent } = this.locate(id);
    if (!closedDown(agent)) return [];
    const rows = carnet.agents
      .keptMessages()
      .filter((row) => row.agentId === id && !this.inHand.has(`${id}:${row.id}`))
      .map((row) => ({ id: row.id, kept: row.entry as Kept, since }))
      .filter(({ kept }) => kept.aside && kept.thread === undefined);
    for (const row of rows) this.inHand.add(`${id}:${row.id}`);
    return rows;
  }

  private async dispatch(
    id: number,
    input: RunnerInput,
    messageId: string,
    kept: Kept | undefined,
    options: SendOptions,
  ): Promise<void> {
    // Followed only once a closing runner is gone: its release forgets what it was given.
    for (let under; (under = this.underWay(id));) await under;
    const { carnet, agent } = this.locate(id);
    if (this.closeCount(agent.session) !== options.since) {
      this.refuseClosed(carnet, agent.session);
    }
    const held = agent.role === 'orchestrator' && leadState(agent) === 'held';
    if (agent.role === 'orchestrator') {
      // What the server sends never lifts a stop only a person lifts.
      if (!options.automatic) moveLead(carnet, id, { to: 'resume' });
      else if (leadStays(agent)) return;
    }
    const own = options.silent || options.automatic || options.volatile;
    if (agent.role === 'orchestrator' && !own) this.heard.add(id);
    const conversation = { session: agent.session, agent: agent.name };
    // What the agent has not read of its plan goes ahead of the message, once. A command must
    // stay at the head of its own.
    const update =
      input.text.startsWith('/') || this.options.outbox.carriesPlan(conversation)
        ? undefined
        : carnet.plans.update(agent);
    if (kept && update) this.persist(id, messageId, { ...kept, plan: update.version });
    const sent = {
      ...input,
      id: messageId,
      ...(update ? { text: `${update.text}\n\n${input.text}` } : {}),
    };
    const read =
      update || options.onRead
        ? () => {
            if (update) this.planRead(carnet, agent, update.version);
            options.onRead?.();
          }
        : undefined;
    if (input.id === undefined) {
      await this.forward(id, sent, options.since);
      read?.();
    } else {
      await this.tracked(agent, input, undefined, () => this.forward(id, sent, options.since), {
        ...options,
        onRead: read,
      });
    }
    if (!options.automatic) this.lift(id);
    // What the limit kept from it follows what lifted the hold.
    if (held) {
      this.options.limits.release(`agent:${id}`);
      this.recover(agent.session, id, true);
    }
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
    if (live && !live.closing && !live.resting && (live.activity !== 'idle' || live.briefing))
      return true;
    const { agent } = this.locate(id);
    return this.options.outbox.unread({ session: agent.session, agent: agent.name });
  }

  /** Takes back a message still waiting; false when the agent has read it, or is about to. */
  async withdraw(agent: Agent, messageId: string): Promise<boolean> {
    const { outbox } = this.options;
    const conversation = { session: agent.session, agent: agent.name };
    if (!outbox.has(conversation, messageId)) return false;
    if (outbox.isAway(conversation, messageId)) {
      outbox.remove(conversation, messageId, 'withdrawn');
      return true;
    }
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
    this.unsay(live, messageId);
    if (live.compaction === 'followed' && !outbox.waits(conversation)) live.compaction = 'running';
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
    const stays = queued.paused === PAUSED_ON_REQUEST || queued.cut !== undefined;
    if (stays || queued.messages.length > 0 || !agent.harnessRef) {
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
  private async sendTo(live: AgentLive, marked: Input): Promise<void> {
    const input: Input = { ...marked };
    delete input.compact;
    const idle = live.activity === 'idle';
    live.activity = 'working';
    live.claimed = false;
    live.toldFailure = false;
    live.failure = undefined;
    live.toldBlock = false;
    this.liftInterrupt(live, input);
    // It reads this after a compaction it rests for: it is at work again.
    if (live.compaction === 'running') live.compaction = 'followed';
    this.endRest(live);
    try {
      if (input.id !== undefined) live.sent.set(input.id, marked);
      // A start's first message carries the specs as they are.
      const news =
        live.unsent || slashName(input.text) !== null ? undefined : this.specNewsOf(live);
      // Marked before the send: the runner may report the read before it resolves.
      news?.told();
      if (news && input.id !== undefined) live.news.set(input.id, news);
      const restated = slashName(input.text) === null ? this.takeRestate(live) : undefined;
      const headed = [restated, news?.ahead(input.text) ?? input.text].filter(Boolean).join('\n\n');
      try {
        await live.runner.send(headed === input.text ? input : { ...input, text: headed });
      } catch (error) {
        if (restated) this.restate.add(live.id);
        news?.untold();
        if (input.id !== undefined) live.news.delete(input.id);
        throw error;
      }
    } catch (error) {
      if (idle) live.activity = 'idle';
      throw error;
    }
  }

  // A pause or a close not over yet: nothing starts or feeds the agent meanwhile.
  private underWay(id: number): Promise<void> | undefined {
    const live = this.live.get(id);
    return this.pauses.get(id) ?? live?.pausing ?? live?.closing;
  }

  private async forward(id: number, input: RunnerInput, since?: number): Promise<void> {
    const { session } = this.locate(id).agent;
    const asked = since ?? this.closeCount(session);
    // Looked up again after each wait: another message may have started the runner meanwhile. A
    // start lists its runner before it first yields, so none starts twice.
    let changed = false;
    for (;;) {
      if (this.closeCount(session) !== asked) this.refuseClosed(this.locate(id).carnet, session);
      // Its place in the queue is written before the pause is over: nothing joins it before.
      const paused = this.pauses.get(id) ?? this.live.get(id)?.pausing;
      if (paused) {
        await paused;
        continue;
      }
      const waiting = this.deferred.get(id) ?? this.queued.get(id);
      if (waiting) {
        waiting.messages.push(input);
        this.keep(id);
        return;
      }
      const live = this.live.get(id);
      if (!live) {
        const { agent } = this.locate(id);
        if (pausedOnRequest(agent) && !this.outlives(agent) && this.holdOnRequest(id)) continue;
        break;
      }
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
        if (await this.compactBefore(live, input)) {
          // A pause or a close may have come meanwhile.
          if (this.live.get(id) !== live || live.closing || live.pausing) continue;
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
      await this.place(carnet, agent, [input]);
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
    // Called once nothing refuses it at once and it is kept.
    accepted?: () => void,
    since = this.closeCount(agent.session),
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
      (this.queued.has(agent.id) && this.queued.get(agent.id)!.paused !== PAUSED_ON_REQUEST) ||
      (live && live.activity !== 'idle');
    if (answering === undefined && busy) {
      throw new RucherError(
        'THREAD_BUSY',
        `${agent.name} is in a turn outside any thread: wait for it to end`,
      );
    }
    if (agent.role === 'orchestrator') this.heard.add(agent.id);
    // Taken before any await, so two first messages to different threads cannot both pass.
    this.threads.set(agent.id, discussion.id);
    const fresh = answering === undefined;
    const messageId = input.id ?? randomUUID();
    const kept: Kept = {
      input: { ...input, id: messageId },
      thread: discussion.id,
      // Whoever sent it is told so before it is sent.
      ...(accepted ? { answered: true } : {}),
    };
    this.persist(agent.id, messageId, kept);
    accepted?.();
    try {
      await this.tracked(
        agent,
        input,
        discussion.id,
        () => this.answerIn(carnet, agent, discussion, kept, fresh, since),
        { answered: !!accepted, since },
      );
    } catch (error) {
      const now = this.locate(agent.id).agent;
      if (owed(kept) && this.closeCount(agent.session) !== since) return;
      if (owed(kept) && this.outlives(now)) return this.setAside(now, messageId, kept);
      if (!this.keeps(agent.session)) this.giveUp(agent.id, messageId);
      throw error;
    }
  }

  private async answerIn(
    carnet: Carnet,
    agent: Agent,
    discussion: Discussion,
    kept: Kept,
    fresh: boolean,
    since: number,
  ): Promise<void> {
    const { input } = kept;
    const closed = () => this.closeCount(agent.session) !== since;
    let ref: string | undefined;
    let start: Promise<void> | undefined;
    try {
      // A message while the thread's own turn runs joins that turn, once its start is recorded.
      if (fresh) {
        start = (async () => {
          const end = await this.transcriptEnd(carnet, agent);
          if (closed()) this.refuseClosed(carnet, agent.session);
          ref = end;
          carnet.discussions.startTurn(discussion.id, ref);
          this.turns.set(agent.id, ref);
          this.persist(agent.id, input.id!, { ...kept, opens: ref });
        })();
        this.starting.set(agent.id, start);
        await start;
      } else {
        await this.starting.get(agent.id);
      }
      const current = fresh ? discussion : (carnet.discussions.byId(discussion.id) ?? discussion);
      const text = carnet.discussions.message(current, input.text);
      this.asked.set(agent.id, text);
      await this.forward(agent.id, { ...input, text }, since);
      this.lift(agent.id);
    } catch (error) {
      // A close cleared the thread's turn: what is there now is another's.
      if (fresh && !closed()) {
        if (ref !== undefined) carnet.discussions.undoTurn(discussion.id, ref);
        this.threads.delete(agent.id);
        this.turns.delete(agent.id);
        void this.deliver(agent.id, this.takeHeld(agent.id));
      }
      throw error;
    } finally {
      if (start && this.starting.get(agent.id) === start) this.starting.delete(agent.id);
    }
  }

  private endThread(id: number): void {
    const thread = this.threads.get(id);
    if (thread === undefined) return;
    this.threads.delete(id);
    this.turns.delete(id);
    this.asked.delete(id);
    try {
      this.locate(id).carnet.discussions.endTurn(thread);
    } catch (error) {
      this.options.log(`agent ${id} thread turn not ended: ${(error as Error).message}`);
    }
  }

  private takeHeld(id: number): Wake[] {
    const messages = this.held.get(id)?.messages ?? [];
    this.held.delete(id);
    return messages;
  }

  private discardHeld(id: number): void {
    const session = this.held.get(id)?.session;
    const wakes = this.takeHeld(id);
    if (session === undefined || this.keeps(session)) return;
    if (this.outlives(this.locate(id).agent)) return;
    for (const wake of wakes) this.forget(id, wake.id);
    if (wakes.length > 0) {
      this.options.log(`agent ${id}: ${wakes.length} held message(s) discarded`);
    }
  }

  // One message, so no thread message can come between two of them; none passes while it is on
  // its way, a runner still closing included.
  private deliver(
    id: number,
    wakes: Wake[],
    before?: () => Promise<void>,
    since = this.closeMark(id),
  ): Promise<void> {
    if (wakes.length === 0) return Promise.resolve();
    this.delivering.add(id);
    const compact = wakes.find((wake) => wake.compact)?.compact;
    const input: Wake = {
      id: randomUUID(),
      text: wakes.map((wake) => wake.text).join('\n\n'),
      ...(compact ? { compact } : {}),
    };
    this.persist(
      id,
      input.id,
      { input, silent: true },
      wakes.map((wake) => wake.id),
    );
    // Read before the runner is marked working: a text it takes while idle opens its next turn.
    const waits = before ? undefined : this.waitsBehind(id);
    // Taken before any await, so a thread message cannot pass before the runner reports it.
    const live = this.live.get(id);
    if (live && !live.closing) {
      live.claimed ||= live.activity === 'idle';
      live.activity = 'working';
    }
    return this.guarded(id, before ? 'did not restart' : 'did not resume', async () => {
      try {
        await before?.();
        if (this.locate(id).agent.status === 'closed') {
          this.forget(id, input.id);
          return this.stop(id);
        }
        await this.send(id, input, { silent: true, waits, since });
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
    if (answering !== undefined && !pausedOnRequest(agent)) {
      throw new RucherError(
        'THREAD_BUSY',
        `${agent.name} is answering thread ${answering}: wait for its turn to end`,
      );
    }
  }

  private async transcriptEnd(carnet: Carnet, agent: Agent): Promise<string> {
    const ref = this.conversationRef(agent);
    if (!ref) return '';
    try {
      const page = await this.historyOf(agent)(ref, agentFence(carnet, agent).cwd, {
        limit: 1,
      });
      return page.messages.at(-1)?.id ?? '';
    } catch (error) {
      this.options.log(`agent ${agent.name} transcript not read: ${(error as Error).message}`);
      return '';
    }
  }

  /** How often its session was closed: what was asked before a close starts nothing after it. */
  closeMark(id: number): number {
    return this.closeCount(this.locate(id).agent.session);
  }

  wake(id: number, message: string, compact?: string, since = this.closeMark(id)): Promise<void> {
    const wake = { id: randomUUID(), text: message, ...(compact ? { compact } : {}) };
    if (!this.threads.has(id) || since !== this.closeMark(id)) {
      return this.deliver(id, [wake], undefined, since);
    }
    return this.guarded(id, 'did not resume', async () => {
      const held = this.held.get(id) ?? { session: this.locate(id).agent.session, messages: [] };
      held.messages.push(wake);
      this.held.set(id, held);
      this.persist(id, wake.id, { input: wake, silent: true, held: true });
      this.keep(id);
      this.options.log(`agent ${id}: message held until its thread turn ends`);
    });
  }

  // Where it runs changed: its runner stops, and its conversation resumes there.
  restart(
    id: number,
    message: string,
    compact?: string,
    since = this.closeMark(id),
  ): Promise<void> {
    const wake = { id: randomUUID(), text: message, ...(compact ? { compact } : {}) };
    const stop = since === this.closeMark(id) ? () => this.stop(id) : undefined;
    return this.deliver(id, [...this.takeHeld(id), wake], stop, since);
  }

  async compact(id: number, focus?: string): Promise<boolean> {
    const live = this.live.get(id);
    if (!live || live.closing) {
      const { name, status } = this.locate(id).agent;
      const why =
        status === 'running'
          ? 'is not running: send it a message first'
          : 'has handed in and is not running: there is nothing left to compact';
      throw new ProtocolError(ERROR_CODES.INVALID_PARAMS, `Agent ${name} ${why}`);
    }
    if (!live.runner.compact) {
      throw new ProtocolError(
        ERROR_CODES.NOT_SUPPORTED,
        `The ${live.harness.id} harness cannot compact`,
      );
    }
    refuseFocus(live.harness, focus);
    if (live.compaction) return true;
    live.compaction = live.activity === 'idle' && !live.briefing ? 'running' : 'queued';
    try {
      await live.runner.compact(focus);
    } catch (error) {
      live.compaction = undefined;
      throw error;
    }
    return true;
  }

  // Its turn is over: the runner closes, after a compaction still to run.
  private rest(live: AgentLive): void {
    if (!live.compaction) return void this.stop(live.id);
    if (live.resting) return;
    const limit = this.options.compactTimeoutMs ?? COMPACT_WAIT_MS;
    live.resting = setTimeout(() => {
      this.options.log(`agent ${live.name} not compacted in ${limit} ms`);
      void this.stop(live.id);
    }, limit);
    live.resting.unref();
  }

  private endRest(live: AgentLive): void {
    clearTimeout(live.resting);
    live.resting = undefined;
  }

  // The end of a compaction's own turn: the agent's end was told with the turn before.
  private compactionEnded(live: AgentLive): void {
    const followed = live.compaction === 'followed';
    live.compaction = undefined;
    endProgress(this.options.emit, live);
    setCompacting(this.options.emit, live, live.session, live.name, false);
    // A message it has not read yet: that turn ends as any other.
    if (followed || this.goesOn(live.id)) return;
    live.activity = 'idle';
    this.status(live);
    if (live.resting || this.handedIn(live.id)) void this.stop(live.id);
  }

  async close(id: number): Promise<void> {
    this.deferred.delete(id);
    this.restate.delete(id);
    this.cutOff.delete(id);
    this.discardHeld(id);
    const queued = this.unqueue(id);
    if (queued) this.abandon(id);
    queued?.settle?.({ reason: 'it is closed' });
    try {
      const { carnet, agent } = this.locate(id);
      if (agent.deferred) carnet.agents.setDeferred(id, false);
      const conversation = { session: agent.session, agent: agent.name };
      this.options.outbox.bringBack(conversation);
      if (!this.live.has(id)) this.options.outbox.stopped(conversation);
      this.forgetAll(carnet, id);
    } catch {
      // The row may already be gone.
    }
    await this.stop(id);
    void this.removeTemporary(id);
  }

  // What the agent filled it with, such as clones, would pile up.
  private async removeTemporary(id: number): Promise<void> {
    try {
      const { carnet, agent } = this.locate(id);
      if (agent.status !== 'closed') return;
      this.harnessOf(agent.harness).discardAgent?.(
        { session: agent.session, id: agent.id },
        carnet.workspace?.runDirectory,
      );
      const place = temporaryPlace(carnet, agent);
      if (place) await removeFolderIn(place.root, place.path);
    } catch (error) {
      this.options.log(`agent ${id} temporary folder not removed: ${(error as Error).message}`);
    }
  }

  hasProcess(id: number): boolean {
    const live = this.live.get(id);
    return live !== undefined && !live.closing;
  }

  /** Resolves once its process is up, gone or too long to come up. */
  async booted(id: number): Promise<void> {
    const live = this.live.get(id);
    if (live) await booting(live);
  }

  inTurn(id: number): boolean {
    const live = this.live.get(id);
    return live !== undefined && !live.closing && !live.resting && live.activity !== 'idle';
  }

  goesOn(id: number): boolean {
    if (this.held.has(id) || this.later.has(id)) return true;
    const { agent } = this.locate(id);
    return this.options.outbox.waits({ session: agent.session, agent: agent.name });
  }

  // Stopping an orchestrator holds it until a person lets it go on.
  private async stopLead(id: number): Promise<boolean> {
    const { carnet } = this.locate(id);
    if (!moveLead(carnet, id, { to: 'stop' })) return false;
    this.options.limits.release(`agent:${id}`);
    this.deferred.delete(id);
    carnet.agents.setDeferred(id, false);
    await this.stop(id);
    this.options.changed();
    return true;
  }

  /** Pauses it until a person starts it; one that handed in only has its turn cut. */
  async interrupt(id: number, options: { untold?: boolean | undefined } = {}): Promise<boolean> {
    this.pausesAsked.set(id, this.pauseMark(id) + 1);
    const under = this.pauses.get(id);
    if (under) return under.then(() => false);
    const live = this.live.get(id);
    if (live) this.options.commands.dropWaiting({ session: live.session, agent: id });
    if (this.exempt(id)) return this.stopLead(id);
    this.leaveHeld(id);
    if (!this.pausable(id)) return this.cut(id, options);
    const pausing = this.pauseByHand(id, options);
    const over = () => {};
    this.pauses.set(id, pausing.then(over, over));
    try {
      return await pausing;
    } finally {
      this.pauses.delete(id);
    }
  }

  private async pauseByHand(
    id: number,
    options: { untold?: boolean | undefined },
  ): Promise<boolean> {
    const live = this.live.get(id);
    const deferred = this.deferred.get(id);
    if (deferred) {
      this.deferred.delete(id);
      const { messages } = deferred;
      this.queued.set(id, this.queuedFor(this.locate(id).agent, { messages }));
    }
    if (live && !live.closing) {
      live.interrupted = true;
      await this.pause(id, PAUSED_ON_REQUEST, false);
    }
    const started = this.live.get(id);
    if (started && started !== live) return false;
    const paused = this.holdOnRequest(id);
    if (paused) {
      if (!options.untold) this.stoppedShort(this.locate(id).carnet, id);
      await live?.closing;
      if (!this.live.has(id)) await endProcesses(await this.processesOf(id));
    }
    return paused;
  }

  /**
   * Stops each. Those no runner works for first and at once: the points the others give back
   * would start them.
   */
  async interruptEach(
    ids: readonly number[],
    stop: (id: number) => Promise<unknown>,
  ): Promise<void> {
    const idle = ids.filter((id) => !this.live.has(id));
    const first = idle.map(stop);
    await Promise.all(first);
    for (const id of ids) if (!idle.includes(id)) await stop(id);
  }

  /** Ends the turn it is in, if any. */
  async cut(id: number, { untold }: { untold?: boolean | undefined } = {}): Promise<boolean> {
    if (!this.inTurn(id)) return false;
    const live = this.live.get(id)!;
    this.options.commands.dropWaiting({ session: live.session, agent: id });
    live.untold = untold;
    await live.runner.interrupt();
    return true;
  }

  private pausable(id: number): boolean {
    try {
      const { agent } = this.locate(id);
      if (agent.status !== 'running' || agent.pendingStatus) return false;
      return agent.stopped?.kind !== 'down' && !pausedOnRequest(agent);
    } catch {
      // The row or its workspace is gone.
      return false;
    }
  }

  // Out of the queue for room: no limit, restart or queued message starts it from there.
  private holdOnRequest(id: number, entry = this.queued.get(id)): boolean {
    try {
      const { carnet, agent } = this.locate(id);
      if (agent.status !== 'running' || agent.pendingStatus) {
        // It handed in meanwhile: only what was sent to it is left.
        if (entry?.paused === PAUSED_ON_REQUEST) {
          entry.paused = entry.cut = undefined;
          if (entry.messages.length > 0) this.ask(id, entry);
          else this.unqueue(id);
        }
        return false;
      }
      const held = entry ?? this.queuedFor(agent, {});
      const note = `${PAUSED_NOTE}: ${PAUSED_ON_REQUEST}`;
      this.options.room.drop(String(id));
      this.options.limits.release(`agent:${id}`);
      held.paused = PAUSED_ON_REQUEST;
      held.limit = held.told = true;
      held.byHand = false;
      held.points = undefined;
      held.reason = note;
      this.queued.set(id, held);
      if (agent.deferred) carnet.agents.setDeferred(id, false);
      if (!pausedOnRequest(agent)) {
        carnet.agents.clearStop(id);
        carnet.agents.markStopped(id, { kind: 'paused', cause: PAUSED_ON_REQUEST });
      }
      carnet.agents.moveStatus(id, agent.status, note);
      this.keep(id);
      held.settle?.({ reason: note, waiting: true });
      held.settle = undefined;
      this.options.changed();
      return true;
    } catch (error) {
      this.options.log(`agent ${id} not paused: ${(error as Error).message}`);
      return false;
    }
  }

  /** Taken as a message is sent: a stop asked after it holds. */
  pauseMark(id: number): number {
    return this.pausesAsked.get(id) ?? 0;
  }

  /** A person's message starts what their pause holds. */
  async unpause(id: number, mark = this.pauseMark(id)): Promise<void> {
    for (let under; (under = this.underWay(id));) await under;
    const entry = this.queued.get(id);
    if (entry?.paused !== PAUSED_ON_REQUEST || mark !== this.pauseMark(id)) return;
    if (this.locate(id).agent.harnessRef) {
      entry.cut ??= resumeText(PAUSED_ON_REQUEST, false, undefined);
    }
    entry.told = false;
    this.unmark(id, entry);
    this.requeue(id, entry);
  }

  // A person lifts the pause: marked still, its start would put it back.
  private unmark(id: number, entry: Queued): void {
    if (entry.paused !== PAUSED_ON_REQUEST) return;
    this.locate(id).carnet.agents.clearStop(id);
    entry.paused = undefined;
  }

  private requeue(id: number, entry: Queued): void {
    this.options.limits.release(`agent:${id}`);
    entry.limit = undefined;
    entry.paused = undefined;
    entry.reason = undefined;
    entry.boot = true;
    entry.refusal = this.gone(id, this.closeCount(entry.session));
    this.ask(id, entry);
    this.keep(id);
  }

  /** The session's paused agents stay paused until a person starts them. */
  leavePaused(session: string): void {
    for (const [id, queued] of this.queued) if (queued.session === session) this.leaveHeld(id);
  }

  // A message lifts what a stop holds, not what a token limit or a pause on request does.
  private lift(id: number): void {
    const entry = this.queued.get(id);
    if (!entry?.limit || entry.paused === undefined || entry.paused === PAUSED_ON_REQUEST) return;
    this.requeue(id, entry);
  }

  /** Why a message waits for its agent to be let start. */
  waits(id: number): string | undefined {
    return this.queued.get(id)?.reason;
  }

  private leaveHeld(id: number): void {
    const leave = () => {
      const queued = this.queued.get(id);
      if (!queued || (!queued.limit && queued.paused === undefined)) return;
      if (queued.paused === PAUSED_ON_REQUEST) return;
      // Out of the room queue, as one a token limit holds.
      if (!queued.limit) {
        queued.byHand = false;
        this.park(id, queued, undefined);
      }
      this.options.limits.leave(`agent:${id}`, queued.session);
    };
    // A pause under way holds it only at its end.
    const pausing = this.live.get(id)?.pausing;
    if (pausing) void pausing.then(leave);
    else leave();
  }

  handedIn(id: number): boolean {
    try {
      const { agent } = this.locate(id);
      return agent.status !== 'running' || !!agent.pendingStatus;
    } catch {
      // Its row or its workspace is gone: nothing says what it left is unused.
      return true;
    }
  }

  // Closed by hand, it may never have handed in.
  private isClosed(id: number): boolean {
    try {
      return this.locate(id).agent.status === 'closed';
    } catch {
      return false;
    }
  }

  runStart(id: number): number | undefined {
    return this.live.get(id)?.startedAt;
  }

  pausing(id: number): boolean {
    return this.live.get(id)?.pausing !== undefined;
  }

  /** Whether the machine's limits leave it alone. */
  exempt(id: number): boolean {
    return this.options.store.workspace(null).agents.byId(id)?.role === 'orchestrator';
  }

  /**
   * Stops an agent for the machine's sake: the tool call in progress ends, its turn and its runner
   * stop, what it left running is ended, and it waits in the queue to go on.
   */
  pause(id: number, cause: string, emergency: boolean, limit?: TokenLimit): Promise<void> {
    if (this.exempt(id)) return Promise.resolve();
    const live = this.live.get(id);
    if (!live) return this.endLeftovers(id, cause, emergency);
    live.urgent = emergency || (live.pausing !== undefined && live.urgent === true);
    // A pause already under way takes it into account.
    if (limit) live.limit = limit;
    if (live.pausing) {
      if (cause === PAUSED_ON_REQUEST) {
        live.hurried = true;
        live.toolsDone?.();
      }
      return live.pausing;
    }
    if (live.closing) return live.closing;
    // Listed before anything is awaited: a message sent meanwhile waits.
    let done!: () => void;
    live.pausing = new Promise<void>((resolve) => (done = resolve));
    const paused = live.pausing;
    // A call would wait for it to the end.
    this.options.commands.dropWaiting({ session: live.session, agent: id });
    void this.pauseLive(live, cause)
      .catch((error: Error) => this.options.log(`agent ${live.name} not paused: ${error.message}`))
      .finally(() => {
        live.pausing = live.hurried = undefined;
        done();
        this.options.room.pump();
      });
    return paused;
  }

  private async pauseLive(live: AgentLive, cause: string): Promise<void> {
    const { id, session } = live;
    const closes = this.closeCount(session);
    const briefed = live.briefing?.done;
    if (briefed) await this.answered(live, 'not briefed', () => briefed);
    // A person does not wait for a long call to end.
    const asked = cause === PAUSED_ON_REQUEST;
    const cut = asked ? live.tools.size > 0 : await this.toolsEnded(live);
    const onRequest = asked || live.hurried === true;
    // Handed in meanwhile, what it left may be in use. A refused turn must still be ended.
    const spared = () => !live.urgent && !live.limit && this.handedIn(id);
    const inUse = () => !live.urgent && this.handedIn(id);
    let messages = spared() ? [] : await this.takeBack(live);
    const processes = await this.processesOf(id);
    if (this.stopping || this.live.get(id) !== live || live.closing) {
      await this.giveBack(live, messages);
      if (inUse()) return;
      await endProcesses(processes);
      // An emergency takes what a hand in left: its session is told.
      if (!this.stopping && processes.length > 0 && this.handedIn(id)) this.tellEnded(id, cause);
      return;
    }
    if (spared()) return this.giveBack(live, messages);
    const { carnet, agent } = this.locate(id);
    messages = this.stillUnread(live, messages);
    const threaded = this.threads.has(id);
    const running = agent.status === 'running' && !agent.pendingStatus;
    const { limit } = live;
    const why = limit ? this.options.limits.cause(limit) : cause;
    const atWork = live.activity !== 'idle';
    // One that owes a hand-in goes on, its turn over or not, unless it was stopped. One that waits
    // for the human is not set back to work. A limit also cuts the turn of one that handed in and
    // was written to since.
    const owes = running && (onRequest || !live.interrupted);
    const resumes =
      owes ||
      messages.length > 0 ||
      (atWork && (limit ? !agent.pendingStatus || threaded : running || threaded));
    if (running) carnet.agents.markStopped(id, { kind: 'paused', cause: why });
    let entry: Queued | undefined;
    if (resumes) {
      // Kept as waiting, a server that stops now does not mark it down.
      if (running) carnet.agents.waitForRoom(id);
      entry = this.queuedFor(this.locate(id).agent, {
        messages,
        // One that handed in only has its messages to read, and one whose conversation is forgotten
        // starts again.
        cut:
          live.heldRef !== undefined || ((limit ? agent.pendingStatus : !running) && !threaded)
            ? undefined
            : resumeText(why, cut, messages.length > 0 ? undefined : this.asked.get(id)),
        boot: true,
        told: true,
        ...(limit
          ? { limit: true }
          : { paused: why, points: onRequest ? undefined : this.options.room.heldBy(id) }),
        refusal: this.gone(id, this.closeCount(session)),
      });
      // Written with the mark: a server that dies from here on finds its place.
      this.queued.set(id, entry);
      if (limit) this.options.limits.hold(`agent:${id}`, session, limit);
      this.keep(id);
      live.carried = new Set(messages.flatMap((message) => message.id ?? []));
    }
    if (live.activity !== 'idle') await this.cutTurn(live);
    if (entry && this.queued.get(id) === entry) {
      const kept = this.stillUnread(live, messages);
      if (kept.length < messages.length) {
        entry.messages = entry.messages.filter(
          (message) => !messages.includes(message) || kept.includes(message),
        );
        live.carried = new Set(kept.flatMap((message) => message.id ?? []));
        this.dropIfEmpty(id);
      }
    }
    await this.stop(id, { keepThread: resumes && threaded });
    if ((running || entry) && !onRequest) this.notePause(carnet, agent, 'pause', why);
    // Its end is told before it is held, whose note would be lost.
    if (this.locate(id).agent.pendingStatus) {
      const after = carnet.agents.turnEnded(id, live.usage);
      if (after) this.done(after);
    }
    if (limit) this.options.limits.joined(limit, session);
    // A close of its session has taken it out of the queue.
    if (entry && this.queued.get(id) === entry && this.closeCount(session) === closes) {
      this.ask(id, entry, { later: true });
    }
    if (!resumes && inUse()) return;
    if (!(limit && inUse())) await endProcesses([...processes, ...(await this.processesOf(id))]);
    this.options.log(`agent ${agent.name} of ${session} paused: ${why}`);
    if (!onRequest) {
      carnet.mainContext.enqueue(session, pausedContext(agent, why, resumes, running && !resumes));
    }
    this.options.changed();
  }

  // What its runner has not read, taken back from it, in the order it was sent. A process that
  // does not answer keeps the rest.
  private async takeBack(live: AgentLive): Promise<RunnerInput[]> {
    const conversation = { session: live.session, agent: live.name };
    const messages: RunnerInput[] = [];
    for (const id of this.options.outbox.pending(conversation)) {
      const input = live.sent.get(id);
      if (!input) continue;
      // False when the model is reading it.
      const taken = await this.answered(live, 'message not taken back', async () => {
        try {
          return !live.runner.withdraw || (await live.runner.withdraw(id));
        } catch (error) {
          this.options.log(
            `agent ${live.name} message not taken back: ${(error as Error).message}`,
          );
          return false;
        }
      });
      if (taken === undefined) break;
      if (taken) {
        this.unsay(live, id);
        messages.push(input);
      }
    }
    return messages;
  }

  // A runner that cannot take a message back may have read it since.
  private stillUnread(live: AgentLive, messages: RunnerInput[]): RunnerInput[] {
    const conversation = { session: live.session, agent: live.name };
    return messages.filter(
      (message) => message.id === undefined || this.options.outbox.has(conversation, message.id),
    );
  }

  // A pause given up: the runner that goes on reads them after all. What it does not take is told
  // as unsent, so no turn waits for it.
  private async giveBack(live: AgentLive, messages: RunnerInput[]): Promise<void> {
    // It never gave them up.
    if (!live.runner.withdraw) return;
    const conversation = { session: live.session, agent: live.name };
    let taking = true;
    for (const message of messages) {
      if (live.closing || this.live.get(live.id) !== live) return;
      taking &&=
        (await this.answered(live, 'message not given back', async () => {
          await this.sendTo(live, message);
          return true;
        })) === true;
      if (!taking) this.options.outbox.remove(conversation, message.id!, 'failed');
    }
    if (!taking && live.goesOn && !this.options.outbox.waits(conversation)) {
      this.endTurn(this.locate(live.id).carnet, live);
    }
  }

  // Every call to a runner during a pause: undefined when it fails or does not answer in time.
  private async answered<T>(
    live: AgentLive,
    failure: string,
    call: () => Promise<T>,
  ): Promise<T | undefined> {
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<undefined>((resolve) => {
      timer = setTimeout(() => {
        this.options.log(`agent ${live.name} ${failure}: no answer`);
        resolve(undefined);
      }, this.options.closeTimeoutMs ?? 10_000);
    });
    try {
      return await Promise.race([call(), late]);
    } catch (error) {
      this.options.log(`agent ${live.name} ${failure}: ${(error as Error).message}`);
      return undefined;
    } finally {
      clearTimeout(timer);
    }
  }

  private gone(id: number, closes: number): () => string | undefined {
    return () => {
      if (this.stopping) return STOPPING_REASON;
      const { carnet, agent } = this.locate(id);
      if (this.closeCount(agent.session) !== closes) return SESSION_CLOSED_REASON;
      if (carnet.sessions.require(agent.session).archivedAt) return ARCHIVED_REASON;
      return agent.status === 'closed' ? 'it is closed' : undefined;
    };
  }

  private tellEnded(id: number, cause: string): void {
    const { carnet, agent } = this.locate(id);
    this.options.log(`agent ${agent.name} of ${agent.session}: processes ended, ${cause}`);
    carnet.mainContext.enqueue(agent.session, pausedContext(agent, cause, false));
    this.options.changed();
  }

  /** Whether a runner, the queue or the main's turn already holds it. */
  isStarting(id: number): boolean {
    return this.live.has(id) || this.queued.has(id) || this.deferred.has(id);
  }

  /** Whether it is in line or has a runner, though its stop may still be noted. */
  comingBack(id: number): boolean {
    const live = this.live.get(id);
    if (this.queued.has(id) || this.delivering.has(id) || this.recovering.has(id)) return true;
    return !!live && !live.closing;
  }

  /** Whether it has a place in the queue. */
  isQueued(id: number): boolean {
    return this.queued.has(id);
  }

  get queuedIds(): number[] {
    return [...this.queued.keys()];
  }

  // What an agent no runner works for left running.
  private async endLeftovers(id: number, cause: string, emergency: boolean): Promise<void> {
    const processes = await this.processesOf(id);
    if (processes.length === 0 || this.live.has(id)) return;
    if (!emergency && this.handedIn(id)) return;
    await endProcesses(processes);
    this.tellEnded(id, cause);
  }

  private async processesOf(id: number): Promise<ProcessRef[]> {
    const { machine } = this.options;
    await machine.sample().catch(() => undefined);
    return [...machine.usage(), ...machine.commands()]
      .filter(({ owner }) => owner.agent === id)
      .flatMap(({ processes }) => processes);
  }

  // Whether a call was still running when the wait ended.
  private async toolsEnded(live: AgentLive): Promise<boolean> {
    // One waiting for a permission runs nothing.
    const running = () =>
      live.tools.size > this.options.permissions.of(live.session, live.name).length;
    const until = Date.now() + (this.options.pauseToolWaitMs ?? PAUSE_TOOL_WAIT_MS);
    while (
      running() &&
      !live.hurried &&
      Date.now() < until &&
      this.live.get(live.id) === live &&
      !live.closing
    ) {
      let timer: NodeJS.Timeout | undefined;
      await new Promise<void>((resolve) => {
        live.toolsDone = resolve;
        timer = setTimeout(resolve, until - Date.now());
      });
      clearTimeout(timer);
      live.toolsDone = undefined;
    }
    return running();
  }

  private async cutTurn(live: AgentLive): Promise<void> {
    live.cutting = true;
    await this.answered(live, 'not interrupted', () => live.runner.interrupt());
  }

  private noteTools(live: AgentLive, event: RunnerEvent): void {
    if (noteTools(live.tools, event)) live.toolsDone?.();
  }

  /** Stops the session's agents; those still working wait for Modify to resume them. */
  closeSession(carnet: Carnet, session: string): Promise<void> {
    this.closes.set(session, this.closeCount(session) + 1);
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
    this.ending.add(session);
    try {
      await this.stopAgents(carnet, session);
    } finally {
      this.ending.delete(session);
    }
  }

  private async stopAgents(carnet: Carnet, session: string): Promise<void> {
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
    // A thread's message still on its way had no runner to end its turn.
    for (const id of this.threads.keys()) {
      if (carnet.agents.byId(id)?.session !== session) continue;
      this.abandon(id);
      this.starting.delete(id);
      this.asked.delete(id);
    }
    const ended = stopRunningAgents(carnet, session, this.stopCause, {
      keepWaiting: this.stopping,
    });
    for (const agent of ended) this.done(agent);
    const keeps = this.keeps(session);
    const unread = carnet.agents.keptMessages().filter((row) => row.session === session);
    for (const agent of carnet.agents.list(session)) {
      // What a held orchestrator has not read stays with its hold, which a close leaves.
      const held = agent.role === 'orchestrator' && leadState(agent) === 'held';
      if (keeps || held) this.letGo(agent.id);
      else if (this.outlives(agent)) {
        this.letGo(agent.id);
        for (const { agentId, id, entry } of unread) {
          if (agentId !== agent.id) continue;
          const kept = entry as Kept;
          if (owed(kept)) this.setAside(agent, id, kept);
          else this.forget(agent.id, id);
        }
      } else this.forgetAll(carnet, agent.id);
    }
    this.options.changed();
  }

  async closeAll(): Promise<void> {
    const sessions = new Set([
      ...[...this.live.values()].map((live) => live.session),
      ...[...this.deferred.values()].map((waiting) => waiting.session),
      ...[...this.queued.values()].map((queued) => queued.session),
    ]);
    await Promise.all(
      [...sessions].map((session) =>
        this.closeSession(this.options.store.forSession(session), session),
      ),
    );
  }

  private stop(id: number, { keepThread = false } = {}): Promise<void> {
    const live = this.live.get(id);
    if (!live) return Promise.resolve();
    // Its turn ends here: a reply taken while it closes opens the next one.
    if (!live.closing && !keepThread) this.endThread(id);
    // A frozen process closes nothing.
    this.options.thaw(id);
    const keepProcesses = this.handedIn(id) && !this.isClosed(id);
    live.closing ??= (async () => {
      const limit = this.options.closeTimeoutMs ?? 10_000;
      let timer: NodeJS.Timeout | undefined;
      const stopped = await Promise.race([
        live.runner.close({ keepProcesses }).then(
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
    if (!live.closing && !live.lead) this.keepCutOff(live);
    this.options.outbox.stopped({ session: live.session, agent: live.name }, live.carried);
    this.unhear(live);
    if (live.unsent) this.forgetConversation(live);
    if (live.lead && live.usage) this.noteLeadTurns(live);
    // Closing, stop() ended its turn already; else its process died.
    if (!live.closing) this.endThread(live.id);
    this.options.tokens.revoke(live.token);
    if (!this.live.has(live.id)) {
      this.options.room.end(live.id);
      this.options.commands.close({ session: live.session, agent: live.id });
    }
    if (live.temporary) removeEmptyFolder(live.temporary);
    this.options.permissions.forget(live.runner);
    live.activity = 'idle';
    this.status(live, null);
    // A start that never comes back must not keep its waiting messages.
    live.briefing?.settle();
    live.booted.resolve();
    live.toolsDone?.();
    this.options.stopped(live.session, live.id);
    clearTimeout(live.resting);
    // Its room is free: not from within the stop that freed it.
    setImmediate(() => this.options.room.pump());
  }

  private keepCutOff(live: AgentLive): void {
    const conversation = { session: live.session, agent: live.name };
    const unread = this.options.outbox
      .pending(conversation)
      .flatMap((id) => live.sent.get(id) ?? []);
    const lost = new Map(
      [...(live.toSend ?? []), ...unread.filter((input) => input.compact)].map((input) => [
        input.id!,
        input,
      ]),
    );
    if (lost.size === 0) return;
    const kept = this.cutOff.get(live.id) ?? [];
    this.cutOff.set(live.id, [...kept.filter((input) => !lost.has(input.id!)), ...lost.values()]);
    for (const id of lost.keys()) this.options.outbox.discard(conversation, id);
  }

  // It never hands in, so its turns are counted as its runners stop.
  private noteLeadTurns(live: AgentLive): void {
    try {
      this.locate(live.id).carnet.events.log(live.session, {
        type: 'lead_turn',
        agent: live.name,
        agentId: live.id,
        payload: { usage: live.usage },
      });
    } catch (error) {
      this.options.log(`agent ${live.name} turns not counted: ${(error as Error).message}`);
    }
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

  async tellHeld(id: number, line: number): Promise<void> {
    try {
      this.options.ended(this.locate(id).agent, line, true);
    } catch (error) {
      this.options.log(`agent ${id} held not told: ${(error as Error).message}`);
    }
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
      if (agent.role === 'orchestrator') return this.options.leadFailed(agent);
      const carnet = this.options.store.forSession(agent.session);
      noteTurnFailed(carnet, agent, cause);
      const live = this.live.get(agent.id);
      if (live) live.recovers = true;
      // A line still unread is told again as of this failure, unless a resume follows it.
      const last = carnet.mainContext
        .pending(agent.session)
        .findLast(
          (item) =>
            item.agentId === agent.id &&
            (item.kind === 'agent.failed' || item.kind === 'agent.resumed'),
        );
      // What an owner read is compared with the failure by its date.
      if (last?.kind === 'agent.failed') carnet.mainContext.drop(agent.session, last.id);
      const line = carnet.mainContext.enqueue(
        agent.session,
        failedContext(agent, cause, !!carnet.failedExpected(agent)),
      );
      carnet.mainContext.dropDown(agent.session, agent.id);
      this.options.ended(agent, line.id);
      this.options.changed();
    } catch (error) {
      this.options.log(`agent ${agent.name} failure not queued: ${(error as Error).message}`);
    }
  }

  // The line of its failure tells the stop too.
  private dropDown(carnet: Carnet, live: AgentLive): void {
    if (!live.toldFailure || this.stopping) return;
    if (this.options.closing(live.session) || this.closingSessions.has(live.session)) return;
    carnet.mainContext.dropDown(live.session, live.id);
  }

  // As one that never started: nothing is kept of it, and another model or effort can be chosen.
  private async refuseStart(carnet: Carnet, live: AgentLive): Promise<void> {
    const cause = shortNote(`did not start: ${live.failure ?? 'refused'}`);
    this.forgetConversation(live);
    live.unsent = true;
    await this.stop(live.id);
    const agent = carnet.agents.byId(live.id);
    if (agent?.status !== 'running') return;
    carnet.agents.moveStatus(live.id, 'running', cause);
    this.failStarts(carnet, live.id, cause);
    this.markDown(carnet, live.id, cause);
    live.failure = cause;
    this.runnerFailed(live, agent, cause);
    this.dropDown(carnet, live);
    this.options.changed();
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
    if (!after || after.status !== 'running') this.rest(live);
  }

  /** The user wrote to it: an orchestrator's next answer is a line of its job's block. */
  awaitAnswer(id: number): void {
    this.awaited.add(id);
  }

  private noteReply(carnet: Carnet, live: AgentLive): void {
    if (!this.awaited.delete(live.id) || !live.said) return;
    if (noteAnswer(carnet, live.session, live.id, live.said)) this.options.changed();
  }

  worked(id: number): boolean {
    return this.live.get(id)?.worked ?? false;
  }

  // Tells one turn of a running agent from the next.
  turnOf(id: number): string {
    return String(this.live.get(id)?.turns ?? 0);
  }

  // Told once taken, not at the end of the turn: a server stopped in between sends nothing twice.
  private noteRoundRead(carnet: Carnet, live: AgentLive, text: string): void {
    try {
      noteRoundRead(carnet, live.id, text);
    } catch (error) {
      this.options.log(`agent ${live.name} round not marked read: ${(error as Error).message}`);
    }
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
    // Unknown until measured again.
    delete live.context;
    live.gaugeStale = true;
    live.warned = false;
    // Kept as unknown: the files may still give the size from before.
    this.lastTokens.set(live.id, null);
    // It had done nothing it could have lost.
    if (live.startCompaction) return;
    try {
      const agent = carnet.agents.byId(live.id);
      if (agent) carnet.events.compacted(agent, [{ uuid: id, trigger, preTokens, postTokens }]);
    } catch (error) {
      this.options.log(`agent ${live.name} compaction not counted: ${(error as Error).message}`);
    }
  }

  private takeRestate(live: AgentLive): string | undefined {
    if (!this.restate.delete(live.id)) return undefined;
    try {
      const { carnet, agent } = this.locate(live.id);
      const specs = hasSpecs(carnet, agent.session, agent.name);
      return afterCompactText(carnet.workspace, agent, specs);
    } catch (error) {
      this.options.log(`agent ${live.name} not restated: ${(error as Error).message}`);
      return undefined;
    }
  }

  // Asked only for a message that starts work, which is then read after it. True once it waited.
  private async compactBefore(live: AgentLive, { compact, id }: Input): Promise<boolean> {
    // Again after the size is read: another message may have opened a turn.
    const starts = () =>
      !live.closing &&
      !live.compaction &&
      this.live.get(live.id) === live &&
      (live.activity === 'idle' || !!live.claimed);
    if (!compact || !starts()) return false;
    await this.refresh(live.id);
    if (!starts() || live.gaugeStale) return true;
    // A resumed runner may have no gauge before its first turn.
    const tokens =
      live.context?.tokens ?? (live.how === 'resume' ? this.contextTokens(live.id) : undefined);
    if (tokens === undefined) return true;
    const { compactAbove } = contextSettings(this.locate(live.id).carnet);
    if (!pastSoftCompact(tokens, compactAbove, live.context ?? {})) return true;
    if (!live.runner.compact) {
      this.options.log(`agent ${live.name} not compacted: the harness cannot compact`);
      return true;
    }
    // So a pause takes it back.
    if (id !== undefined) {
      this.options.outbox.holdBack({ session: live.session, agent: live.name }, id);
    }
    await this.askCompaction(live, compactionBriefText(compact));
    return true;
  }

  private async compactFork(live: AgentLive, agent: Agent): Promise<void> {
    const gauge = live.context;
    if (!gauge) return;
    const { compactAbove } = contextSettings(this.locate(live.id).carnet);
    if (!pastSoftCompact(gauge.tokens, compactAbove, gauge)) return;
    if (!live.runner.compact) {
      this.options.log(`agent ${live.name} not compacted: the harness cannot compact`);
      return;
    }
    const mission = agent.mission?.trim() || agent.task || '';
    const cut =
      mission.length > FOCUS_MISSION_MAX ? `${mission.slice(0, FOCUS_MISSION_MAX)}…` : mission;
    const { carnet } = this.locate(live.id);
    live.startCompaction = true;
    live.heldRef = carnet.agents.byId(live.id)?.harnessRef ?? undefined;
    carnet.agents.setHarnessRef(live.id, null);
    const focus = [cut, compactionBrief(agent)].filter(Boolean).join('\n\n');
    if (await this.askCompaction(live, focus)) return;
    live.startCompaction = false;
    this.restoreConversation(carnet, live);
  }

  private restoreConversation(carnet: Carnet, live: AgentLive): void {
    if (live.heldRef === undefined) return;
    carnet.agents.setHarnessRef(live.id, live.heldRef);
    live.heldRef = undefined;
  }

  /** The conversation it talks in, its row's or not yet. */
  conversationRef({ id, harnessRef }: Agent): string | null {
    return this.live.get(id)?.heldRef ?? harnessRef;
  }

  private async askCompaction(live: AgentLive, focus: string): Promise<boolean> {
    live.compaction = 'running';
    const taken = live.harness.capabilities.compactFocus === false ? undefined : focus;
    try {
      await live.runner.compact!(taken);
      return true;
    } catch (error) {
      live.compaction = undefined;
      this.options.log(`agent ${live.name} not compacted: ${(error as Error).message}`);
      return false;
    }
  }

  compactingAtStart(id: number): boolean {
    return this.live.get(id)?.startCompaction === true;
  }

  // For a harness that leaves it to the server: before any message goes, so it runs between turns.
  private compactPast(live: AgentLive): void {
    const { compactAt, tokens = 0 } = live.context ?? {};
    if (!live.harness.serverCompacts || !live.runner.compact) return;
    if (compactAt === undefined || tokens <= compactAt) return;
    const conversation = { session: live.session, agent: live.name };
    // One that handed in pays for a summary only if it has more to read.
    const more =
      this.options.outbox.waits(conversation) || this.held.has(live.id) || this.later.has(live.id);
    if (this.handedIn(live.id) && !more) return;
    live.compaction = 'running';
    void live.runner.compact().catch((error: Error) => {
      live.compaction = undefined;
      this.options.log(`agent ${live.name} not compacted: ${error.message}`);
    });
  }

  private endTurn(carnet: Carnet, live: AgentLive, failed = false): void {
    live.goesOn = false;
    live.activity = 'idle';
    this.endThread(live.id);
    this.status(live);
    this.unhear(live);
    // Held messages continue its work: this end is not the agent's.
    if (this.sendLater(live.id)) return;
    if (this.held.has(live.id)) {
      void this.deliver(live.id, this.takeHeld(live.id));
      return;
    }
    if (live.lead) return this.leadRests(carnet, live, failed);
    try {
      this.turnEnded(carnet, live);
      if (live.interrupted) this.noteInterrupted(live.id);
      if (live.interrupted && !live.untold) this.stoppedShort(carnet, live.id);
      live.untold = false;
      if (failed) this.runnerFailed(live, carnet.agents.byId(live.id), 'its turn failed');
    } catch (error) {
      this.options.log(`agent ${live.name} turn end failed: ${(error as Error).message}`);
    }
  }

  // Nothing hands in for it: whoever leads its job has to judge.
  private stoppedShort(carnet: Carnet, id: number): void {
    const agent = carnet.agents.byId(id);
    if (!agent || agent.status !== 'running' || agent.job === null) return;
    if (carnet.jobs.require(agent.session, agent.job).owner !== 'orchestrator') return;
    carnet.mainContext.enqueue(agent.session, {
      kind: 'agent.stopped',
      agentId: agent.id,
      data: { name: agent.name },
    });
    this.options.changed();
  }

  heardUser(id: number): boolean {
    return this.heard.has(id);
  }

  // A message still unread opens or joins the next turn.
  private unhear({ id, session, name }: AgentLive): void {
    const unread = this.options.outbox.unreadTexts({ session, agent: name });
    if (unread.length === 0) this.heard.delete(id);
  }

  // At rest it has no process: a wake resumes its conversation.
  private leadRests(carnet: Carnet, live: AgentLive, failed: boolean): void {
    try {
      const agent = carnet.agents.byId(live.id);
      if (agent && failed) this.runnerFailed(live, agent, 'its turn failed');
      else if (agent) this.options.leadTurnEnded(carnet, agent);
    } catch (error) {
      this.options.log(`agent ${live.name} turn end failed: ${(error as Error).message}`);
    }
    this.rest(live);
    this.options.changed();
  }

  private async consume(carnet: Carnet, live: AgentLive): Promise<void> {
    const { emit, permissions, log } = this.options;
    try {
      for await (const event of live.runner.events()) {
        if (live.closing) continue;
        if (BOOT_SIGNS.has(event.type)) live.booted.resolve();
        if (!live.worked && WORK_SIGNS.has(event.type)) {
          live.worked = true;
          carnet.agentLines.started(live.session, live.name);
        }
        // At work again, whatever set it going.
        if (live.recovers !== false && WORK_SIGNS.has(event.type)) {
          // Its next failure is another one to tell.
          if (live.recovers) {
            live.toldFailure = false;
            live.failure = undefined;
          }
          live.recovers = false;
          noteTurnRecovered(carnet, live.id);
        }
        // A turn that ends on a runner no longer listed is not the agent's turn.
        if (event.type === 'turn-end' && this.live.get(live.id) !== live) continue;
        if (event.type === 'turn-end' && live.cutting) continue;
        if (event.type === 'out-of-tokens') {
          live.limited = true;
          // Neither its end nor the death of its process is a failure of it.
          live.cutting = true;
          live.toldFailure = true;
          this.options.limitHit(
            this.options.limits.report(live.session, event, false, live.harness.id),
          );
          continue;
        }
        live.answered ||= isWorkSign(event);
        if (live.heldRef !== undefined && !live.startCompaction && isWorkSign(event)) {
          this.restoreConversation(carnet, live);
          live.unsent = false;
        }
        if (live.readAt !== live.proved && !live.limited && isWorkSign(event)) {
          live.proved = live.readAt;
          const by = `agent:${live.id}`;
          this.options.limits.answered(this.modelOf(live.id), live.readAt, by, live.harness.id);
        }
        this.noteTools(live, event);
        if (event.type === 'usage') {
          live.usage = addUsage(live.usage, event);
          live.turnTokens = undefined;
        }
        if (event.type === 'message' && event.role === 'assistant') live.said = event.text;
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
              // Its turn has started, whatever was thought to be under way.
              if (event.trigger === 'manual' && live.compaction === 'queued') {
                live.compaction = 'running';
              }
              log(`agent ${live.name} compacted (${event.trigger})`);
              this.noteCompaction(carnet, live, event);
              if (!live.harness.givesSessionState && !live.startCompaction) {
                this.restate.add(live.id);
              }
            } else if (event.error) {
              log(`agent ${live.name} not compacted: ${event.error}`);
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
            if (event.refused && !live.turned && !live.answered && live.how !== 'resume') {
              await this.refuseStart(carnet, live);
              break;
            }
            live.startCompaction = false;
            if (live.compaction === 'running' || live.compaction === 'followed') {
              this.compactionEnded(live);
              break;
            }
            // A turn cut short takes the compaction behind it along.
            if (live.compaction) {
              live.compaction = event.reason === 'done' ? 'running' : undefined;
            } else if (event.reason === 'done') this.compactPast(live);
            live.turns = (live.turns ?? 0) + 1;
            if (event.reason === 'done') {
              const by = `agent:${live.id}`;
              const model = this.modelOf(live.id);
              this.options.limits.answered(model, live.readAt, by, live.harness.id);
            }
            if (event.reason !== 'failed') {
              live.turned = true;
              carnet.agentLines.started(live.session, live.name);
              this.noteTold(carnet, live);
            }
            live.interrupted = event.reason === 'interrupted';
            const conversation = { session: live.session, agent: live.name };
            endProgress(emit, live);
            setCompacting(emit, live, live.session, live.name, false);
            this.options.outbox.turnEnded(conversation);
            if (this.options.outbox.waits(conversation)) live.goesOn = true;
            else {
              if (event.reason !== 'failed') this.noteReply(carnet, live);
              this.endTurn(carnet, live, event.reason === 'failed');
            }
            break;
          }
          case 'delivered': {
            live.readAt = this.options.limits.now();
            live.goesOn = false;
            // A turn that reads a message is not the compaction's own.
            if (live.compaction) live.compaction = 'queued';
            const input = live.sent.get(event.id);
            if (input) this.noteRoundRead(carnet, live, input.text);
            live.sent.delete(event.id);
            live.news.delete(event.id);
            this.forget(live.id, event.id);
            this.options.outbox.read(
              { session: live.session, agent: live.name },
              event.id,
              event.before,
            );
            break;
          }
        }
      }
    } catch (error) {
      live.failure = (error as Error).message;
      log(`agent ${live.name} runner failed: ${live.failure}`);
    }
    // What it closed without reading, it was not told.
    if (live.harness.capabilities.delivery) {
      for (const id of live.news.keys()) this.unsay(live, id);
    }
    // A pause or a cut for a token limit closes it.
    if (live.closing || live.limited || this.live.get(live.id) !== live) return;
    // The process stopped by itself.
    const resting = live.resting !== undefined;
    this.release(live);
    // At rest, its end was already told.
    if (resting) return this.options.changed();
    if (this.sendLater(live.id)) return;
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
          if (!live.worked) this.failStarts(carnet, live.id, cause);
          this.markDown(carnet, live.id, cause);
        }
        this.runnerFailed(live, after ?? before, 'its process stopped');
        this.dropDown(carnet, live);
      }
      this.options.changed();
    } catch (error) {
      log(`agent ${live.name} release failed: ${(error as Error).message}`);
    }
  }
}
