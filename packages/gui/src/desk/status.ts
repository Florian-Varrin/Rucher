import type { SessionActivity, SessionAge } from '@rucher/protocol';
import type { Snapshot } from './store.ts';

// The interactive mode's status words (`@rucher/render`'s status lines), on the same data. A working
// turn names no subject: it shows on the session's own row.

export type SessionView = Snapshot['workspaces'][number]['sessions'][number];
export type AgentView = SessionView['agents'][number];
export const STATUS_EMOJI: Record<string, string> = {
  running: '⏳',
  discussing: '💬',
  answer: '❓',
  review: '👀',
  apply: '📥',
  test: '🧪',
  blocked: '🚧',
};

export function statusEmoji(status: string): string {
  return STATUS_EMOJI[status] ?? '';
}

// The workflow step of an agent, as the supervisor reads it: "ship 2/5".
export function stepLabel(agent: Pick<AgentView, 'step'>): string | null {
  const { step } = agent;
  return step ? `${step.workflow} ${step.index + 1}/${step.of}` : null;
}

export type Card = 'questions' | 'triage' | 'report';

// The card a waiting agent opens, from the action the server computed; none while it works or is
// blocked. A discussing agent opens what is still to decide.
export function cardOf(agent: AgentView): Card | null {
  if (agent.blocked || agent.status === 'running') return null;
  if (agent.status === 'answer') return 'questions';
  if (agent.action === 'discuss') {
    if ((agent.detail.questions ?? 0) > 0) return 'questions';
    return (agent.detail.findings?.pending ?? 0) > 0 ? 'triage' : 'report';
  }
  return agent.action === 'triage' ? 'triage' : 'report';
}

// A session's activity, and its age once it is neither running nor recent.
export function sessionState(session: { activity: SessionActivity; age: SessionAge }): string {
  return session.age === 'recent' || session.activity !== 'idle'
    ? session.activity
    : `${session.activity} · ${session.age}`;
}
