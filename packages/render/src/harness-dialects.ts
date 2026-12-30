import { DEFAULT_HARNESS, type HarnessDialect, QUESTION_TOOL, RucherError } from '@rucher/protocol';

const DIALECTS = new Map<string, HarnessDialect>();
const ASK_THROUGH_RUCHER = new Set<string>();

export function registerRucherQuestions(harness: string): void {
  ASK_THROUGH_RUCHER.add(harness);
}

// The tool a harness's session asks the person with; undefined when none is known.
export function questionToolOf(harness?: string | null): string | undefined {
  if (harness && ASK_THROUGH_RUCHER.has(harness)) return QUESTION_TOOL;
  return findHarnessDialect(harness)?.questionTool;
}

export function registerHarness(dialect: HarnessDialect): void {
  DIALECTS.set(dialect.id, dialect);
}

export function harnessDialects(): HarnessDialect[] {
  return [...DIALECTS.values()];
}

export function findHarnessDialect(harness?: string | null): HarnessDialect | undefined {
  return DIALECTS.get(harness ?? DEFAULT_HARNESS);
}

// Never another harness's instead: it would misread the tool calls the guard judges.
export function harnessDialect(harness?: string | null): HarnessDialect {
  const found = findHarnessDialect(harness);
  if (!found) {
    throw new RucherError('UNKNOWN_HARNESS', `Unknown harness "${harness ?? DEFAULT_HARNESS}"`);
  }
  return found;
}
