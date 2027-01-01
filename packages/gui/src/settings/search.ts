import type { SettingRow } from '@rucher/protocol';

export function matches(row: SettingRow, query: string): boolean {
  const needle = query.trim().toLowerCase();
  if (!needle) return true;
  return [row.label, row.explanation, row.key, row.group ?? '', row.sourceText]
    .join('\n')
    .toLowerCase()
    .includes(needle);
}

export function visibleRows(
  rows: readonly SettingRow[],
  category: string,
  query: string,
): SettingRow[] {
  const found = rows.filter((row) => matches(row, query));
  return query.trim() ? found : found.filter((row) => row.category === category);
}
