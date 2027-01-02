import {
  type Agent,
  type EnqueueMainContextInput,
  isUserActionStatus,
  SEND_BACK,
  sentBackName,
  type StoredReplyLine,
} from '@rucher/carnet';
import {
  type ApplyChoice,
  type ApplyEntry,
  LATER,
  type PendingItem,
  type PendingOption,
  type PermissionScope,
  type ReplyLine,
  RucherError,
} from '@rucher/protocol';
import {
  answerEffect,
  APPLY_LABELS,
  applyingText,
  loopLimitLine,
  chainLeavesLine,
  planApprovedText,
  splitMessage,
  applyOutcome,
  commitMessage,
  committingText,
  DISMISSED_REASON,
  findingsSentMessage,
  IN_THREAD,
  PENDING_LABELS,
  proposalLabel,
  proposalText,
  replyText,
  RESUMING,
  SESSION_TARGET,
  WITH_THE_OTHERS,
  LEAD_REPLY,
  retryMessage,
} from '@rucher/render';
import { type AgentEffect, runsAgents } from '../agent-runtime.ts';
import { answerHeld, type HeldGesture } from '../gestures.ts';
import { acceptableStep, jobSchedule } from '../scheduler.ts';
import { waitingApply } from '../apply-choices.ts';
import type { ResolveInput } from '../apply-engine.ts';
import type { ServerGesture } from './next.ts';
import { jobLeader, startLeader } from '../orchestrator.ts';
import { computedLimit } from '@rucher/config';
import type { Carnet } from '../carnet.ts';
import { findingRows } from '../finding-routes.ts';
import { findingsView } from '../kinds.ts';
import { type LaunchHost, suggestAgentName } from '../launch-suggest.ts';
import {
  answeredContexts,
  discussionContexts,
  launchedContext,
  modifiedContext,
  closedContext,
  planApprovedContext,
  proposalContext,
  triagedContexts,
} from '../main-context.ts';
import { nextOptions } from '../next-options.ts';
import { raisePoints } from '../raise-limit.ts';
import {
  APPLY_OPTION,
  APPROVE_OPTION,
  FAILED_OPTION,
  SPEC_OPTION,
  SPLIT_OPTION,
  HELD_OPTION,
  RESUME_OPTION,
  LEAD_OPTION,
  RAISE_OPTION,
  STEP_OPTION,
  VERIFY_OPTION,
  type AskedPermission,
  nextOptionId,
  passUpRefused,
  pendingList,
} from '../pending.ts';
import { planChoice } from '../plan-choice.ts';
import { questionOptions } from '../question-options.ts';
import { launchFixes } from './fixes.ts';
import { heldVerifies } from '../verify-rounds.ts';
import type { TriageInput } from './findings.ts';
import { destinationMoved, type NextPick } from './next.ts';
import { refuseWithoutRepo } from '../no-repo.ts';
import { turnFailure } from '../turn-failure.ts';

export interface ReplyInput {
  item: string;
  option?: string | undefined;
  text?: string | undefined;
  fields?: Record<string, string> | undefined;
  answers?: Record<string, string | string[]> | undefined;
}

export interface ReplyHost extends LaunchHost {
  permissions: readonly AskedPermission[];
  // The texts the session is acting on, or about to.
  acting?: readonly string[] | undefined;
}

export interface SessionText {
  text: string;
  label: string;
}

export interface ReplyOutcome {
  line: StoredReplyLine | null;
  // Earlier lines this reply changed.
  updated: StoredReplyLine[];
  // The list the reply was made on.
  items: PendingItem[];
  thread?: number | undefined;
  effects: AgentEffect[];
  contexts: EnqueueMainContextInput[];
  toSession: SessionText[];
  toThread?: { id: number; text: string } | undefined;
  // A choice on a blocked apply, which only the process that applies can carry out.
  apply?: ResolveInput | undefined;
  // An apply or a commit of an agent, which the server carries out itself.
  server?: (ServerGesture & { agent: string }) | undefined;
  // A gesture held for the user, now agreed to: whoever runs the agents makes the call.
  held?: HeldGesture | undefined;
  permission?:
    | {
        id: string;
        allow: boolean;
        reason?: string | undefined;
        answers?: Record<string, string | string[]> | undefined;
        scope?: PermissionScope | undefined;
      }
    | undefined;
}

interface LineSpec {
  to: ReplyLine['to'];
  text: string;
  sent?: string | null | undefined;
  // It started something that is not over yet.
  open?: boolean | undefined;
  agent?: Agent | undefined;
}

interface Done {
  line: LineSpec | null;
  updated?: StoredReplyLine[];
  thread?: number;
  effects?: AgentEffect[];
  contexts?: EnqueueMainContextInput[];
  toSession?: SessionText[];
  toThread?: ReplyOutcome['toThread'];
  permission?: ReplyOutcome['permission'];
  apply?: ReplyOutcome['apply'];
  server?: ReplyOutcome['server'];
  held?: ReplyOutcome['held'];
}

interface Call {
  carnet: Carnet;
  session: string;
  item: PendingItem;
  chosen: PendingOption | undefined;
  text: string | undefined;
  input: ReplyInput;
  host: ReplyHost;
}

export function replyLineView(line: StoredReplyLine): ReplyLine {
  const { id, item, job, at, to, text, sent, state } = line;
  return { id, item, job, at, to, text, sent, state };
}

const toAgent = (name: string) => ({ type: 'agent' as const, name });
const toSession = { type: 'session' as const, name: null };
const toServer = { type: 'server' as const, name: null };
const heldSuffix = ` · ${WITH_THE_OTHERS}`;

function gone(item: string): RucherError {
  return new RucherError('PENDING_GONE', `${item} no longer waits`, 'read the list again');
}

function notOffered(item: PendingItem, what: string): RucherError {
  return new RucherError('OPTION_NOT_OFFERED', `${item.id} takes no ${what}`);
}

function notServed(carnet: Carnet, session: string, item: PendingItem, what: string): RucherError {
  const { interface: owner } = carnet.sessions.require(session);
  return new RucherError(
    'INTERFACE_MISMATCH',
    `${item.id} takes no ${what}: the session runs in the ${owner} interface, not the Rucher server`,
  );
}

// A new try replaces the note of the one that failed, which would else fail its line.
function supersedeFailure(carnet: Carnet, id: number): void {
  const agent = carnet.agents.byId(id);
  if (agent?.status === 'running' && didNot(agent)) {
    carnet.agents.moveStatus(id, 'running', null);
  }
}

const didNot = (agent: Agent) => agent.note?.startsWith('did not ') ?? false;

function subjectOf(call: Call): { agent: Agent; n: number } {
  const [, id, n] = call.item.id.split(':');
  const agent = call.carnet.agents.byId(Number(id));
  if (!agent) throw gone(call.item.id);
  return { agent, n: Number(n) };
}

function permissionReply(call: Call): Done {
  const { item, chosen, text, host, input } = call;
  const id = item.id.slice('permission:'.length);
  const asked = host.permissions.find((permission) => permission.id === id);
  if (!asked) throw gone(item.id);
  let allow = true;
  let reason: string | undefined;
  let answers = input.answers;
  let scope: PermissionScope | undefined;
  let choice: string;
  if (item.type === 'session-question' && chosen?.role === 'close') {
    allow = false;
    answers = undefined;
    choice = chosen.label;
  } else if (item.type === 'session-question') {
    const answer = chosen?.label ?? text;
    if (answer !== undefined) answers = { '0': answer };
    if (!answers) throw notOffered(item, 'empty answer');
    choice = Object.values(answers).flat().join(', ');
  } else {
    allow = chosen?.id === 'allow' || chosen?.id === 'allow-session';
    if (chosen?.id === 'allow-session') scope = 'session';
    reason = allow ? undefined : text;
    choice = chosen?.label ?? `${PENDING_LABELS.deny}: ${text}`;
  }
  const agent = asked.agent ? call.carnet.agents.get(call.session, asked.agent) : undefined;
  return {
    permission: { id, allow, reason, answers, scope },
    line: { ...permissionLine(asked, choice, allow, reason), agent },
  };
}

function permissionLine(
  asked: AskedPermission,
  choice: string,
  allow: boolean,
  reason: string | undefined,
): LineSpec {
  return {
    to: asked.agent ? toAgent(asked.agent) : toSession,
    text: replyText(choice, asked.agent ?? SESSION_TARGET, asked.question ? undefined : asked.line),
    sent: reason ?? (asked.question && allow ? choice : null),
  };
}

/** The line of a permission or question answered outside the waiting list: already delivered. */
export function answeredPermission(
  carnet: Carnet,
  session: string,
  asked: AskedPermission,
  choice: string,
  allow: boolean,
  reason: string | undefined,
): StoredReplyLine {
  const agent = asked.agent ? carnet.agents.get(session, asked.agent) : undefined;
  if (agent) supersedeFailure(carnet, agent.id);
  const line = permissionLine(asked, choice, allow, reason);
  return carnet.replies.add(session, {
    job: agent?.job ?? null,
    agentId: agent?.id ?? null,
    to: line.to,
    text: line.text,
    sent: line.sent ?? null,
    state: 'done',
  });
}

// The text goes to the thread while the item is discussed there.
function threadText(call: Call, agent: Agent): Done | undefined {
  const { item, chosen, text } = call;
  if (chosen || !item.thread) return undefined;
  return {
    line: {
      to: toAgent(agent.name),
      agent,
      text: replyText(text!, agent.name, IN_THREAD),
      sent: text,
      open: true,
    },
    thread: item.thread.id,
    toThread: { id: item.thread.id, text: text! },
  };
}

function discuss(call: Call, agent: Agent, kind: 'question' | 'finding', n: number): Done {
  const { discussion, opened } = call.carnet.discussions.openThread(
    call.session,
    agent.name,
    kind,
    n,
  );
  return {
    line: { to: toAgent(agent.name), agent, text: replyText(PENDING_LABELS.discuss, agent.name) },
    thread: discussion.id,
    contexts: opened ? discussionContexts([discussion]) : [],
  };
}

/** Puts a waiting agent off; a running one keeps its questions. */
export function putOffAgent(carnet: Carnet, session: string, name: string): void {
  const agent = carnet.agents.get(session, name);
  if (agent && isUserActionStatus(agent.status)) carnet.agents.later(session, name);
}

function answerReply(call: Call): Done {
  const { carnet, session, chosen, text, item } = call;
  const { agent, n } = subjectOf(call);
  const threaded = threadText(call, agent);
  if (threaded) return threaded;
  if (chosen?.role === 'discuss') return discuss(call, agent, 'question', n);
  let answer = text;
  if (chosen?.id === 'accept') {
    const settled = carnet.discussions.settlement(session, item.thread!.id, 'accept');
    if (settled.item === 'question') answer = settled.answer.answer;
  } else if (chosen?.role === 'later') answer = LATER;
  else if (chosen) {
    const question = carnet.questions.list(session, agent.name).find((entry) => entry.n === n);
    if (!question) throw gone(item.id);
    answer = questionOptions(question)[Number(chosen.id.split(':')[1])]!.answer!;
  }
  if (!answer?.trim()) throw notOffered(item, 'empty answer');
  const result = carnet.agents.answer(session, agent.name, [{ n, answer }]);
  const later = chosen?.role === 'later';
  if (later) putOffAgent(call.carnet, call.session, agent.name);
  return {
    effects: result.effects,
    line: {
      to: later ? toServer : toAgent(agent.name),
      agent,
      text: later
        ? replyText(PENDING_LABELS.later, agent.name)
        : replyText(answer, agent.name, answerEffect(result.open)),
      sent: later ? null : answer,
    },
    contexts: [
      ...answeredContexts(result, [{ n, answer }]),
      ...discussionContexts(result.discussing),
    ],
  };
}

function spawnName(call: Call, review: Agent, n: number, kind: string): string {
  const { carnet, session } = call;
  const findings = carnet.findings.list(session, review.name);
  const planned = findings.find(
    (finding) =>
      finding.decision === 'spawned' && finding.spawnKind === kind && finding.spawnedAgent === null,
  );
  if (planned?.spawnName) return planned.spawnName;
  const taken = new Set([
    ...carnet.agents.list(session).map((agent) => agent.name),
    ...carnet.launchProposals.open(session).flatMap((proposal) => proposal.fields?.name ?? []),
    ...findings.flatMap((finding) => finding.spawnName ?? []),
  ]);
  const subject = findings.find((finding) => finding.n === n)!.text;
  return suggestAgentName(subject, carnet.kinds(), taken) ?? `${review.name}-${n}`;
}

function routeOf({ carnet, session }: Call, review: Agent, n: number, route: string) {
  const view = findingsView(carnet, session, review.name);
  return findingRows(view.open, view.all, view)
    .find((finding) => finding.n === n)
    ?.routeOptions.find((entry) => entry.route === route);
}

function findingDecision(call: Call, review: Agent, n: number): TriageInput {
  const { carnet, session, chosen, text, item } = call;
  if (chosen?.id === 'accept') {
    const settled = carnet.discussions.settlement(session, item.thread!.id, 'accept');
    if (settled.item === 'finding') return settled.decision;
  }
  if (chosen?.role === 'later') return { n, decision: 'deferred' };
  if (chosen?.id === 'dismiss') return { n, decision: 'ignored', reason: DISMISSED_REASON };
  if (chosen) {
    const data = routeOf(call, review, n, chosen.id.slice('route:'.length));
    if (!data) throw notOffered(item, chosen.label);
    const back = sentBackName(data.route);
    if (back !== undefined) return { n, decision: data.decision, agent: back };
    if (data.decision !== 'spawned') return { n, decision: data.decision };
    const kind = data.kind!;
    return { n, decision: 'spawned', agent: spawnName(call, review, n, kind), kind };
  }
  const target = review.target ? carnet.agents.get(session, review.target) : undefined;
  const back = target && target.status !== 'closed' && routeOf(call, review, n, SEND_BACK);
  return { n, decision: back ? 'sent' : 'fixed', reason: text! };
}

// A finding's line with nothing sent yet: what it decided leaves with its round.
const isHeld = (line: StoredReplyLine) =>
  line.state === 'sent' &&
  line.sent === null &&
  line.to.type !== 'session' &&
  (line.item?.startsWith('finding:') ?? false);

// The held line as it reads once its round is over, however it ended; undefined until then.
function released(
  carnet: Carnet,
  session: string,
  line: StoredReplyLine,
): StoredReplyLine | undefined {
  const [, id, n] = line.item!.split(':');
  const review = carnet.agents.byId(Number(id));
  if (!review) return line;
  const findings = carnet.findings.list(session, review.name);
  const own = findings.find((finding) => finding.n === Number(n));
  const waits =
    own?.decision === 'sent'
      ? !own.deliveredAt
      : findings.some((finding) => finding.decision === null || finding.decision === 'fix');
  if (waits) return undefined;
  const sent =
    own?.decision === 'sent' && line.to.type === 'agent'
      ? findingsSentMessage(
          review.name,
          findings.filter(
            (finding) => finding.decision === 'sent' && finding.deliveredAt === own.deliveredAt,
          ),
        )
      : undefined;
  const text = line.text.endsWith(heldSuffix) ? line.text.slice(0, -heldSuffix.length) : undefined;
  if (text === undefined && sent === undefined) return line;
  return carnet.replies.update(line.id, { text, sent }) ?? line;
}

// The lines of a review's earlier findings stop saying they wait for the round.
function settleRound(call: Call, review: Agent): StoredReplyLine[] {
  return call.carnet.replies
    .list(call.session)
    .filter((line) => isHeld(line) && line.item!.startsWith(`finding:${review.id}:`))
    .flatMap((line) => released(call.carnet, call.session, line) ?? []);
}

function findingReply(call: Call): Done {
  const { carnet, session, chosen, text, host } = call;
  const { agent: review, n } = subjectOf(call);
  const threaded = threadText(call, review);
  if (threaded) return threaded;
  if (chosen?.role === 'discuss') return discuss(call, review, 'finding', n);
  const decision = findingDecision(call, review, n);
  const result = carnet.findings.decideAndClose(session, review.name, [decision]);
  const fixes = launchFixes(carnet, session, result, [decision], host);
  const waiting = result.outcome === 'pending';
  const served = runsAgents(carnet, session);
  // What leaves with the round; a dismissal or a deferral is settled at once.
  const held = served && waiting && ['sent', 'spawned', 'promoted'].includes(decision.decision);
  const target = review.target ? carnet.agents.get(session, review.target) : undefined;
  const to =
    served && decision.decision === 'sent' && target
      ? toAgent(target.name)
      : served && decision.decision === 'fixed'
        ? toSession
        : toServer;
  const choice = chosen?.label ?? text!;
  const delivered =
    served && decision.decision === 'sent' && !waiting && target
      ? findingsSentMessage(review.name, result.sent)
      : undefined;
  return {
    line: {
      to,
      agent: to.type === 'agent' ? target : review,
      text: replyText(
        choice,
        to.type === 'agent' ? to.name : to.type === 'session' ? SESSION_TARGET : review.name,
        held ? WITH_THE_OTHERS : undefined,
      ),
      sent: held
        ? null
        : (delivered ?? (to.type === 'session' ? (fixes.inMain ?? null) : served ? text : null)),
      open: to.type !== 'server' || held,
    },
    updated: waiting ? [] : settleRound(call, review),
    effects: [...result.effects, ...fixes.effects],
    contexts: [
      ...triagedContexts(result),
      ...discussionContexts(result.discussing),
      ...fixes.contexts,
    ],
    toSession: fixes.inMain ? [{ text: fixes.inMain, label: fixes.inMainLabel! }] : [],
  };
}

function applyReply(call: Call, agent: Agent): Done {
  const { carnet, chosen, text, item } = call;
  const entry = waitingApply(carnet, agent.id);
  if (!entry) throw gone(item.id);
  // A text alone sends the work back with it.
  const choice = (chosen?.id.slice(APPLY_OPTION.length) ?? 'send-back') as ApplyChoice;
  const back = choice === 'send-back';
  return {
    apply: { agent: agent.name, id: entry.id, choice, feedback: text },
    line: {
      to: back ? toAgent(agent.name) : toServer,
      agent,
      text: replyText(APPLY_LABELS[choice], agent.name),
      sent: back ? (text ?? null) : null,
      open: back,
    },
  };
}

// The plan goes back to its agent, to come back as a new version.
function splitReply({ carnet, session, host, chosen }: Call, agent: Agent): Done {
  const { split } = planChoice(carnet, session, agent, host);
  const words = splitMessage(split!.problems);
  const result = carnet.agents.modify(session, agent.name, words);
  return {
    line: {
      to: toAgent(agent.name),
      agent,
      text: replyText(chosen!.label, agent.name, RESUMING),
      sent: words,
      open: true,
    },
    effects: result.effects,
    contexts: [modifiedContext(result.agent, words)],
  };
}

const approvedVersion = (option: string) => Number(option.slice(option.lastIndexOf(':') + 1));

const promotedKind = (option: string) => /^next:promote:([^:]+)/.exec(option)?.[1];

// The server's own gesture: nothing is sent to the agent nor to the session.
function approveReply(call: Call, agent: Agent, option: string): Done {
  const { carnet, session, host } = call;
  const version = approvedVersion(option);
  const approval = carnet.plans.approve(session, agent.name, version, host);
  const notes = [
    ...approval.loops.map(loopLimitLine),
    ...approval.warnings.map(({ step, message }) => (step ? `${step}: ${message}` : message)),
    ...(approval.replaced.length ? [chainLeavesLine(approval.replaced)] : []),
  ];
  return {
    line: {
      to: toServer,
      agent,
      text: [planApprovedText(approval.steps), ...notes].join(' '),
    },
    contexts: [
      planApprovedContext(
        agent,
        approval.steps,
        carnet.jobs.require(session, agent.job!),
        // An amended plan has no new one: its job's still leads.
        jobLeader(carnet, session, agent.job!)?.name,
      ),
    ],
    ...(approval.leader ? { effects: [{ type: 'launch', agent: approval.leader }] } : {}),
  };
}

function agentReply(call: Call): Done {
  const { carnet, session, chosen, text, item, input, host } = call;
  const agent = carnet.agents.byId(Number(item.id.split(':')[1]));
  if (!agent) throw gone(item.id);
  if (item.options.some((option) => option.id.startsWith(APPLY_OPTION))) {
    return applyReply(call, agent);
  }
  const { name } = agent;
  if (chosen?.id.startsWith(APPROVE_OPTION)) return approveReply(call, agent, chosen.id);
  if (chosen?.id === SPLIT_OPTION) return splitReply(call, agent);
  if (chosen?.id === SPEC_OPTION) {
    carnet.specs.accept(session, name);
    return {
      line: { to: toServer, agent, text: replyText(chosen.label, name) },
      effects: [{ type: 'close', agent: agent.id }],
      contexts: [closedContext(carnet.agents.require(session, name))],
    };
  }
  if (chosen?.id === STEP_OPTION.accept) {
    const found = acceptableStep(carnet, session, agent)!;
    carnet.steps.accept(session, found.job, found.step);
    // The choice is the yes for the step it goes on to.
    carnet.steps.confirm(session, found.job, [found.next]);
    return { line: { to: toServer, agent, text: replyText(chosen.label, name) } };
  }
  const resumes = (effects: AgentEffect[], words: string): Done => ({
    line: {
      to: toAgent(name),
      agent,
      text: replyText(words, name, RESUMING),
      sent: words,
      open: true,
    },
    effects,
  });
  if (item.type === 'failed') {
    if (chosen?.id === FAILED_OPTION.close) {
      const closed = carnet.agents.drop(session, name);
      return {
        line: { to: toServer, agent, text: replyText(chosen.label, name) },
        effects: [{ type: 'close', agent: closed.id }],
        contexts: [closedContext(closed)],
      };
    }
    const words = text ?? retryMessage(turnFailure(carnet, agent)!.cause);
    const result = carnet.agents.modify(session, name, words);
    return {
      ...resumes(result.effects, text ?? chosen!.label),
      contexts: [modifiedContext(result.agent, words)],
    };
  }
  if (!chosen || (item.type === 'blocked' && chosen.id === 'next:resume' && text)) {
    if (item.type === 'blocked') {
      const step = carnet.agents.step(session, { name, step: 'answered', note: text });
      return { ...resumes(step.effects, text!), contexts: [modifiedContext(step.agent, text!)] };
    }
    const result = carnet.agents.modify(session, name, text!);
    return {
      ...resumes(result.effects, text!),
      contexts: [modifiedContext(result.agent, text!)],
    };
  }
  const next = nextOptions(carnet, session, agent).find(
    (entry) => nextOptionId(entry) === chosen.id,
  );
  if (!next) throw notOffered(item, chosen.label);
  const { label: _label, recommended: _recommended, round: _round, ...pick } = next;
  const given: NextPick = {
    ...pick,
    repo: input.fields?.repo,
    mission: input.fields?.mission,
  };
  const result = carnet.agents.next(session, name, given, input.fields?.text ?? text, host);
  if (result.server) {
    return {
      line: {
        to: toServer,
        agent,
        text: replyText(chosen.label, name),
        sent: null,
        open: true,
      },
      server: { agent: name, ...result.server },
    };
  }
  if (result.open === 'promote') throw new RucherError('INVALID_INPUT', result.done);
  const sent = result.toMain
    ? result.toMain
    : (result.effects.find((effect) => 'message' in effect) as { message?: string } | undefined)
        ?.message;
  const started = result.effects.some((effect) => effect.type !== 'close') || !!result.toMain;
  const lineText =
    next.type === 'apply'
      ? applyingText(chosen.label, name)
      : next.type === 'commit'
        ? committingText(chosen.label, name)
        : replyText(chosen.label, next.target ?? name);
  return {
    line: {
      to: result.toMain ? toSession : started ? toAgent(next.target ?? name) : toServer,
      agent: next.target ? (carnet.agents.get(session, next.target) ?? agent) : agent,
      text: lineText,
      sent: sent ?? (next.type === 'commit' ? commitMessage(name) : null),
      open: started,
    },
    effects: result.effects,
    contexts: result.contexts,
    toSession: result.toMain ? [{ text: result.toMain, label: result.toMainLabel! }] : [],
  };
}

function proposalReply(call: Call): Done {
  const { carnet, session, chosen, text, item, host } = call;
  const id = Number(item.id.split(':')[1]);
  const { fields } = carnet.launchProposals.requireReady(session, id);
  const { name } = fields!;
  const line = (words: string): LineSpec => ({ to: toServer, text: replyText(words, name) });
  if (!chosen) {
    const sent = proposalText(id, name, text!);
    return {
      line: { to: toSession, text: replyText(text!, SESSION_TARGET), sent, open: true },
      toSession: [{ text: sent, label: proposalLabel(id) }],
    };
  }
  if (chosen.id === 'edit') return { line: null };
  if (chosen.id === 'later') {
    const later = carnet.launchProposals.putOff(session, id);
    return { line: line(chosen.label), contexts: [proposalContext('later', later)] };
  }
  if (chosen.id === 'dismiss') {
    const dismissed = carnet.launchProposals.dismiss(session, id);
    return { line: line(chosen.label), contexts: [proposalContext('dismissed', dismissed)] };
  }
  const cold = fields!.mode === 'cold' || host.forkUnavailable !== null;
  const result = carnet.agents.create(session, {
    proposal: id,
    name,
    cold: cold || undefined,
    fork: !cold && fields!.mode === 'fork' ? true : undefined,
    models: host.models,
    forkUnavailable: host.forkUnavailable,
    noFork:
      host.forkUnavailable !== null && fields!.mode !== 'cold'
        ? { reason: host.forkUnavailable, asked: fields!.mode }
        : undefined,
  });
  return {
    line: { ...line(chosen.label), agent: result.agent, to: toAgent(name), open: true },
    effects: result.effects,
    contexts: [launchedContext(result.agent, result.cold, result.preset?.name)],
  };
}

// The gestures on the steps of an approved plan.
function stepReply({ carnet, session, item, chosen }: Call): Done {
  const [, job, ...rest] = item.id.split(':');
  const number = Number(job);
  if (chosen!.id === STEP_OPTION.start) carnet.steps.restart(session, number, rest.join(':'));
  else if (chosen!.id === STEP_OPTION.skip) carnet.steps.skip(session, number, rest.join(':'));
  else if (chosen!.id === RESUME_OPTION) carnet.steps.hold(session, number, false);
  else {
    const { confirm } = jobSchedule(carnet, session, number)!;
    carnet.steps.confirm(session, number, confirm!.steps);
  }
  return { line: { to: toServer, text: chosen!.label } };
}

// What holds the verify, settled as the user says: nothing is sent to anyone for it.
function verifyReply({ carnet, session, item, chosen }: Call): Done {
  const [, job, step] = item.id.split(':');
  const held = heldVerifies(carnet, session, Number(job)).find((one) => one.step === step);
  if (!held) throw gone(item.id);
  const decision = chosen!.id === VERIFY_OPTION.ignored ? 'ignored' : 'fixed';
  const reason = decision === 'ignored' ? DISMISSED_REASON : undefined;
  const result = carnet.findings.decideAndClose(
    session,
    held.agent.name,
    held.findings.map((n) => ({ n, decision, ...(reason ? { reason } : {}) })),
    true,
  );
  return {
    line: {
      to: toServer,
      agent: held.agent,
      text: replyText(chosen!.label, held.agent.name),
    },
    effects: result.effects,
    contexts: triagedContexts(result),
  };
}

function leadReply({ carnet, session, item, chosen }: Call): Done {
  const job = Number(item.id.split(':')[1]);
  const old = jobLeader(carnet, session, job)!;
  const replace = chosen!.id === LEAD_OPTION.replace;
  carnet.agents.drop(session, old.name, chosen!.label);
  const effects: AgentEffect[] = [{ type: 'close', agent: old.id }];
  if (replace) {
    const brief = old.mission ?? undefined;
    const lead = startLeader(carnet, session, job, undefined, brief);
    effects.push({ type: 'launch', agent: lead.id });
  }
  return {
    line: { to: toServer, text: replace ? LEAD_REPLY.replace : LEAD_REPLY.session },
    effects,
  };
}

function heldReply({ carnet, session, item, chosen }: Call): Done {
  const run = chosen!.id === HELD_OPTION.run;
  const held = answerHeld(carnet, session, Number(item.id.split(':')[1]), run);
  if (!run) passUpRefused(carnet, session, held);
  return {
    line: { to: toServer, text: chosen!.label },
    ...(run ? { held } : {}),
  };
}

function limitReply({ carnet, item, chosen }: Call): Done {
  carnet.tokenLimits.choose(Number(item.id.split(':')[1]), chosen!.id.split(':')[1]!);
  return { line: { to: toServer, text: chosen!.label } };
}

function raiseReply({ carnet, item, chosen }: Call): Done {
  const accepted = chosen!.id === RAISE_OPTION.accept;
  if (accepted) {
    const computed = computedLimit(carnet.machineSize());
    raisePoints(carnet.env, carnet.raiseProposals.last()!, computed);
  }
  carnet.raiseProposals.answer(Number(item.id.split(':')[1]), accepted ? 'accepted' : 'refused');
  return { line: { to: toServer, text: chosen!.label } };
}

function handle(call: Call): Done {
  if (call.item.id.startsWith('raise:')) return raiseReply(call);
  if (call.item.id.startsWith('limit:')) return limitReply(call);
  if (call.item.id.startsWith('gesture:')) return heldReply(call);
  if (call.item.id.startsWith('lead:')) return leadReply(call);
  if (call.item.id.startsWith('verify:')) return verifyReply(call);
  if (/^(step|wave|job):/.test(call.item.id)) return stepReply(call);
  switch (call.item.type) {
    case 'permission':
    case 'session-question':
      return permissionReply(call);
    case 'question':
      return answerReply(call);
    case 'finding':
      return findingReply(call);
    case 'proposal':
      return proposalReply(call);
    default:
      return agentReply(call);
  }
}

/**
 * Answers one waiting item with the gesture it calls for. What only the process running the
 * session can do is handed back.
 */
export function reply(
  carnet: Carnet,
  session: string,
  input: ReplyInput,
  host: ReplyHost,
): ReplyOutcome {
  const { items, aside } = pendingList(carnet, session, host.permissions, host, host.acting);
  const served = runsAgents(carnet, session);
  const item = [...items, ...aside].find((entry) => entry.id === input.item);
  if (!item) throw gone(input.item);
  const chosen =
    input.option === undefined
      ? undefined
      : item.options.find((entry) => entry.id === input.option);
  const refuse = (what: string) =>
    served ? notOffered(item, what) : notServed(carnet, session, item, what);
  if (input.option !== undefined && !chosen) {
    const approves = input.option.startsWith(APPROVE_OPTION);
    // Approved at the version it shows, the plan has nothing left to approve.
    if (approves && item.version !== undefined) {
      if (approvedVersion(input.option) !== item.version) {
        throw new RucherError(
          'PLAN_CHANGED',
          `The plan changed: it is now at version ${item.version}`,
        );
      }
      if (item.options.some((entry) => entry.id.startsWith(APPROVE_OPTION))) {
        throw destinationMoved();
      }
    }
    const kind = promotedKind(input.option);
    if (kind && item.options.some((entry) => promotedKind(entry.id) === kind)) {
      throw destinationMoved();
    }
    throw refuse(`option ${input.option}`);
  }
  if (chosen?.unavailable) {
    const kind = promotedKind(chosen.id);
    if (kind) refuseWithoutRepo(carnet, carnet.kindDefinition(kind));
    throw refuse(chosen.label);
  }
  const text = input.text?.trim() || undefined;
  if (!chosen && text !== undefined && item.freeText === null) throw refuse('text');
  if (!chosen && text === undefined && !(input.answers && item.type === 'session-question')) {
    throw new RucherError('INVALID_INPUT', 'A reply takes an option, a text or answers');
  }
  const done = handle({ carnet, session, item, chosen, text, input, host });
  if (done.line?.agent) supersedeFailure(carnet, done.line.agent.id);
  const line = done.line
    ? carnet.replies.add(session, {
        item: item.id,
        job: done.line.agent?.job ?? item.job?.id ?? null,
        agentId: done.line.agent?.id ?? null,
        to: done.line.to,
        text: done.line.text,
        sent: done.line.sent ?? null,
        state: done.line.open && served ? 'sent' : 'done',
      })
    : null;
  return {
    line,
    updated: done.updated ?? [],
    items,
    thread: done.thread,
    effects: served ? (done.effects ?? []) : [],
    contexts: done.contexts ?? [],
    toSession: done.toSession ?? [],
    toThread: done.toThread,
    permission: done.permission,
    apply: done.apply,
    server: done.server,
    held: done.held,
  };
}

/** The line of a choice, once carried out: what it wrote, or that it is blocked again. */
export function settleApplyReply(
  carnet: Carnet,
  line: StoredReplyLine,
  choice: ApplyChoice,
  entry: ApplyEntry,
): StoredReplyLine {
  const changed = carnet.replies.update(line.id, {
    text: applyOutcome(APPLY_LABELS[choice], entry),
    ...(entry.state === 'blocked' ? { state: 'failed' } : {}),
  });
  return changed ?? line;
}

/** The open lines of a session whose round has left, or whose agent handed in, stopped or failed. */
export function settleReplies(carnet: Carnet, session: string): StoredReplyLine[] {
  return carnet.replies
    .list(session)
    .filter((line) => line.state === 'sent' && line.agentId !== null)
    .flatMap((open) => {
      const line = isHeld(open) ? released(carnet, session, open) : open;
      const agent = line && carnet.agents.byId(line.agentId!);
      if (!agent) return [];
      // From its last writing: a line held for its round is rewritten when it leaves.
      const since = agent.statusSince > line.updatedAt;
      const state =
        (agent.status === 'blocked' && since) || (agent.status === 'running' && didNot(agent))
          ? 'failed'
          : agent.status === 'closed' || (agent.status !== 'running' && since)
            ? 'done'
            : undefined;
      if (state) return carnet.replies.update(line.id, { state }) ?? [];
      return line.text === open.text && line.sent === open.sent ? [] : [line];
    });
}

export interface DirectLine {
  // The question of the agent it is about, by its number.
  question?: number | undefined;
  thread?: boolean | undefined;
  // It answered that question, leaving this many open.
  left?: number | undefined;
  // A gesture: the line records it, and nothing is sent to the agent.
  gesture?: boolean | undefined;
}

/** The line of words the supervisor sends an agent outside the waiting list. */
export function directLine(
  carnet: Carnet,
  session: string,
  name: string,
  text: string,
  { question, thread, left, gesture }: DirectLine = {},
): StoredReplyLine {
  const agent = carnet.agents.require(session, name);
  if (!gesture) supersedeFailure(carnet, agent.id);
  return carnet.replies.add(session, {
    item: question === undefined ? undefined : `question:${agent.id}:${question}`,
    job: agent.job,
    agentId: agent.id,
    to: toAgent(name),
    text: replyText(
      text,
      name,
      thread ? IN_THREAD : left === undefined ? undefined : answerEffect(left),
    ),
    sent: gesture ? null : text,
    state: gesture || left !== undefined ? 'done' : 'sent',
  });
}

// The question is the agent's wording, unlike what answered it.
export interface SupervisorWords {
  sent: string;
  question?: string | undefined;
}

/**
 * What the supervisor sent an agent since it last handed in, marking the newest line as one the
 * agent handed to the session.
 */
export function passedOn(
  carnet: Carnet,
  session: string,
  name: string,
): { line: string; replies: SupervisorWords[] } {
  const agent = carnet.agents.require(session, name);
  const lines = carnet.replies
    .list(session)
    .filter(
      (entry): entry is StoredReplyLine & { sent: string } =>
        entry.agentId === agent.id &&
        entry.to.name === agent.name &&
        !!entry.sent &&
        entry.state !== 'failed' &&
        (agent.doneAt === null || entry.at >= agent.doneAt || entry.state === 'sent'),
    );
  const newest = lines.at(-1);
  if (!newest) {
    throw new RucherError(
      'INVALID_INPUT',
      `The supervisor sent ${name} no reply to pass on: put it in your report instead`,
    );
  }
  const questions = carnet.questions.list(session, agent.name);
  const replies = lines.map(({ item, sent }) => {
    const n = Number(/^question:\d+:(\d+)$/.exec(item ?? '')?.[1]);
    return { sent, question: questions.find((entry) => entry.n === n)?.text };
  });
  return { line: newest.id, replies };
}

/** The line of an apply or a commit, once the server took it. */
export function settleServerReply(
  carnet: Carnet,
  line: StoredReplyLine,
  text: string,
): StoredReplyLine {
  return carnet.replies.update(line.id, { text, state: 'done' }) ?? line;
}
