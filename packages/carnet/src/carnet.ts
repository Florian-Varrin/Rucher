import { mkdirSync, rmSync } from 'node:fs';
import { dirname } from 'node:path';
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
  agentWorktrees,
  listAgents,
  type ListAgentsOptions,
  promoteAgent,
  type PromoteAgentInput,
  reorderQueue,
  moveAgentStatus,
  startAgent,
  type StartAgentInput,
  updateAgent,
  type UpdateAgentInput,
  getAgentById,
  kindHistory,
  requireAgent,
  resolveAttachments,
  addAttachments,
  sweepOverdue,
} from './agents.ts';
import type { KindDefinition } from '@rucher/protocol';
import { type KindRegistry, loadKinds, requireKind } from './kind-registry.ts';
import { loadWorkflows, type WorkflowRegistry } from './workflow-registry.ts';
import {
  createRun,
  getRun,
  listRuns,
  moveRun,
  type RunStatus,
  setRunStatus,
} from './workflow-runs.ts';
import { handedOn, type RunStart } from './workflow-steps.ts';
import { addReference, listReferences, removeReference } from './references.ts';
import { CarnetError } from './errors.ts';
import type { Attachment, AttachmentInput } from './agent-json.ts';
import { type Ctx, nowIso } from './context.ts';
import { type AgentStatus } from './status/model.ts';
import { sanitizeNote } from './status/note.ts';
import { MEMORY_DB, openDatabase } from './db/open.ts';
import { databasePath } from './paths.ts';
import { logEvent, type LogEventInput, readEvents } from './events.ts';
import {
  type DecisionInput,
  decideFindings,
  deliverSent,
  endTriageRound,
  type FindingFilter,
  type FindingInput,
  checkSpawnLink,
  linkSpawned,
  listFindings,
  replaceFindings,
} from './findings.ts';
import { routesOf, spawnKindsOf } from './end-steps.ts';
import {
  discussionReminder,
  type DiscussionItem,
  openDiscussions,
  openDiscussionsInSession,
  openDiscussionsOf,
  type SettledItem,
  settleDiscussions,
} from './discussions.ts';
import {
  type AnswerInput,
  addQuestions,
  answerQuestions,
  listQuestions,
  type QuestionInput,
} from './questions.ts';
import {
  type Workspace,
  type WorkspaceResolution,
  requireWorkspace,
  resolveWorkspace,
} from './workspace/locate.ts';
import { type MemoryOptions, sessionStartMemory } from './memory.ts';
import { mergeSessions } from './merge.ts';
import { type MoveOptions, moveSession } from './move.ts';
import { archiveWorkspaceSessions, deleteWorkspaceNotes } from './workspace-rows.ts';
import { renameWorkspace, type RenameWorkspaceOptions } from './workspace/rename.ts';
import { mergeWorkspaces, type MergeWorkspacesOptions } from './workspace/merge.ts';
import { createSandbox, removeSandbox, resolveSandbox } from './sandbox.ts';
import {
  type AddNoteInput,
  addNote,
  type CiteNoteInput,
  citeNote,
  type DropNoteInput,
  dropNote,
  dropNotes,
  getNote,
  listNotes,
  type ListNotesOptions,
  noteDetail,
  recordActiveDay,
  staleNotes,
  sessionNoteActivity,
} from './notes.ts';
import { purgeSessions } from './purge.ts';
import { changesSince, lastSeq, purgeChanges } from './changes.ts';
import {
  createSession,
  type CreateSessionInput,
  defaultSession,
  dropSession,
  endSession,
  ensureSession,
  getSession,
  type HookEnv,
  type HookSessionPayload,
  listSessions,
  type ListSessionsOptions,
  nameSession,
  adoptTitle,
  requireSession,
  findSession,
  recordPluginVersion,
  recordPromptVersion,
  type Session,
  type SessionKind,
  type SessionStatus,
  setParent,
  setSessionKind,
  setSessionStatus,
  demoteSession,
  promoteSession,
  renameSession,
  resetDeadSessions,
  staleTempSessions,
  sessionByHostProcess,
  sessionByName,
  touchSession,
  upsertFromHook,
} from './sessions.ts';
import { sessionDigest } from './status/digest.ts';
import { type RenderOptions, renderSections, renderStatus } from './status/render.ts';
import { agentView, sessionView, statusView, type StatusViewOptions } from './status/view.ts';
import {
  byHostAgentId,
  confirmSubagent,
  fallbackCandidates,
  pairSubagent,
  pendingPlanAgent,
  requestLaunch,
  stopSubagent,
  unpairedAgent,
} from './subagents.ts';
import { clearTable, getTable, setTable, type SetTableInput } from './table.ts';
import {
  forgetTranscript,
  indexSession,
  type IndexOptions,
  refreshIndex,
  reindex,
  searchSessions,
  type SearchOptions,
} from './search.ts';
import { endTurn, failTurn, getTurn, startTurn, waitTurn } from './turn.ts';
import { hostById, type TranscriptUsage } from './hosts/host.ts';
import { CarnetStore } from './store.ts';
import { transaction } from './db/transaction.ts';
import {
  answer,
  type AnswerResult,
  finishWith,
  type FinishResult,
  type FinishWithInput,
  step,
  type StepAgentInput,
  type StepResult,
} from './actions/agents.ts';
import { decideAndClose, type DecideResult, type TriageInput } from './actions/findings.ts';
import { type BriefResult, receiveBrief } from './actions/brief.ts';
import {
  create,
  type CreateAgentInput,
  type CreateResult,
  promote,
  type PromoteInput,
  type PromoteResult,
} from './actions/launch.ts';
import { inject, type InjectInput, type InjectResult } from './actions/report.ts';
import { type ReportSummary, summarizeReport } from './kinds.ts';
import { parseAction } from './actions/schemas.ts';

export interface CarnetOptions {
  now?: (() => Date) | undefined;
  env?: NodeJS.ProcessEnv | undefined;
}

export interface ClosedAgent extends Agent {
  sandboxRemoved: boolean;
}

export class Carnet {
  readonly db: DatabaseSync;
  readonly env: NodeJS.ProcessEnv;
  private readonly ctx: Ctx;

  constructor(
    db: DatabaseSync,
    readonly workspace: Workspace | null,
    options: CarnetOptions = {},
  ) {
    this.db = db;
    this.env = options.env ?? process.env;
    this.ctx = { db, now: options.now ?? (() => new Date()), workspace: workspace?.name ?? null };
  }

  now(): Date {
    return this.ctx.now();
  }

  // Every write method is one action: it commits whole or not at all.
  private write<T>(run: () => T): T {
    return transaction(this.ctx.db, run);
  }

  kinds(): KindRegistry {
    return loadKinds(this.env, this.workspace);
  }

  kindDefinition(kind: string): KindDefinition {
    return requireKind(this.kinds(), kind);
  }

  workflows(kinds: KindRegistry = this.kinds()): WorkflowRegistry {
    return loadWorkflows(kinds, this.env, this.workspace);
  }

  readonly runs = {
    get: (id: number) => getRun(this.ctx, id),
    list: (session: string) => listRuns(this.ctx, session),
    move: (id: number, stepIndex: number, agentId: number) =>
      this.write(() => moveRun(this.ctx, id, stepIndex, agentId)),
    setStatus: (id: number, status: RunStatus, reviewRounds?: number) =>
      this.write(() => setRunStatus(this.ctx, id, status, reviewRounds)),
  };

  requireWorkspace(): Workspace {
    return requireWorkspace(this.workspace);
  }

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
    drop: (id: string, options: { purge?: boolean | undefined } = {}) =>
      this.write(() => {
        const session = dropSession(this.ctx, id);
        this.releaseClosedSandboxes(id);
        if (!options.purge) return { ...session, transcripts: [] };
        forgetTranscript(this.ctx, id);
        const transcripts = hostById(session.host).launch?.transcriptFiles(session, this.env) ?? [];
        for (const file of transcripts) rmSync(file, { recursive: true, force: true });
        return { ...session, transcripts };
      }),
    default: () => defaultSession(this.ctx),
    byName: (name: string) => sessionByName(this.ctx, name),
    byHostProcess: (host: string, processId: number) =>
      sessionByHostProcess(this.ctx, host, processId),
    recordPluginVersion: (id: string, version: string | null) =>
      this.write(() => recordPluginVersion(this.ctx, id, version)),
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
    rename: (id: string, name: string) => this.write(() => renameSession(this.ctx, id, name)),
    promote: (id: string, name?: string) => this.write(() => promoteSession(this.ctx, id, name)),
    demote: (id: string) => this.write(() => demoteSession(this.ctx, id)),
    staleTemp: (olderThanMilliseconds: number) =>
      staleTempSessions(this.ctx, olderThanMilliseconds),
    resetDead: (isAlive: (processId: number) => boolean) =>
      this.write(() => resetDeadSessions(this.ctx, isAlive)),
    move: (id: string, targetWorkspace: string, options?: MoveOptions) =>
      this.write(() => moveSession(this, id, targetWorkspace, options)),
  };

  readonly workspaces = {
    // Archives this workspace's sessions and closes their agents; purge deletes its notes too.
    archive: (options: { purge?: boolean | undefined } = {}) =>
      this.write(() => {
        const name = this.requireWorkspace().name;
        const archived = archiveWorkspaceSessions(this.db, name, nowIso(this.ctx));
        this.releaseClosedSandboxes();
        const deletedNotes = options.purge ? deleteWorkspaceNotes(this.db, name) : 0;
        return { archived, deletedNotes };
      }),
    // Files move first, then the rows in their own transaction: no lock held during the moves.
    rename: (from: string, to: string, options: RenameWorkspaceOptions) =>
      renameWorkspace(this.db, from, to, { env: this.env, ...options }),
    merge: (from: string, into: string, options: MergeWorkspacesOptions) =>
      mergeWorkspaces(this.db, from, into, { env: this.env, ...options }),
  };

  private releaseSandbox(agent: Agent): ClosedAgent {
    if (!agent.sandbox) return { ...agent, sandboxRemoved: false };
    const sandboxRemoved = removeSandbox(this.workspace, agent.sandbox);
    clearSandbox(this.ctx, agent.id);
    return { ...agent, sandbox: null, sandboxRemoved };
  }

  releaseClosedSandboxes(session?: string): number {
    return this.write(() => {
      let removed = 0;
      for (const row of closedSandboxes(this.ctx, session)) {
        if (removeSandbox(this.workspace, row.sandbox)) removed += 1;
        clearSandbox(this.ctx, row.id);
      }
      return removed;
    });
  }

  readonly agents = {
    get: (session: string, name: string) => getAgent(this.ctx, session, name),
    require: (session: string, name: string) => requireAgent(this.ctx, session, name),
    byId: (id: number) => getAgentById(this.ctx, id),
    kindHistory: (id: number) => kindHistory(this.ctx, id),
    resolveAttachments: (session: string, inputs: readonly AttachmentInput[]) =>
      this.write(() => resolveAttachments(this.ctx, session, inputs, this.workspace?.runDirectory)),
    // A doc attachment adds a reference row before the start's own checks, which may still fail.
    // A workflow step starts its run, or moves the run it continues.
    startWith: (
      session: string,
      input: Omit<StartAgentInput, 'attachments' | 'workflowRun' | 'stepIndex'>,
      attachments?: readonly AttachmentInput[],
      runStart?: RunStart,
    ) =>
      this.write(() => {
        const run =
          runStart &&
          (runStart.run ?? createRun(this.ctx, session, runStart.workflow, runStart.index));
        let agent = this.agents.start(session, {
          ...input,
          attachments: attachments && this.agents.resolveAttachments(session, attachments),
          workflowRun: run?.id,
          stepIndex: runStart?.index,
        });
        if (run && runStart) {
          moveRun(this.ctx, run.id, runStart.index, agent.id);
          if (runStart.previous) {
            agent = addAttachments(this.ctx, agent.id, handedOn(this, runStart.previous));
          }
        }
        return agent;
      }),
    // A kind or a workflow step, checked (run settings, worktree, mission) then started.
    create: (session: string, input: CreateAgentInput): CreateResult =>
      this.write(() => create(this, session, parseAction('agent.create', input))),
    attach: (id: number, attachments: readonly Attachment[]) =>
      this.write(() => addAttachments(this.ctx, id, attachments)),
    start: (session: string, input: StartAgentInput) =>
      this.write(() => {
        const sandbox = input.sandbox ? resolveSandbox(this.workspace, input.sandbox) : undefined;
        const spawnedFrom = (input.attachments ?? []).filter(
          (attachment) => attachment.type === 'findings',
        );
        for (const findings of spawnedFrom) {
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
        }
        if (sandbox) createSandbox(sandbox);
        return agent;
      }),
    update: (session: string, name: string, input: UpdateAgentInput) =>
      this.write(() => updateAgent(this.ctx, session, name, input)),
    moveStatus: (id: number, status: AgentStatus, note: string | null) =>
      this.write(() => moveAgentStatus(this.ctx, id, status, note)),
    finish: (session: string, name: string, input: FinishAgentInput) =>
      this.write(() => finishAgent(this.ctx, session, name, input)),
    finishWith: (session: string, name: string, input: FinishWithInput): FinishResult =>
      this.write(() => finishWith(this, session, name, parseAction('agent.done', input))),
    answer: (session: string, name: string, answers: readonly AnswerInput[]): AnswerResult =>
      this.write(() => answer(this, session, name, parseAction('questions.answer', answers))),
    step: (session: string, input: StepAgentInput): StepResult =>
      this.write(() => step(this, session, parseAction('agent.step', input))),
    drop: (session: string, name: string, reason?: string) =>
      this.write(() => this.releaseSandbox(dropAgent(this.ctx, session, name, reason))),
    close: (session: string, name: string, event: Omit<LogEventInput, 'agent' | 'agentId'>) =>
      this.write(() => this.releaseSandbox(closeAgent(this.ctx, session, name, event))),
    promote: (session: string, name: string, input: PromoteAgentInput) =>
      this.write(() => {
        const kinds = this.kinds();
        const kindDef = input.kindDef ?? (input.kind ? requireKind(kinds, input.kind) : undefined);
        const agent = promoteAgent(this.ctx, session, name, { ...input, kinds, kindDef });
        if (input.worktreeRequired && agentAccess(agent) === 'worktree' && !agent.worktree) {
          throw new CarnetError('WORKTREE_REQUIRED', input.worktreeRequired);
        }
        return agentAccess(agent) === 'worktree'
          ? this.releaseSandbox(agent)
          : { ...agent, sandboxRemoved: false };
      }),
    // The promotion, its run's advance and the kept report, as one.
    promoteWith: (session: string, name: string, input: PromoteInput): PromoteResult =>
      this.write(() => promote(this, session, name, parseAction('agent.promote', input))),
    // A read: the report preview and the next steps.
    summary: (session: string, name: string): ReportSummary => summarizeReport(this, session, name),
    inject: (session: string, name: string, input: InjectInput = {}): InjectResult =>
      this.write(() => inject(this, session, name, parseAction('agent.inject', input))),
    list: (session: string, options?: ListAgentsOptions) => listAgents(this.ctx, session, options),
    worktrees: () => agentWorktrees(this.ctx),
    sweepOverdue: (session?: string) => this.write(() => sweepOverdue(this.ctx, session)),
    reorderQueue: (session: string, names: string[]) =>
      this.write(() => reorderQueue(this.ctx, session, names)),
    byHostAgentId: (session: string, hostAgentId: string) =>
      byHostAgentId(this.ctx, session, hostAgentId),
    pairSubagent: (
      session: string,
      hostAgentId: string,
      names?: readonly string[],
      agentType?: string,
    ) => this.write(() => pairSubagent(this.ctx, session, hostAgentId, names, agentType)),
    confirmSubagent: (session: string, hostAgentId: string, names: string[]) =>
      this.write(() => confirmSubagent(this.ctx, session, hostAgentId, names)),
    fallbackCandidates: (session: string) => fallbackCandidates(this.ctx, session),
    unpaired: (session: string, names: readonly string[]) =>
      unpairedAgent(this.ctx, session, names),
    pendingPlan: (session: string) => pendingPlanAgent(this.ctx, session),
    requestLaunch: (session: string, name: string) =>
      this.write(() => requestLaunch(this.ctx, session, name)),
    stopSubagent: (
      session: string,
      hostAgentId: string,
      names?: string[],
      usage?: TranscriptUsage,
    ) => this.write(() => stopSubagent(this.ctx, session, hostAgentId, names, usage)),
  };

  readonly questions = {
    list: (session: string, agent: string, openOnly?: boolean) =>
      listQuestions(this.ctx, session, agent, openOnly),
    add: (session: string, agent: string, inputs: readonly QuestionInput[]) =>
      this.write(() => addQuestions(this.ctx, session, agent, inputs)),
    answer: (session: string, agent: string, answers: readonly AnswerInput[]) =>
      this.write(() => answerQuestions(this.ctx, session, agent, answers)),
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
  };

  readonly findings = {
    list: (session: string, agent: string, filter?: FindingFilter) =>
      listFindings(this.ctx, session, agent, filter),
    // routes: those of the agent as stored, unless it is handing in a new deliverable.
    replace: (
      session: string,
      agent: string,
      inputs: readonly FindingInput[],
      routes?: readonly string[],
    ) =>
      this.write(() =>
        replaceFindings(
          this.ctx,
          session,
          agent,
          inputs,
          routes ?? routesOf(requireAgent(this.ctx, session, agent), this.kinds()),
        ),
      ),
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
    ): DecideResult =>
      this.write(() =>
        decideAndClose(this, session, agent, parseAction('findings.decide', decisions), override),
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
  };

  readonly notes = {
    add: (input: AddNoteInput) => this.write(() => addNote(this.ctx, this.workspace, input)),
    get: (id: number) => getNote(this.ctx, id),
    show: (id: number, halfLifeDays?: number) => noteDetail(this.ctx, id, halfLifeDays),
    list: (options?: ListNotesOptions) => listNotes(this.ctx, options),
    stale: (halfLifeDays?: number) => staleNotes(this.ctx, halfLifeDays),
    drop: (id: number, input: DropNoteInput) => this.write(() => dropNote(this.ctx, id, input)),
    dropMany: (ids: number[], input: Parameters<typeof dropNotes>[2]) =>
      this.write(() => dropNotes(this.ctx, ids, input)),
    cite: (id: number, input: CiteNoteInput) => this.write(() => citeNote(this.ctx, id, input)),
    recordActiveDay: () => this.write(() => recordActiveDay(this.ctx)),
    activity: (session: string) => sessionNoteActivity(this.ctx, session),
  };

  readonly memory = {
    atStart: (session: Session, options?: MemoryOptions) =>
      sessionStartMemory(this.ctx, this.workspace, session, options),
  };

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
          throw new CarnetError('INVALID_ATTACHMENT', `${agent.name} is closed`);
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
  };

  // The first read of a brief is the "brief received" action: logged once, with what it held.
  brief(session: string, name: string): BriefResult {
    return this.write(() => receiveBrief(this, this.ctx, session, name));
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

  readonly changes = {
    since: (seq: number, limit?: number) => changesSince(this.ctx, seq, limit),
    lastSeq: () => lastSeq(this.ctx),
    purge: (olderThanDays?: number) => this.write(() => purgeChanges(this.ctx, olderThanDays)),
  };

  readonly status = {
    view: (options: StatusViewOptions) => statusView(this.ctx, options),
    session: (session: Session, kind?: string) => sessionView(this.ctx, session, kind),
    agent: (agent: Agent) => agentView(this.ctx, agent),
    render: (session: Session, options?: RenderOptions) =>
      renderStatus(statusView(this.ctx, { session: session.id }), options),
    sections: (session: Session) => renderSections(sessionView(this.ctx, session)),
    digest: (session: Session) =>
      sessionDigest(sessionView(this.ctx, session), openDiscussionsInSession(this.ctx, session.id)),
  };

  close(): void {
    this.db.close();
  }
}

export interface OpenCarnetOptions extends CarnetOptions {
  workspace?: string | undefined;
  sessionId?: string | undefined;
  cwd?: string | undefined;
  env?: NodeJS.ProcessEnv | undefined;
  dbPath?: string | undefined;
  tolerant?: boolean | undefined;
}

function openDb(options: OpenCarnetOptions): DatabaseSync {
  const path = options.dbPath ?? databasePath(options.env);
  if (path !== MEMORY_DB) mkdirSync(dirname(path), { recursive: true });
  return openDatabase(path);
}

export function openCarnetStore(options: OpenCarnetOptions = {}): CarnetStore {
  return new CarnetStore(openDb(options), options);
}

export function openCarnet(options: OpenCarnetOptions = {}): Carnet {
  return openResolvedCarnet(options).carnet;
}

export interface ResolvedCarnet {
  carnet: Carnet;
  resolution: WorkspaceResolution;
}

export function openResolvedCarnet(options: OpenCarnetOptions = {}): ResolvedCarnet {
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
  options: OpenCarnetOptions = {},
): Carnet {
  return openCarnetStore(options).workspace(workspace);
}
