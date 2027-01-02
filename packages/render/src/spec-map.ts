import type { SpecEntry, SpecIndex } from '@rucher/protocol';

export const SPEC_MAP_MAX_CHARS = 8000;

// What one text of a folder may take of the map.
const TEXT_MAX_CHARS = 300;

export type SpecMapFolder = { path: string; indexFile: string } & (
  | {
      index: SpecIndex;
      stale?: string | undefined;
      problem?: undefined;
      depths?: Readonly<Record<string, number>> | undefined;
    }
  | { index?: undefined; stale?: undefined; problem: string; depths?: undefined }
);

interface Shown {
  folder: SpecMapFolder;
  hidden: ReadonlySet<string>;
  kept: ReadonlySet<number> | undefined;
}

const shortened = (text: string) =>
  text.length > TEXT_MAX_CHARS ? `${text.slice(0, TEXT_MAX_CHARS)}…` : text;

/** A text from outside as one short line of the map. */
export function specMapText(text: string): string {
  return shortened(text.replace(/\s*[\p{Cc}\u2028\u2029][\s\p{Cc}]*/gu, ' · '));
}

const sectionKey = (id: string, title: string) => `${id}#${title}`;

function titleDepth(title: string): number {
  const numbered = /^(\d+(?:\.\d+)*)\b/.exec(title.trim());
  return numbered ? numbered[1]!.split('.').length : 1;
}

function sectionDepth(folder: SpecMapFolder, id: string, title: string): number {
  if (!folder.index) return 1;
  return folder.depths?.[sectionKey(id, title)] ?? titleDepth(title);
}

// More of the word or number the title ends in, as in specDocument.
const goesOn = /^[._-]?[\p{L}\p{N}]/u;

function titleKeeps(listed: string, start: string): boolean {
  const prefix = (full: string, head: string) =>
    full.startsWith(head) && (full.length === head.length || !goesOn.test(full.slice(head.length)));
  return prefix(listed, start) || prefix(start, listed);
}

function keptEntry(keep: readonly string[], id: string): boolean {
  return keep.some((ref) => ref === id || ref.startsWith(`${id}#`));
}

function keptSection(keep: readonly string[], id: string, title: string): boolean {
  return keep.some((ref) => {
    const at = ref.indexOf('#');
    if (at < 0) return ref === id;
    if (ref.slice(0, at) !== id) return false;
    return titleKeeps(title, ref.slice(at + 1));
  });
}

function entryLines(entry: SpecEntry, hidden: ReadonlySet<string>): string[] {
  const { id, type, status, description, path, depends } = entry;
  const tags = status ? `${type}, ${status}` : type;
  const first = depends.length ? ` · read first: ${depends.join(', ')}` : '';
  return [
    `- ${id} (${tags}): ${shortened(description)} · ${path}${first}`,
    ...entry.sections
      .filter((section) => !hidden.has(sectionKey(id, section.title)))
      .map((section) => `  - ${id}#${section.title}: ${shortened(section.description)}`),
  ];
}

function folderLines({ folder, hidden, kept }: Shown): string[] {
  const { path, indexFile, index, stale, problem } = folder;
  if (!index) {
    return ['', `${path}: cannot be read: ${specMapText(problem)}`];
  }
  const revision = index.revision === undefined ? '' : `, revision ${index.revision}`;
  const entries = kept ? index.entries.filter((_, at) => kept.has(at)) : index.entries;
  return [
    '',
    `${path} (${indexFile}${revision})`,
    ...(stale ? [`(${specMapText(stale)})`] : []),
    ...entries.flatMap((entry) => entryLines(entry, hidden)),
    ...(index.entries.length ? [] : ['(no entry)']),
  ];
}

interface Candidate {
  folder: number;
  file: string;
  key: string;
  depth: number;
}

function spread(candidates: Candidate[]): Candidate[] {
  const byFile = new Map<string, Candidate[]>();
  for (const candidate of candidates) {
    const list = byFile.get(candidate.file);
    if (list) list.push(candidate);
    else byFile.set(candidate.file, [candidate]);
  }
  for (const list of byFile.values()) list.reverse();
  const files = [...byFile.values()];
  const ordered: Candidate[] = [];
  let left = candidates.length;
  while (left) {
    for (const list of files) {
      const next = list.shift();
      if (!next) continue;
      ordered.push(next);
      left -= 1;
    }
  }
  return ordered;
}

function removalOrder(folders: readonly SpecMapFolder[], keep: readonly string[]): Candidate[] {
  const open: Candidate[] = [];
  const held: Candidate[] = [];
  folders.forEach((folder, at) => {
    if (!folder.index) return;
    for (const entry of folder.index.entries) {
      for (const section of entry.sections) {
        const candidate: Candidate = {
          folder: at,
          file: `${at}:${entry.id}`,
          key: sectionKey(entry.id, section.title),
          depth: sectionDepth(folder, entry.id, section.title),
        };
        (keptSection(keep, entry.id, section.title) ? held : open).push(candidate);
      }
    }
  });
  const byDepth = (list: Candidate[]) => {
    const depths = [...new Set(list.map((one) => one.depth))].sort((a, b) => b - a);
    return depths.flatMap((depth) => spread(list.filter((one) => one.depth === depth)));
  };
  return [...byDepth(open), ...byDepth(held)];
}

function entryDropOrder(
  folders: readonly SpecMapFolder[],
  keep: readonly string[],
): { folder: number; index: number }[] {
  const open: { folder: number; index: number }[] = [];
  const held: { folder: number; index: number }[] = [];
  folders.forEach((folder, at) => {
    if (!folder.index) return;
    for (let index = folder.index.entries.length - 1; index >= 0; index -= 1) {
      const entry = folder.index.entries[index]!;
      (keptEntry(keep, entry.id) ? held : open).push({ folder: at, index });
    }
  });
  return [...open, ...held];
}

function show(
  folders: readonly SpecMapFolder[],
  hidden: Map<number, Set<string>>,
  dropped: readonly { folder: number; index: number }[],
): Shown[] {
  const gone = new Map<number, Set<number>>();
  for (const { folder, index } of dropped) {
    const set = gone.get(folder);
    if (set) set.add(index);
    else gone.set(folder, new Set([index]));
  }
  return folders.map((folder, at) => {
    const lost = gone.get(at);
    const kept = folder.index
      ? new Set(folder.index.entries.flatMap((_, index) => (lost?.has(index) ? [] : [index])))
      : undefined;
    return {
      folder,
      hidden: hidden.get(at) ?? new Set<string>(),
      kept: lost ? kept : undefined,
    };
  });
}

function hiddenMap(order: readonly Candidate[], cuts: number): Map<number, Set<string>> {
  const hidden = new Map<number, Set<string>>();
  for (const candidate of order.slice(0, cuts)) {
    const set = hidden.get(candidate.folder);
    if (set) set.add(candidate.key);
    else hidden.set(candidate.folder, new Set([candidate.key]));
  }
  return hidden;
}

function leftOutLine(sections: number, entries: number): string {
  const parts = [
    sections && `${sections} section${sections === 1 ? '' : 's'}`,
    entries && `${entries} ${entries === 1 ? 'entry' : 'entries'}`,
  ].filter(Boolean);
  const how = entries
    ? '`spec_read` of an unknown ref lists every id'
    : '`spec_read` of an id reads the file, or `search` a word';
  return `(${parts.join(' and ')} left out; ${how})`;
}

/**
 * The entries of each folder, in the order of its index. Past the cap, section lines go one at a
 * time, deepest first and spread across the files; the files themselves stay.
 */
export function renderSpecMap(
  folders: readonly SpecMapFolder[],
  options: {
    agent?: string | undefined;
    max?: number | undefined;
    keep?: readonly string[] | undefined;
  } = {},
): string {
  const { agent, max = SPEC_MAP_MAX_CHARS, keep = [] } = options;
  const as = agent ? `, agent \`${agent}\`` : '';
  const head = `Attached specs. Read what you need with \`spec_read\` (ref \`id\` or \`id#start of a section title\`, or \`search\` a word${as}), not the files.`;
  const order = removalOrder(folders, keep);
  const drops = entryDropOrder(folders, keep);
  const render = (cuts: number) => {
    const sections = Math.min(cuts, order.length);
    const droppedEntries = Math.max(0, cuts - order.length);
    const lines = [
      head,
      ...show(folders, hiddenMap(order, sections), drops.slice(0, droppedEntries)).flatMap(
        folderLines,
      ),
    ];
    if (sections || droppedEntries) lines.push(leftOutLine(sections, droppedEntries));
    return lines.join('\n');
  };
  const whole = render(0);
  if (whole.length <= max) return whole;
  const highMax = order.length + drops.length;
  if (!highMax) return whole;
  let low = 1;
  let high = highMax;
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
      : entries.flatMap((entry) => entryLines(entry, new Set()))),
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
