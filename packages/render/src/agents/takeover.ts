import type { Question } from '@rucher/carnet';
import { saidAnswer } from './next-options.ts';

interface TakeoverFacts {
  from: string;
  status: string;
  note: string | null;
  report?: string | undefined;
  notes?: string | undefined;
  transcript?: string | undefined;
  handedIn?: boolean | undefined;
  cut?: boolean | undefined;
  questions: readonly Pick<Question, 'n' | 'text' | 'answer' | 'answeredBy'>[];
  findings: readonly { n: number; text: string; decision: string | null }[];
  changes?: { status: string; diff: string; cut: boolean } | undefined;
}

export function takeoverText(facts: TakeoverFacts): string {
  const { from, status, note, report, notes, transcript, questions, findings, changes } = facts;
  const { handedIn, cut } = facts;
  const questionLines = questions.map(
    (one) =>
      `- ${one.n}. ${one.text}${one.answer === null ? ' (open)' : ` Answer: ${saidAnswer(one)}`}`,
  );
  const findingLines = findings.map(
    ({ n, text, decision }) => `- ${n}. ${text} (${decision ?? 'not decided'})`,
  );
  return [
    '\n\n## You take over',
    `You go on from ${from}, which a token limit stopped and which is closed. Its work is where you are, uncommitted changes included: ${handedIn ? 'it was handed in, do not redo it. Do only what was asked since, by a message that follows, findings sent back or an open thread.' : 'go on from it, do not start over.'}`,
    cut &&
      'It was cut while on something it had already read: the end of its saved conversation says what.',
    `Its status: ${status}${note ? `, noted "${note}"` : ''}.`,
    report &&
      (handedIn
        ? `Its report, as handed in: ${report}`
        : `Its report so far: ${report}. Yours takes its place: keep what still holds.`),
    notes && `Its notes: ${notes}`,
    transcript &&
      `Its saved conversation, to read only if what is here is not enough: ${transcript}`,
    questionLines.length > 0 && `Questions it asked:\n${questionLines.join('\n')}`,
    findingLines.length > 0 && `Its findings:\n${findingLines.join('\n')}`,
    changes?.status && `Changed files:\n\`\`\`\n${changes.status}\n\`\`\``,
    changes?.diff &&
      `Diff${changes.cut ? ' (cut: read the rest in the files)' : ''}:\n\`\`\`diff\n${changes.diff}\n\`\`\``,
  ]
    .filter(Boolean)
    .join('\n\n');
}
