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

test('a map over the cap drops section lines one at a time, and keeps every file', () => {
  const map = renderSpecMap([large('/specs/product', 60), large('/specs/own', 3)]);
  const sections = map.match(/^ {2}- /gm)?.length ?? 0;

  expect(map.length).toBeLessThanOrEqual(SPEC_MAP_MAX_CHARS);
  expect(map).toMatch(
    /\(\d+ sections left out; `spec_read` of an id reads the file, or `search` a word\)/,
  );
  expect(map.match(/^- /gm)).toHaveLength(63);
  expect(sections).toBeGreaterThan(0);
  expect(sections).toBeLessThan(63);
  // Spread: neither folder loses all of its section lines while the other keeps some.
  expect(map).toContain('/specs/own');
  expect(map.split('/specs/own')[1]).toMatch(/^ {2}- /m);
});

test('a map a few hundred characters over the cap keeps most of its sections', () => {
  const folders = [large('/specs/product', 40)];
  const whole = renderSpecMap(folders, { max: 20_000 });
  const map = renderSpecMap(folders, { max: whole.length - 357 });

  expect(whole.length).toBeGreaterThan(357);
  expect(map.length).toBeLessThanOrEqual(whole.length - 357);
  expect(map.match(/^- /gm)).toHaveLength(40);
  expect(map.match(/^ {2}- /gm)!.length).toBeGreaterThan(20);
});

test('sections named in the brief stay when others are left out', () => {
  const map = renderSpecMap([large('/specs/product', 60), large('/specs/own', 3)], {
    keep: ['feature-0#0.1'],
  });

  expect(map.length).toBeLessThanOrEqual(SPEC_MAP_MAX_CHARS);
  expect(map).toContain('  - feature-0#0.1: Rules of feature 0');
});

test('a brief ref keeps its section, not a longer number, and a whole entry keeps its sections', () => {
  const numbered = folder(
    '/specs/shop',
    JSON.stringify({
      version: 1,
      entries: [
        {
          path: 'cart.md',
          id: 'cart',
          description: 'Cart',
          type: 'feature',
          sections: [
            { title: '1', description: 'One' },
            { title: '10', description: 'Ten' },
            { title: '11', description: 'Eleven' },
          ],
        },
        ...Array.from({ length: 60 }, (_, entry) => ({
          path: `feature-${entry}.md`,
          id: `feature-${entry}`,
          description: `Feature ${entry} of the shop: what a customer does with it`,
          type: 'feature',
          sections: [{ title: `${entry}.1`, description: `Rules of feature ${entry}` }],
        })),
      ],
    }),
  );
  const whole = renderSpecMap([numbered], { max: 20_000 }).length;
  let sectionMax = whole - 1;
  let bySection = renderSpecMap([numbered], { keep: ['cart#1'], max: sectionMax });
  while (bySection.includes('  - cart#10: Ten') && sectionMax > 1000) {
    sectionMax -= 10;
    bySection = renderSpecMap([numbered], { keep: ['cart#1'], max: sectionMax });
  }
  let entryMax = whole - 1;
  let byEntry = renderSpecMap([numbered], { keep: ['cart'], max: entryMax });
  while (!byEntry.includes('left out') && entryMax > 1000) {
    entryMax -= 10;
    byEntry = renderSpecMap([numbered], { keep: ['cart'], max: entryMax });
  }

  expect(bySection).toContain('  - cart#1: One');
  expect(bySection).not.toContain('  - cart#10: Ten');
  expect(byEntry).toContain('left out');
  expect(byEntry).toContain('  - cart#1: One');
  expect(byEntry).toContain('  - cart#10: Ten');
  expect(byEntry).toContain('  - cart#11: Eleven');
});

test('entries that still do not fit are left out and counted', () => {
  const map = renderSpecMap([large('/specs/product', 200), large('/specs/own', 3)]);
  const listed = map.match(/^- /gm)!.length;

  expect(map.length).toBeLessThanOrEqual(SPEC_MAP_MAX_CHARS);
  expect(listed).toBeLessThan(203);
  expect(map).toContain('entries left out; `spec_read` of an unknown ref lists every id');
});

test('dropped entries leave the last folder, and a brief ref last of all', () => {
  const own = folder(
    '/specs/own',
    JSON.stringify({
      version: 1,
      entries: ['pay', 'bill', 'ship'].map((id) => ({
        path: `${id}.md`,
        id,
        description: `${id} of the shop`,
        type: 'feature',
      })),
    }),
  );
  const map = renderSpecMap([large('/specs/product', 100), own], { keep: ['pay'] });

  expect(map.length).toBeLessThanOrEqual(SPEC_MAP_MAX_CHARS);
  expect(map).toContain('- pay (feature): pay of the shop · pay.md');
  expect(map).toContain('- bill (feature): bill of the shop · bill.md');
  expect(map).toContain('- ship (feature): ship of the shop · ship.md');
  expect(map).toContain('/specs/own');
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
