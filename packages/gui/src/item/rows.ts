import type { PendingItem, PendingOption } from '@rucher/protocol';

export interface OptionRow {
  id: string;
  label: string;
  recommended: boolean;
  description?: string | undefined;
  option: PendingOption;
  picked?: boolean;
}

const choice = (id: string, label: string): PendingOption => ({
  id,
  label,
  recommended: false,
  role: 'act',
  turn: false,
  ask: [],
});

// The server's options, a question's descriptions beside them.
export function optionRows(item: Pick<PendingItem, 'options' | 'question'>): OptionRow[] {
  const described = item.question?.questions[0]?.options ?? [];
  return item.options.map((option) => ({
    id: option.id,
    label: option.label,
    recommended: option.recommended,
    description: described.find((each) => each.label === option.label)?.description,
    option,
  }));
}

// One question's choices, then what the item still offers besides answering.
export function questionRows(
  item: Pick<PendingItem, 'options' | 'question'>,
  index: number,
  extra: { picked?: readonly string[]; next?: string } = {},
): OptionRow[] {
  const question = item.question?.questions[index];
  const choices = (question?.options ?? []).map((option, at) => ({
    id: `q:${index}:${at}`,
    label: option.label,
    recommended: false,
    description: option.description,
    option: choice(`q:${index}:${at}`, option.label),
    picked: extra.picked?.includes(option.label) ?? false,
  }));
  const rest = optionRows(item).filter((row) => !row.id.startsWith('label:'));
  const next = extra.next
    ? [
        {
          id: 'continue',
          label: extra.next,
          recommended: false,
          option: choice('continue', extra.next),
        },
      ]
    : [];
  return [...choices, ...next, ...rest];
}

// How many of the rows ending at `bottoms` a view ending at `end` cuts.
export const cutBelow = (bottoms: readonly number[], end: number): number =>
  bottoms.filter((bottom) => bottom > end + 1).length;
