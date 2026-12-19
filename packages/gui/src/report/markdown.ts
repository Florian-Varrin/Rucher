export type Block =
  | { type: 'heading'; level: number; text: string }
  // indent: the columns the fence sat at, inside a list item.
  | { type: 'code'; lang: string; text: string; indent: number }
  | { type: 'text'; text: string };

const FENCE = /^( *)(`{3,}|~{3,})\s*([\w+-]*)\s*$/;
const HEADING = /^(#{1,6})\s+(.*)$/;

function closes(line: string, marker: string): boolean {
  const trimmed = line.trim();
  return trimmed.length >= marker.length && trimmed === marker[0]!.repeat(trimmed.length);
}

// Markdown as blocks to show without HTML: headings, fenced code at any indentation, the rest as
// written.
export function markdownBlocks(source: string): Block[] {
  const blocks: Block[] = [];
  let text: string[] = [];
  const flush = () => {
    const joined = text.join('\n').replace(/^\n+|\s+$/g, '');
    if (joined) blocks.push({ type: 'text', text: joined });
    text = [];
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
      flush();
      blocks.push({ type: 'code', lang, text: body.join('\n'), indent: indent.length });
      continue;
    }
    const heading = HEADING.exec(line);
    if (heading) {
      flush();
      blocks.push({ type: 'heading', level: heading[1]!.length, text: heading[2]!.trim() });
      continue;
    }
    text.push(line);
  }
  flush();
  return blocks;
}
