import MarkdownIt from 'markdown-it';

/** A markdown heading and the lines of its section, counted from 0, `end` excluded. */
export interface SpecHeading {
  level: number;
  title: string;
  start: number;
  end: number;
}

export interface SpecSectionText {
  text: string;
  /** The whole title of its heading. */
  heading: string;
  /** Its first and last lines in the file, counted from 1. */
  from: number;
  to: number;
}

export interface SpecDocument {
  headings: SpecHeading[];
  /**
   * The section of the first heading starting with `title` and going on with no more of the same
   * word or number, else of the first starting with it.
   */
  section(title: string): SpecSectionText | undefined;
}

// Only the blocks are asked for, and parsing the text inside them costs most of the time.
const markdownBlocks = new MarkdownIt('commonmark').disable(['inline', 'text_join']);

// Markdown has no frontmatter: its closing `---` would underline a heading.
function withoutFrontmatter(lines: readonly string[]): string[] {
  const end =
    lines[0] === '---'
      ? lines.findIndex((line, at) => at > 0 && (line === '---' || line === '...'))
      : -1;
  return lines.map((line, at) => (at <= end ? '' : line));
}

// A heading inside a list or a quote opens no section of the document.
function headingsOf(lines: readonly string[]): SpecHeading[] {
  const tokens = markdownBlocks.parse(withoutFrontmatter(lines).join('\n'), {});
  const headings = tokens.flatMap((token, at): SpecHeading[] => {
    if (token.type !== 'heading_open' || token.level > 0 || !token.map) return [];
    const title = tokens[at + 1]!.content.replace(/\s*\n\s*/g, ' ');
    return [{ level: Number(token.tag.slice(1)), title, start: token.map[0], end: lines.length }];
  });
  headings.forEach((opened, at) => {
    const next = headings.slice(at + 1).find((other) => other.level <= opened.level);
    if (next) opened.end = next.start;
  });
  return headings;
}

// More of the word or number the title ends in, as `0` or `.5` after `1`.
const goesOn = /^[._-]?[\p{L}\p{N}]/u;

/** A markdown text parsed once, for the sections asked of it. */
export function specDocument(text: string): SpecDocument {
  const lines = text.replace(/^\uFEFF/, '').split(/\r\n|\r|\n/);
  if (lines.at(-1) === '') lines.pop();
  const headings = headingsOf(lines);
  return {
    headings,
    section(title) {
      const starting = headings.filter((candidate) => candidate.title.startsWith(title));
      const heading =
        starting.find((candidate) => !goesOn.test(candidate.title.slice(title.length))) ??
        starting[0];
      if (!heading) return undefined;
      const own = lines.slice(heading.start, heading.end);
      while (own.length && !own.at(-1)!.trim()) own.pop();
      const to = heading.start + own.length;
      return { text: `${own.join('\n')}\n`, heading: heading.title, from: heading.start + 1, to };
    },
  };
}
