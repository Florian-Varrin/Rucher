import { randomUUID } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  watch,
} from 'node:fs';
import { createServer, type Server as NetServer, type Socket } from 'node:net';
import { dirname, isAbsolute, join, relative, sep } from 'node:path';
import * as z from 'zod/v4';
import {
  type AgentEffect,
  AgentFeed,
  Notices,
  agentFence,
  agentReportData,
  answeredContexts,
  jobAnsweredContexts,
  runHeld,
  OWNER_DEADLINE_MS,
  passUpLapsed,
  userGesture,
  withdrawPermission,
  answerResultData,
  applyChoices,
  offeredChoices,
  type Agent,
  applyContext,
  ownerSettlesApply,
  serverMove,
  commitBehind,
  commitFailedText,
  commitMadeText,
  commitsAfter,
  commitsOnceChecked,
  commitWaitsText,
  handedCommit,
  handedCommitText,
  handToSession,
  pendingItems,
  permissionFor,
  requireApplied,
  takeHandovers,
  baselineJobMoves,
  recordJobMoves,
  type PendingAnswer,
  ApplyEngine,
  applyLine,
  applyRefusedText,
  jobCommittedAnswer,
  jobDoneAnswer,
  JOB_DONE_UNSAID,
  currentProposalVersion,
  jobDestinationView,
  proposalDestinationMark,
  jobDoneOffer,
  labelledRepo,
  readingAgentsOnce,
  jobEndedAlready,
  blockedCauses,
  blockedText,
  commitUnderWayText,
  commitWaitNote,
  type CommitInput,
  type ResolveInput,
  applyEffects,
  type Carnet,
  type CarnetStore,
  type Decider,
  closedContext,
  dataStatus,
  decideResultData,
  definitions,
  discussionContexts,
  type EditorCatalogue,
  type EnqueueMainContextInput,
  findingsData,
  injectedContext,
  jobRenamedContext,
  kindsListData,
  presetsListData,
  launchFixes,
  launchProposalView,
  launchedContext,
  laterContext,
  type LaunchSuggestInput,
  listWorkspaces,
  REVIEW_TARGETS,
  loadWorkspace,
  messagedContext,
  modifiedContext,
  CARNET_SCHEMA_VERSION,
  openCarnetStore,
  planEditedContext,
  proposalContext,
  promotedContext,
  threadView,
  questionsData,
  enrichAgent,
  enrichProposal,
  enrichStatusView,
  putOffAgent,
  withAsk,
  queueForMain,
  resumedContext,
  receivedLines,
  resolvedConfig,
  runStepData,
  runsAgents,
  jobLeader,
  moveLead,
  sensorOverride,
  readSize,
  roomSettings,
  roomView,
  START_QUESTION,
  sensorContext,
  commandPoints,
  heavyList,
  triagedContexts,
  replyLineView,
  settleApplyReply,
  settleServerReply,
  type ServerGesture,
  type ReplyOutcome,
  type Session,
  type PendingList,
  type StepLiveHost,
  type StoredReplyLine,
  withoutSessionEnv,
  takeOldWorkflowsWarning,
  type DirectLine,
  APPROVE_OPTION,
  type AgentAction,
  resumeOutcomes,
  type AgentRuntime,
  type JobDoneRequest,
  runsHarness,
  SPEC_INDEX_FILE,
  SPEC_KIND,
  missingIndexLaunch,
  resumeAll,
  exitFolders,
  WORKSPACE_PROVIDER,
} from '@rucher/core';
import {
  type ChatCommandsParams,
  type ChatSendParams,
  type ChatTarget,
  type ClientInfo,
  type DiscussionItem,
  encodeLine,
  type ApplyBlock,
  type ApplyEntry,
  type ApplyRepo,
  ERROR_CODES,
  type EventName,
  type EventPayload,
  failure,
  type Harness,
  type HarnessId,
  type Id,
  isEffort,
  isMethodName,
  METHODS,
  type MethodName,
  type MethodParams,
  type ParsedMethodParams,
  notification,
  parseLine,
  PROTOCOL_VERSION,
  ProtocolError,
  type Request,
  RucherError,
  success,
  type Transport,
  type PermissionScope,
  DISCUSS,
  LATER,
  type PendingItem,
  type RoomView,
  type SpecHolder,
  type LaunchProposalFields,
} from '@rucher/protocol';
import { socketTransport } from '@rucher/protocol/node';
import {
  createMachineMonitor,
  machineBootId,
  machineBootTime,
  type MachineMonitor,
  MACHINE_INTERVAL_MS,
  readAliveMark,
  rucherPaths,
  writeAliveMark,
  serverLogPath,
  serverSocketPath,
  takeServerLock,
  versionWarning,
} from '@rucher/system';
import { apiKeyHandlers } from './api-keys.ts';
import { definitionHandlers } from './definitions.ts';
import { harnessLoginHandlers, harnessPageStatus } from './harness-login.ts';
import { instructionHandlers } from './instructions.ts';
import { presetHandlers } from './presets.ts';
import { settingsHandlers } from './settings.ts';
import { HISTORY_MAX, type HistoryPage, type HistoryReader, threadHistory } from './history.ts';
import { createLog, type Log } from './log.ts';
import { type McpListener, startMcpListener } from './mcp-listener.ts';
import { type KeptLine, mainHistory, replyEntry } from './history-lines.ts';
import { actionLines } from './action-lines.ts';
import { jobLines, RECEIVED_LINES } from './job-lines.ts';
import { noteAction } from './note-action.ts';
import { Relay } from './relay.ts';
import { stopRunningAgents } from './agent-runners.ts';
import { Pauser, type PauserTimes } from './pauser.ts';
import { Scheduler } from './scheduler.ts';
import { Chooser } from './chooser.ts';
import { type CommandRoom, type EndedCommand, HeavyCommands } from './heavy-commands.ts';
import { RaiseProposer } from './raise-proposer.ts';
import { machineUse } from './machine-use.ts';
import { Room, type RoomContents } from './room.ts';
import type { IdleDelays } from './agent-runners.ts';
import {
  agentResumer,
  carnetFor,
  cutByServer,
  markStoppedAgents,
  RESUME_CRASH_LIMIT,
  RESUME_SETTLED_MS,
  resumeCrashes,
  stopCauses,
} from './agent-stops.ts';
import { SensorNotes } from './sensor-notes.ts';
import { jobEnds } from './job-end.ts';
import { Runners } from './runners.ts';
import { Tokens } from './tokens.ts';

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const HISTORY_CHUNK = 50;
// What the main's agent_resume waits for the starts, before it answers without them.
const RESUME_ANSWER_MS = 45_000;
const SENDING: readonly AgentEffect['type'][] = ['launch', 'wake', 'restart'];
const OVERDUE_CHECK_MS = 60_000;

export interface ServerOptions {
  env: NodeJS.ProcessEnv;
  version: string;
  // Built once the server holds Carnet, which the harness hooks read.
  harness: (store: CarnetStore, main: MainChannel) => Harness;
  // Other harnesses an agent can run on: none is shipped.
  otherHarnesses?: (store: CarnetStore, main: MainChannel) => readonly Harness[];
  history: HistoryReader;
  socketPath?: string;
  pollMs?: number;
  // How often the applies are looked at with no change to call for it.
  applyPollMs?: number | undefined;
  // How often the files behind presets.list are read again.
  presetPollMs?: number;
  idleMinutes?: number;
  // How long session.close waits for a runner to stop before releasing it anyway.
  closeTimeoutMs?: number;
  compactTimeoutMs?: number;
  // How long a read of a harness's models and availability is waited for.
  harnessReadTimeoutMs?: number;
  wakeDelayMs?: number;
  log?: Log;
  // The machine and the agents' processes, read while the server runs.
  machine?: MachineMonitor;
  // How long a pause and the brake wait; the defaults suit a real machine.
  pause?: (PauserTimes & { toolWaitMs?: number; answerMs?: number }) | undefined;
  // Shares out the points of heavy commands, the server's room unless said.
  commands?: CommandRoom;
  // How this machine runs `rucher`, for the commands of its agents.
  rucher?: readonly string[];
  // What chooses who starts, the rule by points unless said.
  decider?: Decider;
  // How often the server notes it is alive and looks for agents that stopped.
  aliveMs?: number;
  // How long an agent stays idle without a hand-in before it is told.
  idleAgent?: IdleDelays;
  // False leaves what the previous server was running to a person.
  resumeCut?: boolean;
  // The time Carnet dates and compares with.
  clock?: () => Date;
}

/** What the harness hooks pass on to a session's main, on a route that reaches it anyway. */
export interface MainChannel {
  context(session: string, via: 'tool' | 'compaction'): string | undefined;
  inThread(agent: number): boolean;
  // Context for an agent to read with the result of a tool call.
  agentToolDone(agent: number): string | undefined;
  compactingAtStart(agent: number): boolean;
  processStarted(session: string, agent: number | undefined, pid: number, mark: string): void;
  // Being paused, it starts no new tool call.
  agentPausing(agent: number): boolean;
  // `rucher run` was taken out of a call: its command reserves once it starts.
  noteCommand(session: string, agent: number | undefined, command: string): void;
}

const ownerOf = (session: string, agent: number | undefined) => ({
  session,
  ...(agent === undefined ? {} : { agent }),
});

export type { HistoryEntry, HistoryPage, HistoryReader } from './history.ts';

export interface RunningServer {
  socketPath: string;
  mcpUrl: string;
  // signal: a termination signal asked for it, not a client.
  stop(options?: { signal?: boolean }): Promise<void>;
  readonly machine: MachineMonitor;
  // Resolves once the server has stopped, by a client or when idle.
  readonly stopped: Promise<void>;
}

function binaryStatus({ id, binary }: Harness) {
  if (!binary) return null;
  const { path, version, minimum, source } = binary;
  return { id, path, version, minimum, source, warning: versionWarning(binary) };
}

interface Connection {
  transport: Transport;
  client: ClientInfo | undefined;
  subscribed: boolean;
}

function errorObject(error: unknown) {
  if (error instanceof ProtocolError) return error.toErrorObject();
  if (error instanceof RucherError) {
    return {
      code: ERROR_CODES.CARNET_ERROR,
      message: error.message,
      data: { ...error.data, code: error.code, ...(error.hint ? { hint: error.hint } : {}) },
    };
  }
  return { code: ERROR_CODES.INTERNAL_ERROR, message: (error as Error).message ?? String(error) };
}

function workspaceOf(name: string | undefined, env: NodeJS.ProcessEnv) {
  return name ? loadWorkspace(name, env) : null;
}

function configuredIdleMinutes(env: NodeJS.ProcessEnv): number {
  const resolved = resolvedConfig(env, undefined, { profiles: false });
  const value = resolved.values.get('server.idleMinutes');
  return typeof value === 'number' ? value : 15;
}

function presetData(carnet: Carnet, agent: number) {
  const preset = carnet.agents.preset(agent);
  return preset ? { preset } : {};
}

function absolutePath(path: string): void {
  if (!isAbsolute(path)) {
    throw new ProtocolError(
      ERROR_CODES.INVALID_PARAMS,
      `A document is given by absolute path, not ${path}`,
    );
  }
}

// What moves a waiting list outside Carnet's changes feed.
const PENDING_EVENTS: ReadonlySet<EventName> = new Set([
  'permission.requested',
  'permission.resolved',
  'chat.queued',
  'chat.withdrawn',
  'chat.message',
]);

type Handler = (params: never, connection: Connection) => unknown;

// The gestures of a person that may settle a waiting item.
const ANSWERS: ReadonlySet<string> = new Set([
  'pending.reply',
  'questions.answer',
  'findings.decide',
  'agent.next',
  'agent.modify',
  'apply.enqueue',
  'apply.resolve',
  'apply.commit',
  'job.step',
  'job.resume',
  'agent.promote',
  'agent.later',
  'agent.inject',
  'agent.close',
  'discussion.settle',
  'agent.create',
  'plan.save',
  'job.done',
]);

// A result with what the connection gets right after it.
class Reply {
  constructor(
    readonly result: unknown,
    readonly after: () => void,
  ) {}
}

export async function startServer(options: ServerOptions): Promise<RunningServer> {
  // The launcher's session variables would bind the server's agents to the launcher's session.
  const env = withoutSessionEnv(options.env);
  const socketPath = options.socketPath ?? serverSocketPath(env);
  const attempt = takeServerLock(env, { schema: CARNET_SCHEMA_VERSION });
  if ('heldBy' in attempt) {
    throw new ProtocolError(
      ERROR_CODES.SERVER_UNAVAILABLE,
      `A Rucher server already runs (pid ${attempt.heldBy.pid})`,
      { pid: attempt.heldBy.pid },
    );
  }
  const lock = attempt;
  const log = options.log ?? createLog(serverLogPath(env));
  const startedAt = new Date().toISOString();
  const connections = new Set<Connection>();
  const tokens = new Tokens();
  const machine =
    options.machine ?? createMachineMonitor({ log: (line: string) => log.write(line) });
  let store: CarnetStore | undefined;
  let mcp: McpListener | undefined;
  let net: NetServer | undefined;
  let runners: Runners;
  let lastHarnessLive: { login: Record<string, Awaited<ReturnType<typeof harnessPageStatus>>> } = {
    login: {},
  };
  const loginGen: Record<string, number> = {};
  const lastSignIn: typeof lastHarnessLive.login = {};
  const keepLogin = (status: Awaited<ReturnType<typeof harnessPageStatus>>) => {
    loginGen[status.harness] = (loginGen[status.harness] ?? 0) + 1;
    lastHarnessLive = { login: { ...lastHarnessLive.login, [status.harness]: status } };
  };
  const readHarnessLive = async () => {
    const wait = options.harnessReadTimeoutMs ?? 5_000;
    await Promise.all(
      (['claude-code', 'grok-build'] as const).map(async (id) => {
        const harness = runners.held(id);
        if (!harness) return;
        const started = loginGen[id];
        const read = harnessPageStatus(harness).then(
          (read) => {
            if (loginGen[id] !== started) return;
            const signIn = lastSignIn[id];
            // A read does not know why the last sign-in failed.
            const status =
              !read.error && signIn?.state === read.state ? { ...read, error: signIn.error } : read;
            if (JSON.stringify(lastHarnessLive.login[id]) === JSON.stringify(status)) return;
            keepLogin(status);
            broadcast('harness.login', status, true);
          },
          () => {
            // Keep the last known status.
          },
        );
        // A read past the limit still tells its status once it ends.
        await Promise.race([read, new Promise((done) => setTimeout(done, wait).unref())]);
      }),
    );
  };
  let scheduler: Scheduler | undefined;
  const boot = { boot: machineBootTime(), bootId: machineBootId() };
  const notes = new SensorNotes({
    env,
    boot,
    recurMs: options.pause?.recurMs,
    log: (line) => log.write(line),
  });
  const chooser = new Chooser({
    store: () => store!,
    send: (lead, text) => runners.askLead(lead, text),
    answerMs: options.pause?.answerMs,
    log: (line) => log.write(line),
  });
  const room = new Room({
    chooser,
    env,
    machine,
    survived: notes.survived,
    log: (line) => log.write(line),
    ...(options.decider ? { decider: options.decider } : {}),
    calmMs: options.pause?.calmMs,
    journal: () => store!.workspace(null).loadJournal,
    nameOf: agentName,
  });
  let pauser: Pauser | undefined;
  let commands: HeavyCommands;
  const endedEarly: EndedCommand[] = [];
  let unread: (() => void) | undefined;
  let relay: Relay;
  let harness: Harness;
  let others: readonly Harness[] = [];
  let applies: ApplyEngine | undefined;
  // Applies a call of the main waits for, with the lines its answer makes needless.
  const asked = new Map<number, number[]>();
  const previous = readAliveMark(env);
  const causes = stopCauses(previous, boot);
  let crashes = resumeCrashes(previous);
  const gaveUp = crashes >= RESUME_CRASH_LIMIT;
  const cut = options.resumeCut === false || gaveUp ? undefined : cutByServer(previous, boot);
  if (gaveUp) log.write(`${crashes} crashes after resuming: agents left to Resume all`);
  let owed = new Set(cut ? previous?.owed : []);
  // With the end each had when this server took it up: null for one owed whatever happens.
  const mains = new Map<string, string | null>(
    (cut ? (previous?.mains ?? []) : []).map((id) => [id, null]),
  );
  // Sessions whose cut agents are not back yet: their orchestrators would be told they are down.
  const resuming = new Set<string>();
  // A count carried over lasts until this server has run for a while.
  let resumedAt = crashes > 0 ? Date.now() : undefined;
  // Set once a termination signal asked for the stop.
  let signalled = false;

  function agentName(id: number): string | null {
    return store!.workspace(null).agents.byId(id)?.name ?? null;
  }

  // The room in words, for the clients and the tools.
  function roomNow(contents: RoomContents = room.contents()): RoomView {
    const { sessions } = store!.workspace(null);
    // Nothing may be forced then.
    const emergency = pauser?.emergency() !== undefined;
    const named = (id: string) => ({ id, name: sessions.get(id)?.name ?? null });
    return roomView({
      ...contents,
      agents: contents.agents.map((one) => ({ ...one, session: named(one.session) })),
      waits: contents.waits.map((one) => ({ ...one, session: named(one.session) })),
      commands: contents.commands.map(({ key, owner, askedAt, startedAt, ...command }) => {
        const { session, agent: id } = owner;
        const agent = id === undefined ? null : { id, name: agentName(id) ?? `agent ${id}` };
        const { state, reason } = command;
        const offered = state === 'waiting' && reason !== undefined && !emergency;
        return {
          ...command,
          id: key,
          session: named(session),
          agent,
          since: new Date(startedAt ?? askedAt).toISOString(),
          ...(offered ? { forceStart: { question: START_QUESTION } } : {}),
        };
      }),
    });
  }

  let toldRoom = '';
  function tellRoom(contents?: RoomContents): void {
    const view = roomNow(contents);
    const said = JSON.stringify(view);
    if (said === toldRoom) return;
    toldRoom = said;
    broadcast('room.changed', { room: view }, true);
  }

  // One opened or closed since is no longer owed.
  function stillOwed(id: string): boolean {
    const ended = mains.get(id);
    if (ended === null) return true;
    try {
      const session = carnetFor(store!, id).sessions.require(id);
      return session.status !== 'running' && session.endedAt === ended;
    } catch {
      return false;
    }
  }

  function noteAlive(clean = false): void {
    const { sensors: overrides } = roomSettings(env, machine);
    const hottest = machine
      .reading()
      ?.sensors.flatMap(({ id, name, temperature, critical }) => {
        const limit = critical ?? sensorOverride({ id, name }, overrides)?.brake;
        return limit === undefined ? [] : [{ name, temperature, critical: limit }];
      })
      .toSorted((a, b) => a.critical - a.temperature - (b.critical - b.temperature))[0];
    if (resumedAt !== undefined && Date.now() - resumedAt >= RESUME_SETTLED_MS) {
      resumedAt = undefined;
      crashes = 0;
    }
    try {
      writeAliveMark(env, {
        ...boot,
        at: Date.now(),
        clean,
        ...(signalled ? { signal: true } : {}),
        ...(hottest ? { hottest } : {}),
        ...(owed.size > 0 ? { owed: [...owed] } : {}),
        ...(mains.size > 0 ? { mains: [...mains.keys()].filter(stillOwed) } : {}),
        ...(resumedAt === undefined ? {} : { resumedAt }),
        ...(crashes > 0 ? { crashes } : {}),
      });
    } catch (error) {
      log.write(`sign of life not written: ${(error as Error).message}`);
    }
  }

  // The list each session's clients were last told, to send it only when it differs.
  const told = new Map<string, string>();
  const notices = new Notices();
  const moved = new Set<string>();
  // Whether the feed moved since the applies were last told.
  let fed = false;
  let stopping: Promise<void> | undefined;
  // What presets.list last answered for each workspace a client listed.
  const listedPresets = new Map<string | undefined, string>();
  const unreadPresets = new Set<string | undefined>();

  function readPresets(workspace: string | undefined) {
    return presetsListData(definitions(env, workspaceOf(workspace, env)).presets());
  }

  // Files change with nobody telling: what was listed is read again and compared.
  function checkPresets(): void {
    if (![...connections].some((connection) => connection.client)) return;
    for (const [workspace, last] of listedPresets) {
      try {
        const text = JSON.stringify(readPresets(workspace));
        unreadPresets.delete(workspace);
        if (text === last) continue;
        listedPresets.set(workspace, text);
        broadcast('presets.changed', workspace ? { workspace } : {}, true);
      } catch (error) {
        if (unreadPresets.has(workspace)) continue;
        unreadPresets.add(workspace);
        log.write(`presets not read: ${(error as Error).message}`);
      }
    }
  }

  function markMoved(event: EventName, payload: object): void {
    const sessions =
      event === 'changes'
        ? (payload as EventPayload<'changes'>).changes.flatMap((change) => change.session ?? [])
        : PENDING_EVENTS.has(event)
          ? [(payload as { session: string }).session]
          : [];
    if (event === 'changes') fed = true;
    // A change of no session may still move the applies.
    if (sessions.length === 0 && event !== 'changes') return;
    if (moved.size === 0) setImmediate(flushMoved);
    for (const session of sessions) moved.add(session);
  }

  function tellJobEvents(session: string): void {
    const carnet = store!.forSession(session);
    const { events, changed } = recordJobMoves(carnet, session);
    for (const event of events) {
      const { id, job, step, agent, text, at } = event;
      broadcast('job.event', { session, id, job, step, agent, text, at }, true);
    }
    if (changed.size === 0) return;
    for (const line of jobLines(carnet, session, changed)) {
      if (line.job !== null && changed.has(line.job)) {
        broadcast('job.changed', { session, line }, false);
      }
    }
  }

  // Before anything can move: what did while no server ran is told now.
  function catchUpJobs(): void {
    for (const session of store!.workspace(null).jobs.steppedSessions()) {
      try {
        baselineJobMoves(store!.forSession(session), session);
        tellJobEvents(session);
      } catch (error) {
        log.write(`session ${session} jobs not read: ${(error as Error).message}`);
      }
    }
  }

  // Nothing changes when the owner's time runs out: the list is read again then.
  const deadlines = new Map<string, NodeJS.Timeout>();
  function armDeadline(session: string, carnet: Carnet, items: readonly PendingItem[]): void {
    clearTimeout(deadlines.get(session));
    const now = carnet.now().getTime();
    const waits = items
      .filter((item) => item.expected?.who === 'owner')
      .map((item) => Date.parse(item.at) + OWNER_DEADLINE_MS - now)
      // Kept past its time, as a commit is while its job has steps under way: at once would loop.
      .map((left) => (left > 0 ? left : OVERDUE_CHECK_MS));
    if (waits.length === 0) return;
    const timer = setTimeout(
      () => {
        if (moved.size === 0) setImmediate(flushMoved);
        moved.add(session);
      },
      Math.min(...waits),
    );
    timer.unref();
    deadlines.set(session, timer);
  }

  // The waiting list, after what its owner's time ran out on is passed up.
  function waitingNow(carnet: Carnet, session: Session): PendingList {
    let list = runners.waiting(carnet, session);
    if (passUpLapsed(carnet, session.id, list.items)) list = runners.waiting(carnet, session);
    armDeadline(session.id, carnet, list.items);
    return list;
  }

  function flushMoved(): void {
    const sessions = [...moved];
    moved.clear();
    if (stopping) return;
    for (const id of sessions) {
      try {
        scheduler?.run(id);
      } catch (error) {
        log.write(`session ${id} steps not started: ${(error as Error).message}`);
      }
      runners?.lead(id);
      try {
        tellJobEvents(id);
        const { carnet, session } = runners.resolve(id);
        for (const line of carnet.supervisor.settle(session.id)) tellReply(session.id, line);
        const list = waitingNow(carnet, session);
        for (const notice of notices.newly(carnet, session, list, runners.isOpen(id))) {
          broadcast('attention', notice, false);
        }
        // With nobody to tell, the next client reads the list afresh.
        if (![...connections].some((connection) => connection.client)) {
          told.delete(session.id);
          continue;
        }
        const text = JSON.stringify(list);
        if (text === told.get(session.id)) continue;
        told.set(session.id, text);
        broadcast('pending.changed', { session: session.id, ...list }, true);
      } catch (error) {
        log.write(`session ${id} waiting list not read: ${(error as Error).message}`);
      }
    }
    if (!fed) return;
    fed = false;
    try {
      tellApplies();
    } catch (error) {
      log.write(`applies not told: ${(error as Error).message}`);
    }
  }

  // What waits as the server starts was told by the last one, or is read by who connects.
  function baselineNotices(): void {
    for (const { name } of listWorkspaces(env)) {
      try {
        const carnet = store!.workspace(name);
        for (const session of carnet.sessions.list({ includeTemp: true })) {
          if (session.interface !== 'rucher') continue;
          const list = runners.waiting(carnet, session);
          notices.baseline(session.id, list, runners.isOpen(session.id));
        }
      } catch (error) {
        log.write(`workspace ${name} waiting lists not read: ${(error as Error).message}`);
      }
    }
  }

  function scheduleAll(): void {
    if (stopping) return;
    for (const { id } of runners?.sessions() ?? []) {
      try {
        scheduler?.run(id);
      } catch (error) {
        log.write(`session ${id} steps not started: ${(error as Error).message}`);
      }
      runners?.lead(id);
    }
  }

  function tellReply(session: string, line: StoredReplyLine): void {
    broadcast('reply.changed', { session, line: replyLineView(line) }, true);
  }

  function failReply(carnet: Carnet, line: StoredReplyLine | null): void {
    if (!line) return;
    const failed = carnet.replies.update(line.id, { state: 'failed' });
    if (failed) tellReply(failed.session, failed);
  }

  // Takes up what was sent back and runs what is queued, once per burst of changes.
  let advancing = false;
  function advanceApplies(): void {
    if (advancing || !applies) return;
    advancing = true;
    setImmediate(() => {
      advancing = false;
      runApplies().catch((error: Error) => log.write(`applies not advanced: ${error.message}`));
    });
  }

  async function runApplies(): Promise<void> {
    await carryOutApplies(await applies!.advance());
    // Not awaited: a commit runs hooks, which must not hold up the queue.
    void retryCommits().catch((error: Error) => log.write(`commits not retried: ${error.message}`));
  }

  function tellCommitted(carnet: Carnet, entries: readonly ApplyEntry[]): void {
    const made = new Map(entries.map((one) => [carnet.applies.agentId(one.id)!, one.agent]));
    for (const [agent, name] of made) {
      carnet.mainContext.enqueue(
        entries[0]!.session,
        applyContext(agent, { name, state: 'committed' }),
      );
    }
  }

  // Whoever leads the job is told, which wakes it.
  function tellLead(carnet: Carnet, agent: Agent, text: string): void {
    const { id: agentId, session, job } = agent;
    // The line names it, so a turn that leaves its commit passes it on.
    const data = { job, text };
    carnet.mainContext.enqueue(session, { kind: 'gesture.answered', agentId, data });
    runners.lead(session);
  }

  async function retryCommits(): Promise<void> {
    for (const { session, ids, result, refused } of await applies!.retryAsked()) {
      const carnet = store!.forSession(session);
      const owners = ids.map((id) => carnet.agents.byId(carnet.applies.agentId(id)!)!);
      const names = [...new Set(owners.map(({ name }) => name))];
      const [first] = owners;
      const { job } = first!;
      const led = job !== null && carnet.jobs.require(session, job).owner === 'orchestrator';
      if (result) {
        tellCommitted(carnet, result.entries);
        if (led) tellLead(carnet, first!, commitMadeText(names));
        await carryOut(result.effects);
        advanceApplies();
      } else {
        log.write(commitFailedText(names, refused!));
        if (led) tellLead(carnet, first!, commitFailedText(names, refused!));
        else handToSession(carnet, first!.id, { from: 'rucher', why: refused! });
      }
    }
    for (const session of new Set(
      appliesNow().flatMap(({ stack }) => stack.map((one) => one.session)),
    )) {
      if (!runners.isOpen(session)) continue;
      for (const handed of takeHandovers(store!.forSession(session), session)) {
        const { agent, from, why, words } = handed;
        await runners.handOver(session, agent, handedCommitText(from, agent, why, words));
      }
    }
  }

  const appliesNow = () =>
    listWorkspaces(env).flatMap(({ name }) => store!.workspace(name).applies.status());

  // Every apply moved since it was last told, whatever moved it.
  const toldApplies = new Map<string, { session: string; view: string }>();

  function tellApplies(): void {
    if (!applies) return;
    const repos = new Map(appliesNow().map((repo) => [repo.repo, repo]));
    for (const name of new Set([...toldApplies.keys(), ...repos.keys()])) {
      const repo = repos.get(name) ?? { repo: name, lock: null, queue: [], stack: [] };
      const session = [...repo.stack, ...repo.queue][0]?.session ?? toldApplies.get(name)?.session;
      if (session) sendApplies(session, repo);
    }
  }

  function sendApplies(session: string, repo: ApplyRepo): void {
    const payload = { session, repo: offered(store!.forSession(session), repo) };
    const view = JSON.stringify(payload.repo);
    const before = toldApplies.get(repo.repo);
    if (before?.view === view) return;
    if (repo.lock || repo.queue.length || repo.stack.length) {
      toldApplies.set(repo.repo, { session, view });
    } else toldApplies.delete(repo.repo);
    broadcast('apply.changed', payload, true);
  }

  async function commitAgent(
    session: string,
    name: string,
    waits: NonNullable<CommitInput['waits']>,
    carried: Carried = awaited,
  ): Promise<PendingAnswer> {
    const { carnet, session: id, engine } = applying(session, 'agent_commit');
    const ids = requireApplied(carnet, id, name);
    const result = await engine.commit(id, { ids, waits });
    // A refused commit held the queue as much as a made one.
    advanceApplies();
    if (!result.done) {
      if (result.behind) {
        return { text: commitWaitsText([name], result.behind, blockedText(result.blocked)) };
      }
      throw notDone(result);
    }
    tellCommitted(carnet, result.entries);
    await carried(carryOut(result.effects));
    return { text: [`${name}: committed.`, ...result.kept].join('\n') };
  }

  async function carryOutApplies(effects: readonly AgentEffect[]): Promise<void> {
    if (!effects.length) return;
    await carryOut(effects);
    applies!.delivered(effects);
  }

  function tellSettled({ id, session, state, blocked }: ApplyEntry): void {
    if (state === 'applying' || state === 'committed' || state === 'unapplied') return;
    const carnet = store!.forSession(session);
    const agent = carnet.agents.byId(carnet.applies.agentId(id)!)!;
    const causes = blocked && blockedCauses(blocked);
    // Kept even while a call waits: that call may be cut, or the server stopped.
    const line = carnet.mainContext.enqueue(
      session,
      applyContext(agent.id, { name: agent.name, state, ...(causes ? { causes } : {}) }),
    );
    asked.get(id)?.push(line.id);
  }

  // What a client may do with each entry.
  const stepHost = (carnet: Carnet, session: Session): StepLiveHost => ({
    items: runners.pending(carnet, session),
    waitReason: (agent) => runners.waitReason(agent),
    closed: !runners.isOpen(session.id),
  });

  function offered(carnet: Carnet, repo: ApplyRepo): ApplyRepo {
    const closed = (entry: ApplyEntry) =>
      carnet.agents.byId(carnet.applies.agentId(entry.id)!)!.status === 'closed';
    const queue = repo.queue.map((entry) => {
      const agent = carnet.agents.byId(carnet.applies.agentId(entry.id)!)!;
      const choices = offeredChoices(carnet, agent, entry);
      return choices.length ? { ...entry, choices } : entry;
    });
    // A commit of everything leaves dropped agents out, and is refused whole over conflict markers.
    const refused = new Set(
      carnet.applies
        .status()
        .flatMap(({ stack }) => stack)
        .filter((entry) => entry.flags?.includes('conflicts') && !closed(entry))
        .map((entry) => entry.session),
    );
    const items = new Map<string, PendingItem[]>();
    // Waiting on the user, it is not said to need nothing of them.
    const asked = (id: number) => {
      const { session } = carnet.agents.byId(id)!;
      const own = items.get(session) ?? pendingItems(carnet, session, []);
      items.set(session, own);
      return own.some((item) => item.id === `agent:${id}` && item.expected?.who === 'human');
    };
    const stack = repo.stack.map((entry) => {
      const waiting = applies?.waitingOn(entry.id);
      return {
        ...entry,
        ...(entry.flags?.includes('conflicts') ? { byHand: true } : {}),
        commitsAll: !closed(entry) && !refused.has(entry.session),
        ...(waiting ? { note: commitWaitNote(waiting.reason) } : {}),
        ...(asked(carnet.applies.agentId(entry.id)!) ? {} : onItsOwn(carnet, entry)),
        owner: carnet.applies.agentId(entry.id)!,
      };
    });
    return labelledRepo(carnet, { ...repo, queue, stack });
  }

  function onItsOwn(carnet: Carnet, entry: ApplyEntry): { onItsOwn?: string } {
    const agent = carnet.agents.byId(carnet.applies.agentId(entry.id)!)!;
    const behind = commitBehind(carnet, agent.id);
    if (behind.length) return { onItsOwn: commitsAfter(behind) };
    const { session, job, status } = agent;
    if (status !== 'test' || entry.flags?.includes('conflicts')) return {};
    if (!permissionFor(carnet, session, job, 'commit')) return {};
    const lead = handedCommit(carnet, agent.id) ? undefined : jobLeader(carnet, session, job!);
    return { onItsOwn: commitsOnceChecked(lead?.name ?? 'the session') };
  }

  // A session whose agents the server runs, and the engine that applies them.
  function applying(reference: string, method: string) {
    const { carnet, session } = runners.resolve(reference);
    if (!applies || !runsAgents(carnet, session.id)) {
      throw new ProtocolError(
        ERROR_CODES.NOT_SUPPORTED,
        `${method}: this session applies its own agents`,
      );
    }
    runners.refuseWhileClosing(session);
    return { carnet, session: session.id, engine: applies };
  }

  async function queueApplies(session: string, agents: readonly string[]) {
    const { carnet, session: id, engine } = applying(session, 'apply.enqueue');
    const refused = await engine.refusals(id, agents);
    if (refused.size) throw new RucherError('APPLY_STATE', applyRefusedText(agents, refused));
    const entries = await engine.enqueue(id, agents);
    advanceApplies();
    return entries.map((entry) => carnet.applies.get(entry.id)!);
  }

  // What `agent_apply` answers: it waits for the queue to have run.
  async function applyList(session: string, agents: readonly string[]): Promise<PendingAnswer> {
    const { carnet, session: id, engine } = applying(session, 'agent_apply');
    const refused = await engine.refusals(id, agents);
    if (refused.size) return { text: applyRefusedText(agents, refused) };
    const entries = await engine.enqueue(id, agents);
    const lines: number[] = [];
    for (const entry of entries) asked.set(entry.id, lines);
    try {
      await runApplies();
      const check = resolvedConfig(env, carnet.workspace).values.get('apply.check');
      const text = entries
        .map((queued) => {
          const entry = carnet.applies.get(queued.id)!;
          return applyLine(entry, {
            check: typeof check === 'string' ? check : undefined,
            choices: applyChoices(entry, false),
            settler: settlerOfApply(carnet, id, entry),
          });
        })
        .join('\n');
      const answered = () => {
        // A stopping server takes the main's turn with it.
        if (!stopping && lines.length) carnet.mainContext.deliver(id, 'tool', lines);
      };
      return { text, answered };
    } finally {
      for (const entry of entries) asked.delete(entry.id);
    }
  }

  const endJobs = jobEnds({
    applying,
    atWork: (agent) => runners.atWork(agent),
    carryOut: (effects) => carryOut(effects),
    notDone: (result) => notDone(result),
    notify: (notice) => broadcast('attention', { ...notice, reason: 'waiting' }, false),
    changed: (id) => {
      try {
        const { carnet, session } = runners.resolve(id);
        const list = waitingNow(carnet, session);
        broadcast('pending.changed', { session: id, ...list }, false);
      } catch (error) {
        log.write(`session ${id} end of job not told: ${(error as Error).message}`);
      }
    },
    log: (line) => log.write(line),
  });

  // What `job_done` answers.
  async function endJob(session: string, request: JobDoneRequest): Promise<PendingAnswer> {
    const done = await endJobs.done(session, request);
    advanceApplies();
    const { job } = request;
    const already = done.committed.length
      ? jobCommittedAnswer(job, done.committed, done.summary)
      : jobEndedAlready(job, done.summary);
    const text = done.first ? jobDoneAnswer(job, done.summary) : already;
    return { text };
  }

  function settlerOfApply(carnet: Carnet, session: string, entry: ApplyEntry) {
    if (entry.state !== 'blocked') return;
    const agent = carnet.agents.byId(carnet.applies.agentId(entry.id)!)!;
    if (serverMove(carnet, session, agent, entry) === 'send-back') return 'server';
    return ownerSettlesApply(carnet, session, agent) ? 'owner' : 'human';
  }

  // What `agent_apply` answers when it takes work back.
  async function takeBack(session: string, agents: readonly string[]): Promise<PendingAnswer> {
    const { carnet, session: id, engine } = applying(session, 'apply.unapply');
    const lines: string[] = [];
    let taken = 0;
    for (const agent of agents) {
      try {
        const { id: agentId } = carnet.agents.require(id, agent);
        const result = await engine.unapply(id, agent, undefined, agentId);
        if (!result.done) throw notDone(result);
        carnet.mainContext.enqueue(id, applyContext(agentId, { name: agent, state: 'unapplied' }));
        lines.push(`${agent}: taken back`);
        taken++;
      } catch (error) {
        lines.push(`${agent}: not taken back, ${(error as Error).message}`);
      }
    }
    advanceApplies();
    if (!taken) throw new RucherError('APPLY_STATE', lines.join('\n'));
    return { text: lines.join('\n') };
  }

  // What `unblock` answers for an apply.
  async function settleApply(
    session: string,
    input: ResolveInput,
    carried?: Carried,
  ): Promise<PendingAnswer> {
    const entry = await resolveApply(session, input, carried);
    const causes = entry.blocked ? `: ${blockedText(entry.blocked)}` : '';
    return { text: `${entry.agent}: ${entry.state}${causes}` };
  }

  // What a tool runs with here.
  const toolRuntime = (carried?: Carried): AgentRuntime => ({
    ...runners.runtime,
    apply: applyList,
    unapply: takeBack,
    resolveApply: (session, input) => settleApply(session, input, carried),
    commit: (session, agent, waits) => commitAgent(session, agent, waits, carried),
    endsWithHandIn: (session, agent) => commands.warnOfEnd(ownerOf(session, agent)),
    room: () => roomNow(),
    endJob,
    push: async (session, held) => ({
      text: await applying(session, 'push').engine.pushAsked(session, held),
    }),
  });

  const notDone = (result: {
    busy?: true;
    behind?: string[] | undefined;
    waiting?: { reason?: string | undefined };
    blocked?: readonly ApplyBlock[] | undefined;
  }) =>
    new RucherError(
      'APPLY_STATE',
      result.behind
        ? commitWaitsText(['the job'], result.behind, blockedText(result.blocked))
        : result.waiting
          ? commitUnderWayText(result.waiting.reason)
          : result.busy
            ? 'Another write holds the repo: try again once it ends'
            : blockedText(result.blocked),
    );

  async function unapply(connection: Connection, reference: string, agent: string, entry?: number) {
    const { carnet, session, engine } = applying(reference, 'apply.unapply');
    const result = await engine.unapply(session, agent, entry);
    if (!result.done) throw notDone(result);
    tellMain(connection, carnet, session, [
      applyContext(carnet.applies.agentId(result.entry.id)!, { name: agent, state: 'unapplied' }),
    ]);
    advanceApplies();
    return result.entry;
  }

  async function commitApplies(
    connection: Connection,
    reference: string,
    input: CommitInput,
    carried: Carried = awaited,
  ) {
    const { carnet, session, engine } = applying(reference, 'apply.commit');
    const result = await engine.commit(session, input);
    advanceApplies();
    if (!result.done) throw notDone(result);
    const agents = new Map(
      result.entries.map((entry) => [carnet.applies.agentId(entry.id)!, entry.agent]),
    );
    tellMain(
      connection,
      carnet,
      session,
      [...agents].map(([id, name]) => applyContext(id, { name, state: 'committed' })),
    );
    await carried(carryOut(result.effects));
    return result;
  }

  // An agent's Apply or Commit asked from a client: the sentence that says what came of it.
  async function serverGesture(
    connection: Connection,
    session: string,
    { agent, gesture, message }: ServerGesture & { agent: string },
    carried?: Carried,
  ): Promise<string> {
    if (gesture === 'apply') {
      const [entry] = await queueApplies(session, [agent]);
      return entry!.waitsFor
        ? `${agent}: queued behind ${entry!.waitsFor}.`
        : `${agent}: queued to be applied.`;
    }
    // By entry: a name used again would also take what a dropped agent left.
    const { carnet } = runners.resolve(session);
    const id = carnet.applies
      .ofAgent(carnet.agents.require(session, agent).id)
      .filter((entry) => entry.state === 'applied')
      .at(-1)?.id;
    const { kept } = await commitApplies(connection, session, { id, message }, carried);
    return [`${agent}: committed.`, ...kept].join('\n');
  }

  async function resolveApply(session: string, input: ResolveInput, carried: Carried = awaited) {
    if (!applies) throw new RucherError('APPLY_STATE', 'The server applies nothing yet');
    const { entry, effects } = await applies.resolve(session, input);
    // Applied and blocked are told as they happen.
    if (entry.state !== 'applied' && entry.state !== 'blocked') tellSettled(entry);
    await carried(carryOutApplies(effects));
    advanceApplies();
    return entry;
  }

  // How a gesture holds its answer for what it then sends the agents.
  type Carried = (effects: Promise<void>) => void | Promise<void>;
  const awaited: Carried = (effects) => effects;
  // The agent's process may be long to close or start.
  const unawaited: Carried = (effects) => {
    effects.catch((error: Error) => log.write(`agent effects failed: ${error.message}`));
  };

  async function sendReply(params: ParsedMethodParams<'pending.reply'>, connection: Connection) {
    const { carnet, session } = runners.resolve(params.session);
    runners.refuseWhileClosing(session);
    const { session: _session, ...input } = params;
    // Approving checks and keeps the models the steps name.
    if (input.option?.startsWith(APPROVE_OPTION)) await runners.readModels();
    const outcome = carnet.supervisor.reply(session.id, input, {
      ...runners.launchHost(session),
      permissions: runners.asked(session.id),
      acting: runners.acting(carnet, session.id),
    });
    if (outcome.permission) {
      const { id, allow, reason, answers, scope } = outcome.permission;
      if (!runners.resolvePermission(id, allow, reason, answers, scope)) {
        failReply(carnet, outcome.line);
        throw new RucherError('PENDING_GONE', `${params.item} no longer waits`);
      }
    }
    if (outcome.apply) {
      try {
        const entry = await resolveApply(session.id, outcome.apply, unawaited);
        if (outcome.line) {
          outcome.line = settleApplyReply(carnet, outcome.line, outcome.apply.choice, entry);
        }
      } catch (error) {
        failReply(carnet, outcome.line);
        throw error;
      }
    }
    if (outcome.server) {
      try {
        const said = await serverGesture(connection, session.id, outcome.server, unawaited);
        if (outcome.line) outcome.line = settleServerReply(carnet, outcome.line, said);
      } catch (error) {
        failReply(carnet, outcome.line);
        throw error;
      }
    }
    if (outcome.held) {
      try {
        await runHeld(carnet, session.id, outcome.held, toolRuntime(unawaited), unawaited);
        runners.lead(session.id);
      } catch (error) {
        failReply(carnet, outcome.line);
        throw error;
      }
    }
    const told = outcome.line?.id;
    tellMain(
      connection,
      carnet,
      session.id,
      outcome.contexts.map((context) => ({ ...context, line: told })),
    );
    for (const line of outcome.updated) tellReply(session.id, line);
    if (outcome.line) tellReply(session.id, outcome.line);
    const carried = carryOut(outcome.effects, { unpauses: true });
    // Only what the session is told must not pass ahead of what an agent is sent.
    const sends = outcome.effects.some(({ type }) => SENDING.includes(type));
    if (outcome.toSession.length > 0 && sends) await carried;
    try {
      const type = outcome.items.find((entry) => entry.id === params.item)?.type;
      for (const { text, label } of outcome.toSession) {
        // An earlier one the session never read would double it.
        if (type === 'apply' || type === 'commit') runners.withdrawServerText(session.id, text);
        await runners.sendServerText(session.id, text, label);
      }
      if (outcome.toThread) {
        const { id, text } = outcome.toThread;
        await new Promise<void>((resolve, reject) => {
          let taken = false;
          const accepted = () => {
            taken = true;
            resolve();
          };
          const input = { id: randomUUID(), text };
          runners.send(session.id, input, { to: 'thread', id }, 'queue', accepted).then(
            () => resolve(),
            (error: Error) => {
              if (!taken) return reject(error);
              log.write(`thread ${id} message not sent: ${error.message}`);
              failReply(carnet, outcome.line);
            },
          );
        });
      }
    } catch (error) {
      failReply(carnet, outcome.line);
      throw error;
    }
    return {
      line: outcome.line && replyLineView(carnet.replies.get(outcome.line.id) ?? outcome.line),
      next: nextItem(carnet, session, outcome, params.item),
      ...(outcome.thread === undefined ? {} : { thread: outcome.thread }),
    };
  }

  function nextItem(
    carnet: Carnet,
    session: Session,
    { items }: ReplyOutcome,
    item: string,
  ): string | null {
    // What is left to its job's owner is never where a gesture leads next.
    const waiting = new Set(
      runners
        .pending(carnet, session)
        .filter((entry) => entry.expected?.who !== 'owner')
        .map((entry) => entry.id),
    );
    const after = items.slice(items.findIndex((entry) => entry.id === item) + 1);
    return after.find((entry) => waiting.has(entry.id))?.id ?? null;
  }

  function broadcast<E extends EventName>(event: E, payload: EventPayload<E>, all: boolean): void {
    markMoved(event, payload as object);
    const line = encodeLine(notification(event, payload as Record<string, unknown>));
    for (const connection of connections) {
      if (connection.client && (all || connection.subscribed)) connection.transport.send(line);
    }
  }

  // After a write: clients see it at once, then the agents move. A runtime failure never undoes
  // the write: the agent's note says why it does not run.
  async function carryOut(
    effects: readonly AgentEffect[],
    options?: { unpauses?: boolean },
  ): Promise<void> {
    try {
      relay.poll((event, payload) => broadcast(event, payload, false));
    } catch (error) {
      // The timer reads them again.
      log.write(`changes not read: ${(error as Error).message}`);
    }
    try {
      await applyEffects(runners.runtime, effects, undefined, options);
    } catch (error) {
      log.write(`agent effects failed: ${(error as Error).message}`);
    }
  }

  // A client's gesture the main did not make: it reads it with what next reaches it.
  function tellMain(
    connection: Connection,
    carnet: Carnet,
    session: string,
    inputs: readonly EnqueueMainContextInput[],
  ): void {
    queueForMain(runners.runtime, carnet, session, inputs, connection.client?.name ?? 'client');
  }

  // The user's own gesture on agents, as a line of the thread; with no agent, only a failure has one.
  function noteUser(
    carnet: Carnet,
    session: string,
    action: AgentAction,
    agents: readonly string[],
    reason?: string,
    failed?: boolean,
    typed?: { message: string; messageAt: string },
  ): void {
    // The server starts and stops nothing for a terminal session.
    if (!runsAgents(carnet, session) || (agents.length === 0 && !failed)) return;
    const note = {
      action,
      by: 'user' as const,
      agents,
      ...(reason === undefined ? {} : { reason }),
      ...typed,
      ...(failed ? { failed } : {}),
    };
    noteAction(carnet, (event, payload) => broadcast(event, payload, false), session, note);
    runners.closeWorked(session, note);
  }

  // A refusal has its line too, in the server's words.
  async function refusalNoted<T>(
    reference: string,
    action: AgentAction,
    agents: readonly string[],
    run: () => Promise<T>,
  ): Promise<T> {
    try {
      return await run();
    } catch (error) {
      const { carnet, session } = runners.resolve(reference);
      noteUser(carnet, session.id, action, agents, (error as Error).message, true);
      throw error;
    }
  }

  function supervisorLine(
    carnet: Carnet,
    session: string,
    name: string,
    text: string,
    options?: DirectLine,
  ): StoredReplyLine {
    const line = carnet.supervisor.direct(session, name, text, options);
    tellReply(session, line);
    return line;
  }

  function gestureLine(
    carnet: Carnet,
    session: string,
    name: string,
    text: string,
    options?: DirectLine,
  ): StoredReplyLine {
    return supervisorLine(carnet, session, name, text, { ...options, gesture: true });
  }

  // One line for each agent the message reaches.
  function writeLines(
    carnet: Carnet,
    session: string,
    target: Exclude<ChatTarget, { to: 'main' }>,
    text: string,
  ): StoredReplyLine[] {
    if (target.to === 'agent') return [supervisorLine(carnet, session, target.name, text)];
    if (!runsAgents(carnet, session)) return [];
    if (target.to === 'all') {
      return runners
        .workingAgents(session)
        .map((name) => supervisorLine(carnet, session, name, text));
    }
    const { discussion, agent } = carnet.discussions.requireThread(session, target.id);
    const question = discussion.item === 'question' ? discussion.n : undefined;
    return [supervisorLine(carnet, session, agent.name, text, { question, thread: true })];
  }

  // Queued before the send, so the agent's end is not told ahead of it; dropped when that fails.
  function tellMessaged(
    connection: Connection,
    carnet: Carnet,
    line: StoredReplyLine,
    text: string,
  ): () => void {
    const agent = line.agentId === null ? undefined : carnet.agents.byId(line.agentId);
    if (!agent || !runsAgents(carnet, line.session)) return () => undefined;
    const { id } = carnet.mainContext.enqueue(line.session, {
      ...messagedContext(agent, text),
      actor: connection.client?.name ?? 'client',
      line: line.id,
    });
    return () => carnet.mainContext.drop(line.session, id);
  }

  async function answerQuestions(params: MethodParams<'questions.answer'>, connection: Connection) {
    const { carnet, session } = runners.resolve(params.session);
    const result = carnet.agents.answer(session.id, params.agent, params.answers);
    const { agent } = result;
    if (runsAgents(carnet, session.id) && result.later) {
      putOffAgent(carnet, session.id, agent.name);
    }
    const lines = runsAgents(carnet, session.id)
      ? params.answers
          .filter(({ answer }) => ![LATER, DISCUSS].includes(answer.trim().toLowerCase()))
          .map(({ n, answer }) =>
            supervisorLine(carnet, session.id, agent.name, answer.trim(), {
              question: n,
              left: result.open,
            }),
          )
      : [];
    const told = lines.at(-1)?.id;
    const contexts = answeredContexts(result, params.answers);
    tellMain(connection, carnet, session.id, [
      ...contexts.map((context) => ({ ...context, line: told })),
      ...jobAnsweredContexts(carnet, result, contexts),
      ...discussionContexts(result.discussing),
    ]);
    await carryOut(result.effects, { unpauses: true });
    return answerResultData(carnet, result);
  }

  async function decideFindings(params: MethodParams<'findings.decide'>, connection: Connection) {
    const { carnet, session } = runners.resolve(params.session);
    const result = carnet.findings.decideAndClose(
      session.id,
      params.agent,
      params.decisions,
      params.override === true,
    );
    const { forkUnavailable, efforts } = runners.launchHost(session);
    const fixes = launchFixes(carnet, session.id, result, params.decisions, {
      forkUnavailable,
      efforts,
    });
    if (runsAgents(carnet, session.id)) {
      gestureLine(
        carnet,
        session.id,
        params.agent,
        params.decisions.map((decision) => `${decision.n}. ${decision.decision}`).join('\n'),
      );
    }
    tellMain(connection, carnet, session.id, [
      ...triagedContexts(result),
      ...discussionContexts(result.discussing),
      ...fixes.contexts,
    ]);
    await carryOut([...result.effects, ...fixes.effects], { unpauses: true });
    if (fixes.inMain) {
      await runners.sendServerText(params.session, fixes.inMain, fixes.inMainLabel!);
    }
    return decideResultData(carnet, result, fixes);
  }

  const resumeAgents = agentResumer({
    store: () => store!,
    resolve: (reference) => runners.resolve(reference),
    resume: (agent, cut, options) => runners.resumeAgent(agent, cut, options),
    log: (line) => log.write(line),
  });

  // What a workspace's specs are seen with: its folders and those of its sessions not archived.
  const specScope = (workspace: string) => {
    const carnet = store!.workspace(workspace);
    const sessions = carnet.sessions.list({ includeTemp: true }).map((session) => session.id);
    return { carnet, sessions };
  };

  // Keeps only what the level uses, so that two holders of one owner compare equal.
  function requireSpecSession(workspace: string, session: string): void {
    if (!specScope(workspace).sessions.includes(session)) {
      throw new RucherError('INVALID_SPEC', `No session ${session} in workspace ${workspace}`);
    }
  }

  function specHolder(workspace: string, { level, session, agent }: SpecHolder): SpecHolder {
    if (level === 'workspace') return { level };
    if (!session) {
      throw new RucherError('INVALID_SPEC', 'Pick a session to attach the folder to');
    }
    requireSpecSession(workspace, session);
    if (level === 'session') return { level, session };
    if (!agent) throw new RucherError('INVALID_SPEC', 'Name the agent that holds the folder');
    return { level, session, agent };
  }

  // A launch on a folder or a preset is named by the server: a refusal before that names its kind or preset.
  const startedName = ({
    name,
    spec,
    preset,
  }: {
    name?: string | undefined;
    spec?: unknown;
    preset?: string | undefined;
  }) => (name ? [name] : spec ? [SPEC_KIND] : preset ? [preset] : []);

  function attachSpec(
    workspace: string,
    input: { path: string; index?: string | undefined },
    { level, session, agent }: SpecHolder,
  ) {
    if (!/^[/~]/.test(input.path)) {
      throw new RucherError('INVALID_SPEC', `The folder is an absolute or ~ path: ${input.path}`);
    }
    const { carnet } = specScope(workspace);
    try {
      const attached =
        level === 'workspace'
          ? carnet.specs.attachToWorkspace(input)
          : carnet.specs.add(session!, { ...input, agent });
      return { folder: attached.path, added: attached.added };
    } catch (error) {
      const attach = agent ?? level;
      const spec = missingIndexLaunch({ ...input, attach }, carnet.env);
      if (!spec || !(error instanceof RucherError)) throw error;
      throw new RucherError(error.code, error.message, error.hint, { spec });
    }
  }

  function detachSpec(
    workspace: string,
    input: { path: string; index?: string | undefined },
    { level, session, agent }: SpecHolder,
    options: { record?: boolean } = {},
  ) {
    const { carnet } = specScope(workspace);
    return level === 'workspace'
      ? carnet.specs.detachFromWorkspace({ ...input, record: options.record })
      : carnet.specs.remove(session!, { ...input, agent, record: options.record });
  }

  // A version of a plan written by the supervisor: the main is told, and the check answers it.
  async function savePlan(
    connection: Connection,
    params: { session: string; agent: string },
    write: (carnet: Carnet, session: string) => { version: number; content: string },
  ) {
    await runners.readModels();
    const { carnet, session } = runners.resolve(params.session);
    const before = carnet.plans.latest(carnet.agents.require(session.id, params.agent).id)?.n;
    const { version, content } = write(carnet, session.id);
    // A plan with no stored version is shown as 0: the first save materializes 1.
    if (version !== (before ?? 0) && !(before === undefined && version === 1)) {
      const agent = carnet.agents.require(session.id, params.agent);
      tellMain(connection, carnet, session.id, [planEditedContext(agent, version)]);
    }
    relay.poll((event, payload) => broadcast(event, payload, false));
    const { problems, warnings } = carnet.plans.check(
      session.id,
      content,
      runners.launchHost(session),
      params.agent,
    );
    return { version, ...(problems ? { problems } : {}), ...(warnings ? { warnings } : {}) };
  }

  const catalogues = () =>
    Object.fromEntries(
      runners.harnesses().map((harness) => [
        harness.id,
        {
          models: harness.models,
          efforts: (model: string) =>
            harness.models?.find((entry) => entry.id === model)?.efforts ?? [],
        },
      ]),
    ) as Partial<Record<string, EditorCatalogue>>;

  const handlers: { [M in MethodName]?: Handler } = {
    initialize: (params: { protocolVersion: number; client: ClientInfo }, connection) => {
      connection.client = params.client;
      log.write(`client ${params.client.name} connected`);
      return {
        protocolVersion: PROTOCOL_VERSION,
        server: { name: 'rucher', version: options.version },
      };
    },
    'server.status': () => ({
      version: options.version,
      protocolVersion: PROTOCOL_VERSION,
      pid: process.pid,
      startedAt,
      socketPath,
      clients: [...connections].filter((connection) => connection.client).length,
      runners: runners.size,
      sessions: runners.sessions(),
      logPath: log.path,
      data: dataStatus(store!.workspace(null)),
      mcp: mcp ? { url: mcp.url } : null,
      harness: binaryStatus(harness),
      compact: runners.compactAvailable(),
      harnesses: runners.harnesses(),
      ...(pauser?.shown() ? { machine: pauser.shown() } : {}),
      room: roomNow(),
    }),
    'machine.use': () => machineUse(machine, room.contents()),
    'server.stop': (params: { force?: boolean }) => {
      if (runners.size > 0 && !params.force) return { stopping: false, runners: runners.size };
      const count = runners.size;
      setImmediate(() => void stop());
      return { stopping: true, runners: count };
    },
    'state.snapshot': (params: { workspace?: string }) => {
      const names = params.workspace
        ? [params.workspace]
        : listWorkspaces(env).map((workspace) => workspace.name);
      // The feed is caught up inside the same read, so subscribing from seq replays nothing.
      const overlays = runners.overlays();
      const emergency = pauser?.emergency() !== undefined;
      const read = () => {
        const capabilities = {
          compact: runners.compactAvailable(),
          ofSession: (id: string) => {
            const session = store!.forSession(id).sessions.require(id);
            return {
              compact: runners.compactAvailable(session),
              detachBlocked: runners.detachBlocked(session),
            };
          },
          inTurn: (agent: number) => runners.runtime.inTurn!(agent),
        };
        const workspaces = names.map((name) => {
          const carnet = store!.workspace(name);
          const jobDone = (session: string, job: number) =>
            applies && runsAgents(carnet, session)
              ? jobDoneOffer(carnet, session, job, endJobs.underWay(session, job))
              : undefined;
          const destination = (session: string, job: number) =>
            jobDestinationView(carnet, session, job);
          const destinationMark = (session: string, fields: LaunchProposalFields) =>
            proposalDestinationMark(carnet, session, fields);
          return enrichStatusView(
            carnet.status.view({ all: true, overlays }),
            { ...capabilities, jobDone, destination, destinationMark },
            (id) => runners.waiting(carnet, carnet.sessions.require(id)),
            (agent) => runners.contextTokens(agent),
            runners.observedEfforts,
            (id) => runners.sessionContextTokens(carnet.sessions.require(id)),
            emergency ? undefined : (agent) => runners.waitReason(agent),
          );
        });
        relay.poll((event, payload) => broadcast(event, payload, false));
        return {
          at: new Date().toISOString(),
          seq: relay.position,
          workspaces,
          runners: runners.info(),
          harnesses: runners.harnesses(),
          ...(pauser?.shown() ? { machine: pauser.shown() } : {}),
          room: roomNow(),
        };
      };
      return store!.read(() => readingAgentsOnce(read));
    },
    'state.subscribe': (params: { since?: number }, connection) => {
      const since = params.since;
      if (since !== undefined && relay.missed(since)) {
        return new Reply({ seq: relay.position, resync: true }, () => {
          connection.subscribed = true;
          endJobs.tellUntold();
        });
      }
      // The backlog follows the result, up to where the feed is then, and live batches after it.
      return new Reply({ seq: relay.position, resync: false }, () => {
        if (since !== undefined && since < relay.position) {
          const changes = relay.backlog(since);
          if (changes.length > 0) {
            connection.transport.send(encodeLine(notification('changes', { changes })));
          }
        }
        connection.subscribed = true;
        endJobs.tellUntold();
      });
    },
    'workspace.list': () => ({
      workspaces: listWorkspaces(env).map((workspace) => ({
        name: workspace.name,
        runDirectory: workspace.runDirectory,
        repos: workspace.repos.map((repo) => repo.name),
      })),
    }),
    'session.list': (params: { workspace?: string; all?: boolean }) => {
      const names = params.workspace
        ? [params.workspace]
        : listWorkspaces(env).map((workspace) => workspace.name);
      return {
        sessions: names.flatMap((name) => {
          const carnet = store!.workspace(name);
          return runners.summaries(
            carnet,
            carnet.sessions.list({ includeTemp: true, includeArchived: params.all }),
          );
        }),
      };
    },
    find: (params: { question: string; workspace?: string; all?: boolean; limit?: number }) => {
      if (!params.workspace && !params.all) {
        throw new ProtocolError(ERROR_CODES.INVALID_PARAMS, 'find needs a workspace, or all');
      }
      const scoped = !!params.workspace && !params.all;
      const names = scoped
        ? [params.workspace!]
        : listWorkspaces(env).map((workspace) => workspace.name);
      const found = names.flatMap((name) => {
        const carnet = store!.workspace(name);
        if (scoped) carnet.search.refresh();
        const { sessions } = carnet.search.find(params.question, { limit: params.limit });
        const summaries = runners.summaries(
          carnet,
          sessions.map((match) => match.session),
        );
        return sessions.map((match, index) => ({
          score: match.score,
          session: summaries[index]!,
          hits: match.hits.map((hit) => {
            const agent = hit.agentId === null ? undefined : carnet.agents.byId(hit.agentId)?.name;
            return {
              source: hit.source,
              title: hit.title,
              snippet: hit.snippet,
              at: hit.at ?? match.session.lastActiveAt,
              ...(agent ? { agent } : {}),
            };
          }),
          partial: match.partial,
        }));
      });
      found.sort((a, b) => b.score - a.score);
      return {
        sessions: found.slice(0, params.limit).map(({ score: _score, ...match }) => match),
      };
    },
    'session.choices': async (params: MethodParams<'session.choices'>) => {
      await runners.readModels();
      return runners.choices(params);
    },
    'session.create': async (params: Parameters<Runners['create']>[0]) => {
      // What the harness offers, and why it cannot run, is checked against this.
      await runners.readModels();
      sweepAged([params.workspace]);
      return { session: runners.create(params) };
    },
    'session.resume': (params: { session: string; takeOver?: boolean }) => {
      sweepAged([runners.resolve(params.session).carnet.workspace!.name]);
      return { session: runners.resume(params.session, { takeOver: params.takeOver }) };
    },
    'session.close': async (params: { session: string }) => {
      const closed = await runners.close(params.session);
      const { carnet, session } = runners.resolve(params.session);
      carnet.launchProposals.dismissOpen(session.id);
      return { session: closed };
    },
    'session.detach': (params: { session: string; confirmed?: boolean }) =>
      runners.detach(params.session, params.confirmed),
    'session.archive': async (params: { session: string; purge?: boolean }) => ({
      session: await runners.archive(params.session, params.purge),
    }),
    'session.rename': (params: { session: string; name: string }) => ({
      session: runners.rename(params.session, params.name),
    }),
    'session.done': (params: { session: string }) => ({ session: runners.done(params.session) }),
    'session.hide': (params: { session: string }) => ({ session: runners.hide(params.session) }),
    'session.pin': (params: { session: string }) => ({ session: runners.pin(params.session) }),
    'session.unpin': (params: { session: string }) => ({ session: runners.unpin(params.session) }),
    'job.rename': (params: MethodParams<'job.rename'>, connection) => {
      const { carnet, session } = runners.resolve(params.session);
      runners.refuseRename(carnet, session);
      const from = carnet.jobs.require(session.id, params.job).title;
      const job = carnet.jobs.rename(session.id, params.job, params.title);
      if (job.title !== from)
        tellMain(connection, carnet, session.id, [jobRenamedContext(job, from)]);
      return { job: { id: job.id, title: job.title } };
    },
    'job.show': (params: MethodParams<'job.show'>) => {
      const { carnet, session } = runners.resolve(params.session);
      return carnet.plans.showJob(session.id, params.job, stepHost(carnet, session));
    },
    'job.stop': async (params: MethodParams<'job.stop'>) => {
      const { carnet, session } = runners.resolve(params.session);
      let reached = false;
      try {
        return await runners.stopJob(
          params.session,
          params.job,
          (agent, error) => noteUser(carnet, session.id, 'stop', [agent], error.message, true),
          (agents) => {
            reached = true;
            noteUser(carnet, session.id, 'stop', agents);
          },
        );
      } catch (error) {
        // Refused before any agent was tried.
        if (!reached) {
          noteUser(carnet, session.id, 'stop', [], (error as Error).message, true);
        }
        throw error;
      }
    },
    'job.done': async (params: MethodParams<'job.done'>) => {
      const { session, job, summary, commit, stamp } = params;
      const done = await endJobs.done(session, {
        job,
        summary: summary?.trim() || JOB_DONE_UNSAID,
        ...(commit === undefined ? {} : { commit }),
        ...(stamp === undefined ? {} : { stamp }),
      });
      advanceApplies();
      return { summary: done.summary };
    },
    'job.step': (params: MethodParams<'job.step'>) => {
      const { carnet, session } = runners.resolve(params.session);
      runners.refuseWhileClosing(session);
      carnet.jobs.require(session.id, params.job);
      const act = params.action === 'skip' ? carnet.steps.skip : carnet.steps.restart;
      act(session.id, params.job, params.step);
      relay.poll((event, payload) => broadcast(event, payload, false));
      return {};
    },
    'permission.cancel': (params: MethodParams<'permission.cancel'>) => {
      const { carnet, session } = runners.resolve(params.session);
      withdrawPermission(carnet, session.id, params.id);
      relay.poll((event, payload) => broadcast(event, payload, false));
      return {};
    },
    'job.resume': (params: MethodParams<'job.resume'>) => {
      const { carnet, session } = runners.resolve(params.session);
      runners.refuseWhileClosing(session);
      carnet.jobs.require(session.id, params.job);
      carnet.steps.hold(session.id, params.job, false);
      const lead = jobLeader(carnet, session.id, params.job);
      if (lead) moveLead(carnet, lead.id, { to: 'resume' });
      relay.poll((event, payload) => broadcast(event, payload, false));
      return {};
    },
    'chat.send': async (params: ChatSendParams, connection) => {
      // Another version could not be sent again under an id that leads back to it.
      const messageId =
        params.messageId && UUID_V4.test(params.messageId) ? params.messageId : randomUUID();
      let lines: StoredReplyLine[] = [];
      let untell = () => {};
      const { target } = params;
      const message = runners.numbered(params.session, target, {
        id: messageId,
        text: params.text,
        ...(params.images?.length ? { images: params.images } : {}),
      });
      // Written first, so it stands where it was sent, not where the agent's turn ended.
      if (target.to !== 'main') {
        const { carnet, session } = runners.resolve(params.session);
        const text = message.text || '[image]';
        lines = writeLines(carnet, session.id, target, text);
        if (target.to === 'agent') untell = tellMessaged(connection, carnet, lines[0]!, text);
      }
      try {
        const state = await runners.send(params.session, message, target, params.mode);
        return { accepted: true, messageId, state };
      } catch (error) {
        untell();
        for (const line of lines) failReply(runners.resolve(params.session).carnet, line);
        runners.forgetImages(messageId);
        throw error;
      }
    },
    'chat.edit': async (params: MethodParams<'chat.edit'>) => ({
      edited: await runners.edit(params.session, params.messageId, params.text, params.images),
    }),
    'chat.force': async (params: MethodParams<'chat.force'>) => ({
      state: await runners.force(params.session, params.messageId),
    }),
    'chat.moment': async (params: MethodParams<'chat.moment'>) => {
      const refused = await runners.moment(params.session, params.messageId, params.moment);
      return refused === undefined ? {} : { refused };
    },
    'chat.withdraw': async (params: { session: string; agent?: string; messageId: string }) => ({
      withdrawn: await runners.withdraw(params.session, params.agent, params.messageId),
    }),
    'chat.interrupt': async (params: { session: string; target: ChatTarget }) => {
      const { target } = params;
      const { carnet, session } = runners.resolve(params.session);
      const stopped: string[] = [];
      let interrupted = false;
      let failed = false;
      try {
        interrupted = await runners.interrupt(
          params.session,
          target,
          (name) => stopped.push(name),
          (name, error) => {
            failed = true;
            noteUser(carnet, session.id, 'stop', [name], error.message, true);
          },
        );
      } catch (error) {
        // Refused before any agent was tried.
        if (!failed && target.to === 'agent') {
          noteUser(carnet, session.id, 'stop', [target.name], (error as Error).message, true);
        }
        throw error;
      } finally {
        noteUser(carnet, session.id, 'stop', stopped);
      }
      return { interrupted };
    },
    'chat.compact': async (params: { session: string; target: ChatTarget; focus?: string }) => ({
      compacted: await runners.compact(params.session, params.target, params.focus),
    }),
    'chat.commands': async (params: ChatCommandsParams) => ({
      commands: await runners.commands(params.session, params.target),
    }),
    'chat.history': async (params: {
      session: string;
      agent?: string;
      thread?: number;
      limit?: number;
      before?: string;
      after?: string;
    }) => {
      const { carnet, session } = runners.resolve(params.session);
      const query = {
        limit: Math.min(params.limit ?? HISTORY_CHUNK, HISTORY_MAX),
        ...(params.after === undefined ? {} : { afterMax: HISTORY_MAX }),
        ...(params.before === undefined ? {} : { before: params.before }),
        ...(params.after === undefined ? {} : { after: params.after }),
      };
      // Read after the transcript: what the model read meanwhile no longer waits.
      const waiting = (agent?: string, thread?: number) =>
        params.before === undefined && params.after === undefined
          ? { queued: runners.queued(session.id, agent, thread) }
          : {};
      const timed = (page: HistoryPage) =>
        page.messages.map((message) => ({ ...message, at: message.at ?? null }));
      if (params.thread !== undefined) {
        const { discussion, agent } = carnet.discussions.thread(session.id, params.thread);
        const page = await threadHistory(
          runners.historyOf(agent.harness),
          runners.conversationRef(agent),
          agentFence(carnet, agent).cwd,
          carnet.discussions.turns(discussion.id),
          discussion.settledAt,
          query,
        );
        return {
          ...page,
          messages: timed(page),
          ...waiting(agent.name, discussion.id),
          nextImage: runners.nextImage(session.id, agent.name),
        };
      }
      if (params.agent !== undefined) {
        const agent = carnet.agents.require(session.id, params.agent);
        const none = { messages: [], start: 0, total: 0 };
        const ref = runners.conversationRef(agent);
        const { cwd } = ref ? agentFence(carnet, agent) : { cwd: '' };
        const actions =
          agent.role === 'orchestrator' ? actionLines(carnet, session.id, agent.name) : [];
        const read = (kept: string, folder: string, extra = query) =>
          runners.historyOf(agent.harness)(kept, folder, extra);
        const own = actions.length
          ? await mainHistory(
              async (extra) => {
                const page: HistoryPage = ref ? await read(ref, cwd, extra) : none;
                return { ...page, messages: timed(page) };
              },
              actions,
              query,
              HISTORY_MAX,
            )
          : undefined;
        const plain = async () => {
          const page: HistoryPage = ref ? await read(ref, cwd) : none;
          return { page, messages: timed(page) };
        };
        const { page, messages } = own ?? (await plain());
        return {
          ...page,
          messages,
          ...(own ? { actions } : {}),
          ...waiting(agent.name),
          nextImage: runners.nextImage(session.id, agent.name),
        };
      }
      const received = receivedLines(carnet, session.id, RECEIVED_LINES);
      const jobs = jobLines(carnet, session.id);
      const actions = actionLines(carnet, session.id);
      const lines: KeptLine[] = [
        ...jobs,
        ...actions,
        ...carnet.replies
          .list(session.id)
          .map((line) => replyEntry(replyLineView(line), received.get(line.id))),
      ].sort(
        // A typed message comes before what it started in the same millisecond.
        (left, right) =>
          left.at.localeCompare(right.at) || Number('message' in right) - Number('message' in left),
      );
      const ref = session.harnessRef ?? session.id;
      const history = runners.historyOf(session.harness);
      const { page, messages } = await mainHistory(
        async (extra) => {
          const page: HistoryPage = session.cwd
            ? await history(ref, session.cwd, extra)
            : { messages: [], start: 0, total: 0 };
          return { ...page, messages: timed(page) };
        },
        lines,
        query,
        HISTORY_MAX,
      );
      const sent = messages.map((message) => {
        const row = message.role === 'user' ? carnet.queue.get(message.id) : undefined;
        return row?.session === session.id ? { ...message, sentAt: row.createdAt } : message;
      });
      return {
        ...page,
        messages: sent,
        jobs,
        actions,
        ...waiting(),
        nextImage: runners.nextImage(session.id),
      };
    },
    'agent.list': (params: { session: string; all?: boolean }) => {
      const { carnet, session } = runners.resolve(params.session);
      const pending = runners.pending(carnet, session);
      const efforts = runners.observedEfforts;
      return {
        agents: (params.all
          ? carnet.status
              .agents(session.id, carnet.agents.list(session.id, { includeClosed: true }))
              .map((agent) => enrichAgent(agent, undefined, efforts))
          : carnet.status
              .session(session)
              .agents.map((agent) => enrichAgent(agent, (id) => runners.contextTokens(id), efforts))
        ).map((agent) => withAsk(agent, pending)),
      };
    },
    'agent.context': (params: { session: string; agent: string }) => {
      const { carnet, session } = runners.resolve(params.session);
      const brief = carnet.loaded(session.id, params.agent);
      return {
        name: brief.name,
        kind: brief.kind,
        context: brief.context,
        task: brief.task,
        mission: brief.mission,
        ...presetData(carnet, brief.agentId),
        attachments: brief.parts
          .filter((part) => part.type !== 'workplace' && part.type !== 'target')
          .map((part) => ({
            type: part.type,
            title: part.title,
            bytes: part.bytes ?? null,
            missing: part.missing === true,
          })),
      };
    },
    'agent.report': (params: { session: string; agent?: string }) => {
      const { carnet, session } = runners.resolve(params.session);
      return { summary: agentReportData(carnet, session.id, params.agent) };
    },
    'agent.create': (params: ParsedMethodParams<'agent.create'>, connection) =>
      refusalNoted(params.session, 'start', startedName(params), async () => {
        const messageAt = new Date().toISOString();
        // Read first: nothing may yield between the checks below and the write.
        await runners.readModels();
        const { carnet, session } = runners.resolve(params.session);
        runners.refuseWhileClosing(session);
        const { forkUnavailable, efforts, models } = runners.launchHost(session);
        const stored =
          params.proposal !== undefined
            ? carnet.launchProposals.requireReady(session.id, params.proposal).fields
            : null;
        const mode = params.mode ?? stored?.mode;
        const cold = mode === 'cold' || forkUnavailable !== null;
        // A proposal's text was written for the person: in doubt, none of it is theirs.
        const words = params.proposal === undefined ? params.typed?.trim() : undefined;
        const jobs = new Set(carnet.jobs.list(session.id).map(({ id }) => id));
        const result = carnet.agents.create(session.id, {
          name: params.name,
          task: params.task,
          kind: params.kind,
          preset: params.preset,
          models,
          forkUnavailable,
          noFork:
            forkUnavailable !== null && mode !== 'cold'
              ? { reason: forkUnavailable, asked: mode }
              : undefined,
          then: params.then,
          job: params.job,
          destination: params.destination,
          target: params.target,
          baseCommit: params.baseCommit,
          isolated: params.isolated,
          cold: cold || undefined,
          fork: !cold && mode === 'fork' ? true : undefined,
          model: params.model,
          harness: params.harness,
          effort: params.effort,
          level: params.level,
          efforts,
          mission: params.mission,
          why: params.why,
          done: params.done,
          budget: params.budget,
          attachments: params.attachments,
          spec: params.spec,
          deliver: params.deliver,
          repo: params.repo,
          proposal: params.proposal,
          cleared: params.cleared,
          proposalVersion: params.proposalVersion,
        });
        // A job that was there already was not asked for by these words.
        const { job } = result.agent;
        if (words && job !== null && !jobs.has(job)) {
          carnet.jobs.claim(session.id, job, { words, source: 'mission' });
        }
        tellMain(connection, carnet, session.id, [
          launchedContext(result.agent, result.cold, result.preset?.name),
        ]);
        const { message } = params;
        const typed = message === undefined ? undefined : { message, messageAt };
        noteUser(carnet, session.id, 'start', [result.agent.name], undefined, false, typed);
        await carryOut(result.effects);
        return {
          agent: carnet.status.agent(carnet.agents.byId(result.agent.id) ?? result.agent),
          mode: result.cold ? 'cold' : 'fork',
          harness: (result.run.harness ?? session.harness ?? harness.id) as HarnessId,
          model: result.run.model ?? null,
          effort: isEffort(result.agent.effort) ? result.agent.effort : null,
          sources: result.sources,
          reportPath: result.reportPath ?? null,
          ...(result.step ? { step: runStepData(result.step) } : {}),
          ...(result.preset ? { preset: result.preset } : {}),
          ...(result.warnings ? { warnings: result.warnings } : {}),
        };
      }),
    'agent.promote': (params: MethodParams<'agent.promote'>, connection) =>
      refusalNoted(params.session, 'promote', [params.agent], async () => {
        await runners.readModels();
        const { carnet, session } = runners.resolve(params.session);
        runners.refuseWhileClosing(session);
        const { forkUnavailable, efforts, models } = runners.launchHost(session);
        const result = carnet.agents.promoteWith(session.id, params.agent, {
          forkUnavailable,
          kind: params.kind,
          isolated: params.isolated,
          baseCommit: params.baseCommit,
          cold: params.mode === 'cold' || undefined,
          fork: params.mode === 'fork' || undefined,
          mission: params.mission,
          why: params.why,
          done: params.done,
          budget: params.budget,
          newName: params.newName,
          target: params.target,
          deliver: params.deliver,
          repo: params.repo,
          efforts,
          models,
        });
        tellMain(connection, carnet, session.id, [
          promotedContext(result.agent, result.cold, result.replaced),
        ]);
        noteUser(carnet, session.id, 'promote', [result.agent.name]);
        await carryOut(result.effects);
        return {
          agent: carnet.status.agent(result.agent),
          mode: result.cold ? 'cold' : 'fork',
          sources: result.sources,
          ...(result.replaced ? { replaced: result.replaced } : {}),
        };
      }),
    'agent.inject': (
      params: {
        session: string;
        agent: string;
        section?: string;
        full?: boolean;
      },
      connection,
    ) => {
      const { carnet, session } = runners.resolve(params.session);
      const result = carnet.agents.inject(session.id, params.agent, {
        section: params.section,
        full: params.full,
      });
      tellMain(connection, carnet, session.id, [injectedContext(result)]);
      relay.poll((event, payload) => broadcast(event, payload, false));
      return { part: result.part, lineCount: result.lineCount, text: result.text };
    },
    'agent.modify': async (
      params: { session: string; agent: string; text: string },
      connection,
    ) => {
      const { carnet, session } = runners.resolve(params.session);
      const result = carnet.agents.modify(session.id, params.agent, params.text);
      const line = runsAgents(carnet, session.id)
        ? supervisorLine(carnet, session.id, result.agent.name, params.text.trim()).id
        : undefined;
      tellMain(connection, carnet, session.id, [
        { ...modifiedContext(result.agent, params.text), line },
      ]);
      await carryOut(result.effects, { unpauses: true });
      return { agent: carnet.status.agent(carnet.agents.byId(result.agent.id) ?? result.agent) };
    },
    'agent.close': async (
      params: { session: string; agent: string; reason?: string },
      connection,
    ) => {
      const { carnet, session } = runners.resolve(params.session);
      const agent = carnet.agents.drop(session.id, params.agent, params.reason);
      if (runsAgents(carnet, session.id)) {
        gestureLine(carnet, session.id, agent.name, params.reason?.trim() || 'Close');
      }
      tellMain(connection, carnet, session.id, [closedContext(agent, params.reason)]);
      await carryOut(runsAgents(carnet, session.id) ? [{ type: 'close', agent: agent.id }] : []);
      return { agent: carnet.status.agent(agent), sandboxRemoved: agent.sandboxRemoved };
    },
    'agent.pause': async (params: MethodParams<'agent.pause'>) => {
      const { carnet, session } = runners.resolve(params.session);
      const stopped: string[] = [];
      try {
        const paused = await runners.pauseAgents(
          params.session,
          params.agents,
          (name) => stopped.push(name),
          (name, error) => noteUser(carnet, session.id, 'stop', [name], error.message, true),
        );
        return { paused };
      } finally {
        noteUser(carnet, session.id, 'stop', stopped);
      }
    },
    'agent.resume': async (params: MethodParams<'agent.resume'>, connection) => {
      const resume = () =>
        resumeAgents(params, {
          onStarted: (carnet, agent) =>
            tellMain(connection, carnet, agent.session, [resumedContext(agent)]),
        });
      const result =
        params.session === undefined || params.preview
          ? await resume()
          : await refusalNoted(params.session, 'resume', params.agents ?? [], resume);
      for (const { session, ...one } of result.agents) {
        if (params.preview) break;
        const { carnet } = runners.resolve(session);
        for (const { agents, reason, failed } of resumeOutcomes([one])) {
          noteUser(carnet, session, 'resume', agents, reason, failed);
        }
      }
      relay.poll((event, payload) => broadcast(event, payload, false));
      return result;
    },
    'command.start': ({ key }: MethodParams<'command.start'>) => runners.startCommand(key),
    'agent.later': (params: { session: string; agent: string; after?: string }, connection) => {
      const { carnet, session } = runners.resolve(params.session);
      const agent = carnet.agents.later(session.id, params.agent, params.after);
      if (runsAgents(carnet, session.id)) {
        gestureLine(
          carnet,
          session.id,
          agent.name,
          params.after ? `Later, after ${params.after}` : 'Later',
        );
      }
      tellMain(connection, carnet, session.id, [laterContext(agent)]);
      relay.poll((event, payload) => broadcast(event, payload, false));
      return { agent: carnet.status.agent(agent) };
    },
    'agent.next': async (params: ParsedMethodParams<'agent.next'>, connection) => {
      await runners.readModels();
      const { carnet, session } = runners.resolve(params.session);
      runners.refuseWhileClosing(session);
      const { label: _label, recommended: _recommended, ...pick } = params.option;
      const result = carnet.agents.next(
        session.id,
        params.agent,
        pick,
        params.text,
        runners.launchHost(session),
      );
      const done = result.server
        ? await serverGesture(connection, session.id, { agent: params.agent, ...result.server })
        : result.done;
      if (runsAgents(carnet, session.id) && !result.open) {
        // A send-back delivers the text to the reviewed agent, a back to the looper.
        const { type } = params.option;
        const words = type === 'send-back' || type === 'back' ? params.text?.trim() : undefined;
        const target = words
          ? (params.option.target ?? carnet.agents.get(session.id, params.agent)?.target)
          : undefined;
        if (words && target) supervisorLine(carnet, session.id, target, words);
        else gestureLine(carnet, session.id, params.agent, done);
      }
      tellMain(connection, carnet, session.id, result.contexts);
      await carryOut(result.effects, { unpauses: true });
      if (result.toMain) {
        await runners.sendServerText(params.session, result.toMain, result.toMainLabel!);
      }
      return {
        done,
        ...(result.open ? { open: result.open } : {}),
        ...(result.proposal ? { proposal: result.proposal } : {}),
      };
    },
    'queue.reorder': (params: { session: string; agents: string[] }) => {
      const { carnet, session } = runners.resolve(params.session);
      const pinned = carnet.agents
        .reorderQueue(session.id, params.agents)
        .filter((agent) => agent.queueOrder !== null)
        .sort((left, right) => left.queueOrder! - right.queueOrder!);
      return { agents: pinned.map((agent) => agent.name) };
    },
    'questions.answer': (params: MethodParams<'questions.answer'>, connection) =>
      answerQuestions(params, connection),
    'findings.decide': (params: MethodParams<'findings.decide'>, connection) =>
      decideFindings(params, connection),
    'discussion.settle': async (params: MethodParams<'discussion.settle'>, connection) => {
      const { carnet, session } = runners.resolve(params.session);
      const settled = carnet.discussions.settlement(session.id, params.thread, params.settle);
      const target = { session: params.session, agent: settled.agent };
      if (settled.item === 'question') {
        const { agent } = await answerQuestions(
          { ...target, answers: [settled.answer] },
          connection,
        );
        return { agent, launched: [], proposals: [], planned: [], askedMain: false };
      }
      const { agent, launched, proposals, planned, askedMain } = await decideFindings(
        { ...target, decisions: [settled.decision] },
        connection,
      );
      return { agent, launched, proposals, planned, askedMain };
    },
    'discussion.open': (
      params: { session: string; agent: string; item: DiscussionItem; n: number },
      connection,
    ) => {
      const { carnet, session } = runners.resolve(params.session);
      const { discussion, opened } = carnet.discussions.openThread(
        session.id,
        params.agent,
        params.item,
        params.n,
      );
      if (opened) {
        if (runsAgents(carnet, session.id)) {
          gestureLine(carnet, session.id, params.agent, 'Discuss', {
            question: params.item === 'question' ? params.n : undefined,
            thread: true,
          });
        }
        tellMain(connection, carnet, session.id, discussionContexts([discussion]));
      }
      relay.poll((event, payload) => broadcast(event, payload, false));
      return { thread: threadView(discussion) };
    },
    'discussion.list': (params: { session: string; agent?: string }) => {
      const { carnet, session } = runners.resolve(params.session);
      return {
        threads: carnet.discussions.listThreads(session.id, params.agent).map(threadView),
      };
    },
    'questions.list': (params: { session: string; agent: string; all?: boolean }) => {
      const { carnet, session } = runners.resolve(params.session);
      return questionsData(carnet, session.id, params.agent, params.all);
    },
    'findings.list': (params: { session: string; agent: string; all?: boolean }) => {
      const { carnet, session } = runners.resolve(params.session);
      return findingsData(carnet, session.id, params.agent, params.all);
    },
    'launch.suggest': async (params: LaunchSuggestInput & { session: string }) => {
      const { carnet, session } = runners.resolve(params.session);
      const { session: _session, ...input } = params;
      const mainTokens =
        session.mode === 'server' ? runners.context(session.id)?.tokens : undefined;
      await runners.readModels();
      return carnet.suggestLaunch(session.id, input, {
        ...runners.launchHost(session),
        mainTokens,
      });
    },
    'launch.request': async (params: MethodParams<'launch.request'>) => {
      const { session: reference, ...request } = params;
      return { proposal: await runners.request(reference, request) };
    },
    'launch.prepare': async (params: ParsedMethodParams<'launch.prepare'>) => {
      await runners.readModels();
      const { session: reference, proposal, ...fields } = params;
      const { carnet, session } = runners.resolve(reference);
      const { forkUnavailable, efforts, models } = runners.launchHost(session);
      const prepared = carnet.launchProposals.prepare(session.id, proposal, fields, {
        forkUnavailable,
        efforts,
        ...(models.length ? { models } : {}),
      });
      relay.poll((event, payload) => broadcast(event, payload, false));
      const versionOf = (stored: LaunchProposalFields) =>
        currentProposalVersion(carnet, session.id, stored);
      return { proposal: enrichProposal(launchProposalView(prepared), versionOf) };
    },
    'launch.dismiss': (params: MethodParams<'launch.dismiss'>, connection) => {
      const { carnet, session } = runners.resolve(params.session);
      const dismissed = carnet.launchProposals.dismiss(session.id, params.proposal);
      tellMain(connection, carnet, session.id, [proposalContext('dismissed', dismissed)]);
      relay.poll((event, payload) => broadcast(event, payload, false));
      return { proposal: params.proposal };
    },
    'presets.list': (params: { workspace?: string }) => {
      const data = readPresets(params.workspace);
      listedPresets.set(params.workspace, JSON.stringify(data));
      return data;
    },
    'kinds.list': (params: { workspace?: string }) =>
      kindsListData(definitions(env, workspaceOf(params.workspace, env)).kinds()),
    'ref.add': (params: { session: string; path: string; agent?: string }) => {
      absolutePath(params.path);
      const { carnet, session } = runners.resolve(params.session);
      return { reference: carnet.references.add(session.id, params.path, { agent: params.agent }) };
    },
    'ref.list': (params: { session: string; agent?: string; all?: boolean }) => {
      const { carnet, session } = runners.resolve(params.session);
      return {
        references: carnet.references.list(session.id, { agent: params.agent, all: params.all }),
      };
    },
    'ref.remove': (params: { session: string; ref: string }) => {
      if (!/^\d+$/.test(params.ref)) absolutePath(params.ref);
      const { carnet, session } = runners.resolve(params.session);
      return { reference: carnet.references.remove(session.id, params.ref) };
    },
    'spec.list': (params: ParsedMethodParams<'spec.list'>) => {
      if (params.session) requireSpecSession(params.workspace, params.session);
      const { carnet, sessions } = specScope(params.workspace);
      const folders = carnet.specs.panel(sessions);
      return {
        folders,
        groups: carnet.specs.groups(sessions, params.session, folders),
      };
    },
    'spec.attach': ({ workspace, folder, index, holder }: ParsedMethodParams<'spec.attach'>) => {
      const input = { path: folder, index };
      return { folder: attachSpec(workspace, input, specHolder(workspace, holder)).folder };
    },
    'spec.detach': ({
      workspace,
      folder,
      index = SPEC_INDEX_FILE,
      holder,
      confirm,
    }: ParsedMethodParams<'spec.detach'>) => {
      const held = specHolder(workspace, holder);
      const { carnet, sessions } = specScope(workspace);
      carnet.specs.refuseLoss(
        sessions,
        { path: folder, indexFile: index },
        held,
        undefined,
        confirm,
      );
      return { folder: detachSpec(workspace, { path: folder, index }, held) };
    },
    'spec.undetach': ({
      workspace,
      folder,
      index,
      holder,
    }: ParsedMethodParams<'spec.undetach'>) => {
      const held = specHolder(workspace, holder);
      const { carnet } = specScope(workspace);
      const input = { path: folder, index };
      return (
        carnet.specs.undetach(held, input) ?? {
          folder: attachSpec(workspace, input, held).folder,
        }
      );
    },
    'spec.move': ({
      workspace,
      folder,
      index = SPEC_INDEX_FILE,
      confirm,
      ...holders
    }: ParsedMethodParams<'spec.move'>) => {
      const input = { path: folder, index };
      const from = specHolder(workspace, holders.from);
      const to = specHolder(workspace, holders.to);
      const { carnet, sessions } = specScope(workspace);
      carnet.specs.refuseLoss(sessions, { path: folder, indexFile: index }, from, to, confirm);
      const moved = attachSpec(workspace, input, to);
      const same =
        from.level === to.level && from.session === to.session && from.agent === to.agent;
      if (same) return { folder: moved.folder };
      try {
        detachSpec(workspace, input, from, { record: false });
      } catch (error) {
        if (moved.added)
          detachSpec(workspace, { path: moved.folder, index }, to, { record: false });
        throw error;
      }
      return { folder: moved.folder };
    },
    'spec.read': ({ workspace, ...asked }: ParsedMethodParams<'spec.read'>) => {
      const { carnet, sessions } = specScope(workspace);
      return carnet.specs.show(sessions, asked);
    },
    'spec.summary': ({ workspace, session }: ParsedMethodParams<'spec.summary'>) => {
      if (session) requireSpecSession(workspace, session);
      const { carnet, sessions } = specScope(workspace);
      return carnet.specs.summary(sessions, session);
    },
    'spec.reattach': ({
      workspace,
      folder,
      index,
      session,
    }: ParsedMethodParams<'spec.reattach'>) => {
      if (session) requireSpecSession(workspace, session);
      const { carnet } = specScope(workspace);
      return carnet.specs.reattach({ path: folder, index, session });
    },
    'spec.forget': ({ workspace, folder, index }: ParsedMethodParams<'spec.forget'>) => {
      const { carnet } = specScope(workspace);
      return carnet.specs.forget({ path: folder, index });
    },
    'spec.restore': ({ workspace, folder, index }: ParsedMethodParams<'spec.restore'>) => {
      const { carnet } = specScope(workspace);
      return carnet.specs.restore({ path: folder, index });
    },
    'apply.resolve': async ({ session, ...input }: ParsedMethodParams<'apply.resolve'>) => {
      const { session: found } = runners.resolve(session);
      runners.refuseWhileClosing(found);
      return { entry: await resolveApply(found.id, input) };
    },
    'apply.enqueue': async ({ session, agents }: ParsedMethodParams<'apply.enqueue'>) => ({
      entries: await queueApplies(session, agents),
    }),
    'apply.unapply': async (
      { session, agent, id }: ParsedMethodParams<'apply.unapply'>,
      connection,
    ) => ({ entry: await unapply(connection, session, agent, id) }),
    'apply.commit': async (
      { session, ...input }: ParsedMethodParams<'apply.commit'>,
      connection,
    ) => {
      const { entries, kept } = await commitApplies(connection, session, input);
      return { entries, ...(kept.length ? { kept } : {}) };
    },
    'apply.status': (params: MethodParams<'apply.status'>) => {
      const { carnet } = runners.resolve(params.session);
      return { repos: carnet.applies.status().map((repo) => offered(carnet, repo)) };
    },
    'plan.show': async (params: MethodParams<'plan.show'>) => {
      await runners.readModels();
      const { carnet, session } = runners.resolve(params.session);
      return carnet.plans.show(
        session.id,
        params.agent,
        params.version,
        runners.launchHost(session),
        () => stepHost(carnet, session),
      );
    },
    'plan.save': (params: MethodParams<'plan.save'>, connection) =>
      savePlan(connection, params, (carnet, session) =>
        carnet.plans.edit(session, params.agent, {
          content: params.content,
          base: params.base,
          author: 'supervisor',
          atWork: (agent) => runners.runtime.atWork!(agent),
        }),
      ),
    'plan.stepChoices': async (params: MethodParams<'plan.stepChoices'>) => {
      await runners.readModels();
      const { carnet, session } = runners.resolve(params.session);
      return carnet.plans.stepChoices(
        session.id,
        params.agent,
        params.step,
        runners.launchHost(session),
      );
    },
    'plan.setStep': (params: MethodParams<'plan.setStep'>, connection) =>
      savePlan(connection, params, (carnet, session) =>
        carnet.plans.setStep(session, params.agent, {
          base: params.base,
          step: params.step,
          field: params.field,
          value: params.value,
          atWork: (agent) => runners.runtime.atWork!(agent),
          host: runners.launchHost(runners.resolve(params.session).session),
        }),
      ),
    'pending.list': (params: { session: string }) => {
      const { carnet, session } = runners.resolve(params.session);
      return waitingNow(carnet, session);
    },
    'pending.reply': (params: ParsedMethodParams<'pending.reply'>, connection) =>
      sendReply(params, connection),
    'permission.resolve': (params: {
      id: string;
      decision: 'allow' | 'deny';
      reason?: string;
      answers?: Record<string, string | string[]>;
      scope?: PermissionScope;
    }) => {
      const asked = runners.askedById(params.id);
      const resolved = runners.resolvePermission(
        params.id,
        params.decision === 'allow',
        params.reason,
        params.answers,
        params.scope,
      );
      if (resolved && asked) {
        const { carnet } = runners.resolve(asked.session);
        if (runsAgents(carnet, asked.session)) {
          const allow = params.decision === 'allow';
          const choice = params.answers
            ? Object.values(params.answers).flat().join(', ')
            : allow
              ? params.scope === 'session'
                ? 'Allow for the session'
                : 'Allow'
              : params.reason
                ? `Deny: ${params.reason}`
                : 'Deny';
          tellReply(
            asked.session,
            carnet.supervisor.answeredPermission(
              asked.session,
              asked,
              choice,
              allow,
              params.reason,
            ),
          );
        }
      }
      return { resolved };
    },
    'config.show': (params: { workspace?: string }) => {
      const workspace = params.workspace ? loadWorkspace(params.workspace, env) : null;
      const resolved = resolvedConfig(env, workspace, { strict: false });
      return {
        workspace: workspace?.name ?? null,
        values: Object.fromEntries(resolved.values),
        sources: Object.fromEntries(resolved.sources),
        problems: workspace?.configProblem
          ? [workspace.configProblem, ...resolved.problems]
          : resolved.problems,
      };
    },
    ...definitionHandlers(env),
    ...settingsHandlers(
      env,
      (workspace) => {
        broadcast('settings.changed', { workspace }, true);
        if (workspace === null) runners.announceHarnesses();
      },
      async (params) => {
        if (params.workspace) return undefined;
        if (Object.keys(lastHarnessLive.login).length) {
          void readHarnessLive();
          return lastHarnessLive;
        }
        await readHarnessLive();
        return lastHarnessLive;
      },
      catalogues,
      () => {
        const reading = machine.reading();
        if (!reading) return undefined;
        const total = reading.memory.total;
        return {
          processors: reading.processors,
          memory: total,
          ...(reading.cpu === undefined ? {} : { cpu: reading.cpu * 100 }),
          ...(total > 0 ? { available: (reading.memory.available / total) * 100 } : {}),
          sensors: reading.sensors.map((sensor) => {
            const survived = notes.survived(sensor, reading.sensors);
            return {
              ...sensor,
              ...(survived === undefined ? {} : { survived }),
              ...(notes.sharesName(sensor, reading.sensors) ? { shared: true } : {}),
            };
          }),
        };
      },
    ),
    ...presetHandlers(env, catalogues),
    ...instructionHandlers(env, (workspace) =>
      broadcast('instructions.changed', { workspace }, true),
    ),
    ...harnessLoginHandlers({
      of: (id) => runners.held(id),
      reread: () => runners.readModels(),
      emit: (status) => {
        lastSignIn[status.harness] = status;
        keepLogin(status);
        broadcast('harness.login', status, true);
      },
      log: (line) => log.write(line),
    }),
    ...apiKeyHandlers(env, () => {
      broadcast('settings.changed', { workspace: null }, true);
    }),
  };

  // What an orchestrator passed up and still waits, by item id.
  function passedUp(session: string): Map<string, { job: number; title: string }> {
    const { carnet, session: row } = runners.resolve(session);
    const marked = carnet.passedUp.list(row.id);
    if (marked.size === 0) return new Map();
    return new Map(
      runners
        .waiting(carnet, row)
        .items.flatMap((item) =>
          item.job && item.passedUp ? [[item.id, { job: item.job.id, title: item.title }]] : [],
        ),
    );
  }

  // The passed up items already told as answered.
  const answeredUp = new Set<string>();

  // An answer that settles what was passed up is for the orchestrator to go on with: call what
  // it returns once the answer is given.
  function settlingPassedUp(session: string): () => void {
    const before = passedUp(session);
    // Waiting again, it was passed up anew.
    for (const id of before.keys())
      answeredUp.delete(`${runners.resolve(session).session.id}:${id}`);
    return () => {
      if (before.size === 0) return;
      const { carnet, session: row } = runners.resolve(session);
      const waits = new Set(runners.waiting(carnet, row).items.map((item) => item.id));
      for (const [id, data] of before) {
        // Calls under way see the same item settled: one of them tells it.
        const key = `${row.id}:${id}`;
        if (waits.has(id) || answeredUp.has(key)) continue;
        answeredUp.add(key);
        carnet.mainContext.enqueue(row.id, { kind: 'lead.answered', data });
      }
      runners.lead(row.id);
    };
  }

  async function answering(
    name: string,
    params: { session: string },
    run: () => unknown,
  ): Promise<unknown> {
    const { session } = params;
    const open = runners.resolve(session);
    waitingNow(open.carnet, open.session);
    const settled = settlingPassedUp(session);
    const result = await run();
    const found = runners.resolve(session);
    userGesture(found.carnet, found.session.id, name, params);
    settled();
    return result;
  }

  async function dispatch(request: Request, connection: Connection): Promise<unknown> {
    const name = request.method;
    if (!isMethodName(name)) {
      throw new ProtocolError(ERROR_CODES.METHOD_NOT_FOUND, `Unknown method ${name}`);
    }
    if (!connection.client && name !== 'initialize') {
      throw new ProtocolError(ERROR_CODES.INVALID_REQUEST, 'initialize first');
    }
    const spec = METHODS[name];
    const handler = handlers[name];
    if (spec.status === 'draft' || !handler) {
      throw new ProtocolError(ERROR_CODES.NOT_SUPPORTED, `${name} is not available yet`);
    }
    const parsed = spec.params.safeParse(request.params ?? {});
    if (!parsed.success) {
      throw new ProtocolError(
        ERROR_CODES.INVALID_PARAMS,
        `Invalid ${name} params: ${z.prettifyError(parsed.error)}`,
      );
    }
    if (name === 'initialize') {
      const version = (parsed.data as { protocolVersion: number }).protocolVersion;
      if (version !== PROTOCOL_VERSION) {
        throw new ProtocolError(
          ERROR_CODES.PROTOCOL_MISMATCH,
          `Server speaks protocol ${PROTOCOL_VERSION}, this client ${version}`,
          {
            server: PROTOCOL_VERSION,
            client: version,
            version: options.version,
            runners: runners.size,
            busy: runners.busy,
          },
        );
      }
    }
    const run = () => handler(parsed.data as never, connection);
    if (!ANSWERS.has(name)) return await run();
    return await answering(name, parsed.data as { session: string }, run);
  }

  function answer(connection: Connection, id: Id | null, run: () => Promise<unknown>): void {
    run().then(
      (result) => {
        const reply = result instanceof Reply ? result : undefined;
        if (id !== null)
          connection.transport.send(encodeLine(success(id, reply ? reply.result : result)));
        reply?.after();
      },
      (error: unknown) => {
        if (!(error instanceof ProtocolError) && !(error instanceof RucherError)) {
          log.write(`internal error: ${(error as Error).stack ?? String(error)}`);
        }
        connection.transport.send(encodeLine(failure(id, errorObject(error))));
      },
    );
  }

  let lastActivity = Date.now();

  function accept(socket: Socket): void {
    const connection: Connection = {
      transport: socketTransport(socket),
      client: undefined,
      subscribed: false,
    };
    connections.add(connection);
    connection.transport.onLine((line) => {
      let message;
      try {
        message = parseLine(line);
      } catch (error) {
        connection.transport.send(encodeLine(failure(null, errorObject(error))));
        return;
      }
      if (message.kind !== 'request') return;
      const request = message.message;
      answer(connection, request.id, () => dispatch(request, connection));
    });
    connection.transport.onClose(() => {
      connections.delete(connection);
      if (connection.client) log.write(`client ${connection.client.name} disconnected`);
      lastActivity = Date.now();
    });
  }

  function sweepAged(only?: readonly string[]): void {
    const names = only ?? listWorkspaces(env).map((workspace) => workspace.name);
    for (const name of names) {
      try {
        for (const session of store!.workspace(name).sessions.sweepAged()) {
          log.write(`session ${session.id} archived by age`);
        }
      } catch (error) {
        log.write(`workspace ${name} not swept: ${(error as Error).message}`);
      }
    }
  }

  async function teardown(): Promise<void> {
    if (net) await new Promise<void>((resolve) => net!.close(() => resolve()));
    if (process.platform !== 'win32') rmSync(socketPath, { force: true });
    await mcp?.close();
    store?.close();
    lock.release();
  }

  try {
    store = openCarnetStore({
      env,
      machineSize: () => readSize(machine),
      ...(options.clock ? { now: options.clock } : {}),
    });
    catchUpJobs();
    const oldWorkflows = takeOldWorkflowsWarning(env, 'server', listWorkspaces(env));
    if (oldWorkflows) log.write(oldWorkflows);
    // The lock is held, so a session still held by a server was left by a dead one.
    // Before the release, which ends their turns.
    if (cut) for (const id of store.serverSessionsMidTurn()) mains.set(id, null);
    for (const id of store.releaseServerSessions()) {
      log.write(`session ${id} released`);
      // Their runners died with the previous server.
      try {
        // A deferred fork still starts when its session is opened.
        stopRunningAgents(carnetFor(store, id), id, causes.server, {
          keepDeferred: true,
          keepWaiting: true,
        });
      } catch (error) {
        log.write(`session ${id} agents not stopped: ${(error as Error).message}`);
      }
    }
    markStoppedAgents(store, causes, { startup: true, log: (line) => log.write(line) });
    noteAlive();
    applies = new ApplyEngine(store, {
      env,
      log: (line) => log.write(line),
      changed: (session, repo) => {
        sendApplies(session, repo);
        // A repo set free may let a step start.
        setImmediate(scheduleAll);
      },
      room: ({ id, session, agent }, command, signal, run, waits, before) => {
        let note: string | null = null;
        const carnet = carnetFor(store!, session);
        const check = {
          key: `check:${id}`,
          owner: ownerOf(session, carnet.agents.get(session, agent)?.id),
          command,
          points: commandPoints(command, heavyList(carnet)),
          check: before ?? ('apply' as const),
        };
        return room.check(check, signal, run, (reason) => {
          waits?.(reason);
          try {
            const found = carnet.agents.get(session, agent);
            if (!found) return;
            if (reason === undefined) carnet.agents.moveStatus(found.id, found.status, note);
            else {
              const waiting = `check waits for room: ${reason}`.slice(0, 60);
              if (!found.note?.startsWith('check waits')) note = found.note;
              carnet.agents.moveStatus(found.id, found.status, waiting);
              log.write(`apply ${id} ${waiting}`);
            }
            relay.poll((event, payload) => broadcast(event, payload, false));
          } catch (error) {
            log.write(`apply ${id} wait not noted: ${(error as Error).message}`);
          }
        });
      },
      blocked: (session, agent, id, blocked) => {
        broadcast('apply.blocked', { session, agent, id, blocked }, true);
        // A pass moves what was blocked before it, not what it blocks itself.
        advanceApplies();
      },
      settled: tellSettled,
      resumable: ({ harnessRef, harness: ran }) => !!harnessRef && (!ran || runsHarness(ran)),
    });
    // Before anything starts: what still runs keeps its points.
    commands = heavyCommands(options.commands ?? room);
    // Before any client can ask for an apply.
    await applies.recover();
    for (const workspace of listWorkspaces(env)) REVIEW_TARGETS.removeStaging(workspace);
    // Not awaited: nothing waits for references to go.
    void applies.sweepReviewRefs().catch((error: Error) => log.write(error.message));
    endJobs.recover(store, applies);
    const purged = store.workspace(null).changes.purge();
    if (purged > 0) log.write(`changes feed: ${purged} old changes purged`);
    store.workspace(null).agentLines.purge();
    store.workspace(null).replies.purge();
    store.workspace(null).loadJournal.purge();
    sweepAged();
    const feed = new AgentFeed(store, (line) => log.write(line));
    feed.prime();
    relay = new Relay(store, feed);
    const channel: MainChannel = {
      context: (session, via) => runners.mainContext(session, via),
      inThread: (agent) => runners.inThread(agent),
      agentToolDone: (agent) => runners.agentToolDone(agent),
      compactingAtStart: (agent) => runners.compactingAtStart(agent),
      agentPausing: (agent) => runners.agentPausing(agent),
      noteCommand: (session, agent, command) => commands.note(ownerOf(session, agent), command),
      processStarted: (session, agent, pid, mark) =>
        machine.track(ownerOf(session, agent), mark, pid),
    };
    harness = options.harness(store, channel);
    others = options.otherHarnesses?.(store, channel) ?? [];
    runners = new Runners({
      others,
      pick: (lead, names) => chooser.pick(lead, names),
      store,
      env,
      harness,
      tokens,
      mcpUrl: () => mcp!.url,
      resuming: (session) => resuming.has(session),
      emit: (event, payload) => broadcast(event, payload, true),
      changed: () => {
        relay.poll((event, payload) => broadcast(event, payload, false));
        advanceApplies();
      },
      settle: (session) =>
        relay.settle(session, (event, payload) => broadcast(event, payload, false)),
      log: (line) => log.write(line),
      closeTimeoutMs: options.closeTimeoutMs,
      compactTimeoutMs: options.compactTimeoutMs,
      harnessReadTimeoutMs: options.harnessReadTimeoutMs,
      room,
      machine,
      commands,
      thaw: (agent) => pauser?.release(agent),
      spare: (agent) => pauser?.spare(agent),
      emergency: () => pauser?.emergency(),
      pauseToolWaitMs: options.pause?.toolWaitMs,
      wakeDelayMs: options.wakeDelayMs,
      history: options.history,
    });
    for (const command of endedEarly.splice(0)) runners.commandEnded(command);
    scheduler = new Scheduler({
      store,
      runners,
      // Not awaited: the ready steps ask for room together.
      run: (effects) => {
        for (const effect of effects) void carryOut([effect]);
      },
      reviewsWritten: (session, job) => {
        void applies
          ?.dropReviewRefs(session, job)
          .catch((error: Error) => log.write(`apply refs of job ${job} kept: ${error.message}`));
      },
      log: (line) => log.write(line),
    });
    mcp = await startMcpListener(
      store,
      tokens,
      (line) => log.write(line),
      {
        ...toolRuntime(),
        resume: (session, agents) =>
          resumeAgents({ session, agents }, { within: RESUME_ANSWER_MS, paused: true }),
      },
      () => {
        relay.poll((event, payload) => broadcast(event, payload, false));
        advanceApplies();
      },
      settlingPassedUp,
    );
    baselineNotices();
    // What a choice or a hand in left to do when the last server stopped.
    carryOutApplies(applies.owed()).catch((error: Error) =>
      log.write(`apply effects not carried out: ${error.message}`),
    );
    advanceApplies();
    net = createServer(accept);
    mkdirSync(dirname(socketPath), { recursive: true, mode: 0o700 });
    // The socket only gets 0600 once bound: a private folder covers the moment before.
    if (process.platform !== 'win32') chmodSync(dirname(socketPath), 0o700);
    // The lock is held, so a socket file left here belongs to a dead server.
    if (process.platform !== 'win32') rmSync(socketPath, { force: true });
    await new Promise<void>((resolve, reject) => {
      net!.once('error', reject);
      net!.listen(socketPath, () => {
        net!.off('error', reject);
        resolve();
      });
    });
  } catch (error) {
    await teardown();
    throw error;
  }
  if (process.platform !== 'win32') chmodSync(socketPath, 0o600);
  log.write(`server ${options.version} started, pid ${process.pid}, socket ${socketPath}`);
  for (const one of [harness, ...others]) {
    const warning = one.binary && versionWarning(one.binary);
    if (warning) log.write(`warning: ${warning}`);
  }
  // Not awaited: a harness slow to answer does not hold the server back.
  void runners.readModels();

  function heavyCommands(shares: CommandRoom): HeavyCommands {
    const { loadJournal } = store!.workspace(null);
    return new HeavyCommands({
      env,
      room: shares,
      machine,
      rucher: options.rucher ?? [process.execPath, process.argv[1]!],
      heavy: (session) => heavyList(store!.forSession(session)),
      code: async ({ session, agent }, command, folder, signal) => {
        const folders = agent === undefined ? undefined : exitFolders(command, folder);
        if (!folders) return undefined;
        const found = store!.forSession(session).agents.byId(agent!);
        return found && WORKSPACE_PROVIDER.codeOf(found, folders, env, signal);
      },
      journal: {
        ask: ({ session, agent = null }, command, points, folder) => {
          const name = agent === null ? null : agentName(agent);
          return loadJournal.askCommand({
            session,
            agent,
            agentName: name,
            command,
            points,
            folder,
          });
        },
        code: (id, code) => loadJournal.setCommandCode(id, code),
        start: (id) => loadJournal.startCommand(id),
        end: (id, end) => loadJournal.endCommand(id, end),
        open: () => loadJournal.openCommands().map(({ id }) => id),
      },
      frozen: ({ agent }) => agent !== undefined && pauser?.holds(agent) === true,
      // One found again may end before there is anyone to tell.
      ended: (command) => {
        const told = runners as Runners | undefined;
        if (told) told.commandEnded(command);
        else endedEarly.push(command);
      },
      log: (line) => log.write(line),
    });
  }

  function readChanges(read: 'poll' | 'settleAll'): void {
    try {
      relay[read]((event, payload) => broadcast(event, payload, false));
    } catch (error) {
      log.write(`relay error: ${(error as Error).message}`);
    }
  }

  const poll = setInterval(() => readChanges('poll'), options.pollMs ?? 250);

  // What no change calls for: a repo freed by hand, a lock or a refusal that only time ends.
  const applyPoll = setInterval(() => {
    applies!
      .sweep()
      .catch((error: Error) => log.write(`applies not swept: ${error.message}`))
      .finally(advanceApplies);
  }, options.applyPollMs ?? 60_000);
  applyPoll.unref();

  const presetPoll = setInterval(checkPresets, options.presetPollMs ?? 2000);

  // A setting says who is to settle what waits, and no write to Carnet tells that it changed.
  function settingsChanged(): void {
    if (stopping) return;
    for (const { id } of runners.sessions()) {
      try {
        const { carnet } = runners.resolve(id);
        relay.reread(id, carnet.workspace!.name, (event, payload) =>
          broadcast(event, payload, false),
        );
        if (moved.size === 0) setImmediate(flushMoved);
        moved.add(id);
      } catch (error) {
        log.write(`session ${id} not read after a setting: ${(error as Error).message}`);
      }
    }
  }
  let settling: NodeJS.Timeout | undefined;
  const { config } = rucherPaths(env);
  type FolderStamp = { ino: number; birthtimeMs: number };
  type HeldWatch = FolderStamp & {
    watcher: ReturnType<typeof watch>;
    directory: string;
  };
  const folders = new Map<string, HeldWatch>();
  const linked = new Map<string, HeldWatch>();
  const touched = new Set<string | null>();
  const instructionsTouched = new Set<string | null>();
  const repoHolders = new Map<string, Set<string>>();
  const definitionFolders = ['profiles', 'kinds', 'presets'] as const;
  const instructionNames = new Set(['AGENTS.md', 'CLAUDE.md']);
  const unwatched = (error: Error) => log.write(`settings not watched: ${error.message}`);
  const arm = () => {
    clearTimeout(settling);
    settling = setTimeout(announce, 100);
    settling.unref();
  };
  const dropWatch = (held: Map<string, HeldWatch>, key: string) => {
    const current = held.get(key);
    if (!current) return;
    current.watcher.close();
    held.delete(key);
  };
  const sameFolder = (held: HeldWatch, stamp: FolderStamp, directory: string) =>
    held.ino === stamp.ino &&
    held.birthtimeMs === stamp.birthtimeMs &&
    held.directory === directory;
  const folderStamp = (directory: string): FolderStamp | undefined => {
    try {
      const stat = statSync(directory);
      return stat.isDirectory() ? { ino: stat.ino, birthtimeMs: stat.birthtimeMs } : undefined;
    } catch {
      return undefined;
    }
  };
  // Watch the folder, not the tree: on Linux a recursive watch goes silent after a rename.
  const watchFolder = (directory: string, onChange: (filename: string) => unknown) => {
    const stamp = folderStamp(directory);
    if (!stamp) {
      dropWatch(folders, directory);
      return;
    }
    const current = folders.get(directory);
    if (current && sameFolder(current, stamp, directory)) return;
    dropWatch(folders, directory);
    try {
      const watcher = watch(directory, { persistent: false }, (_event, filename) => {
        if (onChange(filename ? String(filename) : '') !== false) arm();
      });
      watcher.on('error', (error) => {
        unwatched(error);
        dropWatch(folders, directory);
      });
      folders.set(directory, { watcher, directory, ...stamp });
    } catch (error) {
      unwatched(error as Error);
    }
  };
  const watchLinked = (path: string, workspace: string | null, instructions = false) => {
    const key = `${workspace ?? ''}\n${path}`;
    try {
      if (!lstatSync(path).isSymbolicLink()) {
        dropWatch(linked, key);
        return;
      }
      const directory = dirname(realpathSync(path));
      const stamp = folderStamp(directory);
      if (!stamp) {
        dropWatch(linked, key);
        return;
      }
      const current = linked.get(key);
      if (current && sameFolder(current, stamp, directory)) return;
      dropWatch(linked, key);
      const watcher = watch(directory, { persistent: false }, () => {
        if (instructions) instructionsTouched.add(workspace);
        else touched.add(workspace);
        arm();
      });
      watcher.on('error', (error) => {
        unwatched(error);
        dropWatch(linked, key);
      });
      linked.set(key, { watcher, directory, ...stamp });
    } catch {
      // A dangling or unreadable link is left to the next write.
      dropWatch(linked, key);
    }
  };
  const watchDefinitions = (root: string, workspace: string | null) => {
    for (const name of definitionFolders) {
      watchFolder(join(root, name), () => touched.add(workspace));
    }
  };
  const workspaces = join(config, 'workspaces');
  const watchRepoRoots = (listed: Iterable<string>) => {
    const next = new Map<string, Set<string>>();
    for (const name of listed) {
      try {
        for (const repo of loadWorkspace(name, env).repos) {
          const holders = next.get(repo.path) ?? new Set<string>();
          holders.add(name);
          next.set(repo.path, holders);
        }
      } catch {
        // A workspace that cannot be loaded is left to the next write.
      }
    }
    for (const path of repoHolders.keys()) {
      if (!next.has(path)) dropWatch(folders, path);
    }
    repoHolders.clear();
    for (const [path, holders] of next) {
      repoHolders.set(path, holders);
      watchFolder(path, (filename) => {
        if (filename && !instructionNames.has(filename)) return false;
        for (const workspace of repoHolders.get(path) ?? []) instructionsTouched.add(workspace);
      });
    }
  };
  const watchRepos = (name: string) => {
    const directory = join(workspaces, name);
    watchFolder(join(directory, 'repos'), () => instructionsTouched.add(name));
  };
  const watchWorkspace = (name: string) => {
    const directory = join(workspaces, name);
    watchFolder(directory, (filename) => {
      if (!filename || filename === 'workspace.json') {
        touched.add(name);
        watchRepos(name);
      }
      if (!filename || instructionNames.has(filename) || filename === 'repos') {
        instructionsTouched.add(name);
        watchRepos(name);
      }
      if (!filename || definitionFolders.includes(filename as (typeof definitionFolders)[number])) {
        watchDefinitions(directory, name);
      }
    });
    watchDefinitions(directory, name);
    watchRepos(name);
    watchLinked(join(directory, 'workspace.json'), name);
    watchLinked(join(directory, 'AGENTS.md'), name, true);
    watchLinked(join(directory, 'CLAUDE.md'), name, true);
  };
  const workspaceNameOf = (path: string): string | undefined => {
    const rest = relative(workspaces, path);
    if (!rest || rest.startsWith(`..${sep}`) || rest === '..') return undefined;
    return rest.split(sep)[0];
  };
  const dropMissingWorkspaces = (listed: Set<string>) => {
    for (const path of folders.keys()) {
      const name = workspaceNameOf(path);
      if (name && !listed.has(name)) dropWatch(folders, path);
    }
    for (const key of linked.keys()) {
      const name = key.split('\n')[0];
      if (name && !listed.has(name)) dropWatch(linked, key);
    }
  };
  const watchListedWorkspaces = () => {
    try {
      if (!existsSync(workspaces)) {
        dropMissingWorkspaces(new Set());
        watchRepoRoots([]);
        return;
      }
      const listed = readdirSync(workspaces);
      dropMissingWorkspaces(new Set(listed));
      for (const name of listed) watchWorkspace(name);
      watchRepoRoots(listed);
    } catch (error) {
      unwatched(error as Error);
    }
  };
  const watchWorkspaces = () => {
    watchFolder(workspaces, () => watchListedWorkspaces());
    watchListedWorkspaces();
  };
  const announce = () => {
    watchDefinitions(config, null);
    watchFolder(join(config, 'rules'), () => instructionsTouched.add(null));
    watchWorkspaces();
    watchLinked(join(config, 'config.json'), null);
    settingsChanged();
    if (touched.size > 0 || instructionsTouched.size === 0) {
      const pages = touched.size ? [...touched] : [null];
      for (const workspace of pages) broadcast('settings.changed', { workspace }, true);
      if (pages.includes(null)) runners.announceHarnesses();
    }
    touched.clear();
    const files = [...instructionsTouched];
    instructionsTouched.clear();
    for (const workspace of files) broadcast('instructions.changed', { workspace }, true);
  };
  try {
    mkdirSync(config, { recursive: true });
    watchFolder(config, (filename) => {
      if (!filename || filename === 'config.json' || filename === 'keys.json') touched.add(null);
      if (!filename || filename === 'workspaces') watchWorkspaces();
      if (!filename || filename === 'rules') {
        watchFolder(join(config, 'rules'), () => instructionsTouched.add(null));
      }
      if (!filename || definitionFolders.includes(filename as (typeof definitionFolders)[number])) {
        watchDefinitions(config, null);
      }
    });
    watchDefinitions(config, null);
    watchFolder(join(config, 'rules'), () => instructionsTouched.add(null));
    watchLinked(join(config, 'config.json'), null);
    watchWorkspaces();
  } catch (error) {
    unwatched(error as Error);
  }
  const proposer = new RaiseProposer({
    env,
    machine,
    room,
    carnet: () => store!.workspace(null),
    survived: notes.survived,
    log: (line) => log.write(line),
  });
  pauser = new Pauser({
    chooser,
    env,
    machine,
    room,
    notes,
    agents: runners!.pausable,
    stuck: (agents, sensor, config, advice) => {
      const told = new Set<string>();
      for (const agent of agents) {
        try {
          const row = store!.workspace(null).agents.byId(agent);
          if (!row || told.has(row.session)) continue;
          carnetFor(store!, row.session).mainContext.enqueue(
            row.session,
            sensorContext(sensor, config, advice),
          );
          told.add(row.session);
        } catch (error) {
          log.write(`agent ${agent}: sensor not told: ${(error as Error).message}`);
        }
      }
      return told.size > 0;
    },
    changed: (machine) => {
      broadcast('machine.changed', machine ? { machine } : {}, true);
    },
    strained: () => proposer.strained(),
    log: (line) => log.write(line),
    ...options.pause,
  });
  room.changed = tellRoom;
  unread = machine.onReading(() => {
    pauser!.read();
    room.read();
    // An emergency that starts or ends moves what may be forced, and nothing in the room.
    try {
      tellRoom();
    } catch (error) {
      log.write(`room not told: ${(error as Error).message}`);
    }
    proposer.read();
  });
  machine.start();
  for (const { id, session, entry } of store!.workspace(null).agents.roomEntries()) {
    try {
      const carnet = carnetFor(store!, session);
      const agent = carnet.agents.byId(id)!;
      const { archivedAt } = carnet.sessions.require(session);
      if (!archivedAt && runsAgents(carnet, session)) runners.restoreQueued(agent, entry);
      else {
        carnet.agents.leaveRoom(id);
        carnet.agents.keepRoomEntry(id, null);
      }
    } catch (error) {
      log.write(`agent ${id} of ${session} not queued again: ${(error as Error).message}`);
    }
  }

  // A paused agent goes on from its place in the queue: without one, nothing would.
  for (const agent of store!.workspace(null).agents.atWork()) {
    if (agent.stopped?.kind !== 'paused' || runners!.isQueued(agent.id)) continue;
    // A token limit holds an orchestrator out of the queue.
    if (agent.role === 'orchestrator') continue;
    try {
      const carnet = carnetFor(store!, agent.session);
      if (!runsAgents(carnet, agent.session) || runners!.rejoin(agent)) continue;
      carnet.agents.markStopped(agent.id, { kind: 'down', cause: causes.server });
    } catch (error) {
      log.write(
        `agent ${agent.id} of ${agent.session} not marked down: ${(error as Error).message}`,
      );
    }
  }

  room.recoverWaits();

  // After the places in the queue, whose messages are not sent twice.
  try {
    runners!.recoverMessages();
  } catch (error) {
    log.write(`unread messages not sent again: ${(error as Error).message}`);
  }

  if (cut) void resumeWhatWasCut(cut);

  async function resumeWhatWasCut(cut: (agent: Agent) => boolean): Promise<void> {
    try {
      const take = resumeAll(store!).take.filter(cut);
      owed = new Set(take.map(({ id }) => id));
      for (const { session } of take) resuming.add(session);
      if (owed.size + mains.size === 0) return;
      for (const id of mains.keys()) {
        try {
          mains.set(id, carnetFor(store!, id).sessions.require(id).endedAt);
        } catch (error) {
          mains.delete(id);
          log.write(`session ${id} not reopened: ${(error as Error).message}`);
        }
      }
      resumedAt = Date.now();
      // Before anything starts: a crash from here on is counted.
      noteAlive();
      // One process at a time, as they start outside the room.
      // Entries are removed as it goes, which a map's iteration allows.
      for (const id of mains.keys()) {
        if (stopping) return;
        if (stillOwed(id)) {
          // Owed until it is up.
          mains.set(id, null);
          openSession(id);
          await runners!.up(id);
        }
        // Still owed by a server that stopped meanwhile.
        if (stopping) return;
        mains.delete(id);
      }
    } catch (error) {
      log.write(`sessions not resumed: ${(error as Error).message}`);
      resuming.clear();
      return;
    }
    const resumed = resumeAgents(
      {},
      {
        only: ({ id }) => owed.has(id),
        // One refused because the server stops is still owed.
        onAnswered: ({ id }) => {
          if (!stopping) owed.delete(id);
        },
      },
    );
    // The call above put every agent back at work or in line.
    const held = [...resuming];
    resuming.clear();
    for (const session of held) runners!.lead(session);
    try {
      for (const { session, agent, started, reason } of (await resumed).agents) {
        if (!started) log.write(`agent ${agent} of ${session} not resumed: ${reason}`);
      }
    } catch (error) {
      log.write(`agents not resumed: ${(error as Error).message}`);
    }
  }

  // Reopened only: nothing of its cut turn is sent again.
  function openSession(id: string): void {
    try {
      const carnet = carnetFor(store!, id);
      if (carnet.sessions.require(id).archivedAt || !runsAgents(carnet, id)) return;
      runners!.resume(id);
    } catch (error) {
      log.write(`session ${id} not reopened: ${(error as Error).message}`);
    }
  }

  const alive = setInterval(() => {
    noteAlive();
    // A limit that lifts and a wait that grows old change who may start.
    room.pump();
    runners!.limitsDue();
    void runners!
      .idleDue(options.idleAgent)
      .catch((error: Error) => log.write(`idle agents not checked: ${error.message}`));
    // For what no write tells, such as a changed setting.
    scheduleAll();
    try {
      // A running server saw every terminal it finds closed.
      const found = markStoppedAgents(store!, causes, {
        startup: false,
        log: (line) => log.write(line),
      });
      if (found) relay.poll((event, payload) => broadcast(event, payload, false));
    } catch (error) {
      log.write(`stopped agents not checked: ${(error as Error).message}`);
    }
  }, options.aliveMs ?? MACHINE_INTERVAL_MS);
  alive.unref();

  const idleLimit = (options.idleMinutes ?? configuredIdleMinutes(env)) * 60_000;
  const idle = setInterval(
    () => {
      const busy =
        runners.size + runners.waitingForRoom > 0 ||
        runners.awaitingLimit ||
        [...connections].some((connection) => connection.client);
      if (busy) lastActivity = Date.now();
      else if (idleLimit > 0 && Date.now() - lastActivity >= idleLimit) {
        log.write('idle: stopping');
        void stop();
      }
    },
    Math.min(Math.max(idleLimit / 4, 250), 60_000),
  );
  idle.unref();

  let resolveStopped!: () => void;
  const stopped = new Promise<void>((resolve) => {
    resolveStopped = resolve;
  });

  function stop(options: { signal?: boolean } = {}): Promise<void> {
    // Before their close ends their turns.
    if (!stopping) {
      try {
        for (const id of store!.serverSessionsMidTurn()) mains.set(id, null);
      } catch (error) {
        log.write(`sessions mid-turn not noted: ${(error as Error).message}`);
      }
    }
    if (options.signal) {
      signalled = true;
      // At once: the machine may not leave the time to finish.
      noteAlive();
    }
    stopping ??= (async () => {
      clearInterval(poll);
      // The next server takes what it finds as seen: a change not read now is never told.
      readChanges('settleAll');
      clearInterval(presetPoll);
      clearInterval(applyPoll);
      for (const held of folders.values()) held.watcher.close();
      for (const held of linked.values()) held.watcher.close();
      clearTimeout(settling);
      clearInterval(idle);
      clearInterval(alive);
      commands.stop();
      machine.stop();
      unread?.();
      // Before anything is asked of them.
      pauser?.stop();
      chooser.stop();
      room.stop();
      runners.shuttingDown();
      await scheduler?.stop();
      await applies?.stop();
      await runners.closeAll();
      noteAlive(true);
      const closed = [...connections].map(
        ({ transport }) => new Promise<void>((resolve) => transport.onClose(() => resolve())),
      );
      for (const connection of connections) connection.transport.close();
      await teardown();
      // Their end is logged: nothing may be written once the server has stopped.
      await Promise.all(closed);
      log.write('server stopped');
      resolveStopped();
    })();
    return stopping;
  }

  return { socketPath, mcpUrl: mcp.url, machine, stop, stopped };
}
