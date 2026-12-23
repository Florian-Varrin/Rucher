import { LATER, type QuestionOption } from '@rucher/protocol';

interface Asked {
  recommendation: string;
  alternatives: readonly string[];
}

// The recommendation first, then the alternatives, or a free answer when there is none, then Later.
export function questionOptions(question: Asked): QuestionOption[] {
  const others: QuestionOption[] =
    question.alternatives.length > 0
      ? question.alternatives.map((alternative) => ({
          label: alternative,
          answer: alternative,
          recommended: false,
        }))
      : [{ label: "I'll answer freely", answer: null, recommended: false }];
  return [
    {
      label: question.recommendation,
      answer: question.recommendation,
      recommended: true,
    },
    ...others,
    { label: 'Later', answer: LATER, recommended: false },
  ];
}
