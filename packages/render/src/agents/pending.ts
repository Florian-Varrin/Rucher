// The wording of what waits on the supervisor.
import { formatDuration } from './resources.ts';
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
  failed: 'failed turn',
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
export const FAILED_LABELS = { resume: 'Resume', close: 'Close' } as const;
export const failedTitle = (agent: string) => `${agent}'s turn failed`;
export const failedText = (cause: string) =>
  `${cause}\nIt has handed nothing in, and nothing retries by itself.`;
export const retryMessage = (cause: string) =>
  `Your last turn failed: ${cause}. Check what is already done, then go on.`;

const addRepo = (workspace: string) => `\`rucher ws add <path> --ws ${workspace}\``;
export const noRepoText = (steps: readonly string[], workspace: string, next: string) =>
  `This workspace has no repository, and step${steps.length > 1 ? 's' : ''} ${steps.join(', ')} ${steps.length > 1 ? 'work' : 'works'} in one. Add one with ${addRepo(workspace)}, then ${next}`;
export const noRepoPromoteText = (kind: string, workspace: string) =>
  `This workspace has no repository, and a ${kind} agent works in one. Add one with ${addRepo(workspace)}, then try again`;
const names = (repos: readonly string[]) => `${repos.length} repositories (${repos.join(', ')})`;
export const severalReposStepText = (repos: readonly string[]) =>
  `This workspace has ${names(repos)} and the step names none, so it cannot start. Skip it`;

export const NOT_TAKEN_UP = 'The server could not take up the apply: ';
export const notTakenUpTitle = (agent: string) => `${agent}'s apply could not be taken up`;

export const noRepoStepText = (workspace: string) =>
  `This workspace has no repository to work in. Add one with ${addRepo(workspace)}, then start the step`;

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

export const LIMIT_LABELS = {
  nothing: 'Do nothing',
  wait: 'Wait and resume',
  substitute: 'Substitute',
};

export const substituteLabel = (models: readonly string[]) =>
  `${LIMIT_LABELS.substitute} with ${models.join(', ')}`;
export const noSubstituteLabel = (reason: string) => `${LIMIT_LABELS.substitute}: ${reason}`;
/** What choosing Substitute does: who is replaced by which model, and who waits. */
export function substituteText(
  replaced: ReadonlyMap<string, readonly string[]>,
  waiting: readonly string[],
  timed: boolean,
): string {
  const who = [...replaced].map(([model, names]) =>
    names.length > 0 ? `${names.join(', ')} with ${model}` : `each paused agent with ${model}`,
  );
  const until = timed ? 'for the expected time, then go on by themselves' : 'until you act';
  const others = waiting.length > 0 ? ` Left to wait ${until}: ${waiting.join(', ')}.` : '';
  return ` Substitute replaces ${who.join('; ')}, in the same worktree.${others}`;
}

export interface RaiseFigures {
  // Percent of the machine.
  from: number;
  to: number;
  // Milliseconds.
  waited: number;
  // Shares, 0 to 1.
  cpu: number;
  memory: number;
}

export function raiseTitle(from: number, to: number): string {
  const over = to > 100 ? ', over the real capacity of the machine' : '';
  return `Raise the maximum room from ${from}% to ${to}%${over}?`;
}

export const RAISE_LABELS = {
  accept: (to: number) => `Raise to ${to}%`,
  refuse: (from: number) => `Keep ${from}%`,
};

export function raiseText({ from, to, waited, cpu, memory }: RaiseFigures, config: string): string {
  const percent = (share: number) => `${Math.round(share * 100)} %`;
  const over =
    to > 100
      ? 'This goes over the real capacity of the machine, so agents may reserve more than it has. '
      : '';
  return (
    `${over}In 7 days, agents and heavy commands waited ${formatDuration(waited / 1000)} in all ` +
    `for a maximum room of ${from}% of the machine while this computer was far from its limits: ` +
    `processors at ${percent(cpu)} at most, ${percent(memory)} of the memory available at least, ` +
    `and no sensor that stayed within 10 °C of its limit. Raising writes the new maximum in ` +
    `${config}; the heat, memory and processor limits do not change. If you keep ${from}%, this ` +
    `is not asked again for 7 days.`
  );
}

export const LIMIT_GO_ON =
  'The account was out of tokens and your last turn was cut. The tokens are back: go on.';

export function limitTitle(harness: string, models: readonly string[]): string {
  const on = models.length > 0 ? ` for ${models.join(', ')}` : '';
  return `${harness} is out of tokens${on}`;
}

const LIMIT_WHEN = {
  near: (cause: string) => `Back soon: ${cause}.`,
  far: (cause: string) => `Back later: ${cause}.`,
  unknown: () => 'It does not say when they are back.',
  back: () => 'The tokens are back.',
};

export function limitText(
  when: keyof typeof LIMIT_WHEN,
  cause: string,
  paused: readonly string[],
): string {
  const who = paused.length > 0 ? ` Paused: ${paused.join(', ')}.` : '';
  const held = when === 'back' ? '' : ' Nothing new starts on it until the tokens are back.';
  return `${LIMIT_WHEN[when](cause)}${who}${held}`;
}
