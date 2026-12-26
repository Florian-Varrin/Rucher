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
