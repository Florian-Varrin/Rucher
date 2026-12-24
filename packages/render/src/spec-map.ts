import type { SpecIndex } from '@rucher/protocol';

/** One line per entry and section, in the order of the index. */
export function renderSpecMap({ revision, entries }: SpecIndex): string {
  const lines = [revision === undefined ? 'Spec index' : `Spec index, revision ${revision}`];
  for (const { id, description, path, depends, sections } of entries) {
    const first = depends.length ? `, read first: ${depends.join(', ')}` : '';
    lines.push(`- ${id}: ${description} (${path})${first}`);
    for (const section of sections) {
      lines.push(`  - ${id}#${section.title}: ${section.description}`);
    }
  }
  return `${lines.join('\n')}\n`;
}
