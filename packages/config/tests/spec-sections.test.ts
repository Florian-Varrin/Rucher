import { expect, test } from 'vite-plus/test';
import { specDocument } from '../src/index.ts';

const titles = (text: string) =>
  specDocument(text).headings.map(({ level, title }) => [level, title]);
const specSection = (text: string, title: string) => specDocument(text).section(title);

const SPEC = `# Shop
Intro.

## 9.1 Cart
Cart text.

### Totals
Sums.

## 9.2 Order
Order text.
`;

test('a section runs to the next heading of the same or a higher level', () => {
  expect(specSection(SPEC, '9.1')).toEqual({
    text: '## 9.1 Cart\nCart text.\n\n### Totals\nSums.\n',
    heading: '9.1 Cart',
    from: 4,
    to: 8,
  });
  expect(specSection(SPEC, 'Totals')?.text).toBe('### Totals\nSums.\n');
  expect(specSection(SPEC, '9.2')?.text).toBe('## 9.2 Order\nOrder text.\n');
  expect(specSection(SPEC, 'Shop')?.text).toBe(SPEC);
  expect(specSection(SPEC, 'Cart')).toBeUndefined();
});

test('of two headings starting alike, the first is taken', () => {
  const text = '## Cart rules\none\n## Cart rules\ntwo\n## Cart\nthree\n';

  expect(specSection(text, 'Cart')?.text).toBe('## Cart rules\none\n');
});

test('a title ending on a word boundary wins over one going on', () => {
  const text = '## 9.10 Refunds\nten\n## 9.1 Cart\none\n';

  expect(specSection(text, '9.1')?.heading).toBe('9.1 Cart');
  expect(specSection(text, '9.')?.heading).toBe('9.10 Refunds');
});

test('a section keeps its text when another is added after it', () => {
  expect(specSection('## Order\ntext\n', 'Order')?.text).toBe(
    specSection('## Order\ntext\n\n## Next\n', 'Order')?.text,
  );
});

test('a # in a code block, a comment or the frontmatter is no heading', () => {
  const text = [
    '---',
    '# a note',
    'title: x',
    '---',
    '## Run',
    '```sh',
    '# install',
    '~~~',
    '```',
    '~~~~',
    '# still code',
    '~~~',
    '# and here',
    '~~~~',
    '  - a list:',
    '',
    '    ```',
    '    # indented',
    '    ```',
    '<!--',
    '# hidden',
    '-->',
    '    # code',
    '#no space',
    '## End ##',
    '',
  ].join('\r\n');

  expect(titles(text)).toEqual([
    [2, 'Run'],
    [2, 'End'],
  ]);
  expect(specSection(text, 'Run')?.to).toBe(24);
});

test('an unclosed code block runs to the end', () => {
  expect(titles('# One\n```\n# Two\n')).toEqual([[1, 'One']]);
});

test('underlined headings count, a rule or a list item above a line does not make one', () => {
  const text = 'Shop\n====\n\nCart and\norder\n---\n\n- item\n---\n\ntext\n\n---\n';

  expect(titles(text)).toEqual([
    [1, 'Shop'],
    [2, 'Cart and order'],
  ]);
});

test('a code block opened on a list item or quote line holds no heading', () => {
  const text = '# One\n\n- ```sh\n  # comment\n  ```\n\n> ```\n> # other\n> ```\n\n## Two\n';

  expect(titles(text)).toEqual([
    [1, 'One'],
    [2, 'Two'],
  ]);
});

test('a rule under a list item or quote going on makes no heading', () => {
  for (const block of ['- item\n  continued', '- item\ncontinued', '> quote\ncontinued']) {
    expect(titles(`## One\n\n${block}\n---\nafter\n\n## Two\n`)).toEqual([
      [2, 'One'],
      [2, 'Two'],
    ]);
  }
});

test('a heading inside a list or a quote opens no section', () => {
  expect(titles('# One\n\n- # item\n\n> ## quoted\n')).toEqual([[1, 'One']]);
});
