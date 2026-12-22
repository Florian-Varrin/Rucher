import { DISCUSS, LATER, type QuestionData, type QuestionOption } from '@rucher/protocol';

// The question card (`docs/actions/question.md`): one question at a time, with the options the
// server lists for it.

export { DISCUSS, LATER };
export type { QuestionOption };

export function questionHeader(question: Pick<QuestionData, 'n' | 'total'>): string {
  return `Q ${question.n}/${question.total}`;
}

// The first open question not put off in this pass; one under discussion comes first.
export function nextQuestion(
  questions: readonly QuestionData[],
  discussing: readonly number[],
  putOff: ReadonlySet<number>,
): QuestionData | undefined {
  const open = questions.filter((question) => question.answer === null && !putOff.has(question.n));
  return open.find((question) => discussing.includes(question.n)) ?? open[0];
}

// `a` takes the recommended answer, digits pick by position.
export function optionForKey(
  key: string,
  options: readonly QuestionOption[],
): QuestionOption | undefined {
  if (key === 'a') return options.find((option) => option.recommended);
  return options[Number(key) - 1];
}

// Without a status, the last question was settled elsewhere.
export function endLine(
  agent: string,
  questions: readonly QuestionData[],
  status: string | null,
): string {
  const open = questions.filter((question) => question.answer === null).length;
  if (open > 0) return `${open} put off for later: ${agent} keeps waiting on them.`;
  return status === null
    ? `Every question of ${agent} answered.`
    : `Every question answered: ${agent} moves to ${status}.`;
}
