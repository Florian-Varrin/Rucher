import { DISCUSS, type QuestionData } from '@rucher/protocol';

// The interactive mode's question card (`docs/actions/question.md`): one question at a time, the
// recommendation first, the alternatives, then Later; an open question with no alternative offers
// a free answer instead.

export const LATER = 'later';
export { DISCUSS };

export interface QuestionOption {
  label: string;
  // What is recorded; null for the free answer, typed by the human.
  answer: string | null;
  recommended: boolean;
}

export function questionOptions(question: QuestionData): QuestionOption[] {
  const recommended = {
    label: `${question.recommendation} (Recommended)`,
    answer: question.recommendation,
    recommended: true,
  };
  const others =
    question.alternatives.length > 0
      ? question.alternatives.map((alternative) => ({
          label: alternative,
          answer: alternative,
          recommended: false,
        }))
      : [{ label: "I'll answer freely", answer: null, recommended: false }];
  return [recommended, ...others, { label: 'Later', answer: LATER, recommended: false }];
}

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

// AskUserQuestion's input, as the Claude Code SDK hands it to the permission callback.
export interface AskedQuestion {
  question: string;
  header: string;
  options: { label: string; description: string }[];
  multiSelect: boolean;
}

export const ASK_USER_QUESTION = 'AskUserQuestion';

export function askedQuestions(input: unknown): AskedQuestion[] | null {
  const questions = (input as { questions?: unknown } | null)?.questions;
  if (!Array.isArray(questions)) return null;
  const parsed = questions.flatMap((item: unknown): AskedQuestion[] => {
    const question = item as Partial<Record<keyof AskedQuestion, unknown>> | null;
    if (typeof question?.question !== 'string') return [];
    const options = Array.isArray(question.options) ? question.options : [];
    return [
      {
        question: question.question,
        header: typeof question.header === 'string' ? question.header : '',
        options: options.flatMap((option: unknown) => {
          const { label, description } = (option ?? {}) as Record<string, unknown>;
          return typeof label === 'string'
            ? [{ label, description: typeof description === 'string' ? description : '' }]
            : [];
        }),
        multiSelect: question.multiSelect === true,
      },
    ];
  });
  return parsed.length > 0 ? parsed : null;
}

// By question index; a multi-select joins its labels with commas, a free answer replaces the picks.
export function askAnswers(
  questions: readonly AskedQuestion[],
  picks: Readonly<Record<string, readonly string[]>>,
  free: Readonly<Record<string, string>>,
): Record<string, string> | null {
  const answers: Record<string, string> = {};
  for (const [index, question] of questions.entries()) {
    const text = free[question.question]?.trim();
    const picked = picks[question.question] ?? [];
    const answer = text || picked.join(', ');
    if (!answer) return null;
    answers[index] = answer;
  }
  return answers;
}

// `a` takes the recommended answer, digits pick by position.
export function optionForKey(
  key: string,
  options: readonly QuestionOption[],
): QuestionOption | undefined {
  if (key === 'a') return options.find((option) => option.recommended);
  return options[Number(key) - 1];
}
