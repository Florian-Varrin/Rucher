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

// The chain step of an agent, as the supervisor reads it: "plan-implement 2/2".
export function stepLabel(agent: Pick<AgentView, 'step'>): string | null {
  const { step } = agent;
  return step ? `${step.name} ${step.index + 1}/${step.of}` : null;
}

// A session's activity, and its age once it is neither running nor recent.
export function sessionState(session: { activity: SessionActivity; age: SessionAge }): string {
  return session.age === 'recent' || session.activity !== 'idle'
    ? session.activity
    : `${session.activity} · ${session.age}`;
}
