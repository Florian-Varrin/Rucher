import { isDeepStrictEqual } from 'node:util';
import {
  type Agent,
  agentTarget,
  type Answerer,
  type CarnetEvent,
  isUsersAnswer,
  type Job,
  type Question,
  sanitizeNote,
  sentBackName,
} from '@rucher/carnet';
import type { ResolvedConfig } from '@rucher/config';
import { type ApplyChoice, type PendingItem, RucherError } from '@rucher/protocol';
import {
  GESTURE_REASONS,
  commitBehindReason,
  commitOrTakeBackReason,
  notCommitableText,
  type GestureAct,
  applyRefusedText,
  gestureNote,
  heldAnswer,
  heldOutcome,
  heldNumbers,
  heldSubject,
  heldWithdrawn,
  questionKept,
  jobMissingText,
  type Owner,
} from '@rucher/render';
import { type AgentStep, requireStep, type StepAgentInput } from './actions/agents.ts';
import {
  askedOf,
  behindOnlyClosed,
  commitable,
  commitBehind,
  commitRefused,
  handedCommit,
  handToSession,
} from './applied-commit.ts';
import { offeredChoices, waitingApply } from './apply-choices.ts';
import { allSentBack } from './verify-rounds.ts';
import { resolvedConfig } from './config.ts';
import { applyRefusals } from './apply-engine.ts';
import {
  commitContents,
  commitDue,
  commitOf,
  endsLoop,
  nothingLeft,
  jobEndBlocks,
  JOB_DONE_TOOL,
  requireSteps,
  stepsUnderWay,
  workFinished,
} from './job-end.ts';
import { findJob } from './jobs.ts';
import { isSpecAgent } from './spec-job.ts';
import { lapsedWords, permissionFor } from './permissions.ts';
import type { HeldPush } from './push.ts';
import { type AgentEffect, type AgentRuntime, applyEffects, runsAgents } from './agent-runtime.ts';
import type { Carnet } from './carnet.ts';
import { TOOLS, type ToolDefinition, type ToolOutput } from './mcp/tools.ts';
import { toolNoting } from './tool-noting.ts';
import { oncePerRead } from './read-cache.ts';

export type Maker = 'human' | 'orchestrator' | 'main';

export interface GestureSetting {
  value: string;
  // Written by the user or a profile they chose, not what Rucher defaults to.
  chosen: boolean;
}

export interface GestureRequest {
  act: GestureAct;
  maker: Maker;
  // The job it is made in; none: nothing was approved for it.
  job: number | null;
  words?: string | undefined;
  // A permission of the job covers it.
  permitted?: boolean | undefined;
  setting: GestureSetting;
  // The session's turn is one the server woke it for, not one of the user's.
  woken?: boolean | undefined;
  // The job keeps words of the user, which its owner reads and judges.
  handover?: boolean | undefined;
  // Nobody made it yet: who is to settle what waits.
  judging?: boolean | undefined;
  owner: Owner;
  // It closes a loop's reviewer that ended clean.
  loopDone?: boolean | undefined;
  // It closes agents with nothing left to apply, answer or run.
  nothingLeft?: boolean | undefined;
  // What no setting lets through: only words or a permission.
  strict?: boolean | undefined;
  // The agent does an approved step: what lets the owner answer it.
  approvedStep?: boolean | undefined;
  // Why it would settle, or lose, a question that is the user's.
  kept?: string | undefined;
}

export interface GestureDecision {
  result: 'run' | 'owner' | 'human';
  reason: string;
}

const SETTING_OF: Record<GestureAct, string> = {
  answer: 'question',
  triage: 'triage',
  send_back: 'triage',
  launch: 'launch',
  promote: 'launch',
  apply: 'apply',
  commit: 'commit',
  push: 'push',
  close: 'launch',
  amend: 'plan',
};

// What the approval of a job covers, inside its loops; an answer, for its approved steps only.
const COVERED: ReadonlySet<GestureAct> = new Set(['answer', 'triage', 'send_back']);
const NEEDS_WORDS: ReadonlySet<GestureAct> = new Set(['apply', 'commit', 'push']);

/** Who made a decision, as far as what it leads to still asks whether it may run. */
export type Decider = Pick<GestureRequest, 'maker' | 'woken'>;

/** The one place that says whether a gesture runs, is the owner's to judge, or waits for the user. */
export function decideGesture(request: GestureRequest): GestureDecision {
  const { act, maker, job, words, setting, woken, handover, judging, owner } = request;
  const run = (reason: string): GestureDecision =>
    judging ? { result: 'owner', reason: GESTURE_REASONS.owned(owner) } : { result: 'run', reason };
  const human = (reason: string): GestureDecision => ({ result: 'human', reason });
  if (maker === 'human') return run(GESTURE_REASONS.user);
  // In the user's own turn, what the session does is what they asked.
  const asked = maker === 'main' && !woken && !judging;
  // An orchestrator's too, for what they say of a question.
  const heard = asked || (maker === 'orchestrator' && woken === false && !judging);
  if (request.kept && !heard) return human(request.kept);
  if (request.permitted) return run(GESTURE_REASONS.permitted);
  const name = SETTING_OF[act];
  const bySetting = GESTURE_REASONS.setting(name, setting.value);
  if (NEEDS_WORDS.has(act)) {
    if (setting.value === 'auto' && !request.strict) return run(bySetting);
    if (asked && words === undefined) return run(GESTURE_REASONS.asked);
    if (judging && handover) return run(GESTURE_REASONS.words);
    return words === undefined
      ? human(GESTURE_REASONS.needsWords(act))
      : run(GESTURE_REASONS.words);
  }
  const against = setting.value !== 'auto' && setting.chosen;
  // The session's alone: an orchestrator's close stays with the setting.
  if (act === 'close' && maker === 'main' && request.nothingLeft) {
    return against ? human(bySetting) : run(GESTURE_REASONS.nothingLeft);
  }
  if (act === 'answer' && against && job !== null) return human(bySetting);
  const covered = act === 'answer' ? !!request.approvedStep : COVERED.has(act);
  if ((covered || (act === 'close' && request.loopDone)) && job !== null) {
    return against ? human(bySetting) : run(GESTURE_REASONS.approved);
  }
  if (asked || (act === 'answer' && heard)) return run(GESTURE_REASONS.asked);
  if (setting.value === 'auto') return run(bySetting);
  return human(act === 'answer' && !against ? GESTURE_REASONS.notApproved : bySetting);
}

export function gestureSetting(carnet: Carnet, act: GestureAct): GestureSetting {
  const name = SETTING_OF[act];
  const key = `autonomy.gestures.${name}`;
  let resolved: ResolvedConfig | undefined;
  try {
    resolved = resolvedConfig(carnet.env, carnet.workspace, { strict: false });
  } catch {
    // A broken config grants nothing.
    return { value: 'human', chosen: true };
  }
  const value = resolved.values.get(key);
  return {
    value: typeof value === 'string' ? value : 'human',
    chosen: (resolved.sources.get(key)?.level ?? 'default') !== 'default',
  };
}

export function jobOwner(carnet: Carnet, session: string, job: number | null): Owner {
  return job !== null && carnet.jobs.require(session, job).owner === 'orchestrator'
    ? 'orchestrator'
    : 'session';
}

/** How long the owner holds an item before it is the user's. */
export const OWNER_DEADLINE_MS = 10 * 60_000;

const ACT_OF_ITEM: Partial<Record<PendingItem['type'], GestureAct>> = {
  question: 'answer',
  finding: 'triage',
  report: 'send_back',
  apply: 'apply',
  commit: 'commit',
  failed: 'send_back',
};

/** The job's words its owner may rely on: what was typed to launch an agent is an orchestrator's. */
export const heardWords = ({ handover, owner }: Job): string | undefined =>
  handover && (handover.source !== 'mission' || owner === 'orchestrator')
    ? handover.words
    : undefined;

/** What the job's owner gets when it is asked to make a gesture itself. */
function judgedByOwner(
  carnet: Carnet,
  session: string,
  job: number,
  act: GestureAct,
  // The agent it is about, when it is about one.
  agent: Agent | undefined,
  // The user's words already let it through once.
  worded = false,
): GestureDecision {
  const owner = jobOwner(carnet, session, job);
  return decideGesture({
    act,
    maker: owner === 'session' ? 'main' : 'orchestrator',
    job,
    owner,
    setting: oncePerRead(carnet, `setting:${act}`, () => gestureSetting(carnet, act)),
    handover: worded || heardWords(carnet.jobs.require(session, job)) !== undefined,
    permitted: permissionFor(carnet, session, job, act) !== undefined,
    judging: true,
    approvedStep: !!agent && act === 'answer' && carnet.steps.approvedWork(agent.id),
    kept:
      agent && act === 'send_back' && asksUser(carnet, session, agent)
        ? GESTURE_REASONS.asksUser
        : undefined,
  });
}

const HIDES_QUESTIONS: ReadonlySet<string> = new Set(['running', 'blocked', 'test', 'closed']);

// Sent back to work, an agent keeps its open questions until it hands in again: they wait on nobody.
const showsQuestions = ({ status, pendingStatus }: Agent): boolean =>
  !HIDES_QUESTIONS.has(pendingStatus ?? status);

// Passed up, or left by its owner past its time: it waits on the user.
function leftToUser(carnet: Carnet, session: string, agent: Agent, { n }: Question): boolean {
  if (!showsQuestions(agent)) return false;
  if (carnet.passedUp.list(session).has(`question:${agent.id}:${n}`)) return true;
  // Its turn not over yet, its status still dates from the start of the work.
  const since = (agent.pendingStatus && agent.doneAt) || agent.statusSince;
  return agent.job !== null && carnet.now().getTime() - Date.parse(since) >= OWNER_DEADLINE_MS;
}

/** Whether an agent waits on an open question that its job's owner may not answer. */
export function asksUser(carnet: Carnet, session: string, agent: Agent): boolean {
  if (!showsQuestions(agent)) return false;
  const open = carnet.questions.list(session, agent.name, true);
  if (!open.length) return false;
  if (open.some((question) => leftToUser(carnet, session, agent, question))) return true;
  if (agent.job !== null) {
    return judgedByOwner(carnet, session, agent.job, 'answer', agent).result === 'human';
  }
  return gestureSetting(carnet, 'answer').value !== 'auto';
}

// A commit is made when the job ends: it waits for nobody before its last step is done.
function waitingSince(carnet: Carnet, item: PendingItem, job: number): number {
  if (item.type !== 'commit') return Date.parse(item.at);
  if (stepsUnderWay(carnet, job)) return Infinity;
  const settled = carnet.steps.list(job).map(({ updatedAt }) => Date.parse(updatedAt));
  return Math.max(Date.parse(item.at), ...settled);
}

// An item its owner may leave without it becoming the user's.
function leavesNothing(carnet: Carnet, session: string, item: PendingItem): boolean {
  return item.type === 'report' && !!item.agent && allSentBack(carnet, session, item.agent);
}

// Only the user accepts an index.
function isSpecHandIn(carnet: Carnet, item: PendingItem): boolean {
  if (item.type !== 'report') return false;
  const agent = carnet.agents.byId(Number(item.id.split(':')[1]));
  return !!agent && isSpecAgent(agent);
}

// Asked of this work and let through without a permission, which a woken session can do again.
function allowedUnpermitted(carnet: Carnet, agentId: number): boolean {
  const asked = askedOf(carnet, agentId);
  if (!asked || asked.permitted) return false;
  return asked.words !== undefined || commitsBySetting(carnet);
}

export const commitsBySetting = (carnet: Carnet) =>
  gestureSetting(carnet, 'commit').value === 'auto';

/** Whether an agent's stuck apply is its job's owner's to settle. */
export function ownerSettlesApply(carnet: Carnet, session: string, agent: Agent): boolean {
  const { job, status } = agent;
  // A closed agent's work is the user's.
  if (job === null || status === 'closed') return false;
  return judgedByOwner(carnet, session, job, 'send_back', agent).result === 'owner';
}

// Whether the owner is to settle it, by the gesture that settles it.
function settlerOf(
  carnet: Carnet,
  session: string,
  item: PendingItem,
  job: number,
  worded: boolean,
): GestureDecision {
  const owner = jobOwner(carnet, session, job);
  const user: GestureDecision = { result: 'human', reason: GESTURE_REASONS.humanOnly };
  const theirs: GestureDecision = { result: 'owner', reason: GESTURE_REASONS.owned(owner) };
  const [kind, id] = item.id.split(':');
  const agent = item.agent === null ? undefined : carnet.agents.get(session, item.agent);
  const judged = (act: GestureAct) => judgedByOwner(carnet, session, job, act, agent, worded);
  if (kind === 'step') return theirs;
  if (kind === 'verify') return judged('triage');
  if (kind === 'job') {
    // What a person stopped stays theirs.
    const hold = carnet.steps.holding(session, job);
    return owner === 'orchestrator' && hold?.by === 'orchestrator' ? theirs : user;
  }
  if (kind !== 'agent' && item.type === 'blocked') return user;
  if (item.type === 'blocked') {
    return carnet.agents.byId(Number(id))?.blockedCause ? judged('send_back') : user;
  }
  const apply = item.type === 'apply' ? waitingApply(carnet, Number(id)) : undefined;
  if (apply) {
    // Queued or being written, it is already under way.
    const stuck = apply.state === 'blocked' || apply.state === 'sent-back';
    return stuck && ownerSettlesApply(carnet, session, carnet.agents.byId(Number(id))!)
      ? { result: 'owner', reason: GESTURE_REASONS.owned(owner) }
      : user;
  }
  const act = ACT_OF_ITEM[item.type];
  return act ? judged(act) : user;
}

/** Who is to settle an item that waits. */
export function expectedOf(
  carnet: Carnet,
  session: string,
  item: PendingItem,
  state: { closed?: boolean | undefined; down: ReadonlySet<number> },
): { who: 'owner' | 'human'; why: string } {
  const work = item.type === 'commit' ? Number(item.id.split(':')[1]) : undefined;
  const behind = work === undefined ? [] : commitBehind(carnet, work);
  if (behind.length) {
    // The server makes it, whoever passed it up; only the user settles a closed agent's work.
    return behindOnlyClosed(carnet, work!)
      ? { who: 'human', why: commitOrTakeBackReason(behind) }
      : { who: 'owner', why: commitBehindReason(behind) };
  }
  if (item.passedUp) return { who: 'human', why: item.passedUp.why };
  const handed = work === undefined ? undefined : handedCommit(carnet, work);
  if (handed) {
    // Never told, as when no turn of the session runs, counts from when it was left.
    const since = Date.parse(handed.told ?? handed.at);
    const late = carnet.now().getTime() - since >= OWNER_DEADLINE_MS;
    return late || state.closed
      ? { who: 'human', why: GESTURE_REASONS.undecided('session') }
      : { who: 'owner', why: GESTURE_REASONS.owned('session') };
  }
  const job = item.job?.id ?? null;
  if (job === null || item.thread || isSpecHandIn(carnet, item)) {
    return { who: 'human', why: GESTURE_REASONS.humanOnly };
  }
  const owner = jobOwner(carnet, session, job);
  const worded = work !== undefined && allowedUnpermitted(carnet, work);
  const decision = settlerOf(carnet, session, item, job, worded);
  if (decision.result !== 'owner') return { who: 'human', why: decision.reason };
  const late =
    carnet.now().getTime() - waitingSince(carnet, item, job) >= OWNER_DEADLINE_MS &&
    !leavesNothing(carnet, session, item);
  if (late || state.closed || state.down.has(job)) {
    return { who: 'human', why: GESTURE_REASONS.undecided(owner) };
  }
  return { who: 'owner', why: decision.reason };
}

export interface HeldAgent {
  id: number;
  name: string;
  doneAt: string | null;
  running: boolean;
}

export interface HeldGesture {
  id: number;
  at: string;
  act: GestureAct;
  tool: string;
  args: Record<string, unknown>;
  by: Owner;
  caller: number | null;
  job: number | null;
  agents: HeldAgent[];
  // What the user is shown it acts on: an agent may not exist yet.
  subjects: string[];
  why: string;
  seen: [number, string | null][];
  // The user agreed and the call has no outcome.
  started?: boolean;
}

const toHeld = ({ id, at, payload }: CarnetEvent): HeldGesture => ({
  ...(payload as Omit<HeldGesture, 'id' | 'at'>),
  id,
  at,
});

// What a held answer or triage would write over.
function written(
  carnet: Carnet,
  session: string,
  tool: string,
  args: Record<string, unknown>,
): [number, string | null][] {
  if (tool === JOB_DONE_TOOL) return commitContents(carnet, session, args.job as number);
  if (tool === 'unblock' && args.choice === 'skip') {
    const row = carnet.steps.list(args.job as number).find(({ step }) => step.id === args.step);
    return row ? [[0, `${row.status} ${row.agentId ?? ''}`]] : [];
  }
  if (tool === 'unblock') {
    const agent = carnet.agents.get(session, named(args.name)[0] ?? '');
    const entry = agent && waitingApply(carnet, agent.id);
    if (!entry) return [];
    const moved = [...carnet.applies.blocked(), ...carnet.applies.sentBack()].find(
      ({ id }) => id === entry.id,
    );
    return [[entry.id, `${entry.state} ${moved?.at} ${JSON.stringify(entry.blocked)}`]];
  }
  if (tool === 'agent_apply' && args.unapply) {
    return (args.agents as string[]).flatMap((name) => {
      const agent = carnet.agents.get(session, sanitizeNote(name));
      const applies = agent ? carnet.applies.ofAgent(agent.id) : [];
      return applies
        .filter(({ state }) => state === 'applied')
        .map(({ id, state }): [number, string] => [id, state]);
    });
  }
  const [name] = named(args.name);
  if (name === undefined || !carnet.agents.get(session, name)) return [];
  const numbers = (list: unknown) => new Set((list as { n: number }[]).map(({ n }) => n));
  if (tool === 'agent_answer') {
    const asked = numbers(args.answers);
    return carnet.questions
      .list(session, name)
      .filter(({ n }) => asked.has(n))
      .map(({ n, answer }) => [n, answer]);
  }
  if (tool === 'review_decide') {
    const decided = numbers(args.decisions);
    return carnet.findings
      .list(session, name)
      .filter(({ n }) => decided.has(n))
      .map(({ n, decision }) => [n, decision]);
  }
  return [];
}

// The agent a held launch asks for was started another way since.
function launched(carnet: Carnet, session: string, held: HeldGesture): boolean {
  const [name] = held.tool === 'agent_create' ? named(held.args.name) : [];
  const agent = name === undefined ? undefined : carnet.agents.get(session, name);
  return !!agent && agent.startedAt >= held.at;
}

/**
 * Its agent was closed, replaced or reworked since it was asked, or what it would write was written meanwhile.
 * A call that began is never one: only the user can say whether it was done.
 */
export function outdated(carnet: Carnet, session: string, held: HeldGesture): boolean {
  if (held.started) return false;
  if (launched(carnet, session, held)) return true;
  if (!isDeepStrictEqual(written(carnet, session, held.tool, held.args), held.seen)) return true;
  return held.agents.some(({ id, name, doneAt, running }) => {
    const agent = carnet.agents.byId(id);
    // The call names it: a substitute has another name.
    if (!agent || agent.status === 'closed' || agent.name !== name) return true;
    return agent.doneAt !== doneAt || (!running && agent.status === 'running');
  });
}

export function heldGestures(carnet: Carnet, session: string): HeldGesture[] {
  return carnet.events.held(session).map(toHeld);
}

interface Call {
  act: GestureAct;
  // The agents it acts on, by name.
  agents: string[];
  // What it acts on when no agent says it.
  subject?: string;
  strict?: boolean;
  // What tells it from another such gesture on the same agent.
  detail?: string | undefined;
}

const named = (value: unknown): string[] =>
  typeof value === 'string' ? [sanitizeNote(value)] : [];

export const STEP_ACTS: Partial<Record<AgentStep, GestureAct>> = {
  answered: 'answer',
  applying: 'apply',
  applied: 'apply',
  committed: 'commit',
  pushed: 'push',
  pr: 'push',
  dropped: 'close',
  sent_back: 'send_back',
};

// Unless they set the agent back to work.
export const STEPS_WITHOUT_GESTURE: readonly AgentStep[] = ['tested', 'later', 'later_after'];

function stepAct(step: AgentStep, next: unknown): GestureAct | undefined {
  const act = STEP_ACTS[step];
  // What needs more than a send back keeps its own rule.
  const stricter = act === 'apply' || act === 'commit' || act === 'push' || act === 'close';
  return next === 'running' && !stricter ? 'send_back' : act;
}

const TOOL_GESTURES: Record<string, (args: Record<string, unknown>) => Call | undefined> = {
  agent_apply: (args) => ({
    act: 'apply',
    agents: (args.agents as string[]).map(sanitizeNote),
    ...(args.unapply ? { detail: 'take back', strict: true } : {}),
  }),
  unblock: (args) => {
    const agents = named(args.name);
    switch (args.choice) {
      case 'send-back':
        return { act: 'send_back', agents };
      case 'cancel':
        return { act: 'send_back', agents, detail: 'cancel' };
      case 'retry':
        return { act: 'apply', agents, detail: 'retry' };
      case 'apply-anyway':
        return { act: 'apply', agents, detail: 'anyway', strict: true };
      case 'skip': {
        const step = sanitizeNote(String(args.step));
        return {
          act: 'amend',
          agents: [],
          subject: `job ${args.job as number} (skip step ${step})`,
        };
      }
      default:
        return undefined;
    }
  },
  agent_commit: (args) => ({ act: 'commit', agents: named(args.name) }),
  agent_step: (args) => {
    const act = stepAct(args.step as AgentStep, args.next);
    const detail = act && NEEDS_WORDS.has(act) ? (args.step as string) : undefined;
    return act && { act, agents: named(args.name), detail };
  },
  agent_answer: (args) => ({
    act: 'answer',
    agents: named(args.name),
    detail: heldNumbers('question', args.answers),
  }),
  review_decide: (args) => ({
    act: 'triage',
    agents: named(args.name),
    detail: heldNumbers('finding', args.decisions),
  }),
  agent_modify: (args) => ({ act: 'send_back', agents: named(args.name) }),
  agent_create: (args) => ({ act: 'launch', agents: named(args.name) }),
  agent_promote: (args) => ({ act: 'promote', agents: named(args.name) }),
  agent_drop: (args) => ({ act: 'close', agents: named(args.name) }),
  plan_save: (args) => ({ act: 'amend', agents: named(args.name) }),
  job_done: (args) =>
    args.commit === true
      ? { act: 'commit', agents: [], subject: `job ${args.job as number}` }
      : undefined,
  job_start: (args) => ({
    act: 'launch',
    agents: [],
    subject: `job ${JSON.stringify(sanitizeNote(args.title as string))}`,
  }),
};

// What would answer an agent's question in other words, or lose it.
const ENDS_QUESTIONS: ReadonlySet<GestureAct> = new Set(['send_back', 'promote', 'close', 'amend']);

/** The agents whose open questions a call would settle or lose, which may not be those it names. */
function questionsAtStake(
  carnet: Carnet,
  session: string,
  tool: string,
  args: Record<string, unknown>,
  { act }: Call,
  known: readonly Agent[],
): Agent[] {
  const targets = known.flatMap(({ target }) => agentTarget(target) ?? []);
  // A verify names the step it sends back to, before any agent.
  const named = (name: string): Agent[] => {
    const wanted = sanitizeNote(name);
    const steps = known.flatMap(({ job }) => (job === null ? [] : carnet.steps.list(job)));
    const row = steps.find(({ step, agentId }) => step.id === wanted && agentId !== null);
    const agent = row ? carnet.agents.byId(row.agentId!) : carnet.agents.get(session, wanted);
    return agent && agent.status !== 'closed' ? [agent] : [];
  };
  let names: string[] = [];
  if (tool === 'review_decide') {
    const decisions = args.decisions as { n: number; decision: string; agent?: string }[];
    const findings = known.flatMap(({ name }) => carnet.findings.list(session, name));
    const again = new Set(decisions.map(({ n }) => n));
    // Those sent earlier leave with the last one decided.
    const due = findings.filter(
      (one) => one.decision === 'sent' && one.deliveredAt === null && !again.has(one.n),
    );
    const sent = decisions.filter(({ decision }) => decision === 'sent');
    const routed = [
      ...due.map(({ spawnName }) => spawnName ?? undefined),
      ...sent.map(
        ({ n, agent }) => agent ?? sentBackName(findings.find((one) => one.n === n)?.route),
      ),
    ];
    names = routed.flatMap((name) => (name === undefined ? targets : [name]));
  } else if (tool === 'agent_step' && args.step === 'sent_back') names = targets;
  const own = ENDS_QUESTIONS.has(act) || tool === 'agent_step';
  return [...(own ? known : []), ...names.flatMap(named)];
}

// Why a call would settle, or lose, a question that is the user's.
function keptQuestion(
  carnet: Carnet,
  session: string,
  tool: string,
  args: Record<string, unknown>,
  call: Call,
  open: readonly Agent[],
): string | undefined {
  if (tool === ANSWER_TOOL) {
    const asked = new Set((args.answers as { n: number }[]).map(({ n }) => n));
    for (const agent of open) {
      for (const question of carnet.questions.list(session, agent.name)) {
        if (!asked.has(question.n)) continue;
        if (isUsersAnswer(question.answeredBy)) return GESTURE_REASONS.answeredByUser;
        if (question.answer === null && leftToUser(carnet, session, agent, question)) {
          return GESTURE_REASONS.asksUser;
        }
      }
    }
    return undefined;
  }
  return questionsAtStake(carnet, session, tool, args, call, open).some((agent) =>
    asksUser(carnet, session, agent),
  )
    ? GESTURE_REASONS.asksUser
    : undefined;
}

const SHOWS_QUESTIONS: ReadonlySet<unknown> = new Set(['answer', 'discussing']);

// A move that is no gesture would take the question out of what waits on the user.
function refuseHiding(
  carnet: Carnet,
  session: string,
  tool: string,
  args: Record<string, unknown>,
  caller: number | undefined,
): void {
  const [name] = named(args.name);
  const agent = name === undefined ? undefined : carnet.agents.get(session, name);
  if (!agent || agent.id === caller || agent.status === 'closed') return;
  let hides = false;
  if (tool === 'agent_update' && args.status !== undefined) {
    const moves = args.status !== agent.status && !SHOWS_QUESTIONS.has(args.status);
    hides = moves || typeof args.blocked_on === 'string';
  } else if (tool === 'agent_step') {
    const next = args.next ?? 'test';
    hides =
      args.step === 'later_after' ||
      (args.step === 'tested' && next !== 'running' && !SHOWS_QUESTIONS.has(next));
  }
  if (hides && asksUser(carnet, session, agent)) {
    throw new RucherError('INVALID_STATUS', questionKept(agent.name));
  }
}

function record(
  carnet: Carnet,
  session: string,
  agents: readonly string[],
  entry: {
    act: GestureAct;
    by: Maker;
    words?: string | undefined;
    why: string;
    held?: number;
    started?: boolean;
  },
): void {
  const { act, by, words, why, held, started } = entry;
  for (const agent of agents.length ? agents : [undefined]) {
    carnet.events.log(session, {
      type: 'gesture',
      agent,
      note: gestureNote(act, by, words, why),
      authorisation: { by, ...(words === undefined ? {} : { words }) },
      payload: {
        act,
        why,
        ...(held === undefined ? {} : { held }),
        ...(started ? { started } : {}),
      },
    });
  }
}

/**
 * Lets a tool call through, or holds it for the user and says so. The call of a session the server
 * does not run is never held.
 */
export function gateTool(
  carnet: Carnet,
  session: string,
  tool: ToolDefinition,
  args: Record<string, unknown>,
  caller: number | undefined,
  woken = false,
  // Whether a turn of an agent runs or a message is on its way; untold, nothing is known at rest.
  busy?: (agent: number) => boolean,
): { waits: string } | undefined {
  const lead = caller === undefined ? undefined : carnet.agents.byId(caller);
  const maker = lead?.role === 'orchestrator' ? 'orchestrator' : 'main';
  let words = args.words as string | undefined;
  if (!runsAgents(carnet, session)) return;
  delete args.permitted;
  delete args.bySetting;
  delete args.by;
  if (tool.name === 'unblock' && args.job !== undefined) {
    args.job = findJob(carnet, session, args.job as number | string);
  }
  if (tool.name === JOB_DONE_TOOL && args.job !== undefined) {
    // What a held one is compared by.
    args.job = findJob(carnet, session, args.job as number | string);
    if (args.commit === undefined && commitOf(carnet, session, args.job as number, undefined)) {
      args.commit = true;
    }
  }
  // A commit of nothing is no gesture: said as none, so that none is made unasked either.
  if (
    tool.name === JOB_DONE_TOOL &&
    args.commit === true &&
    args.job !== undefined &&
    !commitDue(carnet, session, args.job as number)
  ) {
    requireEndable(carnet, session, args.job as number, true);
    args.commit = false;
  }
  const call = Object.hasOwn(TOOL_GESTURES, tool.name)
    ? TOOL_GESTURES[tool.name]!(args)
    : undefined;
  if (woken) refuseHiding(carnet, session, tool.name, args, caller);
  if (!call) {
    // A job_done that does not commit is refused or records an end: its words are not an error.
    // job_allow checks its own.
    if (words !== undefined && tool.name !== 'job_done' && tool.name !== 'job_allow') {
      throw new RucherError('INVALID_INPUT', 'words is for a gesture');
    }
    return;
  }
  const { act, agents, subject, detail, strict } = call;
  const subjects =
    subject === undefined ? agents.map((name) => heldSubject(name, detail)) : [subject];
  const known = agents.flatMap((name) => carnet.agents.get(session, name) ?? []);
  const settles =
    (tool.name === 'unblock' && args.name !== undefined) ||
    (tool.name === 'agent_apply' && !!args.unapply);
  const gone = known.find((agent) => agent.status === 'closed');
  // Outside a turn the user is in, no model settles a closed agent's work.
  if (settles && gone && woken) {
    throw new RucherError('APPLY_STATE', `${gone.name} is closed: only the user settles its work`);
  }
  const numbered = typeof args.job === 'number' ? args.job : null;
  const job = lead ? lead.job : (known[0]?.job ?? numbered);
  // A closed one is no subject that can change: a launch may reuse its name.
  const open = known.filter((agent) => agent.status !== 'closed');
  // The user has nothing to agree to.
  if (act === 'close' && known.length === agents.length && !open.length) return;
  const owner = jobOwner(carnet, session, job);
  const setting = gestureSetting(carnet, act);
  const all = (of: typeof endsLoop) => open.length > 0 && open.every((agent) => of(carnet, agent));
  const atRest = !!busy && act === 'close' && !open.some((agent) => busy(agent.id));
  const ended = { loopDone: all(endsLoop), nothingLeft: atRest && all(nothingLeft) };
  // A pull request is not named by a permission to push.
  const covers = (in_: number | null) =>
    args.step === 'pr' ? undefined : permissionFor(carnet, session, in_, act);
  // Every job it reaches into, when its agents are of several.
  const jobs = lead || !known.length ? [job] : known.map((agent) => agent.job);
  const permission = jobs.every((in_) => covers(in_)) ? covers(job) : undefined;
  if (words !== undefined && lapsedWords(carnet, session, words)) words = undefined;
  const permitted = permission !== undefined;
  const decision = decideGesture({
    act,
    maker,
    job,
    words,
    permitted,
    owner,
    setting,
    woken,
    strict,
    approvedStep:
      act === 'answer' && open.length > 0 && open.every(({ id }) => carnet.steps.approvedWork(id)),
    kept: keptQuestion(carnet, session, tool.name, args, call, open),
    ...ended,
  });
  if (decision.result === 'run') {
    if (tool.name === ANSWER_TOOL) args.by = answererOf(maker, woken);
    const quoted = permission?.words ?? words;
    record(carnet, session, agents, { act, by: maker, words: quoted, why: decision.reason });
    // Whatever words go with it, the user's cancel holds until the commit is written.
    if (tool.name === COMMIT_TOOL || tool.name === JOB_DONE_TOOL) {
      const asked = maker === 'main' && !woken;
      if (permitted) args.permitted = true;
      // Nothing else lets it through, so it holds only while the setting does.
      else if (!asked && words === undefined && setting.value === 'auto') args.bySetting = true;
    }
    return;
  }
  requirePossible(carnet, session, tool.name, act, args);
  hold(carnet, session, {
    act,
    tool: tool.name,
    args,
    by: maker === 'orchestrator' ? 'orchestrator' : 'session',
    caller: caller ?? null,
    job,
    agents: open.map(({ id, name, doneAt, status }) => ({
      id,
      name,
      doneAt,
      running: status === 'running',
    })),
    subjects,
    why: decision.reason,
    seen: written(carnet, session, tool.name, args),
  });
  return { waits: heldAnswer(act, subjects, decision.reason) };
}

/** Holds the commit of a job's end for the user, and says what its caller reads if it waits. */
export function holdJobDone(
  carnet: Carnet,
  session: string,
  end: { job: number; summary: string },
  caller: number | undefined,
): string | undefined {
  const tool = TOOLS.find((entry) => entry.name === JOB_DONE_TOOL)!;
  return gateTool(carnet, session, tool, { ...end, commit: true }, caller, true)?.waits;
}

function requireEndable(carnet: Carnet, session: string, job: number, commit: boolean): void {
  requireSteps(carnet, session, job);
  const missing = jobEndBlocks(carnet, session, job, commit);
  if (!missing.length) return;
  const points = missing.map((point) => point.text);
  throw new RucherError('INVALID_STATUS', jobMissingText(job, points));
}

// What could only fail once agreed to is refused to its caller instead of asked of the user.
function requirePossible(
  carnet: Carnet,
  session: string,
  tool: string,
  act: GestureAct,
  args: Record<string, unknown>,
): void {
  if (tool === JOB_DONE_TOOL) requireEndable(carnet, session, args.job as number, true);
  if (tool === 'agent_step') requireStep(carnet, session, args as unknown as StepAgentInput);
  if (tool === COMMIT_TOOL) requireApplied(carnet, session, args.name as string);
  if (tool === 'unblock' && args.choice === 'skip') {
    if (args.job === undefined || args.step === undefined) {
      throw new RucherError('INVALID_INPUT', 'skip needs job and step');
    }
    carnet.steps.requireSkippable(args.job as number, args.step as string);
  }
  if (tool === 'unblock' && args.name !== undefined) {
    requireChoice(carnet, session, args.name as string, args.choice as ApplyChoice);
  }
  if (tool === 'agent_apply' && args.unapply) {
    for (const name of args.agents as string[]) requireApplied(carnet, session, name, false);
  } else if (tool === 'agent_apply') {
    const agents = [...new Set(args.agents as string[])];
    const refused = applyRefusals(carnet, session, agents);
    if (refused.size) throw new RucherError('APPLY_STATE', applyRefusedText(agents, refused));
  }
}

const COMMIT_TOOL = 'agent_commit';
const ANSWER_TOOL = 'agent_answer';

// In the user's own turn, who they talk to records what they said.
function answererOf(maker: Maker, woken: boolean): Answerer {
  if (maker === 'orchestrator') return woken ? 'orchestrator' : 'relayed-orchestrator';
  return woken ? 'session' : 'relayed';
}

function requireChoice(carnet: Carnet, session: string, name: string, choice: ApplyChoice): void {
  const agent = carnet.agents.require(session, name);
  const entry = waitingApply(carnet, agent.id);
  if (entry && offeredChoices(carnet, agent, entry).includes(choice)) return;
  throw new RucherError('APPLY_STATE', `The apply of ${agent.name} does not take ${choice}`);
}

/** The applies of an agent that a commit of it would take, or that can be taken back. */
export function requireApplied(
  carnet: Carnet,
  session: string,
  name: string,
  toCommit = true,
): number[] {
  const agent = carnet.agents.require(session, name);
  const ids = carnet.applies
    .ofAgent(agent.id)
    .filter(({ state }) => state === 'applied')
    .map(({ id }) => id);
  if (!ids.length) {
    const what = toCommit ? 'commit' : 'take back';
    throw new RucherError('APPLY_STATE', `${agent.name} has no applied changes to ${what}`);
  }
  if (toCommit && !commitable(agent))
    throw new RucherError('APPLY_STATE', notCommitableText(agent.name));
  return ids;
}

function hold(carnet: Carnet, session: string, gesture: Omit<HeldGesture, 'id' | 'at'>): number {
  const same = heldGestures(carnet, session).find(
    (held) =>
      held.tool === gesture.tool &&
      JSON.stringify(held.args) === JSON.stringify(gesture.args) &&
      !outdated(carnet, session, held),
  );
  if (same) return same.id;
  const { id } = carnet.events.log(session, {
    type: 'gesture_held',
    agent: gesture.agents[0]?.name,
    payload: gesture,
  });
  carnet.passedUp.mark(session, `gesture:${id}`, {
    by: gesture.by === 'orchestrator' ? 'orchestrator' : 'main',
    why: gesture.why,
  });
  return id;
}

export const PUSH_TOOL = 'push';

/** Asks the user for a push the server could not make, or may not make unasked. */
export function holdPush(carnet: Carnet, session: string, push: HeldPush, why: string): number {
  return hold(carnet, session, {
    act: 'push',
    tool: PUSH_TOOL,
    args: { ...push },
    by: jobOwner(carnet, session, push.job),
    caller: null,
    job: push.job,
    agents: [],
    subjects: [`job ${push.job}`],
    why,
    seen: [],
  });
}

/**
 * Records a push about to be made, not shown while this process makes it: cut short, it is a
 * question like any other.
 */
export function owePush(carnet: Carnet, session: string, push: HeldPush, why: string): number {
  const id = holdPush(carnet, session, push, why);
  running.add(`${session}:${id}`);
  return id;
}

/** The push is left unmade by this process: it is asked. */
export function showOwedPush(session: string, id: number): void {
  running.delete(`${session}:${id}`);
}

/** The push was made, or has nothing left to ask. */
export function settleOwedPush(carnet: Carnet, session: string, id: number): void {
  carnet.events.log(session, { type: 'gesture', payload: { act: 'push', held: id } });
  carnet.passedUp.drop(session, `gesture:${id}`);
  running.delete(`${session}:${id}`);
}

// Not a tool anyone can call: only the user's yes to a held push runs it.
const pushTool: Pick<ToolDefinition, 'name' | 'run'> = {
  name: PUSH_TOOL,
  run: (_carnet, session, args, _currentId, runtime) => {
    if (!runtime?.push) throw new RucherError('INVALID_STATUS', 'No server runs this job');
    return { text: '', pending: runtime.push(session, args as unknown as HeldPush) };
  },
};

function tellOwner(carnet: Carnet, session: string, held: HeldGesture, text: string): void {
  carnet.mainContext.enqueue(session, {
    kind: 'gesture.answered',
    data: { ...(held.job === null ? {} : { job: held.job }), text },
  });
}

/** Takes back the held gestures whose subject changed, with a line to whoever asked. */
export function withdrawOutdated(carnet: Carnet, session: string): void {
  for (const held of heldGestures(carnet, session)) {
    if (outdated(carnet, session, held)) withdrawHeld(carnet, session, held);
  }
}

export function withdrawHeld(carnet: Carnet, session: string, held: HeldGesture): void {
  const text = heldWithdrawn(held.act, held.subjects);
  carnet.events.log(session, {
    type: 'gesture',
    agent: held.agents[0]?.name,
    note: text,
    payload: { act: held.act, held: held.id },
  });
  carnet.passedUp.drop(session, `gesture:${held.id}`);
  tellOwner(carnet, session, held, text);
}

/** The user's answer to a held gesture; a yes is handed back to be run. */
export function answerHeld(carnet: Carnet, session: string, id: number, run: boolean): HeldGesture {
  const held = heldGestures(carnet, session).find((entry) => entry.id === id);
  if (!held || outdated(carnet, session, held)) {
    throw new RucherError('PENDING_GONE', `gesture:${id} no longer waits`, 'read the list again');
  }
  const names = held.agents.map((agent) => agent.name);
  record(carnet, session, names, {
    act: held.act,
    by: 'human',
    why: run ? GESTURE_REASONS.user : 'refused',
    held: id,
    started: run,
  });
  carnet.passedUp.drop(session, `gesture:${id}`);
  if (!run) tellOwner(carnet, session, held, heldOutcome(held.act, held.subjects, 'refused'));
  return held;
}

// The calls this process is making: their items are not shown meanwhile.
const running = new Set<string>();

export const isRunning = (session: string, id: number) => running.has(`${session}:${id}`);

function settle(carnet: Carnet, session: string, held: HeldGesture, outcome: string): void {
  running.delete(`${session}:${held.id}`);
  carnet.events.log(session, {
    type: 'gesture',
    agent: held.agents[0]?.name,
    note: outcome,
    payload: { act: held.act, held: held.id },
  });
}

/** Makes the call that was held, and tells whoever asked what came of it. */
export async function runHeld(
  carnet: Carnet,
  session: string,
  held: HeldGesture,
  runtime: AgentRuntime,
  // Takes what the effects still have to do, for a caller that does not wait for them.
  defer?: (carried: Promise<void>) => void,
): Promise<string> {
  const tool =
    held.tool === PUSH_TOOL
      ? (pushTool as ToolDefinition)
      : TOOLS.find((entry) => entry.name === held.tool)!;
  running.add(`${session}:${held.id}`);
  // Named after who asked, not after the user who agreed.
  const caller = held.caller ?? undefined;
  const noting = toolNoting(carnet, runtime, tool, session, held.args, caller);
  try {
    let out: ToolOutput;
    try {
      // An answer they agreed to is theirs, whoever proposed it.
      const args = held.tool === ANSWER_TOOL ? { ...held.args, by: 'human' } : held.args;
      out = tool.run(carnet, session, args, undefined, runtime, caller);
    } catch (error) {
      return noting.refused(error);
    }
    noting.ran(out);
    let text = out.later ? await out.later.catch(noting.refused) : out.text;
    await noting.settled(out);
    if (out.pending) {
      const answer = await out.pending;
      text = answer.text;
      answer.answered?.();
    }
    if (out.effects?.length) {
      const carried = applyEffects(runtime, out.effects, noting.interrupted, {
        unpauses: true,
      }).catch((error: unknown) => {
        noting.failed((error as Error).message);
        throw error;
      });
      if (defer) defer(carried);
      else await carried;
    }
    settle(carnet, session, held, heldOutcome(held.act, held.subjects, 'run'));
    tellOwner(carnet, session, held, heldOutcome(held.act, held.subjects, 'run', text));
    return text;
  } catch (error) {
    const failed = heldOutcome(held.act, held.subjects, 'failed', (error as Error).message);
    settle(carnet, session, held, failed);
    tellOwner(carnet, session, held, failed);
    throw error;
  }
}

const NEXT_ACTS: Record<string, GestureAct> = {
  apply: 'apply',
  commit: 'commit',
  promote: 'promote',
  spawn: 'launch',
  'send-back': 'send_back',
  back: 'send_back',
  resume: 'send_back',
  close: 'close',
};

const METHOD_ACTS: Record<string, GestureAct> = {
  'questions.answer': 'answer',
  'findings.decide': 'triage',
  'agent.modify': 'send_back',
  'apply.enqueue': 'apply',
  'apply.commit': 'commit',
  'agent.promote': 'promote',
  'agent.close': 'close',
  'agent.create': 'launch',
  'plan.save': 'amend',
  'job.done': 'commit',
};

function repliedAct(item: string, option: string | undefined): GestureAct | undefined {
  const [type] = item.split(':');
  if (type === 'question') return 'answer';
  if (type === 'finding') return 'triage';
  if (type === 'proposal' || type === 'step' || type === 'wave') return 'launch';
  if (type !== 'agent') return undefined;
  if (option === undefined || option === 'apply:send-back') return 'send_back';
  if (option.startsWith('apply:')) return 'apply';
  if (option.startsWith('approve:')) return 'launch';
  return NEXT_ACTS[option.split(':')[1] ?? ''];
}

/** Journals a gesture of the user from a client, which always runs. */
export function userGesture(
  carnet: Carnet,
  session: string,
  method: string,
  params: Record<string, unknown>,
): void {
  if (!runsAgents(carnet, session)) return;
  let act = Object.hasOwn(METHOD_ACTS, method) ? METHOD_ACTS[method] : undefined;
  let agents = [
    params.agent ?? params.name,
    ...((params.agents as unknown[] | undefined) ?? []),
  ].flatMap(named);
  if (method === 'apply.resolve') {
    const { choice } = params as { choice: string };
    act = choice === 'send-back' ? 'send_back' : choice === 'cancel' ? 'close' : 'apply';
  } else if (method === 'agent.next') {
    act = NEXT_ACTS[(params.option as { type: string }).type];
  } else if (method === 'pending.reply') {
    const item = params.item as string;
    act = repliedAct(item, params.option as string | undefined);
    const [type, id] = item.split(':');
    const agent = ['question', 'finding', 'agent'].includes(type!)
      ? carnet.agents.byId(Number(id))
      : undefined;
    agents = agent ? [agent.name] : [];
  }
  if (!act) return;
  if (method === 'job.done') {
    const { job, commit } = params as { job: number; commit?: boolean };
    if (!commitOf(carnet, session, job, commit)) return;
  }
  const { reason } = decideGesture({
    act,
    maker: 'human',
    job: null,
    owner: 'session',
    setting: { value: 'human', chosen: false },
  });
  record(carnet, session, agents, { act, by: 'human', why: reason });
}

/** Whether what an orchestrator leaves of this commit is the session's to make. */
export const sessionMayCommit = (carnet: Carnet, session: string, item: PendingItem) =>
  item.type === 'commit' &&
  (permissionFor(carnet, session, item.job?.id ?? null, 'commit') !== undefined ||
    allowedUnpermitted(carnet, Number(item.id.split(':')[1])));

const leaderName = (carnet: Carnet, session: string, item: PendingItem) =>
  carnet.agents
    .list(session)
    .find((agent) => agent.role === 'orchestrator' && agent.job === item.job?.id)?.name ??
  'orchestrator';

// A report its owner read and left open, with nothing to decide: the server accepts and closes it.
function accepted(
  carnet: Carnet,
  session: string,
  item: PendingItem,
  atWork: (agent: number) => boolean,
): AgentEffect[] | undefined {
  if (item.type !== 'report') return;
  const agent = carnet.agents.byId(Number(item.id.split(':')[1]));
  if (!agent || agent.status === 'closed' || atWork(agent.id) || !nothingLeft(carnet, agent))
    return;
  if (heldGestures(carnet, session).some(({ agents }) => agents.some(({ id }) => id === agent.id)))
    return;
  const { reason, result } = decideGesture({
    act: 'close',
    maker: 'main',
    woken: true,
    job: agent.job,
    owner: jobOwner(carnet, session, agent.job),
    setting: gestureSetting(carnet, 'close'),
    nothingLeft: true,
  });
  if (result !== 'run') return;
  carnet.agents.drop(session, agent.name, 'report accepted');
  record(carnet, session, [agent.name], {
    act: 'close',
    by: jobOwner(carnet, session, agent.job) === 'session' ? 'main' : 'orchestrator',
    why: reason,
  });
  return [{ type: 'close', agent: agent.id }];
}

/**
 * Passes up what the owner was given in a turn that ended and left waiting, but a read report with
 * nothing to decide, which is closed. `given` holds, by agent or `job <n>`, when what it read was
 * written: an agent that handed in later has not been read.
 */
export function passUpUndecided(
  carnet: Carnet,
  session: string,
  items: readonly PendingItem[],
  given: ReadonlyMap<string, string>,
  by: Owner,
  // Its turn failed: what it was not told yet is left too.
  failed = false,
  // Untold, no report is closed.
  atWork?: (agent: number) => boolean,
): AgentEffect[] {
  const effects: AgentEffect[] = [];
  const handedIn = new Map(carnet.agents.list(session).map(({ name, doneAt }) => [name, doneAt]));
  for (const item of items) {
    const stepItem = /^(step|verify):/.test(item.id);
    const key = item.agent ?? (stepItem && item.job ? `job ${item.job.id}` : null);
    if (item.expected?.who !== 'owner' || key === null) continue;
    const work = item.type === 'commit' ? Number(item.id.split(':')[1]) : undefined;
    const handed = work !== undefined && !!handedCommit(carnet, work);
    if (work !== undefined && commitBehind(carnet, work).length) continue;
    if (handed && by === 'orchestrator') continue;
    const read = given.get(key);
    if (failed) {
      if (jobOwner(carnet, session, item.job?.id ?? null) !== by) continue;
    } else if (read === undefined || (handedIn.get(key) ?? '') > read) {
      // Not the item's own date: the owner's answer moves it.
      continue;
    } else if ((stepItem || item.type === 'failed' || item.type === 'apply') && item.at > read) {
      // It failed or blocked again after what was read.
      continue;
    } else if (
      item.type === 'commit' &&
      !handed &&
      item.job &&
      stepsUnderWay(carnet, item.job.id)
    ) {
      continue;
    } else if (leavesNothing(carnet, session, item)) {
      continue;
    } else {
      const closed = atWork && accepted(carnet, session, item, atWork);
      if (closed) {
        effects.push(...closed);
        continue;
      }
    }
    passUp(carnet, session, item, by);
  }
  return effects;
}

function passUp(carnet: Carnet, session: string, item: PendingItem, by: Owner): void {
  const why = GESTURE_REASONS.undecided(by);
  if (by === 'orchestrator' && sessionMayCommit(carnet, session, item)) {
    const work = Number(item.id.split(':')[1]);
    handToSession(carnet, work, { from: leaderName(carnet, session, item), why });
    return;
  }
  carnet.passedUp.mark(session, item.id, { by: by === 'session' ? 'main' : 'orchestrator', why });
}

/** Passes up the refused commits an orchestrator leaves once its job's work is finished. */
export function passUpRefusedCommits(
  carnet: Carnet,
  { session, job }: Agent,
  items: readonly PendingItem[],
): void {
  if (job === null || !workFinished(carnet, session, job)) return;
  for (const item of items) {
    if (item.type !== 'commit' || item.job?.id !== job || item.expected?.who !== 'owner') continue;
    if (commitRefused(carnet, Number(item.id.split(':')[1]))) {
      passUp(carnet, session, item, 'orchestrator');
    }
  }
}

/** Marks as passed up what its owner's time ran out on; false when there is none. */
export function passUpLapsed(
  carnet: Carnet,
  session: string,
  items: readonly PendingItem[],
): boolean {
  let marked = false;
  for (const item of items) {
    const { expected, passedUp, job } = item;
    if (passedUp || expected?.who !== 'human' || !job) continue;
    if (carnet.now().getTime() - Date.parse(item.at) < OWNER_DEADLINE_MS) continue;
    const owner = jobOwner(carnet, session, job.id);
    if (expected.why !== GESTURE_REASONS.undecided(owner)) continue;
    carnet.passedUp.mark(session, item.id, {
      by: owner === 'session' ? 'main' : 'orchestrator',
      why: expected.why,
    });
    marked = true;
  }
  return marked;
}
