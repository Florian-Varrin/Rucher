import type { PendingPermission, SessionActivity, SessionAge } from '@rucher/protocol';
import type { Snapshot } from './store.ts';

// The interactive mode's status words (`@rucher/render`'s status lines), on the same data, so both
// read the same.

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
  working: { emoji: '⚙️', label: 'main working' },
  waiting: { emoji: '⏸', label: 'waiting on supervisor' },
  failed: { emoji: '⚠', label: 'turn failed' },
};

// `@rucher/render`'s runTag.
const HARNESS_SHORT: Record<string, string> = { 'claude-code': 'cc', 'grok-build': 'gb' };

export interface RunParts {
  harness?: string | null | undefined;
  model?: string | null | undefined;
  effort?: string | null | undefined;
  context?: string | null | undefined;
}

export function shortModel(model: string): string {
  return model.replace(/^claude-/, '').replace(/-\d{8}$/, '');
}

export function runTag(run: RunParts): string | null {
  const harness = run.harness && (HARNESS_SHORT[run.harness] ?? run.harness);
  const model = run.model && shortModel(run.model);
  const parts = [harness, run.context, model, run.effort].filter(Boolean);
  return parts.length > 0 ? parts.join('·') : null;
}

export function statusEmoji(status: string): string {
  return STATUS_EMOJI[status] ?? '';
}

function plural(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? '' : 's'}`;
}

function actionDetail(agent: AgentView): string | null {
  const { questions = 0, findings } = agent.detail;
  if (agent.action === 'validate' || agent.action === 'answer') {
    if (questions > 0) return plural(questions, 'question');
    return agent.status === 'answer' ? 'questions' : 'plan';
  }
  if (agent.action === 'unblock') return `environment: ${agent.blockedCause ?? '?'}`;
  if (agent.action !== 'triage') return null;
  const pending = findings?.pending ?? 0;
  const deferred = findings?.deferred ?? 0;
  const blocking = findings?.blocking ?? 0;
  const onlyDeferred = deferred > 0 && deferred === pending;
  const parts = [
    onlyDeferred ? `${deferred} deferred` : null,
    !onlyDeferred && pending > 0 ? plural(pending, 'finding') : null,
    blocking > 0 ? `(${blocking} blocking)` : null,
    agent.target ? `→ ${agent.target}` : null,
  ].filter(Boolean);
  return parts.length > 0 ? parts.join(' ') : null;
}

// What the human does next on a waiting agent, what a blocked one waits on, what a running one is.
export function agentAction(agent: AgentView): string | null {
  if (agent.blocked) return `→ ${agent.blockedOn}`;
  if (agent.status === 'running') {
    if (agent.promotedFrom) return `promoted from ${agent.promotedFrom}`;
    return agent.origin ? `from ${agent.origin}` : null;
  }
  const detail = actionDetail(agent);
  return detail ? `${agent.action} · ${detail}` : agent.action;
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

// The cards an agent opens: its open questions come before any other gesture, as in interactive mode.
export function gesturesOf(agent: AgentView): { answer: boolean; triage: boolean } {
  const answer = (agent.detail.questions ?? 0) > 0;
  return { answer, triage: !answer && (agent.detail.findings?.pending ?? 0) > 0 };
}

// What a Waiting row opens: the first of its gesture buttons, or nothing when it shows none.
export function rowGesture(
  agent: AgentView,
  served: boolean,
): 'questions' | 'triage' | 'report' | null {
  if (!served || agent.blocked || agent.status === 'running') return null;
  const gestures = gesturesOf(agent);
  if (gestures.answer) return 'questions';
  return gestures.triage ? 'triage' : 'report';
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
