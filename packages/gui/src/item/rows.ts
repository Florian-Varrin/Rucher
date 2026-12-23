import type { PendingItem, PendingOption } from '@rucher/protocol';

export interface OptionRow {
  id: string;
  label: string;
  recommended: boolean;
  description?: string | undefined;
  option: PendingOption;
}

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

// How many of the rows ending at `bottoms` a view ending at `end` cuts.
export const cutBelow = (bottoms: readonly number[], end: number): number =>
  bottoms.filter((bottom) => bottom > end + 1).length;
