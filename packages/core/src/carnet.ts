import {
  DEFAULT_HARNESS,
  type DiscussionProposal,
  type DiscussionSettlement,
  type InterfaceId,
  type LaunchProposalFields,
  type LaunchRequest,
  PresetSnapshotSchema,
  RucherError,
  type AgentStopKind,
  type Handover,
  type SpecHolder,
  type DestinationInput,
} from '@rucher/protocol';
import type { DatabaseSync } from 'node:sqlite';
import {
  type Agent,
  clearSandbox,
  closeAgent,
  closedSandboxes,
  dropAgent,
  finishAgent,
  type FinishAgentInput,
  getAgent,
  agentAccess,
  isolatedAgents,
  agentRecordedUnder,
  listAgents,
  listAgentsAtWork,
  listOpenAgents,
  type ListAgentsOptions,
  checkPromotion,
  moveSandbox,
  promoteAgent,
  promotionOf,
  presetOf,
  launchBriefOf,
  successorName,
  replaceAgent,
  takeoverOf,
  type ReplaceAgentInput,
  type PromoteAgentInput,
  reorderQueue,
  setAgentLater,
  clearAgentStop,
  clearAgentWaitingForRoom,
  markAgentWaitingForRoom,
  keepRoomEntry,
  addRaiseProposal,
  addSpareWaits,
  addTokenLimitSession,
  answerRaiseProposal,
  chooseTokenLimit,
  holdForTokens,
  closeTokenHolds,
  leaveTokenHold,
  listTokenHolds,
  releaseTokenHold,
  reopenTokenHolds,
  type TokenHold,
  dropRaiseProposal,
  dropTokenLimit,
  lastRaiseProposal,
  noteMachineLimit,
  type RaiseAnswer,
  setRaiseSessions,
  type SpareWaitInput,
  spareWaits,
  liftTokenLimit,
  listTokenLimits,
  putTokenLimit,
  type TokenLimit,
  type TokenLimitInput,
  addPointsChange,
  askHeavyCommand,
  endHeavyCommand,
  endLoadWait,
  type HeavyCommandEnd,
  type HeavyCommandInput,
  listCommandsOnCode,
  listHeavyCommands,
  listLoadWaits,
  heatedTotal,
  listPointsChanges,
  type LoadPeriod,
  type LoadState,
  type LoadWaitInput,
  type LoadWaitOutcome,
  loseLoadWaits,
  noteLoadWaits,
  openHeavyCommands,
  openLoadWaits,
  type PointsChangeInput,
  purgeLoadJournal,
  setHeavyCommandCode,
  startHeavyCommand,
  startLoadWait,
  listRoomEntries,
  keepAgentMessage,
  dropAgentMessage,
  dropAgentMessages,
  listAgentMessages,
  type RoomEntry,
  markAgentStopped,
  moveAgentStatus,
  startAgent,
  type StartAgentInput,
  updateAgent,
  type UpdateAgentInput,
  getAgentById,
  kindHistory,
  requireAgent,
  targetProblem,
  resolveAttachments,
  addAttachments,
  sweepOverdue,
  passUp,
  listPassedUp,
  dropPassedUp,
  heldGestures,
  lastJobEnd,
  lastAgentEvent,
  lastSetToWork,
  recordedJobEnds,
  updateJob,
  handJobToOrchestrator,
  noteHandover,
  startOrchestrator,
  type StartOrchestratorInput,
  acceptStep,
  unapplySteps,
} from '@rucher/carnet';
import { type SchedulerHost, startPlanStep } from './actions/plan-step.ts';
import type { KindDefinition } from '@rucher/protocol';
import { type KindRegistry, loadKinds, type MachineSize, requireKind } from '@rucher/config';
import { proposalsNaming } from './jobs.ts';
import { endJob, type JobEndInput } from './job-end.ts';
import { resolvedConfig } from './config.ts';
import {
  addChain,
  blockStep,
  confirmedSteps,
  confirmSteps,
  holdJob,
  jobHold,
  requireSkippable,
  isJobHeld,
  hasApprovedWork,
  isPlanAgent,
  listFrozenSteps,
  listPlanJobs,
  restartStep,
  skipStep,
  stepHoldReason,
  stepRestarted,
  bindStep,
  handSteps,
  listJobSteps,
  listPlanSteps,
  stepsBesidePlan,
  jobStepViews,
  countSteps,
  type JobMove,
  listJobMoves,
  lastJobMoves,
  listJobsSeen,
  keepJobSeen,
  listSteppedJobs,
  listSteppedSessions,
  type JobSeen,
  logJobMove,
  setPlanSteps,
  dropPlanSteps,
  type FrozenStep,
  moveSteps,
  pendingStepFor,
  sendStepRound,
  stepPlaceOf,
} from '@rucher/carnet';
import { handedOn, type ChainStart } from './chain-steps.ts';
import {
  agentApplies,
  jobApplies,
  settledApplyJobs,
  JOB_TARGET,
  applyAgentId,
  applyLocks,
  applyProviderData,
  applyRepo,
  applyStatus,
  enqueueApplies,
  getApply,
  markApplyWriting,
  moveApply,
  nextApply,
  sentBackApplies,
  blockedApplies,
  applyResolvers,
  recordApplyRepo,
  releaseApplyLocks,
  leaveApplyLocks,
  setAgentProviderData,
  settleRevert,
  type ProviderData,
  takeApplyLock,
} from '@rucher/carnet';
import {
  addReference,
  getReference,
  listReferences,
  listSpecReads,
  removeReference,
} from '@rucher/carnet';
import { DISK_DOCUMENTS } from './documents.ts';
import {
  attachSpecFolder,
  detachSpecFolder,
  openSpecs,
  type OpenSpecs,
  showSpecEntry,
  attachWorkspaceSpecFolder,
  detachWorkspaceSpecFolder,
  undetachSpecFolder,
  specPanel,
  readSpecPart,
  readSpecPiece,
  searchSpecs,
  readSpecs,
  specChanges,
  specFolders,
  type SpecFolderInput,
  type SpecSince,
  type SpecOwner,
  type SpecPieceOptions,
  outdatedSpecIds,
  staleSpecDescriptions,
  staleSpecReads,
  forgetSpecMapGiven,
  noteSpecMapGiven,
  specMapNews,
  specReadNews,
} from './specs.ts';
import { acceptSpecIndex, specPending, type SpecAccepted, type SpecPending } from './spec-job.ts';
import {
  forgetSpec,
  reattachSpec,
  refuseLosingSpec,
  restoreSpec,
  specGroups,
  specSummary,
  specWouldKeep,
} from './spec-groups.ts';
import { specMap } from './spec-map.ts';
import type { SpecRefs } from './brief.ts';
import { checkDetached, localProcesses, type ProcessProbe, sessionLive } from './attach.ts';
import type { Attachment, AttachmentInput } from '@rucher/carnet';
import { type Ctx, nowIso } from '@rucher/carnet';
import { type AgentStatus } from '@rucher/carnet';
import { sanitizeNote } from '@rucher/carnet';
import {
  databasePath,
  machineSize,
  processAlive,
  rm,
  rucherPaths,
  processMatches,
} from '@rucher/system';
import { openCarnetFile } from './carnet-file.ts';
import {
  type EventType,
  compactionCount,
  type CompactionRecord,
  hasAgentEvent,
  agentEventTypes,
  logCompaction,
  logContextWarning,
  refusedPlan,
  requestedSpecIndex,
  sentPlanVersion,
  logEvent,
  type LogEventInput,
  readEvents,
} from '@rucher/carnet';
import {
  type DecisionInput,
  decideFindings,
  deliverSent,
  endTriageRound,
  type FindingFilter,
  type FindingInput,
  checkSpawnLink,
  linkSpawned,
  listAgentFindings,
  listFindings,
  replaceFindings,
  rerunStep,
  heldSpawns,
  untoldRounds,
  findingsDecidedAfter,
  lastDecision,
} from '@rucher/carnet';
import { routesOf, spawnKindsOf } from '@rucher/carnet';
import {
  type Discussion,
  type DiscussionItem,
  discussionById,
  openDiscussions,
  openDiscussionsInSession,
  openDiscussionsOf,
  type SettledItem,
  setDiscussionProposal,
  startDiscussionTurn,
  undoDiscussionTurn,
  endDiscussionTurn,
  discussionTurns,
  settleDiscussions,
} from '@rucher/carnet';
import { discussionReminder, type DownLine, type PausedLine } from '@rucher/render';
import {
  type Answerer,
  type AnswerInput,
  addQuestions,
  answerQuestions,
  listQuestions,
  type QuestionInput,
} from '@rucher/carnet';
import {
  type Workspace,
  type WorkspaceResolution,
  requireWorkspace,
  resolveWorkspace,
} from './workspace/locate.ts';
import { mergeSessions } from '@rucher/carnet';
import { type MoveOptions, moveSession } from './move.ts';
import {
  addReplyLine,
  type AddReplyLineInput,
  editMessage,
  enqueueMessage,
  type EnqueueMessageInput,
  freezePlan,
  getQueuedMessage,
  getReplyLine,
  type JobState,
  latestPlan,
  dropMainContext,
  linkContext,
  listJobs,
  listPlanVersions,
  listReplyLines,
  moveMessage,
  openJob,
  renameJob,
  type PlanAuthor,
  purgeReplyLines,
  putOffLaunchProposal,
  type QueuedImages,
  type QueuedMessageState,
  queuedMessages,
  typedMessages,
  listPermissions,
  lastEndBefore,
  addPermission,
  cancelPermission,
  requeueFirst,
  requireJob,
  reopenJob,
  jobDestinations,
  releaseDeadApplyLocks,
  savePlanVersion,
  setMainContextText,
  type UpdateReplyLineInput,
  updateReplyLine,
  addLaunchRequest,
  archiveWorkspaceSessions,
  dismissLaunchProposal,
  consumeLaunchProposal,
  dismissOpenLaunchProposals,
  launchedLaunchProposal,
  dismissedLaunchProposals,
  openLaunchProposals,
  readyLaunchProposal,
  requireLaunchProposal,
  requireReadyLaunchProposal,
} from '@rucher/carnet';
import {
  answeredPermission,
  type DirectLine,
  directLine,
  passedOn,
  reply,
  type ReplyHost,
  type ReplyInput,
  settleReplies,
} from './actions/reply.ts';
import { withdrawOutdated } from './gestures.ts';
import {
  agentExpected,
  type AskedPermission,
  dropGonePassedUp,
  failedExpected,
  failedTurns,
  waitsBeside,
} from './pending.ts';
import { sessionAgents } from './read-cache.ts';
import { checkPlan } from './plan-check.ts';
import {
  approveSteps,
  checkHandIn,
  editPlan,
  type PlanEdit,
  planUpdate,
  showJob,
  showPlan,
  setPlanStep,
  type PlanStepEdit,
  stepChoices,
} from './plans.ts';
import type { StepLiveHost } from './plan-live.ts';
import type { StepRunHost } from './step-run.ts';
import { type JobStartRequest, setJobDestination, startJob } from './job-start.ts';
import { renameWorkspace, type RenameWorkspaceOptions } from './workspace/rename.ts';
import { mergeWorkspaces, type MergeWorkspacesOptions } from './workspace/merge.ts';
import { createSandbox, removeSandbox, resolveSandbox } from './sandbox.ts';
import { copyRefusal, outsideCopy, refuseOutsideCopy } from './data-home.ts';
import { purgeSessions } from '@rucher/carnet';
import {
  addAgentLines,
  addGestureLines,
  failGestureLines,
  listGestureLines,
  markAgentStarted,
  failAgentStarts,
  type AgentGesture,
  changesSince,
  lastSeq,
  listAgentLines,
  purgeAgentLines,
  purgeChanges,
} from '@rucher/carnet';
import {
  deliverMainContext,
  restoreMainContext,
  type EnqueueMainContextInput,
  enqueueMainContext,
  listDecisions,
  type ListDecisionsOptions,
  listMainContext,
  type ListMainContextOptions,
  type MainContextVia,
  pendingMainContext,
  recordDecision,
  type RecordDecisionInput,
  setAgentDeferred,
  setAgentEffort,
  recordAgentRun,
  type ObservedRun,
  recordSessionRun,
  setAgentHarnessRef,
  setHumanAnswer,
} from '@rucher/carnet';
import {
  createSession,
  type CreateSessionInput,
  defaultSession,
  discardSession,
  dropSession,
  endSession,
  releaseSession,
  ensureSession,
  getSession,
  type HookEnv,
  type HookSessionPayload,
  listSessions,
  type ListSessionsOptions,
  nameSession,
  adoptTitle,
  requireSession,
  type AttachedTo,
  findSession,
  recordPromptVersion,
  type Session,
  type SessionKind,
  type SessionStatus,
  setParent,
  setSessionKind,
  setSessionStatus,
  attachSession,
  detachSession,
  askDetach,
  detachAsked,
  setHarnessRef,
  setSessionInterface,
  demoteSession,
  promoteSession,
  renameSession,
  doneSession,
  hideSession,
  pinSession,
  unpinSession,
  clearChosenAge,
  resetDeadSessions,
  agedSessions,
  archiveSessionRow,
  sessionStates,
  type ActivityOverlay,
  type AgeThresholds,
  type SessionState,
  DEFAULT_AGE_THRESHOLDS,
  sessionByHarnessProcess,
  sessionByName,
  touchSession,
  upsertFromHook,
} from '@rucher/carnet';
import { sessionDigest } from '@rucher/render';
import { renderSections, renderStatus } from '@rucher/render';
import { enrichAgent } from './status/view.ts';
import {
  agentView,
  agentViews,
  applyUnderWay,
  applyLeftLock,
  heldTargets,
  sessionView,
  statusView,
  type StatusViewOptions,
  waitingCount,
} from '@rucher/carnet';
import {
  byHarnessAgentId,
  confirmSubagent,
  fallbackCandidates,
  pairSubagent,
  pendingPlanAgent,
  requestLaunch,
  agentTurnEnded,
  nudgeSubagent,
  stopNudge,
  stopSubagent,
  unpairedAgent,
} from './subagents.ts';
import { clearTable, getTable, setTable, type SetTableInput } from '@rucher/carnet';
import {
  forgetTranscript,
  indexSession,
  type IndexOptions,
  refreshIndex,
  reindex,
  searchSessions,
  type SearchOptions,
} from './search.ts';
import { endTurn, failTurn, getTurn, getTurnStartedAt, startTurn, waitTurn } from '@rucher/carnet';
import { conversationFiles, sessionFiles, type TranscriptUsage } from './harnesses/registry.ts';
import { CarnetStore } from './store.ts';
import { rollbackCount, transaction } from '@rucher/carnet';
import {
  answer,
  type AnswerResult,
  finishWith,
  type FinishResult,
  type FinishWithInput,
  modify,
  type ModifyResult,
  step,
  laterAgent,
  type StepAgentInput,
  type StepResult,
} from './actions/agents.ts';
import {
  findThread,
  listThreads,
  openThread,
  type ProposalInput,
  proposeOutcome,
  requireThread,
  settlementOf,
  syncDiscussionStatus,
  threadMessage,
} from './actions/discussions.ts';
import { decideAndClose, type DecideResult, type TriageInput } from './actions/findings.ts';
import { consumeFixProposals, dismissReplacedFixes } from './actions/fix-proposals.ts';
import { type BriefResult, receiveBrief } from './actions/brief.ts';
import { type Brief, buildBrief } from './brief.ts';
import { refsOfJobStep, taskBriefOf } from './task-brief.ts';
import {
  create,
  type CreateAgentInput,
  type CreateResult,
  promote,
  type PromoteInput,
  type PromoteResult,
} from './actions/launch.ts';
import { inject, type InjectInput, type InjectResult } from './actions/report.ts';
import { nextAction, type NextOutcome, type NextPick } from './actions/next.ts';
import type { ReportSummary } from '@rucher/render';
import { summarizeReport } from './kinds.ts';
import {
  type LaunchHost,
  type LaunchSuggestInput,
  type LaunchSuggestion,
  suggestLaunch,
} from './launch-suggest.ts';
import { parseAction } from './actions/schemas.ts';
import { refuseEarlySpawn } from './verify-rounds.ts';
import type { Decider } from './gestures.ts';
import {
  prepareProposal,
  proposeLaunch,
  requestLaunchProposal,
} from './actions/launch-proposals.ts';

// A data-access function's arguments after its context.
type Rest<F> = F extends (ctx: Ctx, ...args: infer A) => unknown ? A : never;

const DETACHED_CAUSE = 'its session was detached';

export interface CarnetOptions {
  now?: (() => Date) | undefined;
  env?: NodeJS.ProcessEnv | undefined;
  // Absent, or giving nothing, the computer's own.
  machineSize?: (() => MachineSize | undefined) | undefined;
}

export interface ClosedAgent extends Agent {
  sandboxRemoved: boolean;
}

export class Carnet {
  readonly db: DatabaseSync;
  readonly env: NodeJS.ProcessEnv;
  readonly machineSize: () => MachineSize;
  private readonly ctx: Ctx;

  constructor(
    db: DatabaseSync,
    readonly workspace: Workspace | null,
    options: CarnetOptions = {},
  ) {
    this.db = db;
    this.env = options.env ?? process.env;
    this.machineSize = () => options.machineSize?.() ?? machineSize();
    this.ctx = {
      db,
      now: options.now ?? (() => new Date()),
      workspace: workspace?.name ?? null,
      documents: DISK_DOCUMENTS,
      expectedOn: (agent) => this.expectedOn(agent),
      serverGone: () => this.serverGone,
      waitsBeside: (session) => waitsBeside(this, session),
    };
  }

  /** No server answers for the sessions it held: nothing can wake them, so they hold nothing. */
  serverGone = false;

  private judging = false;

  /** Reads views without saying who is to settle what they show. */
  unjudged<T>(run: () => T): T {
    const already = this.judging;
    this.judging = true;
    try {
      return run();
    } finally {
      this.judging = already;
    }
  }

  /** The job's owner when it is to settle an agent's failed turn. */
  failedExpected(agent: Agent): ReturnType<typeof failedExpected> {
    return this.unjudged(() => failedExpected(this, agent));
  }

  // Judging an agent reads views, which would judge it again.
  private expectedOn(agent: Agent): ReturnType<typeof agentExpected> {
    if (this.judging || this.serverGone) return undefined;
    return this.unjudged(() => agentExpected(this, agent));
  }

  now(): Date {
    return this.ctx.now();
  }

  /** Differs once the database changed, whoever wrote. */
  revision(): string {
    const { data_version } = this.db.prepare('PRAGMA data_version').get() as {
      data_version: number;
    };
    const { own } = this.db.prepare('SELECT total_changes() AS own').get() as { own: number };
    return `${data_version}:${own}:${rollbackCount()}`;
  }

  // Every write method is one action: it commits whole or not at all.
  /** All of `run` is written, or none of it. */
  atomically<T>(run: () => T): T {
    return this.write(run);
  }

  private write<T>(run: () => T): T {
    return transaction(this.ctx.db, run);
  }

  // The unread "down" lines of its current stop: a resume the main has yet to read ends the last.
  private unreadDown(session: string, agent: number): number[] {
    const lines = pendingMainContext(this.ctx, session).filter((item) => item.agentId === agent);
    const resumed = lines.findLast((item) => item.kind === 'agent.resumed')?.id ?? 0;
    return lines
      .filter((item) => item.kind === 'agent.down' && item.id > resumed)
      .map((item) => item.id);
  }

  // Its pause line already said that it stopped and does not go on by itself.
  private toldPausedForGood({ id, session, stopped }: Agent): boolean {
    if (stopped?.kind !== 'paused') return false;
    const line = listMainContext(this.ctx, session).find(
      (item) =>
        item.kind === 'agent.paused' && item.agentId === id && item.createdAt >= stopped.since,
    );
    return line !== undefined && !(line.data as PausedLine).resumes;
  }

  // Told to the main with its next turn. A deferred fork starts by itself once its session opens.
  private tellDown({ id, session, name, stopped, deferred }: Agent): void {
    if (deferred || getSession(this.ctx, session)?.mode !== 'server') return;
    for (const line of this.unreadDown(session, id)) dropMainContext(this.ctx, session, line);
    const data: DownLine = { name, cause: stopped!.cause };
    enqueueMainContext(this.ctx, session, { kind: 'agent.down', agentId: id, data });
  }

  kinds(): KindRegistry {
    return loadKinds(rucherPaths(this.env).config, this.workspace);
  }

  kindDefinition(kind: string): KindDefinition {
    return requireKind(this.kinds(), kind);
  }

  private processLive(session: Session): boolean {
    if (session.status !== 'running' && session.attachedTo === null) return false;
    return sessionLive(session, processAlive, localProcesses(this.env));
  }

  ageThresholds(): AgeThresholds {
    let values: ReadonlyMap<string, unknown> = new Map();
    try {
      ({ values } = resolvedConfig(this.env, this.workspace, { strict: false, profiles: false }));
    } catch (error) {
      // Every status view reads this: a broken config leaves the defaults, not nothing to show.
      if (!(error instanceof RucherError) || error.code !== 'CONFIG_INVALID') throw error;
    }
    const pick = (kind: 'named' | 'tmp') => {
      const fallback = DEFAULT_AGE_THRESHOLDS[kind];
      const read = (name: keyof typeof fallback) => {
        const value = values.get(`sessions.age.${kind}.${name}`);
        return typeof value === 'number' ? value : fallback[name];
      };
      return { past: read('past'), dormant: read('dormant'), archived: read('archived') };
    };
    return { named: pick('named'), tmp: pick('tmp') };
  }

  suggestLaunch(
    session: string,
    input: LaunchSuggestInput,
    host: LaunchHost,
    byOwner = false,
  ): LaunchSuggestion {
    return suggestLaunch(this, session, input, host, byOwner);
  }

  // A job's steps.
  readonly steps = {
    list: (job: number) => listJobSteps(this.ctx, job),
    planJobs: (session: string) => listPlanJobs(this.ctx, session),
    frozen: (job: number) => listFrozenSteps(this.ctx, job),
    refs: (job: number, id: string) => refsOfJobStep(this.ctx, job, id),
    planned: (agentId: number) => isPlanAgent(this.ctx, agentId),
    approvedWork: (agentId: number) => hasApprovedWork(this.ctx, agentId),
    held: (session: string, job: number) => isJobHeld(this.ctx, session, job),
    // Whether a step of the job has yet to read the whole of it.
    jobReviewAhead: (session: string, job: number) =>
      this.steps
        .frozen(job)
        .some(
          ({ step, status }) =>
            step.target === JOB_TARGET && (status === 'pending' || status === 'blocked'),
        ),
    hold: (session: string, job: number, held: boolean, by?: 'orchestrator') =>
      this.write(() => holdJob(this.ctx, session, job, held, by)),
    holding: (session: string, job: number) => jobHold(this.ctx, session, job),
    requireSkippable: (job: number, step: string) => requireSkippable(this.ctx, job, step),
    confirmed: (session: string, job: number) => confirmedSteps(this.ctx, session, job),
    confirm: (session: string, job: number, steps: readonly string[]) =>
      this.write(() => confirmSteps(this.ctx, session, job, steps)),
    holdReason: (session: string, job: number, step: string) =>
      stepHoldReason(this.ctx, session, job, step),
    restarted: (session: string, job: number, step: string) =>
      stepRestarted(this.ctx, session, job, step),
    block: (session: string, job: number, step: string, reason: string) =>
      this.write(() => blockStep(this.ctx, session, job, step, reason)),
    restart: (session: string, job: number, step: string) =>
      this.write(() => restartStep(this.ctx, session, job, step)),
    accept: (session: string, job: number, step: string) =>
      this.write(() => acceptStep(this.ctx, session, job, step)),
    skip: (session: string, job: number, step: string) =>
      this.write(() => {
        skipStep(this.ctx, session, job, step);
        enqueueMainContext(this.ctx, session, { kind: 'step.skipped', data: { job, step } });
      }),
    // The check that nobody started it and the start are one write.
    start: (session: string, job: number, step: string, host: SchedulerHost) =>
      this.write(() => startPlanStep(this, session, job, step, host)),
    bind: (job: number, step: string, agentId: number) =>
      this.write(() => bindStep(this.ctx, job, step, agentId)),
    ofPlan: (agentId: number) => listPlanSteps(this.ctx, agentId),
    besidePlan: (job: number, agentId: number) => stepsBesidePlan(this.ctx, job, agentId),
    // `agents`: the session's, closed included, when the caller has read them.
    views: (session: string, job: number, agents?: readonly Agent[]) =>
      jobStepViews(this.ctx, job, agents ?? sessionAgents(this, session)) ?? [],
    setPlan: (session: string, job: number, agentId: number, steps: readonly FrozenStep[]) =>
      this.write(() => setPlanSteps(this.ctx, session, job, agentId, steps)),
    dropPlan: (agentId: number) => this.write(() => dropPlanSteps(this.ctx, agentId)),
    placeOf: (agent: Agent) => stepPlaceOf(this.ctx, agent),
    pending: (session: string, job: number, kind: string, target: string | undefined) =>
      pendingStepFor(this.ctx, session, job, kind, target),
    rerun: (session: string, job: number, step: string) =>
      this.write(() => rerunStep(this.ctx, session, job, step)),
    sentBack: (session: string, job: number, id: string, round: number) =>
      this.write(() => sendStepRound(this.ctx, session, job, id, round)),
    move: (from: number, to: number, kind: string) =>
      this.write(() => moveSteps(this.ctx.db, from, to, kind, this.ctx.now().toISOString())),
    hand: (from: number, to: number) =>
      this.write(() => handSteps(this.ctx.db, from, to, this.ctx.now().toISOString())),
  };
  requireWorkspace(): Workspace {
    return requireWorkspace(this.workspace);
  }

  readonly tokenLimits = {
    list: () => listTokenLimits(this.ctx),
    put: (input: TokenLimitInput, kept?: Pick<TokenLimit, 'since' | 'choice' | 'sessions'>) =>
      this.write(() => putTokenLimit(this.ctx, input, kept)),
    addSession: (id: number, session: string) =>
      this.write(() => addTokenLimitSession(this.ctx, id, session)),
    holds: () => listTokenHolds(this.ctx),
    hold: (hold: Omit<TokenHold, 'choice' | 'closed'>) =>
      this.write(() => holdForTokens(this.ctx, hold)),
    release: (subject: string) => this.write(() => releaseTokenHold(this.ctx, subject)),
    leave: (subject: string) => this.write(() => leaveTokenHold(this.ctx, subject)),
    closeSession: (session: string) => this.write(() => closeTokenHolds(this.ctx, session)),
    reopenSession: (session: string) => this.write(() => reopenTokenHolds(this.ctx, session)),
    choose: (id: number, choice: string) =>
      this.write(() => chooseTokenLimit(this.ctx, id, choice)),
    lift: (id: number) => this.write(() => liftTokenLimit(this.ctx, id)),
    drop: (id: number) => this.write(() => dropTokenLimit(this.ctx, id)),
  };

  readonly raiseProposals = {
    last: () => lastRaiseProposal(this.ctx),
    noteLimit: (points: number) => noteMachineLimit(this.ctx, points),
    add: (proposal: Parameters<typeof addRaiseProposal>[1]) =>
      this.write(() => addRaiseProposal(this.ctx, proposal)),
    askIn: (id: number, sessions: readonly string[]) =>
      this.write(() => setRaiseSessions(this.ctx, id, sessions)),
    answer: (id: number, answer: RaiseAnswer) =>
      this.write(() => answerRaiseProposal(this.ctx, id, answer)),
    drop: (id: number) => this.write(() => dropRaiseProposal(this.ctx, id)),
  };

  // What waited, whose points moved and what heavy commands used, across every workspace.
  readonly loadJournal = {
    startWait: (wait: LoadWaitInput, reason: string, state: LoadState) =>
      this.write(() => startLoadWait(this.ctx, wait, reason, state)),
    // Called at each reading: it takes the write lock only when it has something to write.
    noteWaits: (state: LoadState, waits: readonly { id: number; reason: string }[]) =>
      noteLoadWaits(this.ctx, state, waits),
    endWait: (id: number, outcome: LoadWaitOutcome, state?: LoadState) =>
      this.write(() => endLoadWait(this.ctx, id, outcome, state)),
    loseWaits: (kept: readonly number[]) => this.write(() => loseLoadWaits(this.ctx, kept)),
    waits: (period?: LoadPeriod) => listLoadWaits(this.ctx, period),
    openWaits: () => openLoadWaits(this.ctx),
    changePoints: (change: PointsChangeInput) =>
      this.write(() => addPointsChange(this.ctx, change)),
    pointsChanges: (options?: Parameters<typeof listPointsChanges>[1]) =>
      listPointsChanges(this.ctx, options),
    heatedTotal: () => heatedTotal(this.ctx),
    askCommand: (command: HeavyCommandInput) =>
      this.write(() => askHeavyCommand(this.ctx, command)),
    startCommand: (id: number) => this.write(() => startHeavyCommand(this.ctx, id)),
    endCommand: (id: number, end: HeavyCommandEnd) =>
      this.write(() => endHeavyCommand(this.ctx, id, end)),
    setCommandCode: (id: number, code: string) =>
      this.write(() => setHeavyCommandCode(this.ctx, id, code)),
    commands: (period?: LoadPeriod) => listHeavyCommands(this.ctx, period),
    commandsOnCode: (code: string) => listCommandsOnCode(this.ctx, code),
    openCommands: () => openHeavyCommands(this.ctx),
    addSpareWaits: (waits: readonly SpareWaitInput[]) =>
      this.write(() => addSpareWaits(this.ctx, waits)),
    spareWaits: (since: string, points: number) => spareWaits(this.ctx, since, points),
    purge: (olderThanDays?: number) => this.write(() => purgeLoadJournal(this.ctx, olderThanDays)),
  };

  readonly passedUp = {
    mark: (session: string, item: string, mark: Parameters<typeof passUp>[3]) =>
      this.write(() => passUp(this.ctx, session, item, mark)),
    list: (session: string) => listPassedUp(this.ctx, session),
    drop: (session: string, item: string) =>
      this.write(() => dropPassedUp(this.ctx, session, item)),
  };

  readonly jobs = {
    update: (session: string, id: number, update: Parameters<typeof updateJob>[3]) =>
      this.write(() => updateJob(this.ctx, session, id, update)),
    end: (session: string, input: JobEndInput) => this.write(() => endJob(this, session, input)),
    handToOrchestrator: (session: string, id: number, handover?: Handover) =>
      this.write(() => handJobToOrchestrator(this.ctx, session, id, handover)),
    startOrchestrator: (session: string, input: StartOrchestratorInput) =>
      this.write(() => startOrchestrator(this.ctx, session, input)),
    open: (session: string, title: string) => this.write(() => openJob(this.ctx, session, title)),
    claim: (session: string, id: number, handover: Handover) =>
      this.write(() => noteHandover(this.ctx, session, id, handover)),
    start: (session: string, request: JobStartRequest) =>
      this.write(() => startJob(this, session, request)),
    setDestination: (session: string, id: number, destination: DestinationInput | undefined) =>
      this.write(() => setJobDestination(this, session, id, destination)),
    require: (session: string, id: number) => requireJob(this.ctx, session, id),
    move: (session: string, move: JobMove) => this.write(() => logJobMove(this.ctx, session, move)),
    moves: (session: string) => listJobMoves(this.ctx, session),
    lastMoves: (session: string) => lastJobMoves(this.ctx, session),
    seen: (session: string) => listJobsSeen(this.ctx, session),
    keepSeen: (session: string, seen: JobSeen) =>
      this.write(() => keepJobSeen(this.ctx, session, seen)),
    stepped: (session: string) => listSteppedJobs(this.ctx, session),
    // Of every workspace, from an unscoped Carnet.
    steppedSessions: () => listSteppedSessions(this.ctx),
    progress: (
      job: number,
      views: NonNullable<ReturnType<typeof jobStepViews>>,
      agents: readonly Agent[],
    ) => countSteps(this.ctx, job, views, agents),
    // Open proposals that named it by its old title follow, or their launch would open a second job.
    rename: (session: string, id: number, title: string) =>
      this.write(() => {
        const following = proposalsNaming(this, session, id);
        const job = renameJob(this.ctx, session, id, title);
        for (const { id: proposal, fields, problem } of following) {
          const named = { ...fields!, job: job.id };
          readyLaunchProposal(this.ctx, session, proposal, named, problem ?? undefined);
        }
        return job;
      }),
    reopen: (session: string, id: number) => this.write(() => reopenJob(this.ctx, session, id)),
    list: (session: string, state?: JobState) => listJobs(this.ctx, session, state),
    destinations: () => jobDestinations(this.ctx),
  };

  // What waits to be read by a session.
  readonly queue = {
    get: (id: string) => getQueuedMessage(this.ctx, id),
    list: (session: string) => queuedMessages(this.ctx, session),
    typed: (session: string) => typedMessages(this.ctx, session),
    enqueue: (session: string, input: EnqueueMessageInput) =>
      this.write(() => enqueueMessage(this.ctx, session, input)),
    edit: (id: string, text: string, images?: QueuedImages) =>
      this.write(() => editMessage(this.ctx, id, text, images)),
    move: (id: string, state: QueuedMessageState) =>
      this.write(() => moveMessage(this.ctx, id, state)),
    requeueFirst: (id: string) => this.write(() => requeueFirst(this.ctx, id)),
  };

  // What the user let a session or a job do without asking.
  readonly permissions = {
    list: (session: string) => listPermissions(this.ctx, session),
    lastEndBefore: (session: string, job: number | null) => lastEndBefore(this.ctx, session, job),
    add: (session: string, input: Parameters<typeof addPermission>[2]) =>
      this.write(() => addPermission(this.ctx, session, input)),
    cancel: (session: string, id: number) =>
      this.write(() => cancelPermission(this.ctx, session, id)),
  };

  // The supervisor's replies.
  readonly replies = {
    get: (id: string) => getReplyLine(this.ctx, id),
    list: (session: string, limit?: number) => listReplyLines(this.ctx, session, limit),
    add: (session: string, input: AddReplyLineInput) =>
      this.write(() => addReplyLine(this.ctx, session, input)),
    update: (id: string, input: UpdateReplyLineInput) =>
      this.write(() => updateReplyLine(this.ctx, id, input)),
    purge: (olderThanDays?: number) => this.write(() => purgeReplyLines(this.ctx, olderThanDays)),
  };

  // The supervisor's answer to a waiting item, through the gesture that item calls for.
  readonly supervisor = {
    reply: (session: string, input: ReplyInput, host: ReplyHost) =>
      this.write(() => reply(this, session, input, host)),
    direct: (session: string, agent: string, text: string, line?: DirectLine) =>
      this.write(() => directLine(this, session, agent, text, line)),
    answeredPermission: (
      session: string,
      asked: AskedPermission,
      choice: string,
      allow: boolean,
      reason?: string,
    ) => this.write(() => answeredPermission(this, session, asked, choice, allow, reason)),
    settle: (session: string) =>
      this.write(() => {
        withdrawOutdated(this, session);
        dropGonePassedUp(this, session);
        return settleReplies(this, session);
      }),
    passedOn: (session: string, agent: string) => this.write(() => passedOn(this, session, agent)),
  };

  readonly applies = {
    underWay: (agent: Agent) => applyUnderWay(this.ctx, agent),
    leftLock: (agent: Agent) => applyLeftLock(this.ctx, agent),
    status: () => applyStatus(this.ctx),
    repo: (repo: string) => applyRepo(this.ctx, repo),
    get: (id: number) => getApply(this.ctx, id),
    agentId: (id: number) => applyAgentId(this.ctx, id),
    next: (skip?: ReadonlySet<number>) => nextApply(this.ctx, skip),
    sentBack: () => sentBackApplies(this.ctx),
    blocked: () => blockedApplies(this.ctx),
    resolvers: () => applyResolvers(this.ctx),
    locks: () => applyLocks(this.ctx),
    providerData: (id: number, repo: string) => applyProviderData(this.ctx, id, repo),
    enqueue: (...args: Rest<typeof enqueueApplies>) =>
      this.write(() => enqueueApplies(this.ctx, ...args)),
    lock: (...args: Rest<typeof takeApplyLock>) =>
      this.write(() => takeApplyLock(this.ctx, ...args)),
    markWriting: (...args: Rest<typeof markApplyWriting>) =>
      this.write(() => markApplyWriting(this.ctx, ...args)),
    leave: (...args: Rest<typeof leaveApplyLocks>) =>
      this.write(() => leaveApplyLocks(this.ctx, ...args)),
    releaseDead: () =>
      this.write(() =>
        releaseDeadApplyLocks(this.ctx, ({ processId, start }) => processMatches(processId, start)),
      ),
    release: (...args: Rest<typeof releaseApplyLocks>) =>
      this.write(() => releaseApplyLocks(this.ctx, ...args)),
    record: (...args: Rest<typeof recordApplyRepo>) =>
      this.write(() => recordApplyRepo(this.ctx, ...args)),
    settleRevert: (...args: Rest<typeof settleRevert>) =>
      this.write(() => settleRevert(this.ctx, ...args)),
    move: (...args: Rest<typeof moveApply>) => this.write(() => moveApply(this.ctx, ...args)),
    ofAgent: (agentId: number) => agentApplies(this.ctx, agentId),
    ofJob: (session: string, job: number) => jobApplies(this.ctx, session, job),
    settledJobs: () => settledApplyJobs(this.ctx),
    /**
     * Takes an applied entry off the stack once its revert is written, in one go: its agent has
     * changes to apply again, and the repos stay locked until what is kept there is dropped.
     */
    unapplied: (
      id: number,
      repos: readonly { repo: string; providerData: ProviderData; revert: ProviderData }[],
      // Earlier entries of the agent taken back by the same write.
      older: readonly number[] = [],
    ) =>
      this.write(() => {
        for (const earlier of older) moveApply(this.ctx, earlier, 'unapplied');
        settleRevert(this.ctx, id, repos);
        moveApply(this.ctx, id, 'unapplied');
        const agent = getAgentById(this.ctx, applyAgentId(this.ctx, id)!);
        if (agent) {
          logEvent(this.ctx, agent.session, {
            type: 'unapplied',
            agent: agent.name,
            agentId: agent.id,
          });
          unapplySteps(this.ctx.db, agent.id, nowIso(this.ctx));
        }
        if (agent?.status === 'test' && !agent.pendingStatus) {
          this.agents.update(agent.session, agent.name, { status: 'apply', note: 'unapplied' });
        }
        const names = repos.map(({ repo }) => repo);
        if (!names.length) return;
        takeApplyLock(this.ctx, { repos: names, operation: 'unapply', applyId: id });
        for (const { repo, revert } of repos) {
          markApplyWriting(this.ctx, repo, { ...revert, phase: 'done' });
        }
      }),
  };

  readonly plans = {
    latest: (agentId: number) => latestPlan(this.ctx, agentId),
    versions: (agentId: number) => listPlanVersions(this.ctx, agentId),
    save: (agentId: number, author: PlanAuthor, content: string, base: number) =>
      this.write(() => savePlanVersion(this.ctx, agentId, author, content, base)),
    freeze: (agentId: number) => this.write(() => freezePlan(this.ctx, agentId)),
    approve: (session: string, agent: string, version: number, host: StepRunHost) =>
      this.write(() => approveSteps(this, session, agent, version, host)),
    show: (
      session: string,
      agent: string,
      version?: number,
      host?: StepRunHost,
      running?: () => StepLiveHost,
    ) => showPlan(this, session, agent, version, host, running),
    showJob: (session: string, job: number, host: StepLiveHost) =>
      showJob(this, session, job, host),
    check: (session: string, content: string, host?: StepRunHost, agent?: string) =>
      checkPlan(
        this,
        session,
        content,
        host,
        agent === undefined ? undefined : this.agents.require(session, agent),
      ),
    checkHandIn: (agent: Agent, reportPath: string, host: StepRunHost) =>
      checkHandIn(this, agent, reportPath, host),
    edit: (session: string, agent: string, edit: PlanEdit) =>
      this.write(() => editPlan(this, session, agent, edit)),
    stepChoices: (session: string, agent: string, step: string, host?: StepRunHost) =>
      stepChoices(this, session, agent, step, host),
    setStep: (session: string, agent: string, edit: PlanStepEdit) =>
      this.write(() => setPlanStep(this, session, agent, edit)),
    update: (agent: Agent) => planUpdate(this, agent),
    sent: (agent: Agent, version: number) =>
      this.write(() =>
        logEvent(this.ctx, agent.session, {
          type: 'plan_sent',
          agent: agent.name,
          agentId: agent.id,
          note: `version ${version}`,
          payload: { version },
        }),
      ),
  };

  readonly sessions = {
    get: (id: string) => getSession(this.ctx, id),
    find: (reference: string) => findSession(this.ctx, reference),
    require: (id: string) => requireSession(this.ctx, id),
    ensure: (id: string, cwd?: string) =>
      this.write(() => ensureSession(this.ctx, id, cwd, this.workspace ?? undefined)),
    upsertFromHook: (payload: HookSessionPayload, env?: HookEnv) =>
      this.write(() => upsertFromHook(this.ctx, this.workspace, payload, env)),
    touch: (id: string) => this.write(() => touchSession(this.ctx, id)),
    merge: (fromId: string, intoId: string) =>
      this.write(() => {
        const result = mergeSessions(this.ctx, fromId, intoId);
        this.releaseClosedSandboxes(fromId);
        this.releaseClosedSandboxes(intoId);
        return result;
      }),
    purge: (keepId: string, days: number) =>
      this.write(() => purgeSessions(this.ctx, keepId, days)),
    name: (id: string, name: string, purpose?: string) =>
      this.write(() => nameSession(this.ctx, id, name, purpose)),
    adoptTitle: (id: string, title: string | undefined) =>
      this.write(() => adoptTitle(this.ctx, id, title)),
    list: (options?: ListSessionsOptions) => listSessions(this.ctx, options),
    // Purge also deletes the session's transcript files and their search rows.
    // The journal tells an archive by hand from one by age: only the first may be purged later.
    drop: (
      id: string,
      options: {
        purge?: boolean | undefined;
        byHand?: boolean | undefined;
        overlay?: ActivityOverlay | undefined;
      } = {},
    ) =>
      this.write(() => {
        const session = dropSession(this.ctx, id, options.overlay);
        if (options.byHand) logEvent(this.ctx, id, { type: 'session.archived' });
        // Before the release: an agent's sandbox path locates its conversation.
        const transcripts = options.purge ? this.sessions.purgeTranscripts(id) : [];
        this.releaseClosedSandboxes(id);
        return { ...session, transcripts };
      }),
    // Deletes the transcript files of a session and its agents, and its conversation from the
    // search index.
    purgeTranscripts: (id: string): string[] =>
      this.write(() => {
        const session = requireSession(this.ctx, id);
        const transcripts = [
          ...(sessionFiles(session)?.transcriptFiles(session, this.env) ?? []),
          ...this.agentTranscripts(session),
        ];
        // They are the conversations of the real data.
        for (const file of transcripts) {
          refuseOutsideCopy(outsideCopy(this, 'a conversation to purge', file));
        }
        forgetTranscript(this.ctx, id);
        for (const file of transcripts) rm(file, { recursive: true, force: true });
        return transcripts;
      }),
    // Deletes the row, so its name is free again.
    discard: (id: string) => this.write(() => discardSession(this.ctx, id)),
    default: () => defaultSession(this.ctx),
    byName: (name: string) => sessionByName(this.ctx, name),
    byHarnessProcess: (id: string, processId: number) =>
      sessionByHarnessProcess(this.ctx, id, processId),
    recordPromptVersion: (id: string, version: string | null) =>
      this.write(() => recordPromptVersion(this.ctx, id, version)),
    setParent: (id: string, parentId: string) =>
      this.write(() => setParent(this.ctx, id, parentId)),
    setStatus: (id: string, status: SessionStatus) =>
      this.write(() => setSessionStatus(this.ctx, id, status)),
    create: (input: CreateSessionInput) => this.write(() => createSession(this.ctx, input)),
    setKind: (id: string, kind: SessionKind, name?: string | null) =>
      this.write(() => setSessionKind(this.ctx, id, kind, name)),
    end: (id: string) => this.write(() => endSession(this.ctx, id)),
    // Refused while a live process holds the session; a dead holder is replaced.
    attach: (id: string, holder: AttachedTo, probe?: ProcessProbe) =>
      this.write(() => {
        checkDetached(requireSession(this.ctx, id), probe ?? localProcesses(this.env));
        return attachSession(this.ctx, id, holder);
      }),
    setHarnessRef: (id: string, harnessRef: string) =>
      this.write(() => setHarnessRef(this.ctx, id, harnessRef)),
    // check runs on the current row, in the same write: a throw leaves the interface as it was.
    setInterface: (
      id: string,
      iface: InterfaceId,
      harness: string | null,
      check?: (session: Session) => void,
    ) =>
      this.write(() => {
        check?.(requireSession(this.ctx, id));
        return setSessionInterface(this.ctx, id, iface, harness);
      }),
    recordRun: (id: string, run: ObservedRun) =>
      this.write(() => recordSessionRun(this.ctx, id, run)),
    // The server lets go of a session it held: its turn and its run end with it.
    // to: the interface it is left in, in the same write, so nothing finds it freed without it.
    detachServer: (id: string, to?: { interface: InterfaceId; harness: string | null }) =>
      this.write(() => {
        if (to && requireSession(this.ctx, id).attachedTo?.kind === 'server') {
          setSessionInterface(this.ctx, id, to.interface, to.harness);
        }
        const session = detachSession(this.ctx, id, (holder) => holder.kind === 'server');
        endTurn(this.ctx, id);
        return session.status === 'running' ? releaseSession(this.ctx, id) : session;
      }),
    askDetach: (id: string) => this.write(() => askDetach(this.ctx, id)),
    detachAsked: (id: string) => detachAsked(this.ctx, id),
    detach: (id: string, pid: number) =>
      this.write(() =>
        detachSession(
          this.ctx,
          id,
          (holder) => holder.kind === 'interactive' && holder.pid === pid,
        ),
      ),
    // Once a terminal's process is gone; another holder by now is answered, and nothing changes.
    freeDetached: (id: string, gone: { pid: number; pidStart: string }) =>
      this.write(() => {
        const held = requireSession(this.ctx, id).attachedTo;
        const same =
          held?.kind === 'interactive' && held.pid === gone.pid && held.pidStart === gone.pidStart;
        if (held && !same) return held;
        detachSession(this.ctx, id, () => true);
        endTurn(this.ctx, id);
        releaseSession(this.ctx, id);
        for (const agent of this.agents.list(id)) {
          if (agent.status !== 'running' || agent.stopped) continue;
          this.agents.markStopped(agent.id, { kind: 'down', cause: DETACHED_CAUSE });
        }
        return null;
      }),
    rename: (id: string, name: string) => this.write(() => renameSession(this.ctx, id, name)),
    done: (id: string, overlay?: ActivityOverlay) =>
      this.write(() => doneSession(this.ctx, id, this.ageThresholds(), overlay)),
    hide: (id: string, overlay?: ActivityOverlay) =>
      this.write(() => hideSession(this.ctx, id, this.ageThresholds(), overlay)),
    pin: (id: string) => this.write(() => pinSession(this.ctx, id)),
    unpin: (id: string) => this.write(() => unpinSession(this.ctx, id)),
    // A resume gives the session its own age back.
    clearChosenAge: (id: string) => this.write(() => clearChosenAge(this.ctx, id)),
    promote: (id: string, name?: string) => this.write(() => promoteSession(this.ctx, id, name)),
    demote: (id: string) => this.write(() => demoteSession(this.ctx, id)),
    // Activity and age of each session; thresholds come from `sessions.age`.
    states: (
      sessions: readonly Session[],
      overlays?: ReadonlyMap<string, ActivityOverlay>,
    ): Map<string, SessionState> =>
      sessionStates(this.ctx, sessions, this.ageThresholds(), overlays),
    // A session is live while its holder or harness process runs, not while its row says so.
    aged: (): Session[] =>
      agedSessions(
        this.ctx,
        listSessions(this.ctx, { includeTemp: true }),
        this.ageThresholds(),
        (session) => this.processLive(session),
      ),
    // Aged sessions left alone because their process still runs.
    agedLive: (): Session[] =>
      agedSessions(
        this.ctx,
        listSessions(this.ctx, { includeTemp: true }),
        this.ageThresholds(),
        () => false,
      ).filter((session) => this.processLive(session)),
    // Stamps archived_at and closes the agents of idle sessions whose age reached archived.
    sweepAged: (): Session[] =>
      this.write(() => {
        const aged = this.sessions.aged();
        for (const session of aged) {
          archiveSessionRow(this.ctx, session.id);
          this.releaseClosedSandboxes(session.id);
        }
        return aged;
      }),
    resetDead: (isAlive: (processId: number) => boolean) =>
      this.write(() => resetDeadSessions(this.ctx, isAlive)),
    move: (id: string, targetWorkspace: string, options?: MoveOptions) =>
      this.write(() => moveSession(this, id, targetWorkspace, options)),
  };

  readonly workspaces = {
    // Archives this workspace's sessions and closes their agents.
    archive: () =>
      this.write(() => {
        const archived = archiveWorkspaceSessions(
          this.db,
          this.requireWorkspace().name,
          nowIso(this.ctx),
        );
        this.releaseClosedSandboxes();
        return archived;
      }),
    // Files move first, then the rows in their own transaction: no lock held during the moves.
    rename: (from: string, to: string, options: RenameWorkspaceOptions) =>
      renameWorkspace(this.db, from, to, { env: this.env, ...options }),
    merge: (from: string, into: string, options: MergeWorkspacesOptions) =>
      mergeWorkspaces(this.db, from, into, { env: this.env, ...options }),
  };

  // A thread opened before the turn ended is still open once the pending end is published.
  private publishedEnd(agent: Agent | undefined): Agent | undefined {
    return agent && (syncDiscussionStatus(this, agent.id) ?? agent);
  }

  private agentTranscripts(session: Session): string[] {
    const own = sessionFiles(session);
    const found = listAgents(this.ctx, session.id, { includeClosed: true }).flatMap((agent) => {
      const ref = agent.harnessRef;
      const harness = agent.harness ?? session.harness;
      const files =
        harness && harness !== (session.harness ?? DEFAULT_HARNESS)
          ? conversationFiles(harness)
          : own;
      if (!files) return [];
      // Anything but a plain id could resolve to a folder shared with other conversations.
      if (!ref || !/^[\w-]+$/.test(ref)) return [];
      // A promoted agent may have talked in the run directory before it had an isolated space.
      return [agent.isolatedSpace, agent.sandbox, this.workspace?.runDirectory].flatMap((cwd) =>
        cwd ? files.transcriptFiles({ ...session, id: ref, cwd }, this.env) : [],
      );
    });
    return [...new Set(found)];
  }

  private releaseSandbox(agent: Agent): ClosedAgent {
    if (!agent.sandbox || outsideCopy(this, 'the sandbox', agent.sandbox)) {
      return { ...agent, sandboxRemoved: false };
    }
    const sandboxRemoved = removeSandbox(this.workspace, agent.sandbox);
    clearSandbox(this.ctx, agent.id);
    return { ...agent, sandbox: null, sandboxRemoved };
  }

  releaseClosedSandboxes(session?: string): number {
    return this.write(() => {
      let removed = 0;
      for (const row of closedSandboxes(this.ctx, session)) {
        if (outsideCopy(this, 'the sandbox', row.sandbox)) continue;
        if (removeSandbox(this.workspace, row.sandbox)) removed += 1;
        clearSandbox(this.ctx, row.id);
      }
      return removed;
    });
  }

  readonly agents = {
    get: (session: string, name: string) => getAgent(this.ctx, session, name),
    require: (session: string, name: string) => requireAgent(this.ctx, session, name),
    targetProblem: (
      session: string,
      kind: string,
      kindDef: Pick<KindDefinition, 'target'>,
      raw: string | undefined,
      anyAgent?: boolean,
    ) => targetProblem(this.ctx, session, kind, kindDef, raw, anyAgent),
    byId: (id: number) => getAgentById(this.ctx, id),
    kindHistory: (id: number) => kindHistory(this.ctx, id),
    resolveAttachments: (session: string, inputs: readonly AttachmentInput[]) =>
      this.write(() => resolveAttachments(this.ctx, session, inputs, this.workspace?.runDirectory)),
    // A doc attachment adds a reference row before the start's own checks, which may still fail.
    // A chain writes its steps, or takes the one it is at.
    startWith: (
      session: string,
      input: Omit<StartAgentInput, 'attachments'>,
      attachments?: readonly AttachmentInput[],
      chainStart?: ChainStart,
    ) =>
      this.write(() => {
        const chain = chainStart?.chain;
        const link = chainStart && chainStart.links[chainStart.index];
        let agent = this.agents.start(session, {
          ...input,
          attachments: attachments && this.agents.resolveAttachments(session, attachments),
          onLoop: !!chainStart?.previous && !!link?.loop,
        });
        if (chain && 'id' in chain) bindStep(this.ctx, chain.job, chain.id, agent.id);
        else if (chain) {
          addChain(this.ctx, input.job!, chain.steps, chainStart.links.length, agent.id);
        }
        if (chainStart?.previous) {
          agent = addAttachments(this.ctx, agent.id, handedOn(this, chainStart.previous));
        }
        return agent;
      }),
    // A kind or a chain's step, checked (run settings, isolated space, mission) then started.
    create: (session: string, input: CreateAgentInput, byLead = false): CreateResult =>
      this.write(() => create(this, session, parseAction('agent.create', input), byLead)),
    setHarnessRef: (id: number, harnessRef: string | null) =>
      this.write(() => setAgentHarnessRef(this.ctx, id, harnessRef)),
    setProviderData: (id: number, data: ProviderData) =>
      this.write(() => setAgentProviderData(this.ctx, id, data)),
    setEffort: (id: number, effort: string | null) =>
      this.write(() => setAgentEffort(this.ctx, id, effort)),
    // Whether its conversation has yet to read what it was promoted to.
    untold: (id: number): boolean =>
      promotionOf(this.ctx, id)?.untold === true || untoldRounds(this.ctx, id).length > 0,
    told: (session: string, agent: Agent) =>
      this.write(() => {
        logEvent(this.ctx, session, { type: 'told', agent: agent.name, agentId: agent.id });
      }),
    untoldRounds: (id: number) => untoldRounds(this.ctx, id),
    // It read the round of one verify, and may still owe the others.
    toldRound: (session: string, agent: Agent, verify: number) =>
      this.write(() => {
        logEvent(this.ctx, session, {
          type: 'told',
          agent: agent.name,
          agentId: agent.id,
          payload: { verify },
        });
      }),
    heldSpawns: (id: number) => heldSpawns<Decider>(this.ctx, id),
    recordRun: (id: number, run: ObservedRun) =>
      this.write(() => recordAgentRun(this.ctx, id, run)),
    setDeferred: (id: number, deferred: boolean) =>
      this.write(() => setAgentDeferred(this.ctx, id, deferred)),
    attach: (id: number, attachments: readonly Attachment[]) =>
      this.write(() => addAttachments(this.ctx, id, attachments)),
    start: (session: string, input: StartAgentInput) =>
      this.write(() => {
        const sandbox = input.sandbox ? resolveSandbox(this.workspace, input.sandbox) : undefined;
        const spawnedFrom = (input.attachments ?? []).filter(
          (attachment) => attachment.type === 'findings',
        );
        for (const findings of spawnedFrom) {
          refuseEarlySpawn(this, session, findings.review);
          checkSpawnLink(
            this.ctx,
            findings.review,
            findings.n,
            sanitizeNote(input.name),
            input.kind ?? '',
          );
        }
        const kinds = this.kinds();
        const kindDef = input.kindDef ?? (input.kind ? requireKind(kinds, input.kind) : undefined);
        const agent = startAgent(this.ctx, session, { ...input, sandbox, kindDef, kinds });
        for (const findings of spawnedFrom) {
          linkSpawned(this.ctx, findings.review, findings.n, agent.id, input.kind ?? '');
          consumeFixProposals(this, session, findings, agent.id);
        }
        if (sandbox) {
          refuseOutsideCopy(outsideCopy(this, `the sandbox of ${agent.name}`, sandbox));
          createSandbox(sandbox);
        }
        return agent;
      }),
    update: (session: string, name: string, input: UpdateAgentInput) =>
      this.write(() => updateAgent(this.ctx, session, name, input)),
    markStopped: (id: number, stop: { kind: AgentStopKind; cause: string }) =>
      this.write(() => {
        const before = getAgentById(this.ctx, id);
        const agent = markAgentStopped(this.ctx, id, stop);
        const told = before?.stopped?.kind === 'down' || (before && this.toldPausedForGood(before));
        if (!told && agent.stopped?.kind === 'down') this.tellDown(agent);
        return agent;
      }),
    // Another cause for a stop already there: it only rewords a line not read yet.
    recause: (id: number, cause: string) =>
      this.write(() => {
        clearAgentStop(this.ctx, id);
        const agent = markAgentStopped(this.ctx, id, { kind: 'down', cause });
        if (this.unreadDown(agent.session, id).length > 0) this.tellDown(agent);
        return agent;
      }),
    // For a stop marked while no main could be told.
    tellDown: (id: number) =>
      this.write(() => {
        const agent = getAgentById(this.ctx, id);
        if (agent?.stopped?.kind !== 'down') return;
        const { since } = agent.stopped;
        const told = listMainContext(this.ctx, agent.session).some(
          (item) => item.kind === 'agent.down' && item.agentId === id && item.createdAt >= since,
        );
        if (!told) this.tellDown(agent);
      }),
    // It runs again.
    clearStop: (id: number) => this.write(() => clearAgentStop(this.ctx, id)),
    waitForRoom: (id: number) => this.write(() => markAgentWaitingForRoom(this.ctx, id)),
    leaveRoom: (id: number) => this.write(() => clearAgentWaitingForRoom(this.ctx, id)),
    keepRoomEntry: (id: number, entry: RoomEntry | null) =>
      this.write(() => keepRoomEntry(this.ctx, id, entry)),
    keepMessage: (agent: number, id: string, entry: unknown, replaces?: readonly string[]) =>
      this.write(() => keepAgentMessage(this.ctx, agent, id, entry, replaces)),
    dropMessage: (agent: number, id: string) =>
      this.write(() => dropAgentMessage(this.ctx, agent, id)),
    dropMessages: (agent: number) => this.write(() => dropAgentMessages(this.ctx, agent)),
    moveStatus: (id: number, status: AgentStatus, note: string | null) =>
      this.write(() => moveAgentStatus(this.ctx, id, status, note)),
    finish: (session: string, name: string, input: FinishAgentInput) =>
      this.write(() => finishAgent(this.ctx, session, name, input)),
    finishWith: (session: string, name: string, input: FinishWithInput): FinishResult =>
      this.write(() => finishWith(this, session, name, parseAction('agent.done', input))),
    answer: (
      session: string,
      name: string,
      answers: readonly AnswerInput[],
      by: Answerer = 'human',
    ): AnswerResult =>
      this.write(() => {
        refuseOutsideCopy(copyRefusal(this, this.agents.require(session, name)));
        return answer(this, session, name, parseAction('questions.answer', answers), by);
      }),
    modify: (session: string, name: string, text: string): ModifyResult =>
      this.write(() => {
        refuseOutsideCopy(copyRefusal(this, this.agents.require(session, name)));
        return modify(this, session, name, parseAction('agent.modify', { text }).text);
      }),
    later: (session: string, name: string, after?: string) =>
      this.write(() => laterAgent(this, session, name, after)),
    step: (session: string, input: StepAgentInput): StepResult =>
      this.write(() => step(this, session, parseAction('agent.step', input))),
    drop: (session: string, name: string, reason?: string) =>
      this.write(() => this.releaseSandbox(dropAgent(this.ctx, session, name, reason))),
    close: (session: string, name: string, event: Omit<LogEventInput, 'agent' | 'agentId'>) =>
      this.write(() => this.releaseSandbox(closeAgent(this.ctx, session, name, event))),
    // The promotion's target kind, checked; nothing changes.
    checkPromotion: (session: string, name: string, input: PromoteAgentInput) => {
      const kinds = this.kinds();
      const kindDef = input.kindDef ?? (input.kind ? requireKind(kinds, input.kind) : undefined);
      return checkPromotion(this.ctx, session, name, { ...input, kinds, kindDef });
    },
    moveSandbox: (from: number, to: number) => this.write(() => moveSandbox(this.ctx, from, to)),
    preset: (id: number) => PresetSnapshotSchema.safeParse(presetOf(this.ctx, id)).data,
    launchBrief: (id: number) => launchBriefOf(this.ctx, id),
    taskBrief: (agent: Agent) => taskBriefOf(this.ctx, agent),
    replace: (session: string, name: string, input: ReplaceAgentInput) =>
      this.write(() => replaceAgent(this.ctx, session, name, input)),
    takeover: (id: number) => takeoverOf(this.ctx, id),
    successorName: (session: string, name: string) =>
      successorName(this.ctx, session, name, this.kinds()),
    promote: (session: string, name: string, input: PromoteAgentInput) =>
      this.write(() => {
        refuseOutsideCopy(copyRefusal(this, this.agents.require(session, name)));
        const kinds = this.kinds();
        const kindDef = input.kindDef ?? (input.kind ? requireKind(kinds, input.kind) : undefined);
        const agent = promoteAgent(this.ctx, session, name, { ...input, kinds, kindDef });
        if (input.isolationRequired && agentAccess(agent) === 'isolated' && !agent.isolatedSpace) {
          throw new RucherError('ISOLATION_REQUIRED', input.isolationRequired);
        }
        return agentAccess(agent) === 'isolated'
          ? this.releaseSandbox(agent)
          : { ...agent, sandboxRemoved: false };
      }),
    // The promotion, its run's advance and the kept report, as one.
    promoteWith: (session: string, name: string, input: PromoteInput): PromoteResult =>
      this.write(() => promote(this, session, name, parseAction('agent.promote', input))),
    // What the supervisor picked among the agent's options, carried out.
    next: (
      session: string,
      name: string,
      pick: NextPick,
      text: string | undefined,
      host: LaunchHost,
    ): NextOutcome => this.write(() => nextAction(this, session, name, pick, text, host)),
    // A read: the report preview and the next steps.
    summary: (session: string, name: string, host?: StepRunHost): ReportSummary =>
      summarizeReport(this, session, name, host),
    inject: (session: string, name: string, input: InjectInput = {}): InjectResult =>
      this.write(() => inject(this, session, name, parseAction('agent.inject', input))),
    list: (session: string, options?: ListAgentsOptions) => listAgents(this.ctx, session, options),
    atWork: () => listAgentsAtWork(this.ctx),
    openEverywhere: () => listOpenAgents(this.ctx),
    roomEntries: () => listRoomEntries(this.ctx),
    keptMessages: () => listAgentMessages(this.ctx),
    isolated: () => isolatedAgents(this.ctx),
    recordedUnder: (folder: string) => agentRecordedUnder(this.ctx, folder),
    sweepOverdue: (session?: string) =>
      this.write(() => {
        const published = sweepOverdue(this.ctx, session);
        for (const agent of published) syncDiscussionStatus(this, agent.id);
        return published;
      }),
    reorderQueue: (session: string, names: string[]) =>
      this.write(() => reorderQueue(this.ctx, session, names)),
    setLater: (id: number, later: 'plain' | 'after', after: string | null = null) =>
      this.write(() => setAgentLater(this.ctx, id, later, after)),
    byHarnessAgentId: (session: string, harnessAgentId: string) =>
      byHarnessAgentId(this.ctx, session, harnessAgentId),
    pairSubagent: (
      session: string,
      harnessAgentId: string,
      names?: readonly string[],
      agentType?: string,
    ) => this.write(() => pairSubagent(this.ctx, session, harnessAgentId, names, agentType)),
    confirmSubagent: (session: string, harnessAgentId: string, names: string[]) =>
      this.write(() => confirmSubagent(this.ctx, session, harnessAgentId, names)),
    fallbackCandidates: (session: string) => fallbackCandidates(this.ctx, session),
    unpaired: (session: string, names: readonly string[]) =>
      unpairedAgent(this.ctx, session, names),
    pendingPlan: (session: string) => pendingPlanAgent(this.ctx, session),
    requestLaunch: (session: string, name: string) =>
      this.write(() => requestLaunch(this.ctx, session, name)),
    stopSubagent: (
      session: string,
      harnessAgentId: string,
      names?: string[],
      usage?: TranscriptUsage,
    ) =>
      this.write(() =>
        this.publishedEnd(stopSubagent(this.ctx, session, harnessAgentId, names, usage)),
      ),
    // The reason to keep a stopping agent going, when its end is not declared yet.
    nudgeSubagent: (session: string, harnessAgentId: string, names?: string[]) =>
      this.write(() => nudgeSubagent(this.ctx, session, harnessAgentId, names)),
    stopNudge: (id: number) => stopNudge(getAgentById(this.ctx, id)),
    // The end of a turn of an agent the server runs, which needs no pairing.
    turnEnded: (id: number, usage?: TranscriptUsage) =>
      this.write(() => {
        const agent = getAgentById(this.ctx, id);
        return agent && this.publishedEnd(agentTurnEnded(this.ctx, agent, usage));
      }),
  };

  readonly questions = {
    list: (session: string, agent: string, openOnly?: boolean) =>
      listQuestions(this.ctx, session, agent, openOnly),
    add: (session: string, agent: string, inputs: readonly QuestionInput[]) =>
      this.write(() => addQuestions(this.ctx, session, agent, inputs)),
    answer: (
      session: string,
      agent: string,
      answers: readonly AnswerInput[],
      by: Answerer = 'human',
    ) => this.write(() => answerQuestions(this.ctx, session, agent, answers, by)),
  };

  readonly discussions = {
    openOf: (agentId: number) => openDiscussionsOf(this.ctx, agentId),
    inSession: (session: string) => openDiscussionsInSession(this.ctx, session),
    reminder: (session: string) => discussionReminder(openDiscussionsInSession(this.ctx, session)),
    open: (agentId: number, item: DiscussionItem, numbers: readonly number[]) =>
      this.write(() => openDiscussions(this.ctx, agentId, item, numbers)),
    // settled null: every open discussion of the agent, its items replaced.
    settle: (
      agentId: number,
      item: DiscussionItem | null,
      settled: readonly SettledItem[] | null,
    ) => this.write(() => settleDiscussions(this.ctx, agentId, item, settled)),
    byId: (id: number) => discussionById(this.ctx, id),
    openThread: (session: string, agent: string, item: DiscussionItem, n: number) =>
      this.write(() => openThread(this, session, agent, item, n)),
    listThreads: (session: string, agent?: string) => listThreads(this, session, agent),
    thread: (session: string, id: number) => findThread(this, session, id),
    requireThread: (session: string, id: number) => requireThread(this, session, id),
    settlement: (session: string, id: number, settle: DiscussionSettlement) =>
      settlementOf(this, session, id, settle),
    propose: (id: number, proposal: DiscussionProposal) =>
      this.write(() => setDiscussionProposal(this.ctx, id, proposal)),
    proposeOutcome: (session: string, agent: string, input: ProposalInput) =>
      this.write(() => proposeOutcome(this, session, agent, input)),
    turns: (id: number) => discussionTurns(this.ctx, id),
    startTurn: (id: number, ref: string) =>
      this.write(() => startDiscussionTurn(this.ctx, id, ref)),
    undoTurn: (id: number, ref: string) => this.write(() => undoDiscussionTurn(this.ctx, id, ref)),
    endTurn: (id: number) => this.write(() => endDiscussionTurn(this.ctx, id)),
    message: (discussion: Discussion, text: string) => threadMessage(this, discussion, text),
  };

  readonly findings = {
    list: (session: string, agent: string, filter?: FindingFilter) =>
      listFindings(this.ctx, session, agent, filter),
    ofAgent: (agentId: number, filter?: FindingFilter) =>
      listAgentFindings(this.ctx, agentId, filter),
    // routes: those of the agent as stored, unless it is handing in a new deliverable.
    replace: (
      session: string,
      agent: string,
      inputs: readonly FindingInput[],
      routes?: readonly string[],
    ) =>
      this.write(() => {
        const review = requireAgent(this.ctx, session, agent);
        const kept = routes ?? routesOf(review, this.kinds());
        const findings = replaceFindings(this.ctx, session, agent, inputs, kept);
        dismissReplacedFixes(this, session, review);
        return findings;
      }),
    decidedAfter: (reviewId: number, at: string) => findingsDecidedAfter(this.ctx, reviewId, at),
    lastDecision: (reviewId: number) => lastDecision(this.ctx, reviewId),
    decide: (
      session: string,
      agent: string,
      decisions: readonly DecisionInput[],
      override?: boolean,
    ) =>
      this.write(() => {
        const kinds = this.kinds();
        const spawnKinds = spawnKindsOf(requireAgent(this.ctx, session, agent), kinds);
        return decideFindings(this.ctx, session, agent, decisions, spawnKinds, override, kinds);
      }),
    deliverSent: (session: string, agent: string) =>
      this.write(() => deliverSent(this.ctx, session, agent)),
    endRound: (session: string, agent: string) =>
      this.write(() => endTriageRound(this.ctx, session, agent)),
    // A decision closes the review once nothing is left to decide or route.
    decideAndClose: (
      session: string,
      agent: string,
      decisions: readonly TriageInput[],
      override = false,
      by?: Decider,
    ): DecideResult =>
      this.write(() =>
        decideAndClose(
          this,
          session,
          agent,
          parseAction('findings.decide', decisions),
          override,
          by,
        ),
      ),
  };

  readonly table = {
    get: (session: string) => getTable(this.ctx, session),
    set: (session: string, input: SetTableInput) =>
      this.write(() => setTable(this.ctx, session, input)),
    clear: (session: string) => this.write(() => clearTable(this.ctx, session)),
  };

  readonly turn = {
    get: (session: string) => getTurn(this.ctx, session),
    startedAt: (session: string) => getTurnStartedAt(this.ctx, session),
    start: (session: string) => this.write(() => startTurn(this.ctx, session)),
    wait: (session: string) => this.write(() => waitTurn(this.ctx, session)),
    fail: (session: string) => this.write(() => failTurn(this.ctx, session)),
    end: (session: string) => this.write(() => endTurn(this.ctx, session)),
  };

  readonly events = {
    log: (session: string, input: LogEventInput) =>
      this.write(() => logEvent(this.ctx, session, input)),
    read: (session: string, limit?: number, agentOnly?: boolean, kind?: string) =>
      readEvents(this.ctx, { session, limit, agentOnly, kind }),
    hasAgentEvent: (agentId: number, type: EventType) => hasAgentEvent(this.ctx, agentId, type),
    typesOf: (agentId: number, types: readonly EventType[]) =>
      agentEventTypes(this.ctx, agentId, types),
    lastOf: (agentId: number, types: readonly EventType[]) =>
      lastAgentEvent(this.ctx, agentId, types),
    planSent: (agentId: number) => sentPlanVersion(this.ctx, agentId),
    planRefused: (agentId: number) => refusedPlan(this.ctx, agentId),
    specRequested: (agentId: number) => requestedSpecIndex(this.ctx, agentId),
    held: (session: string) => heldGestures(this.ctx, session),
    lastJobEnd: (session: string, job: number) => lastJobEnd(this.ctx, session, job),
    jobEnds: () => recordedJobEnds(this.ctx),
    lastSetToWork: (agentId: number) => lastSetToWork(this.ctx, agentId),
    compacted: (agent: Agent, compactions: readonly CompactionRecord[]) =>
      this.write(() => {
        for (const compaction of compactions) logCompaction(this.ctx, agent, compaction);
      }),
    compactions: (agentId: number) => compactionCount(this.ctx, agentId),
    contextWarned: (agent: Agent) => this.write(() => logContextWarning(this.ctx, agent)),
  };

  readonly launchProposals = {
    require: (session: string, id: number) => requireLaunchProposal(this.ctx, session, id),
    requireReady: (session: string, id: number) =>
      requireReadyLaunchProposal(this.ctx, session, id),
    open: (session: string) => openLaunchProposals(this.ctx, session),
    dismissed: (session: string) => dismissedLaunchProposals(this.ctx, session),
    add: (session: string, request: LaunchRequest) =>
      this.write(() => addLaunchRequest(this.ctx, session, request)),
    // Asks the main to prepare a proposal: the request is stored, its message returned.
    request: (session: string, request: LaunchRequest) =>
      this.write(() => requestLaunchProposal(this, session, request)),
    // The main's gesture: checks the fields, then keeps the proposal ready for the human.
    prepare: (session: string, id: number, fields: LaunchProposalFields, host?: LaunchHost) =>
      this.write(() => prepareProposal(this, session, id, fields, host)),
    // The main's own idea of a launch: checked the same way, ready with no request from the human.
    propose: (session: string, fields: LaunchProposalFields, host?: LaunchHost) =>
      this.write(() => proposeLaunch(this, session, fields, host)),
    ready: (session: string, id: number, fields: LaunchProposalFields, problem?: string) =>
      this.write(() => readyLaunchProposal(this.ctx, session, id, fields, problem)),
    consume: (session: string, id: number, agentId: number) =>
      this.write(() => consumeLaunchProposal(this.ctx, session, id, agentId)),
    launched: (session: string, id: number, agentId: number) =>
      this.write(() => launchedLaunchProposal(this.ctx, session, id, agentId)),
    dismiss: (session: string, id: number) =>
      this.write(() => dismissLaunchProposal(this.ctx, session, id)),
    putOff: (session: string, id: number) =>
      this.write(() => putOffLaunchProposal(this.ctx, session, id)),
    dismissOpen: (session: string) =>
      this.write(() => dismissOpenLaunchProposals(this.ctx, session)),
  };

  private specOwner(session: string, agent?: string): SpecOwner {
    return {
      ctx: this.ctx,
      workspace: this.workspace,
      env: this.env,
      session,
      agent,
      write: (run) => this.write(run),
    };
  }

  // Reading a spec notes the hashes seen. Each call writes in its own transaction, once the files
  // are read, so that no other writer waits on the disk.
  readonly specs = {
    accept: (session: string, name: string): SpecAccepted =>
      this.write(() => acceptSpecIndex(this, session, name)),
    pending: (agent: Agent): SpecPending => specPending(this, agent),
    // With an agent, the folder is that open agent's own.
    add: (session: string, input: SpecFolderInput & { agent?: string | undefined }) =>
      attachSpecFolder(this.specOwner(session, input.agent), input),
    remove: (
      session: string,
      input: SpecFolderInput & { agent?: string | undefined; record?: boolean | undefined },
    ) =>
      this.write(() =>
        detachSpecFolder(this.specOwner(session, input.agent), input, { record: input.record }),
      ),
    folders: (session: string, options: { agent?: string | undefined } = {}) =>
      specFolders(this.specOwner(session, options.agent)),
    read: (session: string, options: { agent?: string | undefined } = {}) =>
      readSpecs(this.specOwner(session, options.agent)),
    piece: (
      session: string,
      ref: string,
      options: SpecPieceOptions & { agent?: string | undefined } = {},
    ) => readSpecPiece(this.specOwner(session, options.agent), ref, options),
    part: (
      session: string,
      ref: string,
      options: Parameters<typeof readSpecPart>[2] & { agent?: string | undefined },
    ) => readSpecPart(this.specOwner(session, options.agent), ref, options),
    search: (
      session: string,
      query: string,
      options: Parameters<typeof searchSpecs>[2] & { agent?: string | undefined } = {},
    ) => searchSpecs(this.specOwner(session, options.agent), query, options),
    changes: (session: string, since: SpecSince, options: { agent?: string | undefined } = {}) =>
      specChanges(this.specOwner(session, options.agent), since),
    stale: (session: string, options: { agent?: string | undefined } = {}) =>
      staleSpecReads(this.specOwner(session, options.agent)),
    readNews: (session: string, options: { agent?: string | undefined } = {}) =>
      specReadNews(this.specOwner(session, options.agent)),
    mapNews: (session: string) => specMapNews(this.specOwner(session)),
    noteMapGiven: (session: string) => noteSpecMapGiven(this.specOwner(session)),
    forgetMapGiven: (session: string) => forgetSpecMapGiven(this.specOwner(session)),
    staleDescriptions: (session: string, options: { agent?: string | undefined } = {}) =>
      staleSpecDescriptions(this.specOwner(session, options.agent)),
    outdated: (folder: Parameters<typeof outdatedSpecIds>[1]) =>
      outdatedSpecIds(this.specOwner(''), folder),
    // Read once for all the refs of one launch, brief or plan check.
    open: (session: string, options: { agent?: string | undefined } = {}) =>
      openSpecs(this.specOwner(session, options.agent)),
    attachToWorkspace: (input: Parameters<typeof attachWorkspaceSpecFolder>[1]) =>
      attachWorkspaceSpecFolder(this.specOwner(''), input),
    detachFromWorkspace: (
      input: Parameters<typeof detachWorkspaceSpecFolder>[1] & { record?: boolean | undefined },
    ) => detachWorkspaceSpecFolder(this.specOwner(''), input, { record: input.record }),
    undetach: ({ level, session = '', agent }: SpecHolder, input: SpecFolderInput) =>
      undetachSpecFolder(this.specOwner(session, agent), input, level),
    // Every folder of the workspace and of these sessions, for the user.
    panel: (sessions: readonly string[]) => specPanel(this.specOwner(''), sessions),
    show: (sessions: readonly string[], asked: Parameters<typeof showSpecEntry>[2]) =>
      showSpecEntry(this.specOwner(''), sessions, asked),
    groups: (
      sessions: readonly string[],
      session?: string,
      panel?: Parameters<typeof specGroups>[2],
    ) => specGroups(this.specOwner(''), { sessions, session }, panel),
    summary: (sessions: readonly string[], session?: string) =>
      specSummary(this.specOwner(''), sessions, session),
    reattach: (input: SpecFolderInput & { session?: string | undefined }) =>
      reattachSpec(this.specOwner(''), input),
    forget: (input: SpecFolderInput) => forgetSpec(this.specOwner(''), input),
    restore: (input: SpecFolderInput) => restoreSpec(this.specOwner(''), input),
    refuseLoss: (
      sessions: readonly string[],
      folder: { path: string; indexFile: string },
      drop: SpecHolder,
      add: SpecHolder | undefined,
      confirm?: boolean,
    ) =>
      refuseLosingSpec(
        this.specOwner(''),
        sessions,
        folder,
        (agent) => specWouldKeep(this.specOwner(''), agent, folder, drop, add),
        confirm,
      ),
  };

  private specRefs(session: string, name: string, specs: OpenSpecs): SpecRefs {
    const refs = this.agents.taskBrief(this.agents.require(session, name)).refs ?? [];
    return new Map(
      refs.flatMap((ref) => (specs.isRef(ref) ? [[ref, specs.lookUp(ref)] as const] : [])),
    );
  }

  readonly references = {
    // With an agent, the document goes into that open agent's brief only.
    add: (
      session: string,
      path: string,
      options: { agent?: string | undefined; cwd?: string | undefined } = {},
    ) =>
      this.write(() => {
        const agent = options.agent ? requireAgent(this.ctx, session, options.agent) : undefined;
        if (agent?.status === 'closed') {
          throw new RucherError('INVALID_ATTACHMENT', `${agent.name} is closed`);
        }
        const reference = addReference(this.ctx, session, {
          path,
          scope: agent ? 'agent' : 'session',
          cwd: options.cwd,
          runDirectory: this.workspace?.runDirectory,
        });
        if (agent) addAttachments(this.ctx, agent.id, [{ type: 'ref', id: reference.id }]);
        return reference;
      }),
    list: (
      session: string,
      options: { agent?: string | undefined; all?: boolean | undefined } = {},
    ) => {
      const agent = options.agent ? requireAgent(this.ctx, session, options.agent) : undefined;
      const ids = (agent?.attachments ?? []).flatMap((attachment) =>
        attachment.type === 'ref' ? [attachment.id] : [],
      );
      return listReferences(this.ctx, session, { ids, all: options.all });
    },
    remove: (session: string, idOrPath: string) =>
      this.write(() => removeReference(this.ctx, session, idOrPath, this.workspace?.runDirectory)),
    get: (session: string, id: number) => {
      const reference = getReference(this.ctx, id);
      return reference?.session === session ? reference : undefined;
    },
  };

  // The first read of a brief is the "brief received" action: logged once, with what it held.
  brief(session: string, name: string): BriefResult {
    const { brief, delivered } = this.briefToSend(session, name);
    delivered();
    return brief;
  }

  /** A brief that is yet to reach its agent: `delivered` notes the spec pieces it carries. */
  briefToSend(session: string, name: string): { brief: BriefResult; delivered: () => void } {
    const agent = this.agents.require(session, name);
    const open = this.specs.open(session, { agent: agent.name });
    const refs = this.specRefs(session, name, open);
    const map = specMap(this, session, agent.name, undefined, open, [...refs.keys()]);
    const brief = this.write(() => receiveBrief(this, this.ctx, session, name, refs));
    return {
      brief: map ? { ...brief, specs: map } : brief,
      // Only what the brief carries was read.
      delivered: () => {
        for (const { specRef, text } of brief.parts) {
          if (specRef && text !== undefined) refs.get(specRef)?.note?.();
        }
      },
    };
  }

  // What the agent was given, without marking the brief received.
  loaded(session: string, name: string): Brief {
    const agent = this.agents.require(session, name);
    const open = this.specs.open(session, { agent: agent.name });
    const refs = new Map(this.specRefs(session, name, open));
    const asked = new Set(this.agents.taskBrief(agent).refs);
    // The revision it was given, where the spec has moved since.
    for (const read of listSpecReads(this.ctx, session, agent.id)) {
      const ref = read.section === null ? read.entry : `${read.entry}#${read.section}`;
      if (!asked.has(ref)) continue;
      const lookup = refs.get(ref);
      refs.set(
        ref,
        lookup?.piece
          ? { ...lookup, piece: { ...lookup.piece, revision: read.revision } }
          : {
              ...(lookup ?? { problem: 'no longer attached', absent: true }),
              given: { revision: read.revision },
            },
      );
    }
    return buildBrief(this.ctx, agent.id, this, refs);
  }

  readonly search = {
    index: (session: string, options: IndexOptions = {}) =>
      this.write(() => indexSession(this.ctx, session, { env: this.env, ...options })),
    refresh: (all = false) => refreshIndex(this.ctx, { all, env: this.env }),
    reindex: (all = false) => reindex(this.ctx, { all, env: this.env }),
    forgetTranscript: (session: string) => this.write(() => forgetTranscript(this.ctx, session)),
    find: (question: string, options?: SearchOptions) =>
      searchSessions(this.ctx, question, options),
  };

  readonly decisions = {
    record: (session: string, input: RecordDecisionInput) =>
      this.write(() => recordDecision(this.ctx, session, input)),
    setHumanAnswer: (id: number, humanAnswer: unknown) =>
      this.write(() => setHumanAnswer(this.ctx, id, humanAnswer)),
    list: (session: string, options?: ListDecisionsOptions) =>
      listDecisions(this.ctx, session, options),
  };

  // What the server tells a session's main without making it answer.
  readonly mainContext = {
    enqueue: (session: string, input: EnqueueMainContextInput) =>
      this.write(() => enqueueMainContext(this.ctx, session, input)),
    pending: (session: string) => pendingMainContext(this.ctx, session),
    // For a stop another line tells.
    dropDown: (session: string, agent: number) =>
      this.write(() => {
        for (const id of this.unreadDown(session, agent)) dropMainContext(this.ctx, session, id);
      }),
    deliver: (session: string, via: MainContextVia, ids?: readonly number[]) =>
      this.write(() => deliverMainContext(this.ctx, session, via, ids)),
    restore: (session: string, ids: readonly number[]) =>
      this.write(() => restoreMainContext(this.ctx, session, ids)),
    list: (session: string, options?: ListMainContextOptions) =>
      listMainContext(this.ctx, session, options),
    link: (session: string, lines: readonly string[], since: string) =>
      this.write(() => linkContext(this.ctx, session, lines, since)),
    drop: (session: string, id: number) => this.write(() => dropMainContext(this.ctx, session, id)),
    setText: (session: string, id: number, text: string) =>
      this.write(() => setMainContextText(this.ctx, session, id, text)),
  };

  readonly changes = {
    since: (seq: number, limit?: number) => changesSince(this.ctx, seq, limit),
    lastSeq: () => lastSeq(this.ctx),
    purge: (olderThanDays?: number) => this.write(() => purgeChanges(this.ctx, olderThanDays)),
  };

  // The agents' log in the main's chat.
  readonly agentLines = {
    add: (
      session: string,
      at: string,
      lines: readonly { agent: string; text: string; job?: number | null | undefined }[],
    ) => this.write(() => addAgentLines(this.ctx, session, at, lines)),
    list: (session: string, limit?: number) => listAgentLines(this.ctx, session, limit),
    purge: (olderThanDays?: number) => this.write(() => purgeAgentLines(this.ctx, olderThanDays)),
    gesture: (session: string, agents: readonly string[], gesture: AgentGesture) =>
      this.write(() => addGestureLines(this.ctx, session, agents, gesture)),
    failGestures: (ids: readonly string[], reason: string) =>
      this.write(() => failGestureLines(this.ctx, ids, reason)),
    gestures: (session: string) => listGestureLines(this.ctx, session),
    failStarts: (session: string, agent: string, reason: string) =>
      this.write(() => failAgentStarts(this.ctx, session, agent, reason)),
    started: (session: string, agent: string) =>
      this.write(() => markAgentStarted(this.ctx, session, agent)),
  };

  readonly status = {
    view: (options: StatusViewOptions) =>
      statusView(this.ctx, { ...options, thresholds: options.thresholds ?? this.ageThresholds() }),
    session: (session: Session, kind?: string) =>
      sessionView(this.ctx, session, kind, this.ageThresholds()),
    agent: (agent: Agent) => enrichAgent(agentView(this.ctx, agent)),
    agents: (session: string, agents: readonly Agent[]) => agentViews(this.ctx, session, agents),
    held: (session: string) => heldTargets(this.ctx, session),
    waitingCount: (session: Session) => waitingCount(this.ctx, session),
    render: (session: Session) => renderStatus(statusView(this.ctx, { session: session.id })),
    sections: (session: Session) => renderSections(sessionView(this.ctx, session)),
    digest: (session: Session) =>
      sessionDigest(
        sessionView(this.ctx, session),
        openDiscussionsInSession(this.ctx, session.id),
        undefined,
        failedTurns(this, session.id),
      ),
  };

  close(): void {
    this.db.close();
  }
}

export interface OpenCarnetOptions extends CarnetOptions {
  workspace?: string | undefined;
  sessionId?: string | undefined;
  cwd?: string | undefined;
  // Required: a forgotten or misplaced env must never mean the user's own database.
  env: NodeJS.ProcessEnv;
  tolerant?: boolean | undefined;
}

export function openCarnetStore(options: OpenCarnetOptions): CarnetStore {
  const env: unknown = options?.env;
  if (typeof env !== 'object' || env === null) {
    throw new RucherError(
      'CARNET_REFUSED',
      'Opening Carnet needs its environment: openCarnetStore({ env }), not openCarnetStore(env).',
    );
  }
  return new CarnetStore(openCarnetFile(databasePath(options.env), options.env), options);
}

export function openCarnet(options: OpenCarnetOptions): Carnet {
  return openResolvedCarnet(options).carnet;
}

export interface ResolvedCarnet {
  carnet: Carnet;
  resolution: WorkspaceResolution;
}

export function openResolvedCarnet(options: OpenCarnetOptions): ResolvedCarnet {
  const store = openCarnetStore(options);
  try {
    const resolution = resolveWorkspace({ ...options, db: store.db });
    return { carnet: store.workspace(resolution.workspace), resolution };
  } catch (error) {
    store.close();
    throw error;
  }
}

export function openWorkspaceCarnet(
  workspace: Workspace | null,
  options: OpenCarnetOptions,
): Carnet {
  return openCarnetStore(options).workspace(workspace);
}
