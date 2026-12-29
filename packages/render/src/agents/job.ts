import type { StepProblem } from '@rucher/protocol';
import { problemLine } from './plan-steps.ts';

export interface JobLaunchedLine {
  job: number;
  title: string;
  steps: number;
  // The orchestrator; the session leads without one.
  lead?: string | undefined;
}

export interface JobStepLine {
  job: number;
  title: string;
  // The step the line is kept under: the last of its loop.
  step: string;
  steps: string[];
  skipped: string[];
  what: string;
  // Reopened: told as finished before, and no longer.
  state: 'done' | 'skipped' | 'reopened';
  // Rounds its loop sent back.
  rounds: number;
  // How far its changes went; none for a step without any.
  changes?: 'applied' | 'committed' | 'not applied' | undefined;
  findings: number;
}

export interface JobEndedLine {
  job: number;
  title: string;
  done: number;
  total: number;
  applied: string[];
  committed: string[];
  open: string[];
}

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;

const named = ({ job, title }: { job: number; title: string }) => `job ${job} "${title}"`;

export const jobLeadText = (lead: string | undefined): string => `led by ${lead ?? 'you'}`;

export const jobLaunchedText = (data: JobLaunchedLine): string =>
  `${named(data)} opened · ${plural(data.steps, 'step')} · ${jobLeadText(data.lead)}`;

const STATES = { done: 'done', skipped: 'skipped', reopened: 'no longer done' } as const;

export function jobStepText(data: JobStepLine): string {
  return [
    `${named(data)} · ${data.steps.join('+')} ${data.what} ${STATES[data.state]}`,
    ...data.skipped.map((step) => `${step} skipped`),
    ...(data.rounds ? [`${plural(data.rounds, 'round')} sent back`] : []),
    ...(data.changes ? [data.changes] : []),
    ...(data.findings ? [`${plural(data.findings, 'finding')} open`] : []),
  ].join(' · ');
}

export function jobEndedText(data: JobEndedLine): string {
  return [
    `${named(data)} ended · ${data.done} of ${plural(data.total, 'step')} done`,
    ...(data.applied.length ? [`applied, not committed: ${data.applied.join(', ')}`] : []),
    ...(data.committed.length ? [`committed: ${data.committed.join(', ')}`] : []),
    data.open.length ? `open: ${data.open.join(', ')}` : 'nothing open',
  ].join(' · ');
}

export function jobRefusedText(problems: readonly StepProblem[]): string {
  return ['No job opened: the steps have errors.', ...problems.map(problemLine)].join('\n');
}

export function jobStartedText(
  data: JobLaunchedLine,
  { again, warnings }: { again: boolean; warnings: readonly StepProblem[] },
): string {
  return [
    again ? `${named(data)} is open with these steps already.` : `${jobLaunchedText(data)}.`,
    data.lead
      ? `${data.lead} leads it: you get one line per finished step, then the summary.`
      : 'The server starts its steps; what they hand in reaches you with your next message.',
    ...warnings.map(problemLine),
  ].join('\n');
}

export const jobNeedsServerText =
  'job_start needs the Rucher server: this session runs in the terminal. Launch the steps one by one with agent_start.';

export const jobMovesTitle = 'Job';

export const jobBlockStepTitle = (step: string, title: string | undefined): string =>
  title ? `${step} · ${title}` : step;

export const jobBlockEarlier = (count: number): string => `${plural(count, 'earlier move')}`;

export function jobBlockHead(data: {
  last: string | undefined;
  done: number;
  total: number;
  ended: boolean;
}): string {
  return [
    ...(data.last ? [data.last] : []),
    ...(data.ended ? ['ended'] : []),
    `${data.done} of ${plural(data.total, 'step')}`,
  ].join(' · ');
}

export interface JobEventText {
  what:
    | 'ended'
    | 'sent-back'
    | 'held'
    | 'resumed'
    | 'blocked'
    | 'apply-blocked'
    | 'apply-sent-back'
    | 'skipped'
    | 'answered'
    | 'started'
    | 'applied'
    | 'committed';
  answer?: string | undefined;
  agent?: string | undefined;
  step?: string | undefined;
  status?: string | undefined;
  findings?: number | undefined;
  blocking?: number | undefined;
  round?: number | undefined;
  rounds?: number | undefined;
  reason?: string | undefined;
}

export function jobEventText(event: JobEventText): string {
  switch (event.what) {
    case 'ended': {
      const findings = event.findings
        ? ` · ${plural(event.findings, 'finding')}${event.blocking ? `, ${event.blocking} blocking` : ''}`
        : '';
      return `${event.agent} ended · ${event.status}${findings}`;
    }
    case 'sent-back':
      return `step ${event.step} sent back, round ${event.round} of ${event.rounds}`;
    case 'held':
      return 'job stopped: no further step starts';
    case 'resumed':
      return 'job goes on';
    case 'blocked':
      return `step ${event.step} blocked${event.reason ? `: ${event.reason}` : ''}`;
    case 'apply-blocked':
      return `${event.agent}'s apply blocked: ${event.reason}`;
    case 'apply-sent-back':
      return `${event.agent}'s apply blocked: ${event.reason} · sent back to it`;
    case 'skipped':
      return `step ${event.step} skipped`;
    case 'started':
      return `step ${event.step} started · ${event.agent}`;
    case 'applied':
      return `step ${event.step} applied`;
    case 'committed':
      return `step ${event.step} committed`;
    case 'answered':
      return `${event.agent} answered: ${event.answer}`;
  }
}

export interface JobDoneLine {
  job: number;
  title: string;
  summary: string;
}

export const jobDoneText = (data: JobDoneLine): string => `${named(data)} done · ${data.summary}`;

export interface JobReadyLine {
  job: number;
  missing: string[];
  // The agents whose commit was refused and is still to be made.
  refused?: string[] | undefined;
  // The steps as they were finished, so that the same end is told once.
  key: string;
}

export const VERIFY_HELD = 'verify.held';

export interface VerifyHeldLine {
  job: number;
  // The verify, by the name of its agent.
  agent: string;
  text: string;
  // What holds it, so that the same is told once.
  key: string;
}

export function jobReadyText({ job, missing, refused = [] }: JobReadyLine): string {
  const left = missing.length ? ` Missing: ${missing.join(' ')}` : '';
  const open = refused.length
    ? ` The commit of ${refused.join(', ')} was refused and is still to be made: fix what stops it and call agent_commit; left as it is, it is passed on when your turn ends.`
    : '';
  return `every step of job ${job} is finished: declare it with job_done, saying commit: true or false if work is applied.${left}${open}`;
}

export function jobCommitUnsaid(
  job: number,
  { commits, applies }: { commits: readonly string[]; applies: readonly string[] },
  words?: string,
): string {
  const work =
    commits.length && applies.length
      ? `, which the plan commits for ${commits.join(', ')} and only applies for ${applies.join(', ')}`
      : ` (${[...commits, ...applies].join(', ')})`;
  const quoted = words?.replace(/\s+/g, ' ').trim();
  const said = quoted ? `; the job's words: "${quoted}"` : '';
  return `Job ${job} has applied work not committed${work}: call job_done with commit: true or false${said}.`;
}

export const JOB_DONE_UNSAID = 'Closed by the user';
export const JOB_DONE_HINT = `Left empty, the summary reads "${JOB_DONE_UNSAID}".`;
const JOB_DONE_BUSY = { commit: 'Committing…', leave: 'Marking as done…' };

export const jobDoneOfferText = (commits: readonly string[], committing = commits.length > 0) => ({
  hint: JOB_DONE_HINT,
  ...(commits.length
    ? {
        commits: `The applied work of ${commits.join(', ')} is committed first, as the plan delivers it.`,
      }
    : {}),
  busy: committing ? JOB_DONE_BUSY.commit : JOB_DONE_BUSY.leave,
});

export const jobWorkChangedText = (job: number) => `Job ${job} holds other work than was shown.`;

export function jobCommitAsk({
  commits,
  applies,
}: {
  commits: readonly string[];
  applies: readonly string[];
}) {
  const names = [...commits, ...applies].join(', ');
  const planned =
    commits.length && applies.length
      ? ` The plan commits the work of ${commits.join(', ')} and only applies that of ${applies.join(', ')}.`
      : '';
  return {
    text: `Applied work of ${names} is not committed.${planned}`,
    choices: [
      { commit: true, label: 'Commit it', busy: JOB_DONE_BUSY.commit },
      { commit: false, label: 'Leave it applied', busy: JOB_DONE_BUSY.leave },
    ],
  };
}

export const jobMissingText = (job: number, missing: readonly string[]): string =>
  [`Job ${job} is not done:`, ...missing.map((point) => `- ${point}`)].join('\n');

/** A missing point as the tools say it, and as a client shows it: no tool or parameter named. */
export interface JobMissingWords {
  text: string;
  client: string;
}

const same = (text: string): JobMissingWords => ({ text, client: text });

export const JOB_MISSING = {
  notStarted: (step: string) => same(`Step ${step} has not started.`),
  blockedStep: (step: string) => same(`Step ${step} is blocked: it takes a restart or a skip.`),
  working: (agent: string) => same(`${agent} is still at work.`),
  blocked: (agent: string) => same(`${agent} is blocked.`),
  waits: (agent: string) => same(`${agent} waits for an answer.`),
  questions: (agent: string, count: number) =>
    same(`${agent} has ${plural(count, 'unanswered question')}.`),
  findings: (agent: string, count: number) =>
    same(`${plural(count, 'finding')} of ${agent} not triaged.`),
  verify: (agent: string, findings: readonly number[]) => {
    const held = `The verify of ${agent} has not passed`;
    return {
      text: `${held}, held by finding ${findings.join(', ')}: once dealt with, mark it fixed or ignored with review_decide and override.`,
      client: `${held}: mark ${numberedFindings(findings)} fixed or ignored to go on.`,
    };
  },
  notApplied: (agent: string) => same(`${agent} is not applied.`),
  apply: (agent: string, state: string) => same(`The apply of ${agent} is ${state}.`),
  held: (what: string) => same(`Waiting on the user to ${what}.`),
  byHand: (agent: string) => {
    const why = `${agent} was marked applied by hand, so the server cannot commit it: commit it yourself`;
    return { text: `${why} or call with commit: false.`, client: `${why}, then close ${agent}.` };
  },
  dropped: (agent: string) =>
    same(`The work of ${agent}, closed, is applied and not committed: commit or unapply it.`),
} satisfies Record<string, (...args: never[]) => JobMissingWords>;

/** A commit of the job's end that did not go through; `text` is what the tools are told. */
export const jobCommitFailed = (text: string, underWay: boolean): JobMissingWords => ({
  text,
  client: underWay
    ? 'A commit is already under way: it goes on by itself. Declare the job done again once it ends.'
    : text.replaceAll('apply.check', "the repository's check"),
});

const numberedFindings = (findings: readonly number[]) =>
  `finding${findings.length > 1 ? 's' : ''} ${findings.join(', ')}`;

export const verifyHeldText = (
  agent: string,
  why: readonly string[],
  findings: readonly number[],
) => [...why, JOB_MISSING.verify(agent, findings).text].join(' ');

export const jobSkippedOpen = (step: string, findings: readonly number[]) =>
  `${step} (${numberedFindings(findings)} open)`;

export function jobSummaryText(input: {
  summary: string;
  skipped: readonly string[];
  uncommitted: readonly string[];
  declined: readonly string[];
  unpublished: readonly string[];
  kept: readonly string[];
}): string {
  const { summary, skipped, uncommitted, declined, unpublished, kept } = input;
  return [
    summary.replace(/\s+/g, ' ').trim(),
    ...(skipped.length ? [`skipped: ${skipped.join(', ')}`] : []),
    ...(uncommitted.length ? [`applied, not committed: ${uncommitted.join(', ')}`] : []),
    ...(declined.length
      ? [`commit: false given though the plan delivers a commit: ${declined.join(', ')}`]
      : []),
    ...(unpublished.length
      ? [`push and pull request not done here: ${unpublished.join(', ')}`]
      : []),
    ...kept,
  ].join(' · ');
}

export const jobEndedAlready = (job: number, summary: string): string =>
  `Job ${job} is done already · ${summary}`;
export const jobDoneAnswer = (job: number, summary: string): string =>
  `Job ${job} is done · ${summary}`;
export const jobCommittedAnswer = (job: number, agents: readonly string[], summary: string) =>
  `${jobEndedAlready(job, summary)}\nCommitted now: ${agents.join(', ')}`;
export const jobNoStepsText = (job: number) =>
  `Job ${job} has no approved steps: it ends with its agents`;
