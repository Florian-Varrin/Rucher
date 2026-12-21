import { agentAction, type AgentView, type SessionView } from '../pupitre/status.ts';
import type { Snapshot } from '../pupitre/store.ts';
import type { Chat } from './store.ts';
import { addAgentLine } from './thread.ts';

export interface AgentLine {
  agent: string;
  text: string;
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

// What changed on a session's agents between two snapshots; an agent gone from the view closed.
export function agentLines(before: SessionView, after: SessionView): AgentLine[] {
  const old = new Map(before.agents.map((agent) => [agent.id, agent]));
  const lines: AgentLine[] = [];
  for (const agent of after.agents) {
    const text = agentLine(old.get(agent.id), agent);
    if (text) lines.push({ agent: agent.name, text });
    old.delete(agent.id);
  }
  for (const agent of old.values()) lines.push({ agent: agent.name, text: 'closed' });
  return lines;
}

function serverSessions(snapshot: Snapshot): Map<string, SessionView> {
  return new Map(
    snapshot.workspaces
      .flatMap((workspace) => workspace.sessions)
      .filter((session) => session.interface === 'rucher')
      .map((session) => [session.id, session]),
  );
}

let counter = 0;

// The first snapshot is the baseline: what happened before this client came is not replayed.
export function logAgents(chat: Pick<Chat, 'thread'>, before: Snapshot | null, after: Snapshot) {
  if (!before) return;
  const old = serverSessions(before);
  for (const [id, session] of serverSessions(after)) {
    const previous = old.get(id);
    if (!previous) continue;
    for (const line of agentLines(previous, session)) {
      addAgentLine(
        chat.thread({ session: id, agent: null }),
        `agent-log-${++counter}`,
        after.at,
        line.agent,
        line.text,
      );
    }
  }
}
