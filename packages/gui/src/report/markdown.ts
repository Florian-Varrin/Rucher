export type Span =
  | { type: 'text'; text: string }
  | { type: 'code'; text: string }
  | { type: 'strong'; children: Span[] }
  | { type: 'em'; children: Span[] }
  | { type: 'link'; href: string; children: Span[] };

export interface List {
  ordered: boolean;
  // The first number of an ordered list that does not begin at 1.
  start?: number;
  // Each item's texts and sublists, in the order written.
  items: (string | List)[][];
}

export type Align = 'left' | 'center' | 'right' | null;

export type Block =
  | { type: 'heading'; level: number; text: string }
  // indent: the columns the fence sat at, inside a list item.
  | { type: 'code'; lang: string; text: string; indent: number }
  | ({ type: 'list' } & List)
  | { type: 'table'; align: Align[]; header: string[]; rows: string[][] }
  | { type: 'text'; text: string };

// No two neighbouring parts take the same characters, so that a failing match stays linear.
const FENCE = /^( *)(`{3,}|~{3,})\s*(?:([\w+-]+)\s*)?$/;
const HEADING = /^(#{1,6})\s(.*)$/;
const ITEM = /^( *)([-*]|\d+\.)\s(.*)$/;
const DELIMITER = /^:?-+:?$/;

function closes(line: string, marker: string): boolean {
  const trimmed = line.trim();
  return trimmed.length >= marker.length && trimmed === marker[0]!.repeat(trimmed.length);
}

// Where the code a run of backticks opens ends: with the next run of the same length.
function codeEnds(row: string): Map<number, number> {
  const ends = new Map<number, number>();
  const last = new Map<number, number>();
  for (const { 0: run, index } of row.matchAll(/`+/g)) {
    const from = last.get(run.length);
    if (from !== undefined) ends.set(from, index + run.length - 1);
    last.set(run.length, index);
  }
  return ends;
}

// The cells of a table row, or null when no `|` splits the line.
function cells(line: string): string[] | null {
  const row = line.trim();
  const ends = codeEnds(row);
  const found: string[] = [];
  let from = 0;
  const cell = (to: number) => row.slice(from, to).trim().replaceAll('\\|', '|');
  for (let at = 0; at < row.length; at++) {
    if (row[at] === '\\' && row[at + 1] === '|') at++;
    else if (row[at] === '`') at = ends.get(at) ?? at;
    else if (row[at] === '|') {
      found.push(cell(at));
      from = at + 1;
    }
  }
  if (found.length === 0) return null;
  found.push(cell(row.length));
  // The outer pipes are optional: they hold no cell.
  if (found[0] === '') found.shift();
  if (found.length > 1 && found.at(-1) === '') found.pop();
  return found;
}

function alignments(line: string): Align[] | null {
  const marks = cells(line);
  if (!marks?.every((mark) => DELIMITER.test(mark))) return null;
  return marks.map((mark) => {
    if (mark.endsWith(':')) return mark.startsWith(':') ? 'center' : 'right';
    return mark.startsWith(':') ? 'left' : null;
  });
}

// What is past the last column stays in it, so that no text is lost. A short row is left short:
// filled up, the cells would grow as the source squared.
function fitted(row: string[], columns: number): string[] {
  if (row.length <= columns) return row;
  return [...row.slice(0, columns - 1), row.slice(columns - 1).join(' | ')];
}

// Markdown as blocks to show without HTML: headings, fenced code at any indentation, lists, tables,
// the rest as written.
export function markdownBlocks(source: string): Block[] {
  const blocks: Block[] = [];
  let text: string[] = [];
  // The open list and its sublists, each at the column of its markers.
  let lists: { indent: number; list: List }[] = [];
  // A blank line since the last item: only another item keeps the list open.
  let gap = false;
  const flushText = () => {
    const joined = text.join('\n').replace(/^\n+/, '').trimEnd();
    if (joined) blocks.push({ type: 'text', text: joined });
    text = [];
  };
  const flushList = () => {
    if (lists[0]) blocks.push({ type: 'list', ...lists[0].list });
    lists = [];
    gap = false;
  };
  const addList = (ordered: boolean, marker: string): List => {
    const start = ordered ? Number.parseInt(marker, 10) : 1;
    return { ordered, ...(start === 1 ? {} : { start }), items: [] };
  };
  const lines = source.split('\n');
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]!;
    const fence = FENCE.exec(line);
    if (fence) {
      const [, indent = '', marker = '', lang = ''] = fence;
      const body: string[] = [];
      while (++index < lines.length && !closes(lines[index]!, marker)) {
        const next = lines[index]!;
        const strip = Math.min(indent.length, next.length - next.trimStart().length);
        body.push(next.slice(strip));
      }
      flushList();
      flushText();
      blocks.push({ type: 'code', lang, text: body.join('\n'), indent: indent.length });
      continue;
    }
    const heading = HEADING.exec(line);
    if (heading) {
      flushList();
      flushText();
      blocks.push({ type: 'heading', level: heading[1]!.length, text: heading[2]!.trim() });
      continue;
    }
    if (lists.length > 0 && line.trim() === '') {
      gap = true;
      continue;
    }
    const item = ITEM.exec(line);
    if (item) {
      gap = false;
      flushText();
      const [, spaces = '', marker = '', content = ''] = item;
      const indent = spaces.length;
      const ordered = marker.endsWith('.');
      while (lists.length > 1 && indent < lists.at(-1)!.indent) lists.pop();
      let level = lists.at(-1);
      if (level && indent > level.indent + 1) {
        const list = addList(ordered, marker);
        level.list.items.at(-1)!.push(list);
        lists.push((level = { indent, list }));
      } else if (level && level.list.ordered !== ordered) {
        if (lists.length === 1) {
          flushList();
          level = undefined;
        } else {
          const list = addList(ordered, marker);
          lists.at(-2)!.list.items.at(-1)!.push(list);
          level = lists[lists.length - 1] = { indent, list };
        }
      }
      if (!level) lists.push((level = { indent, list: addList(ordered, marker) }));
      level.list.items.push([content.trimStart()]);
      continue;
    }
    const align = alignments(lines[index + 1] ?? '');
    const header = align && cells(line);
    if (header && header.length === align.length) {
      flushList();
      flushText();
      const rows: string[][] = [];
      for (index += 2; index < lines.length; index++) {
        const next = lines[index]!;
        if (FENCE.test(next) || HEADING.test(next) || ITEM.test(next)) break;
        const row = cells(next);
        if (!row) break;
        rows.push(fitted(row, align.length));
      }
      index--;
      blocks.push({ type: 'table', align, header, rows });
      continue;
    }
    const indent = line.length - line.trimStart().length;
    if (lists.length > 0 && !gap && indent > lists[0]!.indent) {
      while (lists.length > 1 && indent <= lists.at(-1)!.indent) lists.pop();
      const parts = lists.at(-1)!.list.items.at(-1)!;
      const last = parts.at(-1);
      // After a sublist, the line stays after it.
      if (typeof last === 'string') parts[parts.length - 1] = `${last} ${line.trim()}`;
      else parts.push(line.trim());
      continue;
    }
    flushList();
    text.push(line);
  }
  flushList();
  flushText();
  return blocks;
}

function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || !a || !b) return false;
  const keys = Object.keys(a);
  return (
    keys.length === Object.keys(b).length &&
    keys.every((key) => same(a[key as keyof typeof a], b[key as keyof typeof b]))
  );
}

// A text that grows changes its last block or two: the others keep their object.
export function keepBlocks(blocks: Block[], before: readonly Block[] | undefined): Block[] {
  return before
    ? blocks.map((block, index) => (same(block, before[index]) ? before[index]! : block))
    : blocks;
}

type Stars = '*' | '**' | '***';

interface Opener {
  kind: Stars | '[';
  // Where it stands in the output: its text stays there if nothing closes it.
  at: number;
}

// Past this, a marker stays as written: the spans are drawn by recursion.
const MAX_DEPTH = 32;
const SPECIAL = /[`*[\]]|(?<![a-z\d])(?:https?:\/\/|mailto:)/gi;
// Links come from model output: the schemes the desktop shell opens, and no other.
const SCHEME = /\((https?:|mailto:)/iy;
const SPACE = /\s/;
const ADDRESS_END = /[\s<>"`]/;
const PUNCTUATION = /[.,;:!?'*…»”’]/;

const text = (value: string): Span => ({ type: 'text', text: value });

function joined(spans: Span[]): Span[] {
  const out: Span[] = [];
  for (const span of spans) {
    const last = out.at(-1);
    if (span.type !== 'text') out.push(span);
    else if (span.text === '') continue;
    else if (last?.type === 'text') last.text += span.text;
    else out.push(text(span.text));
  }
  return out;
}

function starred(length: number, children: Span[]): Span {
  if (length === 1) return { type: 'em', children };
  return { type: 'strong', children: length === 2 ? children : [{ type: 'em', children }] };
}

// Where each parenthesis closes, when no space comes first.
function parentheses(source: string): Map<number, number> {
  const ends = new Map<number, number>();
  const open: number[] = [];
  for (const { 0: char, index } of source.matchAll(/[()\s]/g)) {
    if (char === '(') open.push(index);
    else if (char !== ')') open.length = 0;
    else if (open.length > 0) ends.set(open.pop()!, index);
  }
  return ends;
}

// Where a bare address stops: before the punctuation after it, a bracket it did not open, or stars
// that close an emphasis.
function addressEnd(source: string, from: number, closes: (stars: number) => boolean): number {
  let round = 0;
  let square = 0;
  let end = from;
  for (; end < source.length && !ADDRESS_END.test(source[end]!); end++) {
    const char = source[end];
    if (char === '(') round++;
    else if (char === '[') square++;
    else if (char === ')' && --round < 0) break;
    else if (char === ']' && --square < 0) break;
    else if (char === '*') {
      let after = end + 1;
      while (source[after] === '*') after++;
      if (closes(after - end)) break;
      end = after - 1;
    }
  }
  while (end > from && PUNCTUATION.test(source[end - 1]!)) end--;
  return end;
}

// A link holds no other link.
function unlinked(spans: Span[]): Span[] {
  return joined(
    spans.flatMap((span) => {
      if (span.type === 'link') return unlinked(span.children);
      if (span.type === 'strong' || span.type === 'em')
        return [{ ...span, children: unlinked(span.children) }];
      return [{ ...span }];
    }),
  );
}

// Code, emphasis and links, read in one pass: the time stays linear whatever is left open.
export function markdownSpans(source: string): Span[] {
  const out: Span[] = [];
  const open: Opener[] = [];
  const counts = { '*': 0, '**': 0, '***': 0, '[': 0 };
  let ends: Map<number, number> | undefined;
  const push = (kind: Opener['kind']): void => {
    if (open.length < MAX_DEPTH) {
      open.push({ kind, at: out.length });
      counts[kind]++;
    }
    out.push(text(kind));
  };
  const pop = (): Opener => {
    const opener = open.pop()!;
    counts[opener.kind]--;
    return opener;
  };
  const takes = (kind: Opener['kind'], stars: number): boolean =>
    kind !== '[' && (stars === 3 || kind === '***' || kind.length === stars);
  const anyTakes = (stars: number): boolean =>
    (Object.keys(counts) as Opener['kind'][]).some((k) => counts[k] > 0 && takes(k, stars));
  // Closes as many of the run's stars as openers take, and answers how many are left.
  const close = (stars: number): number => {
    while (stars > 0) {
      if (!anyTakes(stars)) break;
      while (!takes(open.at(-1)!.kind, stars)) pop();
      const opener = open.at(-1)!;
      const used = Math.min(stars, opener.kind.length);
      const children = joined(out.splice(opener.at + 1));
      if (used === opener.kind.length) {
        pop();
        out.pop();
      } else {
        counts[opener.kind]--;
        opener.kind = '*'.repeat(opener.kind.length - used) as Stars;
        counts[opener.kind]++;
        out[opener.at] = text(opener.kind);
      }
      out.push(starred(used, children));
      stars -= used;
    }
    return stars;
  };
  const link = (at: number): number | null => {
    SCHEME.lastIndex = at;
    const scheme = SCHEME.exec(source)?.[1];
    if (!scheme) return null;
    const end = (ends ??= parentheses(source)).get(at);
    return end !== undefined && end > at + 1 + scheme.length ? end : null;
  };
  let last = 0;
  SPECIAL.lastIndex = 0;
  for (let match = SPECIAL.exec(source); match; match = SPECIAL.exec(source)) {
    const at = match.index;
    const char = match[0];
    out.push(text(source.slice(last, at)));
    last = at + 1;
    if (char.length > 1) {
      const from = at + char.length;
      const end = addressEnd(source, from, (stars) => stars <= 3 && anyTakes(stars));
      if (end > from) {
        const href = source.slice(at, end);
        out.push({ type: 'link', href, children: [text(href)] });
      } else out.push(text(char));
      last = Math.max(end, from);
    } else if (char === '`') {
      const end = source.indexOf('`', at + 1);
      if (end > at + 1) {
        out.push({ type: 'code', text: source.slice(at + 1, end) });
        last = end + 1;
      } else out.push(text(char));
    } else if (char === '[') {
      push('[');
    } else if (char === ']') {
      const end = counts['['] > 0 ? link(at + 1) : null;
      if (end === null) {
        out.push(text(char));
        // Its bracket opens nothing any more: the text stays.
        const bracket = open.findLastIndex((opener) => opener.kind === '[');
        if (bracket >= 0) {
          open.splice(bracket, 1);
          counts['[']--;
        }
      } else {
        while (open.at(-1)!.kind !== '[') pop();
        const opener = pop();
        const children = unlinked(out.splice(opener.at + 1));
        out.pop();
        out.push({ type: 'link', href: source.slice(at + 2, end), children });
        last = end + 1;
      }
    } else {
      while (source[last] === '*') last++;
      let stars = last - at;
      // A star with a space on the side it would hold is only a star.
      const opens = last < source.length && !SPACE.test(source[last]!);
      const closes = at > 0 && !SPACE.test(source[at - 1]!);
      if (stars <= 3) {
        if (closes) stars = close(stars);
        if (stars > 0 && opens) push('*'.repeat(stars) as Stars);
        else out.push(text('*'.repeat(stars)));
      } else out.push(text(source.slice(at, last)));
    }
    SPECIAL.lastIndex = last;
  }
  out.push(text(source.slice(last)));
  return joined(out);
}
