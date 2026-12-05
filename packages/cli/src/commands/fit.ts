import { stripVTControlCharacters } from 'node:util';

// Emoji take two terminal columns and a variation selector none, so the legend wraps where the terminal would.
function charWidth(char: string): number {
  const code = char.codePointAt(0) ?? 0;
  if (code === 0xfe0f || code === 0x200d) return 0;
  return code >= 0x1f000 || (code >= 0x2300 && code <= 0x27bf) || (code >= 0x2b00 && code <= 0x2bff)
    ? 2
    : 1;
}

export function displayWidth(text: string): number {
  return Array.from(stripVTControlCharacters(text)).reduce(
    (width, char) => width + charWidth(char),
    0,
  );
}

export function wrapLegend(legend: string, columns: number): string[] {
  const lines: string[] = [];
  let line = '';
  for (const item of legend.split(' · ')) {
    const next = line ? `${line} · ${item}` : item;
    if (line && displayWidth(next) > columns) {
      lines.push(line);
      line = item;
    } else line = next;
  }
  if (line) lines.push(line);
  return lines;
}

function sectionName(header: string): string {
  return stripVTControlCharacters(header).replace(/ {2}.*$/, '');
}

function splitSections(body: string[]): string[][] {
  const sections: string[][] = [[]];
  for (const line of body) {
    if (line === '') sections.push([]);
    else sections.at(-1)?.push(line);
  }
  return sections.filter((section) => section.length > 0);
}

export interface FitInput {
  head: string[];
  body: string[];
  bottom: string[];
  rows: number;
  cutOrder: readonly string[];
  more: (count: number) => string;
}

// The bottom block (legend, key hints) holds the last rows so it never moves; content gives way above it.
export function fitToRows({ head, body, bottom, rows, cutOrder, more }: FitInput): string[] {
  const room = rows - bottom.length - 1;
  if (room < 1) return bottom.slice(-rows);
  const sections = splitSections(body);
  const content = () => [
    ...head,
    ...sections.flatMap((section, index) => (index ? ['', ...section] : section)),
  ];
  for (const name of cutOrder) {
    const overflow = content().length - room;
    if (overflow <= 0) break;
    const section = sections.find((candidate) => sectionName(candidate[0] ?? '') === name);
    if (!section || section.length <= 2) continue;
    const items = section.length - 1;
    const keep = Math.max(items - overflow - 1, 0);
    section.splice(1 + keep, items - keep, more(items - keep));
  }
  let lines = content();
  if (lines.length > room) {
    const kept = lines.slice(0, room - 1);
    lines = [...kept, more(lines.length - kept.length)];
  }
  return [...lines, ...Array<string>(rows - bottom.length - lines.length).fill(''), ...bottom];
}
