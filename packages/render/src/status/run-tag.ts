import type { HarnessId } from '@rucher/protocol';
import { findHarnessDialect } from '../harness-dialects.ts';

export const HARNESS_SHORT: Record<HarnessId, string> = {
  'claude-code': 'cc',
  'grok-build': 'gb',
};

const HARNESS_LONG: Record<HarnessId, string> = {
  'claude-code': 'claude',
  'grok-build': 'grok',
};

export interface RunParts {
  harness?: string | null | undefined;
  model?: string | null | undefined;
  effort?: string | null | undefined;
  context?: string | null | undefined;
}

export function shortModel(model: string, harness?: string | null): string {
  const prefix = findHarnessDialect(harness)?.modelPrefix;
  const short = prefix && model.startsWith(prefix) ? model.slice(prefix.length) : model;
  return short.replace(/-\d{8}$/, '');
}

// A provider's id puts its own words before the vendor's.
function afterVendor(model: string, harness: string | null | undefined): string {
  const prefix = findHarnessDialect(harness)?.modelPrefix;
  const at = prefix ? model.lastIndexOf(prefix) : -1;
  return prefix && at >= 0 ? model.slice(at + prefix.length) : model;
}

// `claude-opus-5-6[1m]` is `opus`: the version is left to whoever shows the whole model.
function modelFamily(model: string, harness: string | null | undefined): string {
  const family = afterVendor(model, harness)
    .replace(/\[.*\]$/, '')
    .replace(/^[\d-]+/, '')
    .replace(/-\d.*$/, '');
  return family || model;
}

/** `claude·fork·opus·medium`, without the parts nobody knows; null when none is known. */
export function runLongTag(run: RunParts): string | null {
  const harness = run.harness && (HARNESS_LONG[run.harness as HarnessId] ?? run.harness);
  const parts = [
    harness,
    run.context,
    run.model && modelFamily(run.model, run.harness),
    run.effort,
  ].filter(Boolean);
  return parts.length > 0 ? parts.join('·') : null;
}

/** The long tag of a run nobody has started yet, which says so when nothing names its model. */
export function plannedRunTag(run: RunParts): string {
  return runLongTag({ ...run, model: run.model || 'default model' })!;
}

/** `harness·context·model·effort`, without the parts nobody knows; null when none is known. */
export function runTag(run: RunParts): string | null {
  const harness = run.harness && (HARNESS_SHORT[run.harness as HarnessId] ?? run.harness);
  const parts = [
    harness,
    run.context,
    run.model && shortModel(run.model, run.harness),
    run.effort,
  ].filter(Boolean);
  return parts.length > 0 ? parts.join('·') : null;
}

// A tag that starts with a known harness: one with no harness reads like the next word.
export const RUN_TAG_PATTERN = new RegExp(
  `(?:${Object.values(HARNESS_SHORT).join('|')})(?:·[^\\s·]+){0,3}`,
);
