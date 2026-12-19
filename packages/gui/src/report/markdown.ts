export type Span =
  | { type: 'text'; text: string }
  | { type: 'code'; text: string }
  | { type: 'strong'; text: string }
  | { type: 'em'; text: string }
  | { type: 'link'; text: string; href: string };

export type Block =
  | { type: 'heading'; level: number; text: string }
  // indent: the columns the fence sat at, inside a list item.
  | { type: 'code'; lang: string; text: string; indent: number }
  | { type: 'list'; ordered: boolean; items: string[] }
  | { type: 'text'; text: string };

const FENCE = /^( *)(`{3,}|~{3,})\s*([\w+-]*)\s*$/;
const HEADING = /^(#{1,6})\s+(.*)$/;
const BULLET = /^[-*]\s+(.*)$/;
const NUMBERED = /^\d+\.\s+(.*)$/;

function closes(line: string, marker: string): boolean {
  const trimmed = line.trim();
  return trimmed.length >= marker.length && trimmed === marker[0]!.repeat(trimmed.length);
}

// Markdown as blocks to show without HTML: headings, fenced code at any indentation, lists, the rest
// as written.
export function markdownBlocks(source: string): Block[] {
  const blocks: Block[] = [];
  let text: string[] = [];
  let list: { ordered: boolean; items: string[] } | null = null;
  const flushText = () => {
    const joined = text.join('\n').replace(/^\n+|\s+$/g, '');
    if (joined) blocks.push({ type: 'text', text: joined });
    text = [];
  };
  const flushList = () => {
    if (!list) return;
    blocks.push({ type: 'list', ordered: list.ordered, items: list.items });
    list = null;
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
    const bullet = BULLET.exec(line);
    const numbered = NUMBERED.exec(line);
    if (bullet || numbered) {
      flushText();
      const ordered = numbered !== null;
      if (!list || list.ordered !== ordered) {
        flushList();
        list = { ordered, items: [] };
      }
      list.items.push((bullet ?? numbered)![1]!);
      continue;
    }
    flushList();
    text.push(line);
  }
  flushList();
  flushText();
  return blocks;
}

const INLINE = /`([^`]+)`|\*\*([^*]+)\*\*|\*([^*]+)\*|\[([^\]]+)\]\((https?:[^)\s]+)\)/g;

export function markdownSpans(source: string): Span[] {
  const spans: Span[] = [];
  let last = 0;
  for (const match of source.matchAll(INLINE)) {
    const at = match.index ?? 0;
    if (at > last) spans.push({ type: 'text', text: source.slice(last, at) });
    if (match[1] !== undefined) spans.push({ type: 'code', text: match[1] });
    else if (match[2] !== undefined) spans.push({ type: 'strong', text: match[2] });
    else if (match[3] !== undefined) spans.push({ type: 'em', text: match[3] });
    else spans.push({ type: 'link', text: match[4]!, href: match[5]! });
    last = at + match[0].length;
  }
  if (last < source.length) spans.push({ type: 'text', text: source.slice(last) });
  return spans;
}
