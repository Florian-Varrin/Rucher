import { renamedWord } from '@rucher/protocol';

type Now = 'isolated' | 'changes';

function problem(key: string, value: unknown, now: Now): string[] {
  const found = [value].flat().map((word) => renamedWord(word, now));
  const message = found.find(Boolean);
  return message ? [`${key}: ${message}`] : [];
}

function fields(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' ? (value as Record<string, unknown>) : {};
}

function deliverProblems(key: string, value: unknown): string[] {
  return [
    ...problem(key, value, 'isolated'),
    ...problem(`${key}.level`, fields(value).level, 'isolated'),
  ];
}

// A union only says "Invalid input": the old words are told apart before the schema reads them.
export function renamedInKind(meta: Record<string, unknown>): string[] {
  return [
    ...problem('access', meta.access, 'isolated'),
    ...problem('produces', meta.produces, 'changes'),
    ...problem('produces.declared', fields(meta.produces).declared, 'changes'),
    ...deliverProblems('deliver', meta.deliver),
  ];
}

export function renamedInConfig(config: unknown): string[] {
  const { deliver } = fields(config);
  return [
    ...deliverProblems('deliver', deliver),
    ...Object.entries(fields(fields(deliver).kinds)).flatMap(([kind, value]) =>
      deliverProblems(`deliver.kinds.${kind}`, value),
    ),
  ];
}
