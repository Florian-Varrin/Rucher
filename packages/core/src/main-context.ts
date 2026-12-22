import type { Agent, Discussion, EnqueueMainContextInput, MainContextVia } from '@rucher/carnet';
import {
  type AnsweredLine,
  type ClosedLine,
  type DiscussionLine,
  type EndedLine,
  type InjectedLine,
  type LaunchedLine,
  type ModifiedLine,
  type PromotedLine,
  type TriagedLine,
  renderMainContext,
} from '@rucher/render';
import type { AnswerResult } from './actions/agents.ts';
import type { DecideResult } from './actions/findings.ts';
import type { InjectResult } from './actions/report.ts';
import { type AgentRuntime, runsAgents } from './agent-runtime.ts';
import type { Carnet } from './carnet.ts';

// What reached the server's main without it (spec §9.5). Only a client's or the server's own
// events are queued: what the main did itself, its tool's answer already told it.

export function launchedContext(agent: Agent, cold: boolean): EnqueueMainContextInput {
  const data: LaunchedLine = {
    name: agent.name,
    kind: agent.kind,
    mode: cold ? 'cold' : 'fork',
    task: agent.task,
  };
  return { kind: 'agent.launched', agentId: agent.id, data };
}

export function endedContext(carnet: Carnet, agent: Agent): EnqueueMainContextInput {
  const questions = carnet.questions.list(agent.session, agent.name, true).length;
  const findings = carnet.findings.list(agent.session, agent.name, 'open');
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
    ...(agent.recommendedThen ? { recommendedThen: agent.recommendedThen.then } : {}),
    ...(agent.blockedCause ? { blockedCause: agent.blockedCause } : {}),
  };
  return { kind: 'agent.ended', agentId: agent.id, data };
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
    kind: agent.kind,
    mode: cold ? 'cold' : 'fork',
    ...(replaced ? { replaced } : {}),
  };
  return { kind: 'agent.promoted', agentId: agent.id, data };
}

export function modifiedContext(agent: Agent, text: string): EnqueueMainContextInput {
  const data: ModifiedLine = { name: agent.name, text };
  return { kind: 'agent.modified', agentId: agent.id, data };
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
export function answeredContexts(result: AnswerResult): EnqueueMainContextInput[] {
  if (result.answered === 0 && result.later === 0) return [];
  const data: AnsweredLine = {
    name: result.agent.name,
    answered: result.answered,
    later: result.later,
    open: result.open,
    status: result.status,
  };
  return [{ kind: 'questions.answered', agentId: result.agent.id, data }];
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
const EVENT_VIA = { message: 'prompt', tool: 'tool-result', compaction: 'compaction' } as const;

export interface MainContextDelivery {
  ids: number[];
  text: string;
  lines: string[];
  via: (typeof EVENT_VIA)[MainContextVia];
  at: string;
}

/**
 * The session's pending lines as the block the main reads, marked delivered once built: a line
 * leaves the queue once, whatever the route.
 */
export function takeMainContext(
  carnet: Carnet,
  session: string,
  via: MainContextVia,
): MainContextDelivery | undefined {
  const pending = carnet.mainContext.pending(session);
  if (pending.length === 0) return undefined;
  const built = renderMainContext(pending);
  const marked = carnet.mainContext.deliver(
    session,
    via,
    pending.map((item) => item.id),
  );
  if (marked.length === 0) return undefined;
  const { text, lines } = marked.length === pending.length ? built : renderMainContext(marked);
  const ids = marked.map((item) => item.id);
  return { ids, text, lines, via: EVENT_VIA[via], at: marked[0]!.deliveredAt! };
}
