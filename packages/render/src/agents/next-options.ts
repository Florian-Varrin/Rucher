import type { Answerer, Question } from '@rucher/carnet';
import type { NextType, StepProblem } from '@rucher/protocol';
import { problemLine } from './plan-steps.ts';

// The wording of what a waiting agent offers the supervisor, and of what the server then says on
// the supervisor's behalf to the main.

export const WHOLE_PLAN_LABEL = 'Implement the whole plan with one agent';

const capitalized = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

export interface OptionLabelInput {
  kind?: string | undefined;
  target?: string | undefined;
  after?: string | undefined;
  round?: { used: number; rounds: number } | undefined;
  // Resume on an agent whose questions were answered.
  answers?: boolean | undefined;
  // Promotion to implement of a plan with several steps.
  wholePlan?: boolean | undefined;
  // Back to a looper whose findings were all sent.
  again?: boolean | undefined;
  // Later on an applied agent that is only waiting for a commit.
  notYet?: boolean | undefined;
}

export function optionLabel(type: NextType, input: OptionLabelInput = {}): string {
  const round = input.round ? ` (round ${input.round.used + 1} of ${input.round.rounds})` : '';
  switch (type) {
    case 'answer':
      return 'Answer the questions';
    case 'triage':
      return 'Triage the findings';
    case 'resume':
      return input.answers ? 'Resume with the answers' : 'Resume';
    case 'apply':
      return 'Apply';
    case 'commit':
      return 'Commit';
    case 'inject':
      return 'Inject';
    case 'summarize':
      return 'Inject and summarize';
    case 'promote':
      return input.wholePlan ? WHOLE_PLAN_LABEL : `${capitalized(input.kind ?? '')} next`;
    case 'spawn':
      return `Spawn ${input.kind ?? ''}`;
    case 'send-back':
      return `Send back to ${input.target}${round}`;
    case 'back':
      if (input.again) return 'Check again';
      return `Back to ${input.target}${input.round ? ` (round ${input.round.used} of ${input.round.rounds})` : ''}`;
    case 'close':
      return 'Close';
    case 'later':
      return input.notYet ? 'Not yet' : 'Later';
    case 'later-after':
      return `Later, after ${input.after}`;
  }
}

/** What the supervisor confirms before one agent gets a plan of several steps. */
export function wholePlanConfirm(steps: number): string {
  return `One agent gets all ${steps} steps of the plan, not one agent per step.`;
}

/** The mission of the agent that takes over to carry out a plan. */
export function planWorkMission(agent: string): string {
  return `Carry out the plan of ${agent}, attached below.`;
}

export const approveStepsLabel = (steps: number): string =>
  `Approve the ${steps === 1 ? 'step' : `${steps} steps`}`;

export const SPLIT_LABEL = 'Split it into steps, one agent each';
export const splitUnavailableLabel = (agent: string): string =>
  `Cannot split it into steps: ${agent} cannot be resumed`;

export const splitNote = (problems: readonly unknown[]): string =>
  problems.length
    ? 'Its steps block has errors: it cannot be approved step by step.'
    : 'It has no steps block: it cannot be approved step by step.';

/** What a plan agent is told so that each step of its plan can have an agent. */
export function splitMessage(problems: readonly StepProblem[]): string {
  const ask = problems.length
    ? 'Fix the `steps` block of your plan, so that it can be approved step by step.'
    : 'Split your plan into steps, one agent each: add the `steps` block your instructions describe to its `## Plan` section.';
  return [
    `${ask} A plan that is really one step gets a block of one step. Then hand in the plan again. The questions already answered stay answered: do not ask them again.`,
    // Their lines are those of the saved plan, not of the report to edit.
    ...problems.map(({ line: _line, ...problem }) => problemLine(problem)),
  ].join('\n');
}

export function planApprovedText(steps: number): string {
  return `Plan approved: ${steps === 1 ? '1 step' : `${steps} steps`} in the job.`;
}

export function loopLimitLine(loop: { step: string; back: string; rounds: number }): string {
  return `${loop.step} sends back to ${loop.back} at most ${loop.rounds} times.`;
}

export function overlapLine(overlap: { first: string; second: string; repos: string[] }): string {
  return `${overlap.first} and ${overlap.second} can run at the same time on ${overlap.repos.join(', ')}.`;
}

export function chainLeavesLine(kinds: readonly string[]): string {
  return `Not started, leaving the job with the launch's chain: ${kinds.join(', ')}.`;
}

export function leftLockText(repo: string, operation: 'apply' | 'unapply' | 'commit'): string {
  const what = operation === 'unapply' ? 'revert' : operation;
  return `${repo} was left locked by a ${what} that did not end: the server keeps trying to recover it.`;
}

export function recheckMessage(target: string): string {
  return `Your findings were sent to ${target}: check its work again.`;
}

export function applyMessage(agent: string): string {
  return `Apply ${agent}.`;
}

export function commitMessage(agent: string): string {
  return `${agent} is tested: commit it.`;
}

export function summarizeMessage(agent: string, part: string): string {
  return `Summarize what ${agent} handed in (${part}), just injected, in at most 10 lines: the answer or findings, the ranked options with their trade-offs, and the decision now mine, with a recommendation.`;
}

const ANSWERED_BY: Record<Answerer, string> = {
  human: 'the user',
  relayed: 'the user, through the session',
  'relayed-orchestrator': 'the user, through the orchestrator',
  session: 'the session',
  orchestrator: 'the orchestrator',
};

type GivenAnswer = Pick<Question, 'answer' | 'answeredBy'>;

/** An answer with who gave it, when that is known. */
export const saidAnswer = ({ answer, answeredBy }: GivenAnswer): string =>
  answeredBy ? `${answer} (answered by ${ANSWERED_BY[answeredBy]})` : `${answer}`;

export const answerLine = (question: GivenAnswer & { n: number }): string =>
  `${question.n}. ${saidAnswer(question)}`;

export function answersMessage(questions: readonly (GivenAnswer & { n: number })[]): string {
  return ['Your questions are answered:', ...questions.map(answerLine)].join('\n');
}

export const COMPACT_LABEL = 'Compact';

export function applyLabel(agent: string): string {
  return `Apply ${agent}`;
}

export function commitLabel(agent: string): string {
  return `Commit ${agent}`;
}

export function summarizeLabel(agent: string): string {
  return `Summarize ${agent}`;
}

export function inMainLabel(review: string): string {
  return `Fix findings of ${review}`;
}

export const INJECTED_NOTE = 'injected';

export function injectedLine(agent: string, lineCount: number): string {
  return `${agent} injected (${lineCount} line${lineCount === 1 ? '' : 's'}).`;
}

export const NOTHING_TO_APPLY =
  'Nothing to apply: its worktree holds no change and no commit since its base.';

interface FixedFinding {
  n: number;
  severity: string;
  location: string | null;
  text: string;
  fix: string | null;
  reason?: string | null | undefined;
}

/** What the main is asked when the supervisor has findings fixed in main. */
export function inMainMessage(review: string, findings: readonly FixedFinding[]): string {
  const lines = findings.map((finding) => {
    const where = finding.location ? ` ${finding.location}` : '';
    const fix = finding.fix ? ` (fix: ${finding.fix})` : '';
    const added = finding.reason ? `\n   The supervisor adds: ${finding.reason}` : '';
    return `${finding.n}. [${finding.severity}]${where}: ${finding.text}${fix}${added}`;
  });
  return [`Fix these findings of ${review} yourself, one at a time:`, ...lines].join('\n');
}

/** The task of an agent launched to fix findings of a review. */
export function fixTask(review: string, numbers: readonly number[]): string {
  return `Fix finding${numbers.length === 1 ? '' : 's'} ${numbers.join(', ')} of ${review}`;
}
