import { LATER, type PendingItem, type PendingOption } from '@rucher/protocol';

// A second press that lands on the item opening by itself would answer it unread.
export const ARM_MS = 400;

// Whether what was read still holds: the words and what each key would send. The ways to put an
// item off come and go with other agents, so they do not count.
export function sameChoice(shown: PendingItem, listed: PendingItem): boolean {
  const choice = (item: PendingItem) => {
    const { text, note, options, freeText, question, detail, thread, version } = item;
    return JSON.stringify([
      text,
      note,
      options.filter((option) => option.role !== LATER),
      freeText,
      question,
      detail?.type === 'raw' ? detail.text : null,
      thread,
      version,
    ]);
  };
  return choice(shown) === choice(listed);
}

// Whether a reply whose outcome is unknown was taken: an item that stays tells it by what it offers.
export function wasTaken(
  before: PendingItem,
  after: PendingItem | undefined,
  effect: { type: string },
): boolean {
  return !after || (effect.type !== 'leaves' && !sameChoice(before, after));
}

export const isAnswerKey = (event: Pick<KeyboardEvent, 'key'>): boolean =>
  /^(Enter|[a1-9])$/.test(event.key);

// A key held on the last answer would also answer what opens after it.
export function isHeldPick(event: KeyboardEvent): boolean {
  return event.repeat && isAnswerKey(event);
}

// The next item still waiting after `current`, going round; null when it is the only one.
export function skipped(
  ids: readonly string[],
  current: string,
  waiting: ReadonlySet<string>,
): string | null {
  const at = ids.indexOf(current);
  return (
    [...ids.slice(at + 1), ...ids.slice(0, Math.max(at, 0))].find(
      (id) => id !== current && waiting.has(id),
    ) ?? null
  );
}

export function recommendedRow(options: readonly Pick<PendingOption, 'recommended'>[]): number {
  return Math.max(
    0,
    options.findIndex((option) => option.recommended),
  );
}

// Several questions, or one that takes several picks: shown one question at a time.
export function walksQuestions(item: Pick<PendingItem, 'question'>): boolean {
  const questions = item.question?.questions;
  return Boolean(questions && (questions.length > 1 || questions.some((one) => one.multiSelect)));
}

export function questionStamp(item: Pick<PendingItem, 'question'>): string {
  return JSON.stringify(item.question?.questions ?? null);
}

// The keyboard's row for a digit key, whatever character the layout puts on it.
export function digitRow(event: Pick<KeyboardEvent, 'code' | 'key'>): number | null {
  const digit = /^(?:Digit|Numpad)([1-9])$/.exec(event.code)?.[1] ?? /^[1-9]$/.exec(event.key)?.[0];
  return digit ? Number(digit) - 1 : null;
}
