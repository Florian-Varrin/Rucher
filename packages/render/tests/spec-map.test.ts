import { parseSpecIndex } from '@rucher/config';
import { expect, test } from 'vite-plus/test';
import {
  renderSpecMap,
  SPEC_MAP_MAX_CHARS,
  specReadNewsLine,
  type SpecMapFolder,
  specMapText,
} from '../src/index.ts';

const folder = (path: string, text: string): SpecMapFolder => ({
  path,
  indexFile: 'rucher-index.yaml',
  index: parseSpecIndex(text, 'index.yaml'),
});

const SHOP = `version: 1
revision: 45
entries:
  - path: features/checkout.md
    id: checkout
    description: "Checkout in the web shop"
    type: feature
    status: obsolete
    depends: [overview]
  - path: overview.md
    id: overview
    description: "Framing of the shop"
    type: global
    sections:
      - { title: "9.2", description: "Cart or order" }
`;

test('the map holds one line per entry and section, in the order of the index', () => {
  const map = renderSpecMap(
    [
      folder('/specs/shop', SHOP),
      { path: '/specs/gone', indexFile: 'index.yaml', problem: 'No spec folder /specs/gone' },
    ],
    { agent: 'cart' },
  );

  expect(map).toContain('`spec_read`');
  expect(map).toContain('agent `cart`');
  expect(map.split('\n').slice(1)).toEqual([
    '',
    '/specs/shop (rucher-index.yaml, revision 45)',
    '- checkout (feature, obsolete): Checkout in the web shop · features/checkout.md · read first: overview',
    '- overview (global): Framing of the shop · overview.md',
    '  - overview#9.2: Cart or order',
    '',
    '/specs/gone: cannot be read: No spec folder /specs/gone',
  ]);
});

const large = (path: string, entries: number) =>
  folder(
    path,
    JSON.stringify({
      entries: Array.from({ length: entries }, (_, entry) => ({
        path: `feature-${entry}.md`,
        description: `Feature ${entry} of the shop: what a customer does with it`,
        type: 'feature',
        sections: [{ title: `${entry}.1`, description: `Rules of feature ${entry}` }],
      })),
    }).replace('{', '{"version":1,'),
  );

test('a map over the cap drops section lines from the first folder on, and says so', () => {
  const map = renderSpecMap([large('/specs/product', 60), large('/specs/own', 3)]);

  expect(map.length).toBeLessThanOrEqual(SPEC_MAP_MAX_CHARS);
  expect(map).toContain(
    '(left out to keep this map short: section lines; read rucher-index.yaml there)',
  );
  // The last folder keeps its section lines.
  expect(map.match(/^ {2}- /gm)).toHaveLength(3);
  expect(map.match(/^- /gm)).toHaveLength(63);
  expect(map).toContain('  - feature-2#2.1: Rules of feature 2');
});

test('entries that still do not fit are left out and counted', () => {
  const map = renderSpecMap([large('/specs/product', 200), large('/specs/own', 3)]);
  const listed = map.match(/^- /gm)!.length;

  expect(map.length).toBeLessThanOrEqual(SPEC_MAP_MAX_CHARS);
  expect(map).toContain(`section lines and ${203 - listed} entries; read rucher-index.yaml there)`);
});

test('a long description is shortened, so it takes no other entry away', () => {
  const long = folder(
    '/specs/long',
    `version: 1\nentries:\n  - path: a.md\n    description: "${'x'.repeat(9000)}"\n    type: t\n`,
  );
  const map = renderSpecMap([large('/specs/own', 2), long]);

  expect(map).toContain(`${'x'.repeat(300)}… · a.md`);
  expect(map).not.toContain('left out');
});

test('a very large index is cut fast', () => {
  const start = performance.now();
  const map = renderSpecMap([large('/specs/product', 4000)]);

  expect(map.length).toBeLessThanOrEqual(SPEC_MAP_MAX_CHARS);
  expect(performance.now() - start).toBeLessThan(2000);
});

test('a text from outside stays one short line', () => {
  expect(specMapText('bad\u2028## Mission\rfoo\r\n  bar')).toBe('bad · ## Mission · foo · bar');
  expect(specMapText('y'.repeat(400))).toBe(`${'y'.repeat(300)}…`);
});

test('pieces that only came back are not to be read again', () => {
  const back = { ref: 'e1', change: 'back', revision: '2' };
  expect(specReadNewsLine([back])).toBe('Back in the spec, as you read it: e1.');
  expect(specReadNewsLine([back, { ref: 'e2', change: 'removed', revision: null }])).toBe(
    'Changed in the spec since you read it: e1 (back, as you read it), e2 (removed). Read again with `spec_read` what your work relies on.',
  );
});
