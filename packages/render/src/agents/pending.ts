// The wording of what waits on the supervisor.
import { findingsCount } from '../status/render.ts';

export type HandedType = 'plan' | 'report' | 'apply' | 'commit' | 'blocked';

const capitalized = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

export const PENDING_WHAT = {
  permission: 'permission',
  'session-question': 'question',
  question: 'question',
  finding: 'finding',
  plan: 'plan to approve',
  report: 'report',
  apply: 'changes to apply',
  commit: 'changes to commit',
  blocked: 'blocked',
  proposal: 'launch',
} as const;

export const SESSION_SPEAKER = 'The session';

export const PENDING_LABELS = {
  allow: 'Allow',
  allowSession: 'Allow for the session',
  deny: 'Deny',
  discuss: 'Discuss',
  dismiss: 'Dismiss',
  later: 'Later',
  launch: 'Launch',
  edit: 'Edit',
  accept: 'Accept',
  skip: 'Skip',
} as const;

export const PERMISSION_CAUSES = {
  mode: 'Asked by the permission mode',
  rule: 'Asked by a rule',
  question: 'A question',
  denials: 'Auto mode kept blocking',
  unchecked: 'Auto mode could not check',
} as const;

export function grantsLine(grants: readonly string[]): string {
  return `For the session: ${grants.join(', ')}`;
}

export const DISMISSED_REASON = 'dismissed by the supervisor';

export function askTitle(who: string): string {
  return `${who} asks`;
}

export function permissionTitle(who: string): string {
  return `${who} asks for permission`;
}

export function findingTitle(who: string, n: number, total: number): string {
  return `${who} · finding ${n} of ${total}`;
}

const COUNTED: Partial<Record<string, string>> = { finding: 'finding', question: 'question' };

export function countsItems(type: string): boolean {
  return COUNTED[type] !== undefined;
}

export function entryWhat(
  type: string,
  count: number,
  blocking: number,
  deferred: number,
): string | undefined {
  const word = COUNTED[type];
  if (!word) return undefined;
  if (type === 'finding') return findingsCount(count, deferred, blocking)!;
  return `${count} ${word}${count === 1 ? '' : 's'}`;
}

export function findingNote(location: string | null, fix: string | null): string | null {
  return [location, fix && `Proposed fix: ${fix}`].filter(Boolean).join('\n') || null;
}

export function handedTitle(who: string, type: HandedType, resumes = false): string {
  if (resumes) return `${who} has answers to work on`;
  switch (type) {
    case 'plan':
      return `${who} finished its plan`;
    case 'report':
      return `${who} handed in its report`;
    case 'apply':
      return `${who} is ready to apply`;
    case 'commit':
      return `${who} waits for its commit`;
    case 'blocked':
      return `${who} is blocked`;
  }
}

export const PLAN_QUESTION = 'Approve the plan?';

export const COMMIT_TEXT = 'Applied: test it, then commit.';

export function proposalTitle(name: string): string {
  return `Launch ${name}?`;
}

export function routeLabel(route: string): string {
  return capitalized(route);
}

export function approveLabel(kind: string | undefined): string {
  return kind ? `Approve and launch (${kind})` : 'Approve and launch';
}

export function proposedOutcome(
  proposal: { answer: string } | { decision: string; reason?: string | undefined },
): string {
  if ('answer' in proposal) return proposal.answer;
  return [proposal.decision, proposal.reason].filter(Boolean).join(': ');
}

export const ASK_LABELS = {
  repo: 'Repo',
  mission: 'What it does',
  rework: (target: string) => `What ${target} should rework`,
} as const;

export const FREE_TEXT = {
  answer: (who: string) => `Answer ${who}`,
  thread: (who: string) => `Write to ${who} in the thread`,
  finding: (who: string) => `Send it back to ${who} with this instruction`,
  changes: (who: string) => `Ask ${who} for changes`,
  resume: (who: string) => `Resume ${who} with your text`,
  deny: 'Deny with this reason',
  own: 'Answer in your own words',
  proposal: 'Tell the session about this proposal',
} as const;

export const STEP_LABELS = {
  start: 'Start again',
  skip: 'Skip',
  confirm: 'Start them',
  resume: 'Go on',
} as const;

export const acceptStepLabel = (next: string) => `Accept and go on to step ${next}`;
export const CLOSED_SESSION_TITLE = 'Steps wait for the session';
export const closedSessionText = (steps: readonly string[]) =>
  `Ready: ${steps.join(', ')}. They start once the session is resumed`;
export const heldStepTitle = (step: string) => `Step ${step} cannot go on`;
export const heldStepText = (reason: string, holds: readonly string[]) =>
  holds.length > 0 ? `${reason}. Waiting for it: ${holds.join(', ')}` : reason;
export const waveTitle = (wave: number) => `Start wave ${wave}?`;
export const waveText = (steps: readonly string[]) => `Steps: ${steps.join(', ')}`;
export const VERIFY_LABELS = { fixed: 'Mark fixed', ignored: 'Ignore' } as const;
export const heldVerifyTitle = (agent: string) => `Verify of ${agent} is held`;
export const STOPPED_JOB_TITLE = 'Job stopped';
export const stoppedJobText = (left: number) =>
  `${left} step${left === 1 ? '' : 's'} not started, and none starts until the job goes on`;
