import { DEFAULT_HARNESS, type HarnessDialect, RucherError } from '@rucher/protocol';

const DIALECTS = new Map<string, HarnessDialect>();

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
