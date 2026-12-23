import type { PermissionQuestion } from '@rucher/protocol';

// By question index: the free text replaces the picks, a multi-select answers with its labels.
// null while a question has no answer.
export function permissionAnswers(
  questions: PermissionQuestion['questions'],
  picks: Readonly<Record<number, readonly string[]>>,
  free: Readonly<Record<number, string>>,
): Record<number, string | string[]> | null {
  const answers: Record<number, string | string[]> = {};
  for (const [index, question] of questions.entries()) {
    const text = free[index]?.trim();
    const picked = picks[index] ?? [];
    if (text) answers[index] = text;
    else if (picked.length > 0) answers[index] = question.multiSelect ? [...picked] : picked[0]!;
    else return null;
  }
  return answers;
}
