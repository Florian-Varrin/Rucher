import {
  RucherError,
  SPEC_INDEX_VERSION,
  type SpecEntry,
  type SpecIndex,
  type SpecIndexFile,
  SpecIndexFileSchema,
} from '@rucher/protocol';
import { readFileSync } from 'node:fs';
import { isMap, isNode, isScalar, isSeq, Lexer, LineCounter, parseDocument, visit } from 'yaml';

export const SPEC_INDEX_FILE = 'rucher-index.yaml';

type Path = readonly PropertyKey[];

interface Problem {
  offset: number;
  path: Path;
  message: string;
}

type Document = ReturnType<typeof parseDocument>;

function offsetOf(node: unknown): number | undefined {
  return isNode(node) ? node.range?.[0] : undefined;
}

/** The offset of the value at a path, else of the nearest node holding it. */
function offsetAt(document: Document, path: Path): number {
  for (let length = path.length; length > 0; length--) {
    const offset = offsetOf(document.getIn(path.slice(0, length), true));
    if (offset !== undefined) return offset;
  }
  return offsetOf(document.contents) ?? 0;
}

function entryNodes(document: Document): unknown[] {
  const entries = isMap(document.contents) ? document.contents.get('entries', true) : undefined;
  return isSeq(entries) ? entries.items : [];
}

function entryAt(document: Document, offset: number): number {
  return entryNodes(document).findIndex((node) => {
    const range = isNode(node) ? node.range : undefined;
    if (!range || offset < range[0]) return false;
    // An unclosed quote or bracket is reported at the very end of the text.
    return offset < range[2] || offset === document.range?.[2];
  });
}

function labelledEntry(document: Document, { path, offset }: Problem): number {
  if (path[0] === 'entries' && typeof path[1] === 'number') return path[1];
  return path.length ? -1 : entryAt(document, offset);
}

function entryLabel(document: Document, index: number): string {
  const node = entryNodes(document)[index];
  const path = isMap(node) ? node.get('path') : undefined;
  return `entry ${index + 1}${typeof path === 'string' ? ` (${path})` : ''}`;
}

function fieldName(path: Path): string {
  // An entry has its own label.
  const own = path[0] === 'entries' && path.length > 1 ? path.slice(2) : path;
  return own
    .map((part) => (typeof part === 'number' ? `item ${part + 1}` : String(part)))
    .join(' ');
}

function invalid(
  origin: string,
  document: Document,
  lines: LineCounter,
  problems: readonly Problem[],
): RucherError {
  const text = [...problems]
    .sort((a, b) => a.offset - b.offset)
    .map((problem) => {
      const { offset, path, message } = problem;
      const index = labelledEntry(document, problem);
      const where = index < 0 ? '' : `${entryLabel(document, index)}: `;
      const field = fieldName(path);
      return `line ${lines.linePos(offset).line}: ${where}${field ? `${field}: ` : ''}${message}`;
    });
  return new RucherError('CONFIG_INVALID', `${origin}: invalid spec index\n${text.join('\n')}`);
}

/** What YAML allows and an index does not: each would let one text read two ways. */
function yamlProblems(document: Document): Problem[] {
  const problems: Problem[] = [...document.errors, ...document.warnings].map((error) => ({
    offset: error.pos[0],
    path: [],
    message:
      error.code === 'MULTIPLE_DOCS'
        ? 'an index is one YAML document'
        : error.message.split(/ at line \d+/)[0]!,
  }));
  const refuse = (node: unknown, message: string) =>
    problems.push({ offset: offsetOf(node) ?? 0, path: [], message });
  if (document.directives?.yaml.explicit) {
    problems.push({ offset: 0, path: [], message: '%YAML directives are not allowed' });
  }
  visit(document, {
    Alias: (_, node) => void refuse(node, 'aliases are not allowed'),
    Node: (_, node) => {
      if (node.anchor) refuse(node, 'anchors are not allowed');
      if (node.tag) refuse(node, 'tags are not allowed');
    },
    Pair: (_, pair) => {
      const key = isScalar(pair.key) ? pair.key.value : undefined;
      // `__proto__` would pass the schema unseen.
      if (typeof key !== 'string' || key === '__proto__') {
        refuse(pair.key, `unknown key ${String(pair.key)}`);
      }
    },
  });
  return problems;
}

function versionProblem(document: Document): Problem | undefined {
  const node = isMap(document.contents) ? document.contents.get('version', true) : undefined;
  const problem = (message: string) => ({ offset: offsetOf(node) ?? 0, path: [], message });
  if (!isMap(document.contents)) return problem('an index holds version and entries');
  if (!isScalar(node)) return problem(`version is required: version: ${SPEC_INDEX_VERSION}`);
  if (node.type === 'PLAIN' && node.source === String(SPEC_INDEX_VERSION)) return undefined;
  if (typeof node.value === 'number' && node.value !== SPEC_INDEX_VERSION) {
    return problem(
      `unknown index version ${node.source}: this Rucher reads version ${SPEC_INDEX_VERSION}`,
    );
  }
  return problem(`version must be written ${SPEC_INDEX_VERSION}, without quotes`);
}

function unquotedDescriptions(document: Document): Problem[] {
  const problems: Problem[] = [];
  const check = (map: unknown, path: Path) => {
    const node = isMap(map) ? map.get('description', true) : undefined;
    if (!isScalar(node) || node.type === 'QUOTE_DOUBLE' || node.type === 'QUOTE_SINGLE') return;
    problems.push({
      offset: offsetOf(node) ?? 0,
      path: [...path, 'description'],
      message: 'must be quoted',
    });
  };
  entryNodes(document).forEach((entry, index) => {
    check(entry, ['entries', index]);
    const sections = isMap(entry) ? entry.get('sections', true) : undefined;
    if (!isSeq(sections)) return;
    sections.items.forEach((section, at) => check(section, ['entries', index, 'sections', at]));
  });
  return problems;
}

/** A text may hold ` #`, which YAML cuts off as a comment. */
function cutTexts(document: Document, text: string): Problem[] {
  const check = (map: unknown, keys: (string | number)[], path: Path) =>
    keys.flatMap((key): Problem[] => {
      const node = isMap(map) || isSeq(map) ? map.get(key, true) : undefined;
      if (!isScalar(node) || node.type !== 'PLAIN' || !node.range) return [];
      if (!/^[ \t]*#/.test(text.slice(node.range[1]).split('\n', 1)[0]!)) return [];
      const message = 'is followed by a #, which YAML reads as a comment: quote it';
      return [{ offset: node.range[0], path: [...path, key], message }];
    });
  const ignore = isMap(document.contents) ? document.contents.get('ignore', true) : undefined;
  const ignored = (isSeq(ignore) ? ignore.items : []).flatMap((_, at) =>
    check(ignore, [at], ['ignore']),
  );
  const listed = entryNodes(document).flatMap((entry, index) => {
    const sections = isMap(entry) ? entry.get('sections', true) : undefined;
    return [
      ...check(entry, ['id', 'path'], ['entries', index]),
      ...(isSeq(sections) ? sections.items : []).flatMap((section, at) =>
        check(section, ['title'], ['entries', index, 'sections', at]),
      ),
    ];
  });
  return [...ignored, ...listed];
}

function schemaProblems(
  document: Document,
  error: NonNullable<ReturnType<typeof SpecIndexFileSchema.safeParse>['error']>,
): Problem[] {
  return error.issues.flatMap((issue): Problem[] => {
    const { path } = issue;
    if (issue.code === 'unrecognized_keys') {
      const map = path.length ? document.getIn(path, true) : document.contents;
      return issue.keys.map((key) => {
        const pair = isMap(map)
          ? map.items.find((item) => isScalar(item.key) && item.key.value === key)
          : undefined;
        return {
          offset: offsetOf(pair?.key) ?? offsetAt(document, path),
          path,
          message: `unknown key ${key}`,
        };
      });
    }
    const node = document.getIn(path, true);
    let message = issue.message;
    if (node === undefined) message = 'is required';
    else if (issue.code === 'invalid_type' && issue.expected === 'string') {
      message = isScalar(node)
        ? `must be text, but YAML reads ${node.source || 'an empty value'} otherwise: quote it`
        : 'must be text';
    }
    return [{ offset: offsetAt(document, path), path, message }];
  });
}

const pathId = (path: string) => path.replace(/(?<=[^/])\.[^./]*$/, '');

/** Ids from paths, then what only the whole index can tell: repeats, unknown ids and cycles. */
function resolveEntries(file: SpecIndexFile): {
  entries: SpecEntry[];
  problems: { path: Path; message: string }[];
} {
  const problems: { path: Path; message: string }[] = [];
  const paths = new Map<string, number>();
  const ids = new Map<string, number>();
  const claim = (seen: Map<string, number>, value: string, index: number, field: string) => {
    const first = seen.get(value);
    if (first === undefined) seen.set(value, index);
    else {
      problems.push({
        path: ['entries', index, field],
        message: `${value} is already used by entry ${first + 1}`,
      });
    }
  };
  const entries = file.entries.map((entry, index): SpecEntry => {
    const id = entry.id ?? pathId(entry.path);
    claim(paths, entry.path, index, 'path');
    if (id.includes('#')) {
      problems.push({
        path: ['entries', index, 'path'],
        message: 'an id cannot hold the # of this path: give the entry an id',
      });
    } else claim(ids, id, index, 'id');
    const titles = new Set<string>();
    entry.sections?.forEach(({ title }, at) => {
      if (titles.has(title)) {
        problems.push({
          path: ['entries', index, 'sections', at, 'title'],
          message: `${title} is listed twice`,
        });
      }
      titles.add(title);
    });
    return { ...entry, id, depends: entry.depends ?? [], sections: entry.sections ?? [] };
  });

  file.ignore?.forEach((path, at) => {
    if (file.ignore!.indexOf(path) !== at) {
      problems.push({ path: ['ignore', at], message: `${path} is listed twice` });
    }
  });

  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  const done = new Set<string>();
  const stack: string[] = [];
  const walk = (entry: SpecEntry) => {
    stack.push(entry.id);
    entry.depends.forEach((dependency, at) => {
      const path = ['entries', ids.get(entry.id)!, 'depends', at];
      const next = byId.get(dependency);
      if (!next) problems.push({ path, message: `no entry has the id ${dependency}` });
      else if (stack.includes(dependency)) {
        const cycle = [...stack.slice(stack.indexOf(dependency)), dependency];
        problems.push({ path, message: `cycle: ${cycle.join(' → ')}` });
      } else if (!done.has(dependency)) walk(next);
    });
    stack.pop();
    done.add(entry.id);
  };
  // Dependencies are only walked once every id names one entry.
  if (!problems.length) {
    for (const entry of entries) if (!done.has(entry.id)) walk(entry);
  }
  entries.forEach((entry, index) => {
    entry.depends.forEach((dependency, at) => {
      if (entry.depends.indexOf(dependency) !== at) {
        problems.push({
          path: ['entries', index, 'depends', at],
          message: `${dependency} is listed twice`,
        });
      }
    });
  });
  return { entries, problems };
}

/** The index a text holds; refused whole, every problem with its line and entry. */
export function parseSpecIndex(text: string, origin: string): SpecIndex {
  const lines = new LineCounter();
  const document = parseDocument(text, { lineCounter: lines, prettyErrors: false });
  const refuse = (problems: readonly Problem[]) => invalid(origin, document, lines, problems);

  const broken = yamlProblems(document);
  if (broken.length) throw refuse(broken);
  const version = versionProblem(document);
  if (version) throw refuse([version]);

  const data = document.toJS() as Record<string, unknown>;
  // A revision is kept as written: `1.10` is not `1.1`.
  const revision = isMap(document.contents) ? document.contents.get('revision', true) : undefined;
  if (isScalar(revision) && typeof revision.value === 'number') data.revision = revision.source;

  const written = [...unquotedDescriptions(document), ...cutTexts(document, text)];
  const parsed = SpecIndexFileSchema.safeParse(data);
  if (!parsed.success) {
    const reported = new Set(written.map((problem) => problem.path.join('/')));
    const others = schemaProblems(document, parsed.error).filter(
      (problem) => !reported.has(problem.path.join('/')),
    );
    throw refuse([...written, ...others]);
  }

  const { entries, problems } = resolveEntries(parsed.data);
  const all = [
    ...written,
    ...problems.map((problem) => ({ ...problem, offset: offsetAt(document, problem.path) })),
  ];
  if (all.length) throw refuse(all);
  return { ...parsed.data, entries };
}

export interface LooseSpecEntry {
  path: string;
  /** As the text has it. */
  written: Record<string, unknown>;
  /** With the id and empty lists a valid index fills in. */
  filled: Record<string, unknown>;
}

export interface LooseSpecIndex {
  /** False when something of the text could not be read as an index. */
  whole: boolean;
  revision?: string | undefined;
  ignore: string[];
  entries: LooseSpecEntry[];
}

const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** What can be read of an index, valid or not. */
export function readSpecIndexLoosely(text: string): LooseSpecIndex {
  const document = parseDocument(text);
  const unread = { whole: false, ignore: [], entries: [] };
  let data: unknown;
  try {
    data = document.toJS();
  } catch {
    return unread;
  }
  // An empty file holds nothing to lose.
  if (data === null) return { ...unread, whole: !document.errors.length };
  if (!record(data)) return unread;
  const listed = Array.isArray(data.entries) ? data.entries : [];
  const entries = listed.flatMap((written): LooseSpecEntry[] => {
    if (!record(written) || typeof written.path !== 'string') return [];
    const { path } = written;
    const filled = { id: pathId(path), depends: [], sections: [], ...written };
    return [{ path, written, filled }];
  });
  const whole =
    !document.errors.length &&
    (data.entries === undefined || Array.isArray(data.entries)) &&
    entries.length === listed.length;
  const revision = isMap(document.contents) ? document.contents.get('revision', true) : undefined;
  const ignored = Array.isArray(data.ignore) ? data.ignore : [];
  return {
    whole,
    revision: isScalar(revision) && revision.value !== null ? revision.source : undefined,
    ignore: ignored.flatMap((path) => (typeof path === 'string' ? [path.replace(/\/$/, '')] : [])),
    entries,
  };
}

/** The comments of a YAML text, in the order written. */
export function specIndexComments(text: string): string[] {
  return [...new Lexer().lex(text)]
    .filter((token) => token.startsWith('#'))
    .map((token) => token.trimEnd());
}

/** The line of each entry of a valid index, and of each of its sections. */
export function specIndexLines(text: string): { line: number; sections: number[] }[] {
  const lines = new LineCounter();
  const document = parseDocument(text, { lineCounter: lines });
  const lineOf = (node: unknown) => lines.linePos(offsetOf(node) ?? 0).line;
  return entryNodes(document).map((entry) => {
    const sections = isMap(entry) ? entry.get('sections', true) : undefined;
    return { line: lineOf(entry), sections: isSeq(sections) ? sections.items.map(lineOf) : [] };
  });
}

/** Undefined when there is no index; one that cannot be read or is invalid is refused. */
export function loadSpecIndex(path: string): SpecIndex | undefined {
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch (error) {
    const { code, message } = error as NodeJS.ErrnoException;
    if (code === 'ENOENT') return undefined;
    throw new RucherError('CONFIG_INVALID', `${path}: cannot read the spec index: ${message}`);
  }
  return parseSpecIndex(text, path);
}
