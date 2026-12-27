import { type Document, LineCounter, parseDocument } from 'yaml';

interface Fenced {
  // Of the opening fence, from 1.
  line: number;
  // Empty when the fence names none.
  language: string;
  // Without what its fence sits in, as markdown reads it.
  yaml: string;
  closed: boolean;
}

// `rucher`: the plan's steps. `suspect`: maybe them, written wrong. `example`: somebody else's.
export type StepsKind = 'rucher' | 'suspect' | 'example';

export interface StepsBlock extends Fenced {
  kind: StepsKind;
  document: Document;
  lines: LineCounter;
  list: unknown;
}

// Quote marks, then the indent and list markers before a fence.
const FENCE = /^((?:[ \t]*>[ \t]?)*)([ \t]*(?:(?:[-*+]|\d+[.)])[ \t]+)*)(`{3,}|~{3,})(.*)$/;
const QUOTE = /^[ \t]*>[ \t]?/;

// A line out of its quote; undefined when the quote ended before it.
function unquote(line: string, depth: number): string | undefined {
  let rest = line;
  for (let level = 0; level < depth; level += 1) {
    if (!QUOTE.test(rest)) return undefined;
    rest = rest.replace(QUOTE, '');
  }
  return rest;
}

// Every code block that may be yaml, wherever it sits; an unclosed one runs to the end.
function yamlBlocks(content: string): Fenced[] {
  const text = content.replaceAll('\r\n', '\n').split('\n');
  const blocks: Fenced[] = [];
  for (let index = 0; index < text.length; index += 1) {
    const [, quotes, indent, fence, info] = FENCE.exec(text[index]!) ?? [];
    if (fence === undefined || (fence.startsWith('`') && info!.includes('`'))) continue;
    const depth = quotes!.split('>').length - 1;
    const closing = new RegExp(
      `^[ \\t]{0,${indent!.length + 3}}${fence[0]}{${fence.length},}[ \\t]*$`,
    );
    const strip = new RegExp(`^[ \\t]{0,${indent!.length}}`);
    const inside: string[] = [];
    let closed = false;
    let end = index + 1;
    for (; end < text.length; end += 1) {
      const line = unquote(text[end]!, depth);
      if (line === undefined) break;
      closed = closing.test(line);
      if (closed) break;
      inside.push(line.replace(strip, ''));
    }
    const language = info!
      .trim()
      .split(/[\s{,]/)[0]!
      .toLowerCase();
    if (['', 'yaml', 'yml'].includes(language)) {
      blocks.push({ line: index + 1, language, yaml: inside.join('\n'), closed });
    }
    // The line that ended a quote may open the next block.
    index = closed ? end : end - 1;
  }
  return blocks;
}

// What only a step of Rucher's has: CI files use `id` and `run` too.
const OWN_KEYS = ['title', 'kind', 'preset', 'brief', 'deps', 'target', 'continue', 'loop'];
const RAW_OWN_KEY = new RegExp(`(^|[\\s{,-])["']?(${OWN_KEYS.join('|')})["']?[ \\t]*:`, 'm');
const RAW_STEPS = /(^|[{,])[ \t]*["']?steps["']?[ \t]*:/m;

const isMapping = (value: unknown): value is object =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

// A count, or commands: another tool's `steps`, not a plan's written wrong.
function foreign(root: { steps: unknown }): boolean {
  const { steps } = root;
  const texts =
    Array.isArray(steps) && steps.length > 0 && steps.every((entry) => typeof entry === 'string');
  if (typeof steps !== 'number' && !texts) return false;
  return (
    Object.keys(root).length > 1 || (texts && (steps as string[]).some((entry) => /\s/.test(entry)))
  );
}

function kindOf(root: { steps: unknown }): StepsKind {
  const list = root.steps;
  if (foreign(root)) return 'example';
  if (!Array.isArray(list) || list.length === 0) return 'suspect';
  if (list.some((entry) => isMapping(entry) && OWN_KEYS.some((key) => key in entry))) {
    return 'rucher';
  }
  return list.some(isMapping) ? 'example' : 'suspect';
}

function stepsBlock(block: Fenced): StepsBlock | undefined {
  const lines = new LineCounter();
  const document = parseDocument(block.yaml, { lineCounter: lines, prettyErrors: false });
  let root: unknown;
  let read = document.errors.length === 0;
  if (read) {
    try {
      root = document.toJS();
    } catch {
      read = false;
    }
  }
  const own = RAW_OWN_KEY.test(block.yaml);
  let kind: StepsKind;
  let list: unknown;
  if (read) {
    if (!isMapping(root) || !('steps' in root)) return undefined;
    list = root.steps;
    kind = kindOf(root as { steps: unknown });
  } else {
    if (!RAW_STEPS.test(block.yaml)) return undefined;
    kind = own ? 'suspect' : 'example';
  }
  // Without a language, only Rucher's keys tell a block is meant as yaml steps.
  if (!block.language && !own) kind = 'example';
  // An unclosed block swallows the prose after it, so only its text says what it was.
  if (!block.closed && own && RAW_STEPS.test(block.yaml)) kind = 'rucher';
  return { ...block, kind, document, lines, list };
}

/** The code blocks of a plan with a `steps` key at their root. */
export function stepsBlocks(content: string): StepsBlock[] {
  return yamlBlocks(content).flatMap((block) => stepsBlock(block) ?? []);
}
