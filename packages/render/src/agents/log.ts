import type { AgentView } from '@rucher/carnet';
import { agentAction } from '../status/render.ts';

export interface AgentLogLine {
  agent: string;
  text: string;
  job?: number | undefined;
}

function plural(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? '' : 's'}`;
}

function stateText(agent: AgentView): string {
  if (agent.status === 'running') return 'running';
  if (agent.status === 'blocked') return `blocked: ${agent.blockedCause ?? '?'}`;
  if (agent.blocked) return `→ ${agent.blockedOn}`;
  const questions = agent.detail.questions ?? 0;
  if (questions > 0) return `${plural(questions, 'question')} to answer`;
  const findings = agent.detail.findings?.pending ?? 0;
  if (findings > 0) return `${plural(findings, 'finding')} to triage`;
  return agentAction(agent) ?? agent.status;
}

function sameState(before: AgentView, after: AgentView): boolean {
  return (
    before.status === after.status &&
    before.blocked === after.blocked &&
    before.blockedOn === after.blockedOn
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
    const launched = after.promotedFrom
      ? `promoted from ${after.promotedFrom} · ${after.kind}`
      : after.origin
        ? `from ${after.origin} · ${after.kind}`
        : `launched · ${after.kind}`;
    return after.status === 'running' ? launched : `${launched} · ${stateText(after)}`;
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
    state = finished ? `finished · ${stateText(after)}` : stateText(after);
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
