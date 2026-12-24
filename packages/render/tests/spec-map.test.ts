import { parseSpecIndex } from '@rucher/config';
import { expect, test } from 'vite-plus/test';
import { renderSpecMap } from '../src/index.ts';

const map = (text: string) => renderSpecMap(parseSpecIndex(text, 'index.yaml'));

test('the map holds one line per entry and section, in the order of the index', () => {
  expect(
    map(`version: 1
revision: 45
entries:
  - path: features/checkout.md
    id: checkout
    description: "Checkout in the web shop"
    type: feature
    status: ready
    depends: [overview, features/cart]
  - path: overview.md
    id: overview
    description: "Framing of the shop"
    type: global
    sections:
      - { title: "9.2", description: "Cart or order" }
      - { title: "Payment's limits", description: "Refunds" }
  - path: features/cart.md
    description: "Cart"
    type: feature
`),
  ).toBe(`Spec index, revision 45
- checkout: Checkout in the web shop (features/checkout.md), read first: overview, features/cart
- overview: Framing of the shop (overview.md)
  - overview#9.2: Cart or order
  - overview#Payment's limits: Refunds
- features/cart: Cart (features/cart.md)
`);
});

test('the map of a large index is complete, and the same however the YAML is laid out', () => {
  const entries = Array.from({ length: 60 }, (_, entry) => ({
    path: `features/feature-${entry}.md`,
    description: `Feature ${entry} of the shop: what a customer of shop-web does with it`,
    type: 'feature',
    ...(entry ? { depends: [`features/feature-${entry - 1}`] } : {}),
    sections: Array.from({ length: 12 }, (_, section) => ({
      title: `${entry}.${section}`,
      description: `Rule ${section} of feature ${entry}`,
    })),
  }));
  // JSON is YAML in flow style, every string quoted.
  const flow = JSON.stringify({ entries }).replace('{', '{"version":1,');
  const block = [
    '# Shop specs',
    'version: 1',
    'entries:',
    ...entries.flatMap((entry) => [
      `- type: ${entry.type}`,
      `  description: '${entry.description}'`,
      `  path: ${entry.path}`,
      ...(entry.depends ? ['  depends:', `  - ${entry.depends[0]}`] : []),
      '  sections:',
      ...entry.sections.flatMap((section) => [
        `  - title: "${section.title}"`,
        `    description: "${section.description}"`,
      ]),
    ]),
  ].join('\r\n');

  const result = map(flow);
  expect(result.split('\n')).toHaveLength(1 + 60 * 13 + 1);
  expect(map(flow)).toBe(result);
  expect(map(block)).toBe(result);
});
