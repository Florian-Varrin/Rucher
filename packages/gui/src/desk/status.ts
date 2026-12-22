import type { PendingPermission, SessionActivity, SessionAge } from '@rucher/protocol';
import type { Snapshot } from './store.ts';

// The interactive mode's status words (`@rucher/render`'s status lines), on the same data. A working
// turn names no subject: it shows on the session's own row.

export type SessionView = Snapshot['workspaces'][number]['sessions'][number];
export type AgentView = SessionView['agents'][number];
export type Turn = NonNullable<SessionView['turn']>;

export const STATUS_EMOJI: Record<string, string> = {
  running: '⏳',
  discussing: '💬',
  answer: '❓',
  review: '👀',
  apply: '📥',
  test: '🧪',
  blocked: '🚧',
};

export const TURN_MARKS: Record<Turn, { emoji: string; label: string }> = {
  working: { emoji: '⚙️', label: 'working' },
  waiting: { emoji: '⏸', label: 'waiting on supervisor' },
  failed: { emoji: '⚠', label: 'turn failed' },
};

export function shortModel(model: string): string {
  return model.replace(/^claude-/, '').replace(/-\d{8}$/, '');
}

export function statusEmoji(status: string): string {
  return STATUS_EMOJI[status] ?? '';
}

// The workflow step of an agent, as the supervisor reads it: "ship 2/5".
export function stepLabel(agent: Pick<AgentView, 'step'>): string | null {
  const { step } = agent;
  return step ? `${step.workflow} ${step.index + 1}/${step.of}` : null;
}

export function mainLine(view: Pick<SessionView, 'main' | 'turn'>): {
  emoji: string;
  text: string;
} {
  const { main, turn } = view;
  if (!turn) {
    return main
      ? { emoji: statusEmoji(main.status ?? 'discussing'), text: main.text }
      : { emoji: '', text: 'idle' };
  }
  const mark = TURN_MARKS[turn];
  return { emoji: mark.emoji, text: main ? `${main.text} (${mark.label})` : mark.label };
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

// Whether the main waits for the supervisor in its chat: its turn waits or failed.
export function mainWaits(
  view: Pick<SessionView, 'turn'> | null,
): view is { turn: 'waiting' | 'failed' } {
  return view?.turn === 'waiting' || view?.turn === 'failed';
}

// A session in the Elsewhere list: ⏸ when a permission holds it, its turn mark, then one icon per
// distinct status of its waiting agents.
export function sessionIcons(
  view: Pick<SessionView, 'turn' | 'waiting'> | null,
  permissions = 0,
  activity?: SessionActivity,
): string {
  const icons = permissions > 0 ? [TURN_MARKS.waiting.emoji] : [];
  for (const mark of view?.turn ? [TURN_MARKS[view.turn].emoji] : []) {
    if (!icons.includes(mark)) icons.push(mark);
  }
  for (const agent of view?.waiting ?? []) {
    const icon = statusEmoji(agent.status);
    if (icon && !icons.includes(icon)) icons.push(icon);
  }
  if (icons.length === 0 && activity === 'waiting') icons.push(TURN_MARKS.waiting.emoji);
  return icons.join(' ');
}

// A session's activity, and its age once it is neither running nor recent.
export function sessionState(session: { activity: SessionActivity; age: SessionAge }): string {
  return session.age === 'recent' || session.activity !== 'idle'
    ? session.activity
    : `${session.activity} · ${session.age}`;
}

export interface StrayPermission {
  permission: PendingPermission;
  who: string;
}

export function strayPermissions(
  runners: readonly {
    session: string;
    agent?: string | null | undefined;
    permissions: PendingPermission[];
  }[],
  session: string | undefined,
  waiting: readonly string[],
): StrayPermission[] {
  return runners
    .filter(
      (runner) =>
        runner.session === session && runner.agent != null && !waiting.includes(runner.agent),
    )
    .flatMap((runner) =>
      runner.permissions.map((permission) => ({ permission, who: runner.agent! })),
    );
}
