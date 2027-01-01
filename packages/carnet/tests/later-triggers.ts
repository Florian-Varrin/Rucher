import { V68_CHANGE_SOURCES } from '../src/db/v68-change-sources.ts';

const LATER_TABLES: ReadonlySet<string> = new Set([
  'launch_proposals',
  'jobs',
  'passed_up',
  'raise_proposals',
  'detached_specs',
  ...V68_CHANGE_SOURCES.map(({ table }) => table),
]);

/** The triggers a database older than the newer tables already has. */
export const withoutLaterTriggers = (names: readonly string[]): string[] =>
  names.filter((name) => !LATER_TABLES.has(name.replace(/_changes_[a-z]+$/, '')));
