import {
  type Agent,
  DISCUSS,
  type Discussion,
  type DiscussionItem,
  statusWhenDone,
} from '@rucher/carnet';
import {
  type DiscussionSettlement,
  type FindingDecision,
  LATER,
  RucherError,
  type Thread,
} from '@rucher/protocol';
import { renderThreadMessage, renderThreadOpening } from '@rucher/render';
import type { Carnet } from '../carnet.ts';
import type { TriageInput } from './findings.ts';

// An agent with an open discussion is discussing, unless it is at work; once the last one settles,
// it waits again on the gesture its open items call for.
export function syncDiscussionStatus(carnet: Carnet, agentId: number): Agent | undefined {
  const agent = carnet.agents.byId(agentId);
  if (!agent || agent.status === 'closed') return agent;
  const discussing = carnet.discussions.openOf(agentId).length > 0;
  if (agent.status === 'running') return agent;
  if (discussing && agent.status !== 'discussing') {
    carnet.agents.moveStatus(agentId, 'discussing', agent.note);
  } else if (!discussing && agent.status === 'discussing') {
    const questions = carnet.questions.list(agent.session, agent.name, true).length > 0;
    carnet.agents.moveStatus(agentId, statusWhenDone(agent, questions), agent.note);
  } else {
    return agent;
  }
  return carnet.agents.byId(agentId);
}

function openAgentOf(carnet: Carnet, session: string, name: string): Agent {
  const agent = carnet.agents.get(session, name);
  if (!agent) throw new RucherError('AGENT_NOT_FOUND', `No agent "${name}" in this session`);
  return agent;
}

function openThreadOf(
  carnet: Carnet,
  agent: Agent,
  item: DiscussionItem,
  n: number,
): Discussion | undefined {
  return carnet.discussions
    .openOf(agent.id)
    .find((discussion) => discussion.item === item && discussion.n === n);
}

/**
 * The same effect as discuss in a decision or an answer; an item already under discussion keeps
 * its thread.
 */
export function openThread(
  carnet: Carnet,
  session: string,
  name: string,
  item: DiscussionItem,
  n: number,
): { discussion: Discussion; opened: boolean } {
  const agent = openAgentOf(carnet, session, name);
  const existing = openThreadOf(carnet, agent, item, n);
  if (existing) return { discussion: existing, opened: false };
  if (item === 'finding') carnet.findings.decideAndClose(session, name, [{ n, decision: DISCUSS }]);
  else carnet.agents.answer(session, name, [{ n, answer: DISCUSS }]);
  const discussion = openThreadOf(carnet, agent, item, n);
  if (!discussion) {
    throw new RucherError('DISCUSSION_NOT_FOUND', `${name} has no ${item} ${n} to discuss`);
  }
  return { discussion, opened: true };
}

export function listThreads(carnet: Carnet, session: string, name?: string): Discussion[] {
  if (name === undefined) return carnet.discussions.inSession(session);
  return carnet.discussions.openOf(openAgentOf(carnet, session, name).id);
}

/** A thread of the session, settled or not, with the agent it talks to. */
export function findThread(
  carnet: Carnet,
  session: string,
  id: number,
): { discussion: Discussion; agent: Agent } {
  const discussion = carnet.discussions.byId(id);
  const agent = discussion && carnet.agents.byId(discussion.agentId);
  if (!discussion || !agent || agent.session !== session) {
    throw new RucherError('DISCUSSION_NOT_FOUND', `No thread ${id} in this session`);
  }
  return { discussion, agent };
}

/**
 * The open thread of a session: a settled one, or one of a closed agent, has nothing to
 * discuss.
 */
export function requireThread(
  carnet: Carnet,
  session: string,
  id: number,
): { discussion: Discussion; agent: Agent } {
  const thread = findThread(carnet, session, id);
  if (thread.discussion.settledAt !== null || thread.agent.status === 'closed') {
    throw new RucherError('DISCUSSION_NOT_FOUND', `Thread ${id} is settled: nothing to discuss`);
  }
  return thread;
}

/** The answer or the decision that settles an open thread's item. */
export function settlementOf(
  carnet: Carnet,
  session: string,
  id: number,
  settle: DiscussionSettlement,
): { agent: string } & (
  | { item: 'question'; answer: { n: number; answer: string } }
  | { item: 'finding'; decision: TriageInput }
) {
  const { discussion } = requireThread(carnet, session, id);
  const { agent, item, n } = discussion;
  const proposal = settle === 'accept' ? discussion.proposal : null;
  if (settle === 'accept' && !proposal) {
    throw new RucherError('INVALID_PROPOSAL', `${agent} has proposed nothing on ${item} ${n}`);
  }
  if (item === 'question') {
    const answer = proposal && 'answer' in proposal ? proposal.answer : LATER;
    return { agent, item, answer: { n, answer } };
  }
  const decision: TriageInput =
    proposal && 'decision' in proposal ? { n, ...proposal } : { n, decision: 'deferred' };
  return { agent, item, decision };
}

export function threadView(discussion: Discussion): Thread {
  return {
    id: discussion.id,
    agent: discussion.agent,
    item: discussion.item,
    n: discussion.n,
    total: discussion.total,
    openedAt: discussion.openedAt,
    proposal: discussion.proposal,
  };
}

export interface ProposalInput {
  item: DiscussionItem;
  n: number;
  answer?: string | undefined;
  decision?: FindingDecision | undefined;
  reason?: string | undefined;
}

/**
 * What the agent proposes in a thread; the supervisor confirms it through an answer or a
 * decision.
 */
export function proposeOutcome(
  carnet: Carnet,
  session: string,
  name: string,
  input: ProposalInput,
): Discussion {
  const agent = openAgentOf(carnet, session, name);
  const discussion = openThreadOf(carnet, agent, input.item, input.n);
  if (!discussion) {
    throw new RucherError(
      'DISCUSSION_NOT_FOUND',
      `${name} has no ${input.item} ${input.n} under discussion`,
    );
  }
  const answer = input.answer?.trim();
  if (input.item === 'question') {
    if (!answer || input.decision !== undefined || input.reason !== undefined) {
      throw new RucherError('INVALID_PROPOSAL', 'A question takes an answer, nothing else');
    }
    carnet.discussions.propose(discussion.id, { answer });
  } else {
    if (input.decision === undefined || answer !== undefined) {
      throw new RucherError('INVALID_PROPOSAL', 'A finding takes a decision and its reason');
    }
    const reason = input.reason?.trim();
    if (input.decision === 'ignored' && !reason) {
      throw new RucherError('REASON_REQUIRED', 'Ignoring a finding needs a reason');
    }
    carnet.discussions.propose(discussion.id, {
      decision: input.decision,
      ...(reason ? { reason } : {}),
    });
  }
  return carnet.discussions.byId(discussion.id) ?? discussion;
}

/** What reaches the agent for a message of the supervisor: the first one also opens the thread. */
export function threadMessage(carnet: Carnet, discussion: Discussion, text: string): string {
  if (discussion.startedAtRef !== null) return renderThreadMessage(discussion, text);
  const { agent, item, n } = discussion;
  const session = carnet.agents.byId(discussion.agentId)?.session ?? '';
  const subject =
    item === 'finding'
      ? carnet.findings.list(session, agent).find((finding) => finding.n === n)
      : carnet.questions.list(session, agent).find((question) => question.n === n);
  return renderThreadOpening(discussion, subject, text);
}
