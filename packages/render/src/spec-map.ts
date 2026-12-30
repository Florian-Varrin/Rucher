import type { SpecEntry, SpecIndex } from '@rucher/protocol';

export const SPEC_MAP_MAX_CHARS = 8000;

// What one text of a folder may take of the map.
const TEXT_MAX_CHARS = 300;

export type SpecMapFolder = { path: string; indexFile: string } & (
  | { index: SpecIndex; stale?: string | undefined; problem?: undefined }
  | { index?: undefined; stale?: undefined; problem: string }
);

interface Shown {
  folder: SpecMapFolder;
  sections: boolean;
  entries: number;
}

const shortened = (text: string) =>
  text.length > TEXT_MAX_CHARS ? `${text.slice(0, TEXT_MAX_CHARS)}…` : text;

/** A text from outside as one short line of the map. */
export function specMapText(text: string): string {
  return shortened(text.replace(/\s*[\p{Cc}\u2028\u2029][\s\p{Cc}]*/gu, ' · '));
}

function entryLines(entry: SpecEntry, sections: boolean): string[] {
  const { id, type, status, description, path, depends } = entry;
  const tags = status ? `${type}, ${status}` : type;
  const first = depends.length ? ` · read first: ${depends.join(', ')}` : '';
  return [
    `- ${id} (${tags}): ${shortened(description)} · ${path}${first}`,
    ...(sections ? entry.sections : []).map(
      (section) => `  - ${id}#${section.title}: ${shortened(section.description)}`,
    ),
  ];
}

function folderLines({ folder, sections, entries }: Shown): string[] {
  const { path, indexFile, index, stale, problem } = folder;
  if (!index) {
    return ['', `${path}: cannot be read: ${specMapText(problem)}`];
  }
  const revision = index.revision === undefined ? '' : `, revision ${index.revision}`;
  const left = index.entries.length - entries;
  const folded = !sections && index.entries.slice(0, entries).some((e) => e.sections.length);
  const cut = [folded && 'section lines', left && `${left} entries`].filter(Boolean).join(' and ');
  return [
    '',
    `${path} (${indexFile}${revision})`,
    ...(stale ? [`(${specMapText(stale)})`] : []),
    ...index.entries.slice(0, entries).flatMap((entry) => entryLines(entry, sections)),
    ...(index.entries.length ? [] : ['(no entry)']),
    ...(cut ? [`(left out to keep this map short: ${cut}; read ${indexFile} there)`] : []),
  ];
}

// The folders with their first `cuts` cuts made: section lines folder by folder, then entries.
function cutFolders(folders: readonly SpecMapFolder[], cuts: number): Shown[] {
  let left = cuts;
  const shown = folders.map((folder) => {
    const listed = folder.index?.entries.some((entry) => entry.sections.length) ?? false;
    const fold = listed && left > 0;
    if (fold) left -= 1;
    return { folder, sections: !fold, entries: folder.index?.entries.length ?? 0 };
  });
  for (const folder of shown) {
    const dropped = Math.min(left, folder.entries);
    folder.entries -= dropped;
    left -= dropped;
  }
  return shown;
}

/**
 * The entries of each folder, in the order of its index. Past the cap, section lines go first and
 * then entries, from the first folders on, and each folder says what it lost.
 */
export function renderSpecMap(
  folders: readonly SpecMapFolder[],
  options: { agent?: string | undefined; max?: number | undefined } = {},
): string {
  const { agent, max = SPEC_MAP_MAX_CHARS } = options;
  const as = agent ? `, agent \`${agent}\`` : '';
  const head = `Attached specs. Read what you need with \`spec_read\` (ref \`id\` or \`id#start of a section title\`${as}), not whole files.`;
  const render = (cuts: number) =>
    [head, ...cutFolders(folders, cuts).flatMap(folderLines)].join('\n');
  const whole = render(0);
  if (whole.length <= max) return whole;
  // Searched by halving: rendering once per cut grows with the square of the index.
  let low = 1;
  let high = folders.reduce((sum, { index }) => sum + (index?.entries.length ?? 0) + 1, 0);
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (render(middle).length <= max) high = middle;
    else low = middle + 1;
  }
  return render(low);
}

export interface SpecFolderChange {
  path: string;
  indexFile: string;
  revision: string | null;
  entries: readonly SpecEntry[];
  removed: readonly string[];
}

// The entries as map lines, or by id alone when those do not fit.
function changeLines(change: SpecFolderChange, brief: boolean): string[] {
  const { path, indexFile, revision, entries, removed } = change;
  const at = revision === null ? '' : `, revision ${revision}`;
  const ids = entries.map((entry) => entry.id).join(', ');
  return [
    `Spec index changed: ${path} (${indexFile}${at})`,
    ...(brief
      ? ids
        ? [`changed: ${ids}`]
        : []
      : entries.flatMap((entry) => entryLines(entry, true))),
    ...(removed.length ? [`removed: ${removed.join(', ')}`] : []),
  ];
}

/** What a session lacks of its map: the folders new to it, then the entries its indexes changed. */
export function renderSpecMapNews(
  added: readonly SpecMapFolder[],
  changed: readonly SpecFolderChange[],
  max = SPEC_MAP_MAX_CHARS,
): string {
  const listed = changed.flatMap((change) => changeLines(change, true)).join('\n').length;
  const map = added.length ? [renderSpecMap(added, { max: max - listed })] : [];
  const render = (brief: boolean) =>
    [...map, ...changed.flatMap((change) => changeLines(change, brief))].join('\n');
  const whole = render(false);
  if (whole.length <= max) return whole;
  const short = render(true);
  return short.length <= max ? short : `${short.slice(0, max - 1)}…`;
}

// Past this, the rest is counted.
const NAMED_MAX = 10;

export function specReadNewsLine(
  changes: readonly { ref: string; change: string; revision: string | null }[],
): string {
  const back = changes.every(({ change }) => change === 'back');
  const named = changes.slice(0, NAMED_MAX).map(({ ref, change, revision }) => {
    if (back) return specMapText(ref);
    const at = revision === null ? '' : `revision ${revision}`;
    const now = change === 'removed' ? 'removed' : change === 'back' ? 'back, as you read it' : at;
    return specMapText(now ? `${ref} (${now})` : ref);
  });
  const rest = changes.length - named.length;
  if (rest > 0) named.push(`+${rest} more`);
  if (back) return `Back in the spec, as you read it: ${named.join(', ')}.`;
  return `Changed in the spec since you read it: ${named.join(', ')}. Read again with \`spec_read\` what your work relies on.`;
}
