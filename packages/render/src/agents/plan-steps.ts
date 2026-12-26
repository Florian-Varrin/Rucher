import type { StepProblem } from '@rucher/protocol';

function problemLine({ step, field, message, line, fix }: StepProblem): string {
  const at = line === undefined ? '' : `line ${line}, `;
  const subject = step === null ? field : `${step} ${field}`;
  return `- ${at}${subject}: ${message}${fix ? `. Instead: ${fix}` : ''}`;
}

/** What a check of a plan's `steps` block found; nothing to say when it found nothing. */
export function planStepsText({
  problems,
  warnings,
  savedVersion,
}: {
  problems?: readonly StepProblem[] | undefined;
  warnings?: readonly StepProblem[] | undefined;
  // Set when the lines are those of a saved version, not of what the reader wrote.
  savedVersion?: number | undefined;
}): string {
  const found = problems !== undefined || warnings !== undefined;
  return [
    ...(found && savedVersion !== undefined
      ? [`Lines count from version ${savedVersion} of the saved plan, not from your report.`]
      : []),
    ...(problems
      ? [
          'The steps block has errors. The plan is kept as written and cannot be approved until they are fixed:',
          ...problems.map(problemLine),
        ]
      : []),
    ...(warnings ? ['Warnings, which block nothing:', ...warnings.map(problemLine)] : []),
  ].join('\n');
}

export const PLAN_FIX_RULE =
  'You are not done: fix the steps block in your report, then call agent_done again with the same arguments before your reply.';

export function planRefusedMessage(name: string, problems: readonly StepProblem[]): string {
  return [
    `The plan of ${name} is not approved: its steps block has errors.`,
    ...problems.map(problemLine),
  ].join('\n');
}
