import { harnessDialect } from '@rucher/render';
import {
  type Agent,
  DISCUSS,
  type Discussion,
  type EnqueueMainContextInput,
  type Job,
  type LaunchProposal,
  type MainContextItem,
  type MainContextVia,
  kindWord,
} from '@rucher/carnet';
import { LATER } from '@rucher/protocol';
import {
  type AnsweredLine,
  type JobAnsweredLine,
  type ClosedLine,
  type DiscussionLine,
  type EndedLine,
  type FailedLine,
  type InjectedLine,
  isNeverDropped,
  type JobRenamedLine,
  type MessagedLine,
  type PausedLine,
  type ReplacedLine,
  type SensorLine,
  type StepLine,
  type WaitingLine,
  type PutOffLine,
  type ResumedLine,
  type UnresumedLine,
  type Waiter,
  type LaunchedLine,
  type ModifiedLine,
  type PromotedLine,
  type AppliedLine,
  type PlanApprovedLine,
  type PlanEditedLine,
  type ProposalLine,
  type TriagedLine,
  renderMainContext,
} from '@rucher/render';
import type { AnswerResult } from './actions/agents.ts';
import type { DecideResult } from './actions/findings.ts';
import type { InjectResult } from './actions/report.ts';
import { type AgentRuntime, runsAgents } from './agent-runtime.ts';
import type { Carnet } from './carnet.ts';
import { asksUser, jobOwner } from './gestures.ts';
import { dropMerged, noteJobs } from './job-context.ts';
import { ledJob } from './orchestrator.ts';
import { pendingItems } from './pending.ts';
import { recommendedThenOf } from './plan-choice.ts';
import { queueSpecNews } from './spec-news.ts';

// What reached the server's main without it (spec §9.5). Only a client's or the server's own
// events are queued: what the main did itself, its tool's answer already told it.

export function launchedContext(
  agent: Agent,
  cold: boolean,
  preset?: string,
): EnqueueMainContextInput {
  const data: LaunchedLine = {
    name: agent.name,
    kind: kindWord(agent),
    mode: cold ? 'cold' : 'fork',
    task: agent.task,
    ...(preset ? { preset } : {}),
  };
  return { kind: 'agent.launched', agentId: agent.id, data };
}

export function endedContext(carnet: Carnet, agent: Agent): EnqueueMainContextInput {
  const questions = carnet.questions.list(agent.session, agent.name, true).length;
  const findings = carnet.findings.list(agent.session, agent.name, 'open');
  // An agent that set itself blocked left its reason in its note.
  const cause =
    agent.blockedCause ??
    (agent.status === 'blocked'
      ? (agent.note ?? (agent.blockedOn && `waits on ${agent.blockedOn}`))
      : null);
  const then = recommendedThenOf(carnet, agent);
  const data: EndedLine = {
    name: agent.name,
    status: agent.status,
    produced: [...(agent.produced ?? [])],
    ...(questions ? { questions } : {}),
    ...(findings.length > 0
      ? {
          findings: findings.length,
          blocking: findings.filter((finding) => finding.severity === 'blocking').length,
        }
      : {}),
    ...(then ? { recommendedThen: then.then } : {}),
    ...(cause ? { blockedCause: cause } : {}),
  };
  return { kind: 'agent.ended', agentId: agent.id, data };
}

export function failedContext(agent: Agent, cause: string, turn = false): EnqueueMainContextInput {
  const data: FailedLine = { name: agent.name, cause, ...(turn ? { turn } : {}) };
  return { kind: 'agent.failed', agentId: agent.id, data };
}

export function resumedContext(agent: Agent): EnqueueMainContextInput {
  const data: ResumedLine = { name: agent.name };
  return { kind: 'agent.resumed', agentId: agent.id, data };
}

export function unresumedContext(agent: Agent, reason: string): EnqueueMainContextInput {
  const data: UnresumedLine = { name: agent.name, reason };
  return { kind: 'agent.unresumed', agentId: agent.id, data };
}

export function waitingContext(agent: Agent, reason: string): EnqueueMainContextInput {
  const data: WaitingLine = { name: agent.name, reason };
  return { kind: 'agent.waiting', agentId: agent.id, data };
}

/** `resumes`: it goes on by itself; else only what it left running ended. */
export function pausedContext(
  agent: Agent,
  reason: string,
  resumes: boolean,
  halted = false,
): EnqueueMainContextInput {
  const data: PausedLine = { name: agent.name, reason, resumes, ...(halted ? { halted } : {}) };
  return { kind: 'agent.paused', agentId: agent.id, data };
}

export function replacedContext(agent: Agent, by: string, model: string): EnqueueMainContextInput {
  const data: ReplacedLine = { name: agent.name, by, model };
  return { kind: 'agent.replaced', agentId: agent.id, data };
}

export function sensorContext(
  sensor: string,
  config: string,
  advice?: string,
): EnqueueMainContextInput {
  const data: SensorLine = { sensor, config, ...(advice ? { advice } : {}) };
  return { kind: 'machine.sensor', data };
}

export function applyContext(agentId: number, data: AppliedLine): EnqueueMainContextInput {
  return { kind: 'apply.moved', agentId, data };
}

export function planEditedContext(agent: Agent, version: number): EnqueueMainContextInput {
  const data: PlanEditedLine = { name: agent.name, version };
  return { kind: 'plan.edited', agentId: agent.id, data };
}

export function planApprovedContext(
  agent: Agent,
  steps: number,
  job: { id: number; title: string },
  lead: string | undefined,
): EnqueueMainContextInput {
  const data: PlanApprovedLine = {
    name: agent.name,
    steps,
    job: job.id,
    title: job.title,
    ...(lead ? { lead } : {}),
  };
  return { kind: 'plan.approved', agentId: agent.id, data };
}

export function injectedContext(result: InjectResult): EnqueueMainContextInput {
  const data: InjectedLine = { name: result.agent.name, part: result.part, text: result.text };
  return { kind: 'agent.injected', agentId: result.agent.id, data };
}

export function promotedContext(
  agent: Agent,
  cold: boolean,
  replaced?: string,
): EnqueueMainContextInput {
  const data: PromotedLine = {
    name: agent.name,
    kind: kindWord(agent),
    mode: cold ? 'cold' : 'fork',
    ...(replaced ? { replaced } : {}),
  };
  return { kind: 'agent.promoted', agentId: agent.id, data };
}

export function modifiedContext(agent: Agent, text: string): EnqueueMainContextInput {
  const data: ModifiedLine = { name: agent.name, text };
  return { kind: 'agent.modified', agentId: agent.id, data };
}

export function messagedContext(agent: Agent, text: string): EnqueueMainContextInput {
  const data: MessagedLine = { name: agent.name, text };
  return { kind: 'agent.messaged', agentId: agent.id, data };
}

export function jobRenamedContext({ id, title }: Job, from: string): EnqueueMainContextInput {
  const data: JobRenamedLine = { job: id, from, title };
  return { kind: 'job.renamed', data };
}

export function laterContext(agent: Agent): EnqueueMainContextInput {
  const data: PutOffLine = { name: agent.name };
  return { kind: 'agent.later', agentId: agent.id, data };
}

export function proposalContext(
  gesture: 'dismissed' | 'later',
  { id, fields }: LaunchProposal,
): EnqueueMainContextInput {
  const data: ProposalLine = { proposal: id, agent: fields?.name };
  return { kind: `launch.${gesture}`, data };
}

export function discussionContexts(discussions: readonly Discussion[]): EnqueueMainContextInput[] {
  return discussions.map((discussion) => {
    const data: DiscussionLine = {
      name: discussion.agent,
      item: discussion.item,
      n: discussion.n,
      total: discussion.total,
    };
    return { kind: 'discussion.opened', agentId: discussion.agentId, data };
  });
}

// A call that only opened discussions or put nothing in leaves no line: its discussions tell it.
export function answeredContexts(
  result: AnswerResult,
  given: readonly { n: number; answer: string }[] = [],
): EnqueueMainContextInput[] {
  const answers = given.filter(
    ({ answer }) => ![LATER, DISCUSS].includes(answer.trim().toLowerCase()),
  );
  if (result.answered === 0 && result.later === 0) return [];
  const data: AnsweredLine = {
    name: result.agent.name,
    answered: result.answered,
    later: result.later,
    open: result.open,
    status: result.status && result.agent.status === 'running' ? 'back to work' : result.status,
    ...(answers.length > 0 ? { answers: answers.map(({ n, answer }) => ({ n, answer })) } : {}),
  };
  return [{ kind: 'questions.answered', agentId: result.agent.id, data }];
}

/** The same answers for the session, when an orchestrator reads them in its place. */
export function jobAnsweredContexts(
  carnet: Carnet,
  { agent }: AnswerResult,
  contexts: readonly EnqueueMainContextInput[],
): EnqueueMainContextInput[] {
  const { session, job } = agent;
  if (job === null || carnet.jobs.require(session, job).owner !== 'orchestrator') return [];
  return contexts.map(({ data }) => ({
    kind: 'job.answered',
    data: { ...(data as AnsweredLine), job } satisfies JobAnsweredLine,
  }));
}

export function closedContext(agent: Agent, reason?: string): EnqueueMainContextInput {
  const data: ClosedLine = { name: agent.name, ...(reason ? { reason } : {}) };
  return { kind: 'agent.closed', agentId: agent.id, data };
}

export function triagedContexts(result: DecideResult): EnqueueMainContextInput[] {
  if (result.decided === 0 && result.outcome === 'pending') return [];
  const data: TriagedLine = {
    name: result.agent.name,
    decided: result.decided,
    toDecide: result.toDecide,
    toRoute: result.toRoute,
    deferred: result.deferred,
    outcome: result.outcome,
    ...(result.applies ? { applies: true } : {}),
    sent: result.sent.length,
    ...(result.note ? { note: result.note } : {}),
    ...(result.agent.target ? { target: result.agent.target } : {}),
    ...(result.round ? { round: result.round } : {}),
  };
  return [{ kind: 'findings.triaged', agentId: result.agent.id, data }];
}

/** Queues a client's gesture for the main of a session the server runs; actor names the client. */
export function queueForMain(
  runtime: AgentRuntime,
  carnet: Carnet,
  session: string,
  inputs: readonly EnqueueMainContextInput[],
  actor: string,
): void {
  if (!runsAgents(carnet, session)) return;
  for (const input of inputs) runtime.enqueueMain(session, { ...input, actor });
}

// The protocol's names for how a delivery reached the main.
// How a line reaches the session's main.
export type SessionVia = Exclude<MainContextVia, 'lead'>;

const EVENT_VIA = { message: 'prompt', tool: 'tool-result', compaction: 'compaction' } as const;

export interface MainContextDelivery {
  ids: number[];
  text: string;
  lines: string[];
  via: (typeof EVENT_VIA)[SessionVia];
  at: string;
  // What each row is read as, and the reply or agent line it belongs to.
  read: { id: number; line: string | null; text: string }[];
}

// A line that says an agent is down is not told once it runs again, unless a later one says how.
function dropOutdated(carnet: Carnet, session: string): void {
  const pending = carnet.mainContext.pending(session);
  for (const { id, kind, agentId } of pending) {
    if (kind !== 'agent.down' && kind !== 'agent.unresumed') continue;
    if (agentId === null || carnet.agents.byId(agentId)?.stopped?.kind === 'down') continue;
    const explained = pending.some(
      (later) =>
        later.id > id &&
        later.agentId === agentId &&
        (later.kind === 'agent.resumed' || later.kind === 'agent.closed'),
    );
    if (!explained) carnet.mainContext.drop(session, id);
  }
}

function stepExpected(carnet: Carnet, session: string, { job, step }: StepLine) {
  const id = `step:${job}:${step}`;
  const item = pendingItems(carnet, session, []).find((one) => one.id === id);
  return item?.expected?.who === 'owner' ? jobOwner(carnet, session, job!) : undefined;
}

// What an owner is to judge waits on it, not on the human.
export function waiterOf(carnet: Carnet): (item: MainContextItem) => Waiter {
  return ({ session, kind, agentId, data }) => {
    const agent = agentId === null ? undefined : carnet.agents.byId(agentId);
    const expected =
      kind === 'step.blocked'
        ? stepExpected(carnet, session, data as StepLine)
        : agent && (carnet.status.agent(agent).expected ?? carnet.failedExpected(agent));
    if (!expected) {
      const asks =
        !!agent &&
        agent.status !== 'closed' &&
        runsAgents(carnet, session) &&
        asksUser(carnet, session, agent);
      return asks ? 'answer' : 'human';
    }
    return expected === 'session' ? 'you' : 'orchestrator';
  };
}

// What the lines already waiting leave of a hook's context.
function hookRoom(carnet: Carnet, session: string): number {
  const pending = carnet.mainContext.pending(session);
  const { hookContextLimit } = harnessDialect(carnet.sessions.get(session)?.harness);
  return hookContextLimit - renderMainContext(pending).text.length;
}

/**
 * The session's pending lines as the block the main reads, marked delivered once built: a line
 * leaves the queue once, whatever the route.
 */
export function takeMainContext(
  carnet: Carnet,
  session: string,
  via: SessionVia,
): MainContextDelivery | undefined {
  noteJobs(carnet, session);
  dropOutdated(carnet, session);
  dropMerged(carnet, session);
  // After a compaction the whole map is given anew.
  if (via !== 'compaction') {
    queueSpecNews(carnet, session, via === 'tool' ? hookRoom(carnet, session) : undefined);
  }
  const pending = carnet.mainContext
    .pending(session)
    .filter((item) => ledJob(carnet, session, item) === undefined);
  if (pending.length === 0) return undefined;
  const waiter = waiterOf(carnet);
  const built = renderMainContext(pending, undefined, waiter);
  const due = pending.filter((item) => built.items.has(item.id) || !isNeverDropped(item.kind));
  const marked = carnet.mainContext.deliver(
    session,
    via,
    due.map((item) => item.id),
  );
  if (marked.length === 0) return undefined;
  const { text, lines, items } =
    marked.length === pending.length ? built : renderMainContext(marked, undefined, waiter);
  const read = marked.flatMap(({ id, line }) => {
    const told = items.get(id);
    return told === undefined ? [] : [{ id, line, text: told }];
  });
  const ids = marked.map((item) => item.id);
  return { ids, text, lines, read, via: EVENT_VIA[via], at: marked[0]!.deliveredAt! };
}

/** Keeps what the model read and returns it by line. */
export function confirmMainContext(
  carnet: Carnet,
  session: string,
  { read, at }: MainContextDelivery,
): { id: string; text: string; at: string }[] {
  const lines = new Map<string, Set<string>>();
  for (const { id, line, text } of read) {
    carnet.mainContext.setText(session, id, text);
    if (line === null) continue;
    lines.set(line, (lines.get(line) ?? new Set()).add(text));
  }
  return [...lines].map(([id, texts]) => ({ id, text: [...texts].join('\n'), at }));
}

/** What the session read about each reply or agent line, by line id. */
export function receivedLines(
  carnet: Carnet,
  session: string,
  limit: number,
): Map<string, { at: string; text: string }> {
  const rows = carnet.mainContext.list(session, { delivered: true, limit });
  const lines = new Map<string, { at: string; texts: Set<string> }>();
  for (const { line, text, deliveredAt } of rows.toReversed()) {
    if (line === null || text === null) continue;
    const known = lines.get(line)?.texts ?? new Set<string>();
    lines.set(line, { at: deliveredAt!, texts: known.add(text) });
  }
  return new Map(
    [...lines].map(([id, { at, texts }]) => [id, { at, text: [...texts].join('\n') }]),
  );
}
