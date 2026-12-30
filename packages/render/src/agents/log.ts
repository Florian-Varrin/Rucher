import type { AgentView } from '@rucher/carnet';
import { agentDoing } from '../status/render.ts';

export interface AgentLogLine {
  agent: string;
  text: string;
  job?: number | undefined;
}

function plural(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? '' : 's'}`;
}

// What a waiting agent is ready for, by its next action.
const READY: Record<string, string> = {
  validate: 'waits for validation',
  answer: 'waits for an answer',
  discuss: 'is in discussion',
  resume: 'has answers to work on',
  triage: 'waits for triage',
  apply: 'is ready to apply',
  commit: 'is ready to commit',
  pr: 'is ready for a pull request',
  keep: 'is ready to keep',
  test: 'is ready to test',
  inject: 'has a report to inject',
  close: 'is ready to close',
};

const FINISHED: Record<string, string> = {
  plan: 'finished the plan',
  review: 'finished the review',
  research: 'finished the research',
};

function stateText(agent: AgentView, finished = false): string {
  if (agent.status === 'blocked') return `is blocked: ${agent.blockedCause ?? '?'}`;
  if (agent.blocked) return agent.blockedOn ? `is waiting for ${agent.blockedOn}` : 'is blocked';
  if (agent.status === 'running') {
    const reviewed =
      agent.kind === 'review' && !agent.stopped && !/^main($|:)/.test(agent.target ?? 'main');
    return `is ${agentDoing(agent)}${reviewed ? ` ${agent.target}` : ''}`;
  }
  const questions = agent.detail.questions ?? 0;
  if (questions > 0) return `has ${plural(questions, 'question')}`;
  const { pending = 0, blocking = 0, deferred = 0 } = agent.detail.findings ?? {};
  if (blocking === 1) return 'found a blocking issue';
  if (blocking > 0) return `found ${blocking} blocking issues`;
  if (pending > 0) {
    return `has ${plural(pending, deferred === pending ? 'deferred finding' : 'finding')}`;
  }
  if (finished) return FINISHED[agent.kind] ?? 'finished';
  return READY[agent.action] ?? `is at ${agent.status}`;
}

function sameState(before: AgentView, after: AgentView): boolean {
  return (
    before.status === after.status &&
    before.blocked === after.blocked &&
    before.blockedOn === after.blockedOn &&
    (before.state === 'down') === (after.state === 'down')
  );
}

// Within one state, only what was posted counts: an answered question is no event.
function posted(before: AgentView, after: AgentView): boolean {
  return (
    (after.detail.questions ?? 0) > (before.detail.questions ?? 0) ||
    (after.detail.findings?.pending ?? 0) > (before.detail.findings?.pending ?? 0)
  );
}

function agentLine(before: AgentView | undefined, after: AgentView): string | null {
  if (!before) {
    const source = after.promotedFrom
      ? `, promoted from ${after.promotedFrom}`
      : after.origin
        ? `, from ${after.origin}`
        : '';
    return `${stateText(after)}${source}`;
  }
  const report =
    after.reportPath && after.reportPath !== before.reportPath
      ? `report ${after.reportPath}`
      : null;
  let state: string | null = null;
  if (!sameState(before, after) || posted(before, after)) {
    const finished =
      before.status === 'running' &&
      after.status !== 'running' &&
      after.status !== 'blocked' &&
      !after.blocked;
    state = stateText(after, finished);
  }
  const parts = [state, report].filter(Boolean);
  return parts.length > 0 ? parts.join(' · ') : null;
}

const logLine = ({ name, job }: AgentView, text: string): AgentLogLine => ({
  agent: name,
  text,
  ...(job ? { job } : {}),
});

/** What changed on a session's agents between two views; an agent gone from the view closed. */
export function agentLogLines(
  before: readonly AgentView[],
  after: readonly AgentView[],
): AgentLogLine[] {
  const old = new Map(before.map((agent) => [agent.id, agent]));
  const lines: AgentLogLine[] = [];
  for (const agent of after) {
    const text = agentLine(old.get(agent.id), agent);
    if (text) lines.push(logLine(agent, text));
    old.delete(agent.id);
  }
  for (const agent of old.values()) lines.push(logLine(agent, 'closed'));
  return lines;
}

/** Whether a line only says that an agent is at work. */
export function tellsStart(text: string): boolean {
  return /^is (?!blocked|waiting|ready|at |in |down|paused)(?!.* · report )/.test(text);
}

const REPORT = /(^| · )report \S.*$/;

/** What a job's line says: its latest event that tells a state, a closing or a report aside. */
export function jobText(events: readonly { agent: string; text: string }[]): string {
  const told =
    events.findLast(({ text }) => text !== 'closed' && text.replace(REPORT, '') !== '') ??
    events.at(-1)!;
  return `${told.agent} ${told.text.replace(REPORT, '') || 'wrote its report'}`;
}
