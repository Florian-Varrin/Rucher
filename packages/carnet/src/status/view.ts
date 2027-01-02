import { listPermissions, type Permission } from '../permissions.ts';
import { verifyHolds } from '../step-journal.ts';
import {
  type AgentRole,
  type AgentRunStep,
  type AgentState,
  type JobView,
  type PermissionView,
  kindDefOf,
  ORCHESTRATOR_ABBR,
  type Level,
  type Mode,
  parseThen,
  type Step,
} from '@rucher/protocol';
import { type Agent, getAgentById, kindWord, listAgents, originOf } from '../agents.ts';
import { agentApplies, applyAhead, type ApplyLock, applyLocks, lastApplyMove } from '../applies.ts';
import {
  actionWord,
  deliverablesOf,
  deliverOf,
  gesturesOf,
  gestureWord,
  mayProduce,
} from '../end-steps.ts';
import { compactionCounts, hasAgentEvent, heldGestures, warnedAgents } from '../events.ts';
import type { Ctx } from '../context.ts';
import { lastDecision, listFindings } from '../findings.ts';
import { listJobSteps, listPlanSteps, listPlannedIds } from '../job-steps.ts';
import { listJobs } from '../jobs.ts';
import { stepHolds, stepPlaceOf } from '../step-runs.ts';
import { stepViews } from '../step-state.ts';
import { type LaunchProposal, openLaunchProposals } from '../launch-proposals.ts';
import { latestPlan } from '../plan-versions.ts';
import { listQuestions } from '../questions.ts';
import {
  type AttachedTo,
  getSession,
  listSessions,
  type Session,
  type SessionKind,
  type SessionStatus,
} from '../sessions.ts';
import {
  type ActivityOverlay,
  type AgeThresholds,
  DEFAULT_AGE_THRESHOLDS,
  type SessionActivity,
  type SessionAge,
  activeDays,
  sessionState,
} from '../session-status.ts';
import { getTable, type TableItem, tableIsAbout } from '../table.ts';
import { getTurn, type Turn } from '../turn.ts';
import { type AgentStatus, isUserActionStatus, type KindInUse } from './model.ts';

export interface FindingCounts {
  pending: number;
  blocking: number;
  deferred: number;
}

export interface AgentDetail {
  // Open questions, while the next action is validate or answer.
  questions?: number;
  // Open findings, while the next action is triage.
  findings?: FindingCounts;
}

export interface AgentView {
  id: number;
  name: string;
  // Set for an orchestrator, whose `kind` and `abbr` are the words of its role.
  role?: AgentRole;
  kind: string;
  abbr: string;
  status: AgentStatus;
  // Absent once closed.
  state?: AgentState;
  stopped?: { cause: string; since: string };
  level?: Level;
  waitingForRoom?: { since: string };
  // The open review whose triage comes before this agent's own next action.
  awaiting: string | null;
  // The gesture the agent ends on, whatever its status.
  gesture: string;
  // The human's next action on it.
  action: string;
  detail: AgentDetail;
  blockedOn: string | null;
  // Waits on a blocker that is still open.
  blocked: boolean;
  // Why its environment stopped it.
  blockedCause: string | null;
  note: string | null;
  pinned: boolean;
  // Put off: to the end of the queue, or until `laterAfter` has handed in or closed.
  later: 'plain' | 'after' | 'recalled' | null;
  laterAfter: string | null;
  // Its Later after an agent is over: it heads the queue.
  recalled: boolean;
  promotedFrom: string | null;
  // The agent a new one replaced, as "plan sso".
  origin?: string;
  reportPath: string | null;
  sandbox: string | null;
  target: string | null;
  harness: string | null;
  model: string | null;
  effort: string | null;
  context: string | null;
  // Set while its plan is approved and nothing else is asked of the human.
  planApproved?: true;
  step: AgentRunStep | null;
  // Set while its job's owner is to settle it: it then does not wait for the user.
  expected?: 'orchestrator' | 'session';
  job: number | null;
  compactions: number;
  // Warned that its context is nearly full, and not compacted since.
  contextWarned: boolean;
}

export interface LaunchProposalView {
  id: number;
  status: 'requested' | 'ready';
  request: LaunchProposal['request'];
  fields: LaunchProposal['fields'];
  problem: string | null;
  createdAt: string;
}

export interface SessionView {
  id: string;
  name: string | null;
  kind: SessionKind;
  activity: SessionActivity;
  age: SessionAge;
  archivedAt: string | null;
  pinned: boolean;
  interface: string;
  // The server or terminal process that runs it.
  status: SessionStatus;
  mode: Mode;
  attachedTo: AttachedTo | null;
  // What waits on the supervisor: the waiting agents and the launch proposals ready.
  waitingCount: number;
  // The main agent's run.
  harness: string | null;
  model: string | null;
  effort: string | null;
  turn: Turn | null;
  main: TableItem | null;
  // The open jobs, oldest first.
  jobs: JobView[];
  permissions?: PermissionView[] | undefined;
  agents: AgentView[];
  waiting: AgentView[];
  blocked: AgentView[];
  running: AgentView[];
  // Launch requests the main is preparing, and the proposals it has ready for the human.
  proposals: LaunchProposalView[];
  // The agents with a report, and whether their kind produces a plan.
  reported: { name: string; plan: boolean }[];
}

export interface StatusView {
  at: string;
  workspace: string | null;
  sessions: SessionView[];
  // The kinds in use, once each.
  kinds: KindInUse[];
}

export interface StatusViewOptions {
  thresholds?: AgeThresholds | undefined;
  session?: string | undefined;
  // Every session of the workspace with something to show.
  all?: boolean | undefined;
  kind?: string | undefined;
  overlays?: ReadonlyMap<string, ActivityOverlay> | undefined;
}

// A test ties the main repo up, so it comes first; then what resumes a fork; then new main-repo work;
// then what nothing waits on.
const ACTION_RANK: Record<string, number> = {
  test: 0,
  answer: 1,
  unblock: 1,
  resume: 1,
  validate: 2,
  triage: 3,
  apply: 4,
  'apply: repo left locked': 4,
  commit: 4,
  pr: 4,
  keep: 4,
  inject: 5,
};
const REST_RANK = Object.keys(ACTION_RANK).length;
// The human already put these off once: they come back only when nothing else waits.
const DEFERRED_RANK = REST_RANK + 1;
// A plain Later goes after everything, even the deferred.
const LATER_RANK = DEFERRED_RANK + 1;

function detailOf(ctx: Ctx, agent: Agent, action: string): AgentDetail {
  const questions = () => listQuestions(ctx, agent.session, agent.name, true).length;
  if (action === 'validate' || action === 'answer') return { questions: questions() };
  if (action === 'discuss') {
    const open = questions();
    if (open > 0) return { questions: open };
  } else if (action !== 'triage') return {};
  const pending = listFindings(ctx, agent.session, agent.name, 'open');
  return {
    findings: {
      pending: pending.length,
      blocking: pending.filter((finding) => finding.severity === 'blocking').length,
      deferred: pending.filter((finding) => finding.decision === 'deferred').length,
    },
  };
}

interface OpenAgents {
  names: ReadonlySet<string>;
  // Target name → the open review of it, until its triage closes it.
  reviews: ReadonlyMap<string, string>;
  // Target name → the agent whose loop holds it.
  held: ReadonlyMap<string, Agent>;
  compactions: ReadonlyMap<number, number>;
  warned: ReadonlySet<number>;
}

// Its latest version's steps are in the job, and nothing else was asked since.
function hasApprovedPlan(ctx: Ctx, agent: Agent): boolean {
  return (
    (agent.status === 'review' || agent.status === 'answer') &&
    deliverablesOf(agent).includes('plan') &&
    !!latestPlan(ctx, agent.id)?.frozenAt &&
    listPlanSteps(ctx, agent.id).length > 0 &&
    listQuestions(ctx, agent.session, agent.name, true).length === 0
  );
}

// Deferring every finding is the human's choice to move on.
function allDeferred(ctx: Ctx, agent: Agent): boolean {
  const pending = listFindings(ctx, agent.session, agent.name, 'open');
  return pending.length > 0 && pending.every((finding) => finding.decision === 'deferred');
}

function loopHeld(ctx: Ctx, agents: readonly Agent[]): Map<string, Agent> {
  const held = stepHolds(ctx, agents);
  for (const [target, looper] of held) {
    if (gesturesOf(looper).includes('triage') && allDeferred(ctx, looper)) held.delete(target);
  }
  return held;
}

/** The agents a loop holds in a session, by name: the looper of the step. */
export function heldTargets(ctx: Ctx, session: string): Map<string, Agent> {
  return loopHeld(ctx, listAgents(ctx, session));
}

function openAgents(ctx: Ctx, session: string, agents: readonly Agent[]): OpenAgents {
  const reviews = new Map<string, string>();
  for (const agent of agents) {
    // A review sent back to its target waits on it: the target's next action is its own again.
    const sentBack = agent.blockedOn !== null && agent.blockedOn === agent.target;
    if (
      !agent.target ||
      sentBack ||
      reviews.has(agent.target) ||
      !gesturesOf(agent).includes('triage')
    ) {
      continue;
    }
    if (!allDeferred(ctx, agent)) reviews.set(agent.target, agent.name);
  }
  return {
    names: new Set(agents.map((agent) => agent.name)),
    reviews,
    held: loopHeld(ctx, agents),
    compactions: compactionCounts(ctx, session),
    warned: warnedAgents(ctx, session),
  };
}

function stepOf(ctx: Ctx, agent: Agent): AgentRunStep | null {
  const place = stepPlaceOf(ctx, agent);
  return place
    ? {
        job: place.run.id,
        index: place.index,
        of: place.run.steps.length,
        name: place.run.name,
      }
    : null;
}

function abbrOf(agent: Agent): string {
  return agent.role === 'orchestrator' ? ORCHESTRATOR_ABBR : kindDefOf(agent).abbr;
}

function stateOf(agent: Agent): Pick<AgentView, 'state' | 'stopped'> {
  if (agent.status === 'closed') return {};
  if (isUserActionStatus(agent.status)) return { state: 'waiting' };
  if (!agent.stopped) return { state: 'working' };
  const { kind, cause, since } = agent.stopped;
  return { state: kind, stopped: { cause, since } };
}

const APPLYING_ACTION = 'being applied';
const LOCKED_ACTION = 'apply: repo left locked';
const APPLY_WAITING: readonly string[] = ['queued', 'applying', 'blocked', 'sent-back'];

function waitingApplyOf(ctx: Ctx, agent: Agent) {
  return agentApplies(ctx, agent.id).findLast(({ state }) => APPLY_WAITING.includes(state));
}

/** The lock, left by an operation that did not end, that keeps an agent's apply from going. */
export function applyLeftLock(ctx: Ctx, agent: Agent): ApplyLock | undefined {
  if (agent.status !== 'apply') return undefined;
  const entry = waitingApplyOf(ctx, agent);
  if (entry?.state !== 'queued' && entry?.state !== 'applying') return undefined;
  return applyLocks(ctx).find(
    (lock) => lock.left && entry.repos.some(({ repo }) => repo === lock.repo),
  );
}

/** Whether an agent's apply goes by itself, as does the one it may wait behind. */
export function applyUnderWay(ctx: Ctx, agent: Agent): boolean {
  if (agent.status !== 'apply' || ctx.serverGone?.()) return false;
  if (getSession(ctx, agent.session)?.mode !== 'server') return false;
  const entry = waitingApplyOf(ctx, agent);
  if (entry?.state !== 'queued' && entry?.state !== 'applying') return false;
  if (applyLeftLock(ctx, agent)) return false;
  if (!entry.waitsFor) return true;
  // Behind a failed check or an earlier entry of its request, so never back to itself.
  const id = applyAhead(ctx, entry.id);
  const ahead = id === undefined ? undefined : getAgentById(ctx, id);
  return !!ahead && applyUnderWay(ctx, ahead);
}

function expectedOf(ctx: Ctx, agent: Agent): AgentView['expected'] {
  return agent.job !== null && isUserActionStatus(agent.status)
    ? ctx.expectedOn?.(agent)
    : undefined;
}

function toView(ctx: Ctx, agent: Agent, open: OpenAgents, withStep = true): AgentView {
  const laterWaiting = agent.later === 'after';
  const recalled = agent.later === 'recalled';
  const blocker = agent.blockedOn !== null && open.names.has(agent.blockedOn);
  // The next action is the review's triage, not this agent's own: it comes back once the review closes.
  const looper = open.held.get(agent.name);
  // A loop's agent waits on the target (it was sent back to it): the target's own work comes first.
  const loopHeld = looper && looper.blockedOn !== agent.name ? looper.name : undefined;
  const reviewed = agent.status === 'apply' ? open.reviews.get(agent.name) : undefined;
  // Its open question stays the human's: the looper's triage may itself wait for the answer.
  const loopAwaited =
    agent.status !== 'answer' && isUserActionStatus(agent.status) ? loopHeld : undefined;
  const awaited = blocker ? undefined : (reviewed ?? loopAwaited);
  const committed = deliverOf(agent)?.target === 'own' && hasAgentEvent(ctx, agent.id, 'committed');
  const blocked = blocker || awaited !== undefined || laterWaiting;
  const approved = !blocked && hasApprovedPlan(ctx, agent);
  const applying = applyUnderWay(ctx, agent);
  const action = approved
    ? 'plan approved'
    : applying
      ? APPLYING_ACTION
      : applyLeftLock(ctx, agent)
        ? LOCKED_ACTION
        : actionWord(agent, committed);
  const origin = agent.context === 'cold' ? originOf(ctx, agent.id) : undefined;
  const expected = blocked || approved || applying ? undefined : expectedOf(ctx, agent);
  return {
    id: agent.id,
    name: agent.name,
    ...(agent.role === 'orchestrator' ? { role: agent.role } : {}),
    kind: kindWord(agent),
    abbr: abbrOf(agent),
    status: agent.status,
    ...(approved
      ? { planApproved: true as const }
      : applying
        ? { state: 'working' as const }
        : stateOf(agent)),
    level: agent.level,
    ...(agent.waitingForRoomSince ? { waitingForRoom: { since: agent.waitingForRoomSince } } : {}),
    gesture: gestureWord(agent),
    action,
    detail: detailOf(ctx, agent, action),
    // A blocker, a review or a loop comes before a Later: it is the hold that ends first.
    blockedOn: awaited ?? (laterWaiting && !blocker ? agent.laterAfter : agent.blockedOn),
    awaiting: awaited ?? null,
    // Nothing releases a blocked agent: it waits only while its blocker is still open.
    blocked,
    blockedCause: agent.status === 'blocked' ? agent.blockedCause : null,
    note: agent.note,
    pinned: agent.queueOrder !== null,
    later: agent.later,
    laterAfter: agent.laterAfter,
    recalled,
    promotedFrom: agent.promotedFrom,
    ...(origin ? { origin: `${origin.kind} ${origin.agent}` } : {}),
    reportPath: agent.reportPath,
    sandbox: agent.sandbox,
    target: agent.target,
    harness: agent.harness,
    model: agent.model,
    effort: agent.effort,
    context: agent.context,
    step: withStep ? stepOf(ctx, agent) : null,
    ...(expected ? { expected } : {}),
    job: agent.job,
    compactions: open.compactions.get(agent.id) ?? 0,
    contextWarned: open.warned.has(agent.id),
  };
}

/** One agent, open or closed. */
export function agentView(ctx: Ctx, agent: Agent): AgentView {
  return agentViews(ctx, agent.session, [agent])[0]!;
}

/** Agents of one session, open or closed, read together. */
export function agentViews(ctx: Ctx, session: string, agents: readonly Agent[]): AgentView[] {
  const open = openAgents(ctx, session, listAgents(ctx, session));
  return agents.map((agent) => toView(ctx, agent, open));
}

function rankOf(view: AgentView): number {
  if (view.recalled) return -1;
  if (view.later === 'plain') return LATER_RANK;
  if (view.status === 'answer') return ACTION_RANK.answer as number;
  // A discussion keeps the rank of the gesture it interrupted.
  if (view.status === 'discussing') {
    return view.detail.questions
      ? (ACTION_RANK.answer as number)
      : (ACTION_RANK[view.gesture] ?? REST_RANK);
  }
  const findings = view.detail.findings;
  const onlyDeferred =
    findings !== undefined && findings.pending > 0 && findings.deferred === findings.pending;
  if (view.action === 'triage' && view.status === 'review' && onlyDeferred) return DEFERRED_RANK;
  return ACTION_RANK[view.action] ?? REST_RANK;
}

interface Entry {
  agent: Agent;
  view: AgentView;
}

function compareWaiting(left: Entry, right: Entry): number {
  if (left.agent.queueOrder !== null || right.agent.queueOrder !== null) {
    if (left.agent.queueOrder === null) return 1;
    if (right.agent.queueOrder === null) return -1;
    return left.agent.queueOrder - right.agent.queueOrder;
  }
  return (
    rankOf(left.view) - rankOf(right.view) ||
    left.agent.statusSince.localeCompare(right.agent.statusSince) ||
    left.agent.name.localeCompare(right.agent.name)
  );
}

interface Built {
  view: SessionView;
  shown: boolean;
}

// An agent may begin to wait with no move of its own: what held it ended, or its apply stopped.
function waitingSince(ctx: Ctx, agent: Agent): string {
  const holders = listAgents(ctx, agent.session, { includeClosed: true }).filter(
    (other) =>
      other.name === agent.blockedOn ||
      other.name === agent.laterAfter ||
      (other.target === agent.name && gesturesOf(other).includes('triage')),
  );
  const moves = [
    agent.statusSince,
    lastApplyMove(ctx, agent.id),
    ...holders.flatMap((holder) => [holder.statusSince, lastDecision(ctx, holder.id)]),
  ];
  return moves.reduce<string>((last, at) => (at && at > last ? at : last), agent.statusSince);
}

// The main agent's business is not listed twice: a line newer than the wait, or any under discussion.
function onMainLine(ctx: Ctx, agent: Agent, main: TableItem | null): boolean {
  if (main === null || !tableIsAbout(main, agent.name)) return false;
  return agent.status === 'discussing' || main.updatedAt >= waitingSince(ctx, agent);
}

function isWaitingOnSupervisor(ctx: Ctx, { agent, view }: Entry, main: TableItem | null): boolean {
  return (
    isUserActionStatus(view.status) &&
    !view.planApproved &&
    view.action !== APPLYING_ACTION &&
    !view.blocked &&
    !view.expected &&
    !onMainLine(ctx, agent, main)
  );
}

// One pass, with no step: only the count is wanted.
export function waitingCount(ctx: Ctx, session: Session): number {
  const all = listAgents(ctx, session.id);
  const open = openAgents(ctx, session.id, all);
  const main = getTable(ctx, session.id) ?? null;
  const agents = all.filter((agent) =>
    isWaitingOnSupervisor(ctx, { agent, view: toView(ctx, agent, open, false) }, main),
  );
  return agents.length + readyProposalCount(openLaunchProposals(ctx, session.id));
}

function readyProposalCount(proposals: readonly LaunchProposal[]): number {
  return proposals.filter((proposal) => proposal.status === 'ready').length;
}

export function hasWaitingAgent(ctx: Ctx, session: Session): boolean {
  return waitingCount(ctx, session) > 0;
}

export function launchProposalView(proposal: LaunchProposal): LaunchProposalView {
  return {
    id: proposal.id,
    status: proposal.status === 'ready' ? 'ready' : 'requested',
    request: proposal.request,
    fields: proposal.fields,
    problem: proposal.problem,
    createdAt: proposal.createdAt,
  };
}

// A then's loop may end on any step; a client reads only a promotion there.
function shown(step: Step): Step {
  const { exhausted, ...loop } = step.loop ?? {};
  if (!exhausted || parseThen(exhausted)?.primitive === 'promote') return step;
  return { ...step, loop: loop as NonNullable<Step['loop']> };
}

/** The steps of a job as a client reads them; undefined when it has none. */
export function jobStepViews(ctx: Ctx, job: number, agents: readonly Agent[]): JobView['steps'] {
  const rows = listJobSteps(ctx, job);
  if (rows.length === 0) return undefined;
  const open = new Set(agents.filter((a) => a.status !== 'closed').map((a) => a.name));
  return stepViews(
    rows.map(({ step: written, status, round, agentId }) => {
      const step = shown(written);
      const agent = agents.find((entry) => entry.id === agentId);
      return {
        step,
        status,
        round,
        holding: verifyHolds(ctx, step, agent),
        agent: agent && {
          name: agent.name,
          status: agent.status,
          blocked: agent.status === 'blocked' || (!!agent.blockedOn && open.has(agent.blockedOn)),
          expected: !!expectedOf(ctx, agent),
        },
      };
    }),
  );
}

const FINISHED: ReadonlySet<string> = new Set(['applied', 'done', 'skipped']);

// Counted over the steps of the approved plan when there is one, those its graph shows.
export function countSteps(
  ctx: Ctx,
  job: number,
  steps: NonNullable<JobView['steps']>,
  agents: readonly Agent[],
): { done: number; total: number; plan?: string | undefined } {
  const planned = listPlannedIds(ctx, job);
  const plan = agents.find((agent) => agent.id === planned.at(-1)?.plan)?.name;
  const counted = plan
    ? steps.filter(({ step }) => planned.some((one) => one.id === step.id))
    : steps;
  const done = counted.filter(({ state }) => FINISHED.has(state)).length;
  return { done, total: counted.length, plan };
}

function progressOf(
  ctx: Ctx,
  job: number,
  steps: NonNullable<JobView['steps']>,
  agents: readonly Agent[],
): JobView['progress'] {
  const { done, total, plan } = countSteps(ctx, job, steps, agents);
  if (total < 2) return undefined;
  return { text: `${done} of ${total} steps`, ...(plan ? { plan } : { graph: true }) };
}

function permissionViews(held: readonly Permission[], job: number | null) {
  const views = held
    .filter((one) => !one.ended && one.job === job)
    .map(({ id, acts, words, createdAt }) => ({ id, acts, words, at: createdAt }));
  return views.length ? { permissions: views } : {};
}

function jobViews(
  ctx: Ctx,
  session: string,
  kind: string | undefined,
  held: readonly Permission[],
): JobView[] {
  const jobs = listJobs(ctx, session, 'open');
  if (jobs.length === 0) return [];
  const all = listAgents(ctx, session, { includeClosed: true });
  const agents = all.filter((agent) => !kind || agent.kind === kind);
  return jobs.map(({ id, title, owner, state, summary, deliver }) => {
    const steps = jobStepViews(ctx, id, all);
    const progress = steps && progressOf(ctx, id, steps, all);
    const own = agents.filter((agent) => agent.job === id);
    return {
      id,
      title,
      owner: 'session' as const,
      ...(owner === 'session' ? {} : { lead: owner }),
      state,
      ...permissionViews(held, id),
      ...(summary === null ? {} : { summary }),
      ...(deliver === null ? {} : { deliver }),
      ...(steps ? { steps } : {}),
      ...(progress ? { progress } : {}),
      agents: own
        .filter((agent) => agent.status !== 'closed')
        .toSorted(
          (left, right) =>
            Number(right.role === 'orchestrator') - Number(left.role === 'orchestrator'),
        )
        .map((agent) => agent.name),
      finished: own
        .filter((agent) => agent.status === 'closed')
        .map((agent) => ({ name: agent.name, abbr: abbrOf(agent) })),
    };
  });
}

function buildSession(
  ctx: Ctx,
  session: Session,
  kind: string | undefined,
  thresholds: AgeThresholds = DEFAULT_AGE_THRESHOLDS,
  days?: readonly string[],
  overlay: ActivityOverlay = {},
): Built {
  const all = listAgents(ctx, session.id);
  const open = openAgents(ctx, session.id, all);
  const entries = all
    .filter((agent) => !kind || agent.kind === kind)
    .map((agent) => ({ agent, view: toView(ctx, agent, open) }));
  const main = getTable(ctx, session.id) ?? null;
  const waiting = entries
    .filter((entry) => isWaitingOnSupervisor(ctx, entry, main))
    .sort(compareWaiting)
    .map(({ view }) => view);
  const proposals = openLaunchProposals(ctx, session.id);
  const waitingTotal = kind
    ? waitingCount(ctx, session)
    : waiting.length + readyProposalCount(proposals);
  const state = sessionState(
    ctx,
    session,
    thresholds,
    { ...overlay, agentWaiting: waitingTotal > 0 },
    days,
  );
  const agents = entries.map(({ view }) => view);
  const held = listPermissions(ctx, session.id);
  const jobs = jobViews(ctx, session.id, kind, held);
  const unclaimed = permissionViews(held, null);
  const waitingIds = new Set(waiting.map((view) => view.id));
  return {
    view: {
      id: session.id,
      name: session.name,
      kind: session.kind,
      activity: state.activity,
      age: state.age,
      archivedAt: session.archivedAt,
      pinned: session.pinnedAt !== null,
      interface: session.interface,
      status: session.status,
      mode: session.mode,
      attachedTo: session.attachedTo,
      waitingCount: waitingTotal,
      harness: session.harness,
      model: session.model,
      effort: session.effort,
      turn: getTurn(ctx, session.id),
      main,
      jobs,
      ...unclaimed,
      agents,
      waiting,
      // Whatever its status, even one registered as running before its launch.
      blocked: agents.filter((view) => view.blocked),
      // Running also takes any open agent no other section shows, so none drops off the board. An
      // approved plan's agent and one its job's owner is to judge are in no section.
      running: agents.filter(
        (view) => !view.blocked && !view.planApproved && !view.expected && !waitingIds.has(view.id),
      ),
      proposals: proposals.map(launchProposalView),
      reported: all
        .filter((agent) => agent.reportPath)
        .map((agent) => ({ name: agent.name, plan: mayProduce(agent, 'plan') })),
    },
    shown:
      all.length > 0 ||
      main !== null ||
      proposals.length > 0 ||
      jobs.some((job) => job.steps) ||
      !!unclaimed.permissions ||
      !!overlay.permissionPending ||
      heldGestures(ctx, session.id).length > 0,
  };
}

function kindsOnScreen(sessions: readonly SessionView[]): KindInUse[] {
  const byName = new Map<string, string>();
  for (const session of sessions) {
    for (const view of session.agents) {
      byName.set(view.kind, view.abbr);
    }
  }
  return [...byName].map(([name, abbr]) => ({ name, abbr }));
}

export function sessionView(
  ctx: Ctx,
  session: Session,
  kind?: string,
  thresholds?: AgeThresholds,
): SessionView {
  return buildSession(ctx, session, kind, thresholds).view;
}

export function statusView(ctx: Ctx, options: StatusViewOptions = {}): StatusView {
  const rows = options.all
    ? listSessions(ctx, { includeTemp: true })
    : [options.session === undefined ? undefined : getSession(ctx, options.session)];
  const days = activeDays(ctx);
  const sessions = rows
    .filter((session) => session !== undefined)
    .map((session) =>
      buildSession(
        ctx,
        session,
        options.kind,
        options.thresholds,
        days,
        options.overlays?.get(session.id),
      ),
    )
    .filter((built) => !options.all || built.shown)
    .map((built) => built.view);
  return {
    at: ctx.now().toISOString(),
    workspace: ctx.workspace,
    sessions,
    kinds: kindsOnScreen(sessions),
  };
}
