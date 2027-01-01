import { isDeepStrictEqual } from 'node:util';
import {
  LEVEL_WORDS,
  LoadSchema,
  RucherError,
  type RunPair,
  RunPairSchema,
} from '@rucher/protocol';
import { unsafeStepText } from '@rucher/render';
import { isMap, isScalar, isSeq, type Node, type Pair, type Scalar, type YAMLMap } from 'yaml';
import type { RunField } from './plan-check.ts';
import type { StepsBlock } from './plan-blocks.ts';
import { planBlock } from './plan-steps.ts';

// In offsets of the plan's text.
interface Splice {
  from: number;
  to: number;
  text: string;
}

class Unsafe {
  constructor(readonly offset: number) {}
}

const PLAIN = /^[\w./:-]+$/;
const quoted = (value: string): string =>
  PLAIN.test(value) ? value : `'${value.replaceAll("'", "''")}'`;
const flowMap = (run: RunPair): string => {
  const keys = Object.entries(run).map(([key, value]) => `${key}: ${quoted(value as string)}`);
  return `{ ${keys.join(', ')} }`;
};

const COMMENT = /(^|[\s,[\]{}])#/;

/** The block's YAML seen in the plan's text: what it is read from has no quote marks nor indent. */
function sourceOf(content: string, block: StepsBlock) {
  const lines = content.split('\n');
  const starts: number[] = [];
  let offset = 0;
  for (const line of lines) {
    starts.push(offset);
    offset += line.length + 1;
  }
  const yaml = block.yaml.split('\n');
  const bare = (index: number) => lines[block.line + index]!.replace(/\r$/, '');
  const prefix = (index: number) => bare(index).slice(0, bare(index).length - yaml[index]!.length);
  // Line and column of an offset of the YAML, both from 0.
  const at = (inYaml: number) => {
    const { line, col } = block.lines.linePos(inYaml);
    return { line: line - 1, column: col - 1 };
  };
  return {
    yaml,
    at,
    prefix,
    offset(inYaml: number): number {
      const { line, column } = at(inYaml);
      return starts[block.line + line]! + prefix(line).length + column;
    },
    lineStart: (index: number): number => starts[block.line + index]!,
    lineEnd: (index: number): number => starts[block.line + index]! + bare(index).length,
    eol: (index: number): string => (lines[block.line + index]!.endsWith('\r') ? '\r\n' : '\n'),
  };
}

type Source = ReturnType<typeof sourceOf>;

const rangeOf = (node: unknown): [number, number] => {
  const range = (node as Node | null)?.range;
  if (!range) throw new Unsafe(0);
  return [range[0], range[1]];
};

// Neither an alias, nor something an alias elsewhere or a tag gives another meaning to.
function own(node: unknown): boolean {
  const { anchor, tag, source } = (node ?? {}) as {
    anchor?: string;
    tag?: string;
    source?: unknown;
  };
  const alias = typeof source === 'string' && !isScalar(node);
  return !anchor && !tag && !alias;
}

function pairOf(map: YAMLMap, key: string): Pair | undefined {
  return map.items.find((pair) => isScalar(pair.key) && pair.key.value === key);
}

// Where a value's last character sits: a block map's range may run over what follows it.
function endOf(node: unknown): number {
  if (isMap(node) && !node.flow) return endOf(node.items.at(-1)!.value);
  return rangeOf(node)[1];
}

const oneLine = (source: Source, node: unknown): boolean => {
  const [from, to] = rangeOf(node);
  return source.at(from).line === source.at(to).line;
};

function replaceValue(source: Source, node: unknown, text: string): Splice {
  const [from, to] = rangeOf(node);
  const { type } = node as Scalar;
  if (!isScalar(node) || !own(node) || !oneLine(source, node)) throw new Unsafe(from);
  if (type !== 'PLAIN' && type !== 'QUOTE_SINGLE' && type !== 'QUOTE_DOUBLE') {
    throw new Unsafe(from);
  }
  return { from: source.offset(from), to: source.offset(to), text };
}

function requote(node: unknown, value: string): string {
  const { type } = node as Scalar;
  if (type === 'QUOTE_DOUBLE') return JSON.stringify(value);
  if (type === 'QUOTE_SINGLE') return `'${value.replaceAll("'", "''")}'`;
  return quoted(value);
}

function addKey(source: Source, map: YAMLMap, after: Pair, text: string): Splice {
  const [from, to] = rangeOf(after.value);
  if (map.flow) {
    const offset = source.offset(to);
    return { from: offset, to: offset, text: `, ${text}` };
  }
  if (!isScalar(after.value) || !oneLine(source, after.value)) throw new Unsafe(from);
  const { line } = source.at(to);
  const { column } = source.at(rangeOf(map.items[0]!.key)[0]);
  const offset = source.lineEnd(line);
  const added = `${source.eol(line)}${source.prefix(line)}${' '.repeat(column)}${text}`;
  return { from: offset, to: offset, text: added };
}

// A key and its value, gone with the lines, or the commas, that only held them.
function removeKey(source: Source, content: string, map: YAMLMap, pair: Pair): Splice {
  const index = map.items.indexOf(pair);
  const [start] = rangeOf(pair.key);
  if (map.flow) {
    const next = map.items[index + 1];
    const [from, to] = next
      ? [start, rangeOf(next.key)[0]]
      : [rangeOf(map.items[index - 1]!.value)[1], rangeOf(pair.value)[1]];
    const splice = { from: source.offset(from), to: source.offset(to), text: '' };
    if (content.slice(splice.from, splice.to).includes('#')) throw new Unsafe(start);
    return splice;
  }
  const first = source.at(start);
  const last = source.at(endOf(pair.value)).line;
  // A list dash or another key shares the line.
  if (source.yaml[first.line]!.slice(0, first.column).trim()) throw new Unsafe(start);
  if (source.yaml.slice(first.line, last + 1).some((line) => COMMENT.test(line))) {
    throw new Unsafe(start);
  }
  return { from: source.lineStart(first.line), to: source.lineStart(last + 1), text: '' };
}

function splicesOf(
  source: Source,
  content: string,
  step: YAMLMap,
  field: RunField,
  value: string | null,
  next: RunPair,
): Splice | undefined {
  const runPair = pairOf(step, 'run');
  const empty = Object.keys(next).length === 0;
  if (!runPair) {
    if (value === null) return undefined;
    const after = pairOf(step, 'kind') ?? pairOf(step, 'preset') ?? pairOf(step, 'id');
    if (!after) throw new Unsafe(rangeOf(step)[0]);
    return addKey(source, step, after, `run: ${flowMap(next)}`);
  }
  const run = runPair.value;
  const [start] = rangeOf(run);
  if (!own(run)) throw new Unsafe(start);
  if (isScalar(run)) {
    if (empty) return removeKey(source, content, step, runPair);
    const short = next.effort === undefined && next.harness !== undefined;
    const written = [next.harness, next.model].filter(Boolean).join('/');
    return replaceValue(source, run, short ? requote(run, written) : flowMap(next));
  }
  if (!isMap(run) || run.items.some((pair) => !own(pair.key))) throw new Unsafe(start);
  const target = pairOf(run, field);
  if (value !== null) {
    if (target) return replaceValue(source, target.value, requote(target.value, value));
    const last = run.items.at(-1);
    if (last) return addKey(source, run, last, `${field}: ${quoted(value)}`);
    const [from, to] = rangeOf(run);
    const splice = { from: source.offset(from), to: source.offset(to), text: flowMap(next) };
    if (content.slice(splice.from, splice.to).includes('#')) throw new Unsafe(from);
    return splice;
  }
  if (!target) return undefined;
  if (run.items.length > 1) return removeKey(source, content, run, target);
  return removeKey(source, content, step, runPair);
}

interface Read {
  root: { steps: Record<string, unknown>[] };
  index: number;
  step: YAMLMap;
}

function readStep(block: StepsBlock, id: string): Read | undefined {
  if (!block.closed || block.document.errors.length > 0) return undefined;
  const root = block.document.contents;
  if (!isMap(root)) return undefined;
  const list = pairOf(root, 'steps')?.value;
  if (!isSeq(list)) return undefined;
  const index = list.items.findIndex((item) => isMap(item) && item.get('id') === id);
  const step = list.items[index];
  if (!isMap(step)) return undefined;
  try {
    return { root: block.document.toJS() as Read['root'], index, step };
  } catch {
    // An alias without its anchor.
    return undefined;
  }
}

// From the end, so that no splice moves another.
const spliced = (content: string, splices: readonly Splice[]): string =>
  [...splices]
    .sort((a, b) => b.from - a.from)
    .reduce(
      (text, splice) => text.slice(0, splice.from) + splice.text + text.slice(splice.to),
      content,
    );

// The block's data, the run of the step at `index` read in any of its forms.
function meaning({ root, index }: Pick<Read, 'root' | 'index'>): unknown {
  const steps = root.steps.map((step, at) =>
    at === index && step.run !== undefined ? { ...step, run: RunPairSchema.parse(step.run) } : step,
  );
  return { ...root, steps };
}

// Writes one setting of a step into the text, then reads it back: nothing else may differ.
function editStep(
  content: string,
  id: string,
  change: (source: Source, read: Read, data: Record<string, unknown>) => Splice[] | undefined,
): string {
  const block = planBlock(content);
  const read = block && readStep(block, id);
  if (!block || !read) {
    throw new RucherError('INVALID_INPUT', unsafeStepText(id, block?.line ?? 1));
  }
  const source = sourceOf(content, block);
  try {
    const { root, index, step } = read;
    const at = rangeOf(step)[0];
    if (!own(step) || step.items.some(({ key }) => !isScalar(key) || key.value === '<<')) {
      throw new Unsafe(at);
    }
    const expected = structuredClone(root);
    const splices = change(source, read, expected.steps[index]!);
    if (!splices) return content;
    const result = spliced(content, splices);
    const after = planBlock(result);
    const found = after && readStep(after, id);
    if (!found || !isDeepStrictEqual(meaning(found), meaning({ root: expected, index }))) {
      throw new Unsafe(at);
    }
    return result;
  } catch (error) {
    if (!(error instanceof Unsafe) && !(error instanceof Error && error.name === 'ZodError')) {
      throw error;
    }
    const offset = error instanceof Unsafe ? error.offset : read.step.range![0];
    const line = block.line + source.at(offset).line + 1;
    throw new RucherError('INVALID_INPUT', unsafeStepText(id, line));
  }
}

/**
 * The plan's text with one field of a step's run written, or removed with a null value. Only the
 * lines of that setting change; refused when the way the step is written does not allow it.
 */
export function editStepRun(
  content: string,
  id: string,
  field: RunField,
  value: string | null,
): string {
  return editStep(content, id, (source, { root, index, step }, data) => {
    const written = root.steps[index]!['run'];
    const current = written === undefined ? {} : RunPairSchema.safeParse(written).data;
    if (!current) throw new Unsafe(rangeOf(step)[0]);
    const next: Record<string, unknown> = { ...current };
    if (value === null) delete next[field];
    else next[field] = value;
    const splice = splicesOf(source, content, step, field, value, next as RunPair);
    if (!splice) return undefined;
    if (Object.keys(next).length === 0) delete data['run'];
    else data['run'] = next;
    return [splice];
  });
}

const isPlain = (node: unknown): boolean => (node as Scalar).type === 'PLAIN';

const loadPairs = (step: YAMLMap): Pair[] =>
  ['load', 'level'].flatMap((key) => pairOf(step, key) ?? []);

// `load: <word>` over the key and value of a load written either way.
function writeLoad(source: Source, pair: Pair, word: string): Splice[] {
  const key = pair.key as Scalar;
  // As in `{"level":4}`, where a bare word would not read as a value.
  const against = rangeOf(pair.value)[0] === rangeOf(key)[1] + 1;
  const bare = against ? JSON.stringify(word) : word;
  return [
    ...(key.value === 'load' ? [] : [replaceValue(source, key, requote(key, 'load'))]),
    replaceValue(source, pair.value, isPlain(pair.value) ? bare : requote(pair.value, word)),
  ];
}

/** As `editStepRun`, for the load of a step: a word, or null to leave it out. */
export function editStepLoad(content: string, id: string, value: string | null): string {
  const level = value === null ? undefined : LoadSchema.safeParse(value);
  if (level && !level.success) {
    throw new RucherError('INVALID_INPUT', level.error.issues[0]!.message);
  }
  const word = level && LEVEL_WORDS[level.data];
  return editStep(content, id, (source, { step }, data) => {
    const pairs = loadPairs(step);
    if (pairs.length > 1) throw new Unsafe(rangeOf(step)[0]);
    const [pair] = pairs;
    if (word === undefined && !pair) return undefined;
    delete data['level'];
    delete data['load'];
    if (word === undefined) return [removeKey(source, content, step, pair!)];
    data['load'] = word;
    if (pair) return writeLoad(source, pair, word);
    const after = pairOf(step, 'kind') ?? pairOf(step, 'preset') ?? pairOf(step, 'id');
    if (!after) throw new Unsafe(rangeOf(step)[0]);
    return [addKey(source, step, after, `load: ${word}`)];
  });
}

/**
 * The plan's text with the load of every step in words, under `load`. A step whose load cannot be
 * rewritten alone stays as written, and so does a text whose steps cannot be read.
 */
export function loadsInWords(content: string): string {
  const block = planBlock(content);
  if (!block?.closed || block.document.errors.length > 0) return content;
  const root = block.document.contents;
  const list = isMap(root) ? pairOf(root, 'steps')?.value : undefined;
  if (!isSeq(list)) return content;
  let data: Read['root'];
  try {
    data = block.document.toJS() as Read['root'];
  } catch {
    return content;
  }
  const source = sourceOf(content, block);
  const splices: Splice[] = [];
  for (const [index, step] of list.items.entries()) {
    if (!isMap(step) || !own(step)) continue;
    const [pair, other] = loadPairs(step);
    if (!pair || other) continue;
    const key = (pair.key as Scalar).value as 'load' | 'level';
    const written = data.steps[index]![key];
    // `level` takes a number only: a word there is for the check to report.
    const level = LoadSchema.safeParse(written);
    if (!level.success || (key === 'level' && typeof written !== 'number')) continue;
    const word = LEVEL_WORDS[level.data];
    if (key === 'load' && written === word) continue;
    try {
      splices.push(...writeLoad(source, pair, word));
    } catch (error) {
      if (error instanceof Unsafe) continue;
      throw error;
    }
    delete data.steps[index]![key];
    data.steps[index]!['load'] = word;
  }
  if (splices.length === 0) return content;
  const result = spliced(content, splices);
  const after = planBlock(result);
  if (!after || after.document.errors.length > 0) return content;
  return isDeepStrictEqual(after.document.toJS(), data) ? result : content;
}
