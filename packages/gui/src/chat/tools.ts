import type { ToolCategory } from '@rucher/protocol';

export type ToolStatus = 'started' | 'done' | 'failed';

// A call as the server words it: the client knows no tool, only its line and its kind.
export interface ToolCall {
  id: string;
  name: string;
  line: string;
  category: ToolCategory;
  target?: string;
  raw: unknown;
  status: ToolStatus;
  output?: unknown;
}

const MAX_LINE = 80;

function shorten(text: string): string {
  const line = text.split('\n')[0]!.trim();
  return line.length > MAX_LINE ? `${line.slice(0, MAX_LINE - 1)}…` : line;
}

// The server wraps what a call acts on in backticks: "reads `src/a.ts`".
export function lineParts(line: string): { text: string; code: boolean }[] {
  return line
    .split(/`([^`]*)`/)
    .map((text, index) => ({ text, code: index % 2 === 1 }))
    .filter((part) => part.text !== '');
}

// Control, format, separator and ignorable characters, lone surrogates, the blank braille cell and any
// space but the plain one; the line break, the tab and an emoji's joiner and variation selector aside.
const HIDDEN =
  /(?![\n\t ]|(?<=[\p{Extended_Pictographic}\p{Emoji_Modifier}\uFE0F])\u200D(?=\p{Extended_Pictographic})|(?<=\p{Extended_Pictographic})\uFE0F)[\p{Cc}\p{Cf}\p{Cs}\p{Z}\p{Default_Ignorable_Code_Point}\u2800]/gu;

// What draws nothing, passes for a space or reorders what is drawn shows as its escape: a command reads as it runs.
export function visible(text: string): string {
  return text.replace(HIDDEN, (char) => {
    const hex = char.codePointAt(0)!.toString(16);
    return hex.length > 4 ? `\\u{${hex}}` : `\\u${hex.padStart(4, '0')}`;
  });
}

// The line as plain text, for a status row.
export function plainLine(line: string): string {
  return visible(line.replaceAll('`', ''));
}

// The call whole, as the harness gave it.
export function rawText(raw: unknown): string | null {
  if (raw === null || raw === undefined) return null;
  const text = typeof raw === 'string' ? raw : JSON.stringify(raw, null, 2);
  return text === '{}' ? null : text;
}

function textBlock(block: unknown): string | null {
  const text = (block as Record<string, unknown> | null)?.text;
  return typeof text === 'string' && text !== '' ? text : null;
}

// A failed call's whole output.
export function failureDetail(output: unknown): string | null {
  const text =
    typeof output === 'string'
      ? output
      : Array.isArray(output)
        ? output
            .map((block) => (typeof block === 'string' ? block : textBlock(block)))
            .filter((part): part is string => part !== null)
            .join('\n')
        : null;
  return text?.trim() || null;
}

// Its first line: "2 tests failed".
export function failureText(output: unknown): string | null {
  const line = failureDetail(output)?.split('\n')[0];
  return line ? shorten(line) : null;
}

const SEGMENTS = 3;

function count(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

// A stretch of calls in a few words: "Edited 3 files, explored 8 files, 7 searches +2". A file
// counts once, as edited when it was also read; the segments come in order of first appearance.
export function workSummary(tools: Pick<ToolCall, 'id' | 'category' | 'target'>[]): string {
  const files = new Map<ToolCategory, Set<string>>();
  const counts = new Map<ToolCategory, number>();
  const order: ToolCategory[] = [];
  for (const tool of tools) {
    if (!order.includes(tool.category)) order.push(tool.category);
    counts.set(tool.category, (counts.get(tool.category) ?? 0) + 1);
    const seen = files.get(tool.category) ?? new Set<string>();
    seen.add(tool.target ?? `#${tool.id}`);
    files.set(tool.category, seen);
  }
  for (const target of files.get('edit') ?? []) files.get('read')?.delete(target);
  const phrases = order.flatMap((category): string[] => {
    const n = counts.get(category) ?? 0;
    const distinct = files.get(category)?.size ?? 0;
    switch (category) {
      case 'edit':
        return [`edited ${count(distinct, 'file')}`];
      case 'read':
        return distinct > 0 ? [`explored ${count(distinct, 'file')}`] : [];
      case 'search':
        return [count(n, 'search', 'searches')];
      case 'run':
        return [`ran ${count(n, 'command')}`];
      case 'other':
        return [count(n, 'other call')];
    }
  });
  const shown = phrases.slice(0, SEGMENTS).join(', ');
  const rest = phrases.length - SEGMENTS;
  const line = rest > 0 ? `${shown} +${rest}` : shown;
  return line.charAt(0).toUpperCase() + line.slice(1);
}
