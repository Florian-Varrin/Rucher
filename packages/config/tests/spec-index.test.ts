import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import { loadSpecIndex, parseSpecIndex, SPEC_INDEX_FILE } from '../src/index.ts';
import { tempDirectory } from './helpers.ts';

const EXAMPLE = `# specs/rucher-index.yaml
version: 1
revision: 45
entries:
  - path: overview.md
    id: overview
    description: "Framing of the shop, concepts, architecture"
    type: global
    sections:
      - { title: "9.2", description: "Cart or order" }
  - path: features/checkout.md
    id: checkout
    description: "Checkout in the web shop"
    type: feature
    status: ready
    depends: [overview]
`;

function problems(text: string): string[] {
  try {
    parseSpecIndex(text, 'index.yaml');
  } catch (error) {
    const [first, ...rest] = (error as Error).message.split('\n');
    expect(first).toBe('index.yaml: invalid spec index');
    return rest;
  }
  throw new Error('accepted');
}

/** An index of one entry whose lines start at line 3. */
function entry(...fields: string[]): string {
  return `version: 1\nentries:\n  - ${fields.join('\n    ')}\n`;
}

const BASE = ['path: a.md', 'description: "A"', 'type: feature'];

test('a valid index is read, ids and lists filled in, in the order written', () => {
  expect(parseSpecIndex(EXAMPLE, 'index.yaml')).toEqual({
    version: 1,
    revision: '45',
    entries: [
      {
        path: 'overview.md',
        id: 'overview',
        description: 'Framing of the shop, concepts, architecture',
        type: 'global',
        depends: [],
        sections: [{ title: '9.2', description: 'Cart or order' }],
      },
      {
        path: 'features/checkout.md',
        id: 'checkout',
        description: 'Checkout in the web shop',
        type: 'feature',
        status: 'ready',
        depends: ['overview'],
        sections: [],
      },
    ],
  });
});

test('an id left out is the path without its extension', () => {
  const ids = (path: string) =>
    parseSpecIndex(entry(`path: ${path}`, 'description: "A"', 'type: t'), 'i').entries[0]!.id;
  expect(ids('features/check.out.md')).toBe('features/check.out');
  expect(ids('notes')).toBe('notes');
  expect(ids('docs/.hidden')).toBe('docs/.hidden');
  expect(ids('"My feature.md"')).toBe('My feature');
});

test('the revision stays as written, and may be absent', () => {
  const revision = (line: string) =>
    parseSpecIndex(`version: 1\n${line}entries: []\n`, 'i').revision;
  expect(revision('revision: 1.10\n')).toBe('1.10');
  expect(revision('revision: 2026-12-20\n')).toBe('2026-12-20');
  expect(revision('revision: "v2"\n')).toBe('v2');
  expect(revision('')).toBeUndefined();
  expect(problems('version: 1\nrevision: true\nentries: []\n')).toEqual([
    'line 2: revision: must be text, but YAML reads true otherwise: quote it',
  ]);
});

test('an unknown or misspelt version is refused before anything else', () => {
  expect(problems('version: 2\nwaves: []\n')).toEqual([
    'line 1: unknown index version 2: this Rucher reads version 1',
  ]);
  for (const written of ['"1"', '1.0', 'one']) {
    expect(problems(`version: ${written}\nentries: []\n`)).toEqual([
      'line 1: version must be written 1, without quotes',
    ]);
  }
  expect(problems('entries: []\n')).toEqual(['line 1: version is required: version: 1']);
  expect(problems('')).toEqual(['line 1: an index holds version and entries']);
  expect(problems('- a\n')).toEqual(['line 1: an index holds version and entries']);
});

test('duplicate keys are refused with their entry and line', () => {
  expect(problems(entry(...BASE, 'type: global'))).toEqual([
    'line 6: entry 1 (a.md): Map keys must be unique',
  ]);
});

test('invalid YAML is refused with its line', () => {
  const [first] = problems(entry('path: a.md', 'description: a: b', 'type: t'));
  expect(first).toMatch(/^line 4: entry 1 \(a\.md\): /);
  expect(problems('version: 1\nentries: []\n---\nversion: 1\n')).toEqual([
    'line 3: an index is one YAML document',
  ]);
});

test('anchors, aliases, tags, directives and odd keys are refused', () => {
  expect(problems(entry(...BASE, 'depends: &all []'))).toEqual([
    'line 6: entry 1 (a.md): anchors are not allowed',
  ]);
  expect(problems(entry('path: a.md', 'description: &d "A"', 'type: *d'))).toEqual([
    'line 4: entry 1 (a.md): anchors are not allowed',
    'line 5: entry 1 (a.md): aliases are not allowed',
  ]);
  expect(problems(entry('path: a.md', 'description: "A"', 'type: !!str 4'))).toEqual([
    'line 5: entry 1 (a.md): tags are not allowed',
  ]);
  expect(problems('%YAML 1.1\n---\nversion: 1\nentries: []\n')).toEqual([
    'line 1: %YAML directives are not allowed',
  ]);
  expect(problems(entry(...BASE, '1: x'))).toEqual(['line 6: entry 1 (a.md): unknown key 1']);
  expect(problems(entry(...BASE, '__proto__: x'))).toEqual([
    'line 6: entry 1 (a.md): unknown key __proto__',
  ]);
});

test('unknown keys are refused at every level', () => {
  expect(problems('version: 1\nentries: []\nstatus: x\n')).toEqual(['line 3: unknown key status']);
  expect(problems(entry(...BASE, 'owner: me'))).toEqual([
    'line 6: entry 1 (a.md): unknown key owner',
  ]);
  expect(
    problems(entry(...BASE, 'sections:', '  - { title: a, description: "b", anchor: c }')),
  ).toEqual(['line 7: entry 1 (a.md): sections item 1: unknown key anchor']);
});

test('a description must be quoted', () => {
  expect(
    problems(
      entry(
        'path: a.md',
        'description: Cart',
        'type: t',
        'sections:',
        '  - title: a',
        '    description: 12',
      ),
    ),
  ).toEqual([
    'line 4: entry 1 (a.md): description: must be quoted',
    'line 8: entry 1 (a.md): sections item 1 description: must be quoted',
  ]);
  expect(problems(entry('path: a.md', 'description: |', '  Cart', 'type: t'))).toEqual([
    'line 4: entry 1 (a.md): description: must be quoted',
  ]);
  expect(parseSpecIndex(entry('path: a.md', "description: 'Cart'", 'type: t'), 'i')).toBeTruthy();
});

test('a text YAML reads as something else is refused', () => {
  for (const [written, read] of [
    ['9.2', '9.2'],
    ['true', 'true'],
    ['null', 'null'],
    ['', 'an empty value'],
  ]) {
    expect(
      problems(entry(...BASE, 'sections:', `  - title: ${written}`, '    description: "b"')),
    ).toEqual([
      `line 7: entry 1 (a.md): sections item 1 title: must be text, but YAML reads ${read} otherwise: quote it`,
    ]);
  }
});

test('missing fields and bad values are refused', () => {
  expect(problems(entry('path: a.md'))).toEqual([
    'line 3: entry 1 (a.md): description: is required',
    'line 3: entry 1 (a.md): type: is required',
  ]);
  expect(problems('version: 1\n')).toEqual(['line 1: entries: is required']);
  expect(problems('version: 1\nentries:\n')).toHaveLength(1);
  expect(problems(entry(...BASE, 'status: wip'))[0]).toMatch(
    /^line 6: entry 1 \(a\.md\): status: .*"draft"/,
  );
  expect(problems(entry('path: a.md', 'description: ""', 'type: " t"'))).toEqual([
    'line 4: entry 1 (a.md): description: must not be empty',
    'line 5: entry 1 (a.md): type: must not start or end with a space',
  ]);
  expect(problems(entry('path: a.md', 'description: "a\\nb"', 'type: t'))).toEqual([
    'line 4: entry 1 (a.md): description: must be one line',
  ]);
  expect(problems(entry(...BASE, 'id: a#b'))).toHaveLength(1);
  expect(problems(entry(...BASE, 'depends: overview'))).toHaveLength(1);
});

test('a path stays relative and inside the folder', () => {
  for (const path of ['/a.md', '../a.md', './a.md', 'a//b.md', 'a/', 'a\\b.md', 'C:/a.md']) {
    expect(problems(entry(`path: '${path}'`, 'description: "A"', 'type: t'))).toEqual([
      `line 3: entry 1 (${path}): path: must be a file path relative to the spec folder, with / and without . or ..`,
    ]);
  }
});

const two = (first: string, second: string) =>
  `version: 1\nentries:\n  - ${first}\n  - ${second}\n`;
const flow = (path: string, extra = '') => `{ path: ${path}, description: "d", type: t${extra} }`;

test('repeated paths, ids, sections and dependencies are refused', () => {
  expect(problems(two(flow('a.md'), flow('a.md', ', id: other')))).toEqual([
    'line 4: entry 2 (a.md): path: a.md is already used by entry 1',
  ]);
  expect(problems(two(flow('a.md'), flow('a.txt')))).toEqual([
    'line 4: entry 2 (a.txt): id: a is already used by entry 1',
  ]);
  expect(problems(two(flow('a.md'), flow("'b#1.md'")))).toEqual([
    'line 4: entry 2 (b#1.md): path: an id cannot hold the # of this path: give the entry an id',
  ]);
  const section = '{ title: "1", description: "d" }';
  expect(problems(two(flow('a.md'), flow('b.md', `, sections: [${section}, ${section}]`)))).toEqual(
    ['line 4: entry 2 (b.md): sections item 2 title: 1 is listed twice'],
  );
  expect(problems(two(flow('a.md'), flow('b.md', ', depends: [a, a]')))).toEqual([
    'line 4: entry 2 (b.md): depends item 2: a is listed twice',
  ]);
});

test('unknown dependencies and cycles are refused', () => {
  expect(problems(two(flow('a.md'), flow('b.md', ', depends: [c]')))).toEqual([
    'line 4: entry 2 (b.md): depends item 1: no entry has the id c',
  ]);
  expect(problems(two(flow('a.md', ', depends: [a]'), flow('b.md')))).toEqual([
    'line 3: entry 1 (a.md): depends item 1: cycle: a → a',
  ]);
  expect(problems(two(flow('a.md', ', depends: [b]'), flow('b.md', ', depends: [a]')))).toEqual([
    'line 4: entry 2 (b.md): depends item 1: cycle: a → b → a',
  ]);
});

test('the index is read from its file', () => {
  const path = join(tempDirectory(), SPEC_INDEX_FILE);
  expect(loadSpecIndex(path)).toBeUndefined();
  writeFileSync(path, EXAMPLE);
  expect(loadSpecIndex(path)!.entries).toHaveLength(2);
});

test('an index that cannot be read is not taken as absent', () => {
  const folder = tempDirectory();
  expect(() => loadSpecIndex(folder)).toThrow(`${folder}: cannot read the spec index: EISDIR`);
});

test('a title YAML would cut at a # must be quoted', () => {
  const cut = 'is followed by a #, which YAML reads as a comment: quote it';
  const section = (title: string) =>
    entry(...BASE, 'sections:', `  - title: ${title}`, '    description: "b"');
  for (const title of ['Issue #12: limits', 'Section #3', 'Limits # note']) {
    expect(problems(section(title))).toEqual([
      `line 7: entry 1 (a.md): sections item 1 title: ${cut}`,
    ]);
  }
  expect(problems(section('Section #3').replaceAll('\n', '\r\n'))).toHaveLength(1);
  const title = (written: string) =>
    parseSpecIndex(section(written), 'i').entries[0]!.sections[0]!.title;
  expect(title('"9.2" # note')).toBe('9.2');
  expect(title("'Issue #12: limits'")).toBe('Issue #12: limits');
  expect(title('C#')).toBe('C#');
});

test('a problem after the entries is not blamed on the last one', () => {
  const after = (lines: string) => problems(`${entry(...BASE)}${lines}\n`);
  expect(after('owner: me')).toEqual(['line 6: unknown key owner']);
  expect(after('revision: true')).toEqual([
    'line 6: revision: must be text, but YAML reads true otherwise: quote it',
  ]);
  expect(after('version: 1')).toEqual(['line 6: Map keys must be unique']);
  expect(after('revision: *r')[0]).toBe('line 6: aliases are not allowed');
  expect(after('1: x')).toEqual(['line 6: unknown key 1']);
  expect(problems(`entries:\n  - { ${BASE.join(', ')} }\nversion: 2\n`)).toEqual([
    'line 3: unknown index version 2: this Rucher reads version 1',
  ]);
  expect(problems(entry('path: a.md', 'description: "A', 'type: t'))[0]).toContain('entry 1');
});

test('an id or a path YAML would cut at a # must be quoted', () => {
  const cut = 'is followed by a #, which YAML reads as a comment: quote it';
  const index = (path: string, id: string) =>
    entry(`path: ${path}`, `id: ${id}`, 'description: "A"', 'type: feature # note');
  expect(problems(index('a.md # note', 'a #1'))).toEqual([
    `line 3: entry 1 (a.md): path: ${cut}`,
    `line 4: entry 1 (a.md): id: ${cut}`,
  ]);
  expect(parseSpecIndex(index("'a.md' # note", '"a" # note'), 'i').entries[0]!.id).toBe('a');
});
