import type { NextOptionData } from '@rucher/protocol';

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
