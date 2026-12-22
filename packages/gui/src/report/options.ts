import type { NextOptionData } from '@rucher/protocol';

// The option the card opens on: the recommended one, else the first.
export function firstOption(options: readonly { recommended: boolean }[]): number {
  return Math.max(
    0,
    options.findIndex((option) => option.recommended),
  );
}

// Where a key moves among the options, stopping at the ends; null when it moves nothing.
export function movedOption(key: string, at: number, count: number): number | null {
  if (count === 0) return null;
  switch (key) {
    case 'ArrowDown':
    case 'ArrowRight':
      return Math.min(count - 1, at + 1);
    case 'ArrowUp':
    case 'ArrowLeft':
      return Math.max(0, at - 1);
    case 'Home':
      return 0;
    case 'End':
      return count - 1;
    default:
      return null;
  }
}

// An option as it is typed after the agent's name, from the server's fields: `apply`, `spawn:review`.
export function typedForm(option: NextOptionData): string {
  const what = option.kind ?? option.after ?? option.target;
  return what ? `${option.type}:${what}` : option.type;
}

// The option a typed form names; its bare type is enough while a single one has it.
export function typedOption(
  options: readonly NextOptionData[],
  typed: string,
): NextOptionData | undefined {
  const exact = options.find((option) => typedForm(option) === typed);
  if (exact) return exact;
  const same = options.filter((option) => option.type === typed);
  return same.length === 1 ? same[0] : undefined;
}
