import { createSSRApp } from 'vue';
import { renderToString } from 'vue/server-renderer';
import { expect, test } from 'vite-plus/test';
import { memoryTransportPair, type ReportSummaryData } from '@rucher/protocol';
import Markdown from '../src/chat/Markdown.vue';
import { serveMock } from '../src/mock/server.ts';
import type { Platform } from '../src/platform/index.ts';
import { createDesk } from '../src/desk/store.ts';
import {
  type Block,
  type List,
  markdownBlocks,
  markdownSpans,
  type Span,
} from '../src/report/markdown.ts';
import { createReport } from '../src/report/store.ts';

const labels = (data: ReportSummaryData) =>
  data.options.map((option) => `${option.label}${option.recommended ? ' *' : ''}`);

function mockPlatform(): Platform {
  return {
    id: 'web',
    connect() {
      const [client, server] = memoryTransportPair();
      serveMock(server, undefined, 1);
      return Promise.resolve(client);
    },
    startServer: () => Promise.resolve(),
    notify: () => {},
  };
}

test('the mock serves the report: summaries, inject, promote, modify and close', async () => {
  const desk = createDesk(mockPlatform());
  await desk.start();
  const session = desk.state.snapshot!.workspaces[0]!.sessions[0]!.id;
  const report = (agent?: string) =>
    desk.request('agent.report', { session, ...(agent ? { agent } : {}) });

  const first = await report();
  expect(first.summary?.agent.status).not.toBe('running');
  const survey = (await report('redis-survey')).summary!;
  expect(labels(survey)[0]).toBe('Inject *');
  const injected = await desk.request('agent.inject', { session, agent: 'redis-survey' });
  expect(injected.lineCount).toBe(1);
  const promoted = await desk.request('agent.promote', {
    session,
    agent: 'redis-survey',
    kind: 'implement',
  });
  expect([promoted.agent.kind, promoted.agent.promotedFrom, promoted.mode]).toEqual([
    'implement',
    'research',
    'fork',
  ]);
  expect(labels((await report('redis-bench')).summary!)[0]).toBe('Resume *');
  const modified = await desk.request('agent.modify', {
    session,
    agent: 'redis-bench',
    text: 'go on',
  });
  expect(modified.agent.status).toBe('running');
  const closedAgent = await desk.request('agent.close', { session, agent: 'redis-plan' });
  expect(closedAgent.agent.status).toBe('closed');
});

test('the report store carries out the option the server listed', async () => {
  const desk = createDesk(mockPlatform());
  await desk.start();
  const session = desk.state.snapshot!.workspaces[0]!.sessions[0]!.id;
  const report = createReport(desk);

  const plan = (await report.load(session, 'redis-plan'))!;
  expect(labels(plan)).toEqual(['Answer the questions *', 'Implement next', 'Close', 'Later']);
  const answer = plan.options[0]!;
  expect(await report.next(session, 'redis-plan', answer)).toMatchObject({ open: 'questions' });

  const survey = (await report.load(session, 'redis-survey'))!;
  const injected = await report.next(session, 'redis-survey', survey.options[0]!);
  expect(injected.done).toBe('redis-survey injected (1 line).');
  expect(
    desk.state.snapshot!.workspaces[0]!.sessions[0]!.agents.map((agent) => agent.name),
  ).not.toContain('redis-survey');

  const bench = (await report.load(session, 'redis-bench'))!;
  expect((await report.next(session, 'redis-bench', bench.options[0]!)).done).toBe(
    'redis-bench resumes.',
  );
  const review = (await report.load(session, 'redis-review'))!;
  const later = review.options.find((option) => option.type === 'later')!;
  expect((await report.next(session, 'redis-review', later)).done).toBe('redis-review put off.');
  await expect(
    report.next(session, 'redis-review', { type: 'apply', label: 'Apply', recommended: false }),
  ).rejects.toThrow(/not one of the options/);
  desk.stop();
});

test('a plan reads as blocks, a fence nested in a list item kept as code', () => {
  const plan = [
    '# p: the plan as answered',
    '## Plan',
    '',
    '1. Create it with:',
    '',
    '   ```markdown',
    '   Requires Go.',
    '',
    '   Build with `go build`.',
    '   ```',
    '',
    '2. Check',
  ].join('\n');
  expect(markdownBlocks(plan)).toEqual([
    { type: 'heading', level: 1, text: 'p: the plan as answered' },
    { type: 'heading', level: 2, text: 'Plan' },
    { type: 'list', ordered: true, items: [['Create it with:']] },
    {
      type: 'code',
      lang: 'markdown',
      text: 'Requires Go.\n\nBuild with `go build`.',
      indent: 3,
    },
    { type: 'list', ordered: true, start: 2, items: [['Check']] },
  ]);
  expect(markdownBlocks('```\nopen')).toEqual([
    { type: 'code', lang: '', text: 'open', indent: 0 },
  ]);
});

test('code shows inside bold, and inside a link', () => {
  expect(markdownSpans('**run `a ** b` now**')).toEqual([
    {
      type: 'strong',
      children: [
        { type: 'text', text: 'run ' },
        { type: 'code', text: 'a ** b' },
        { type: 'text', text: ' now' },
      ],
    },
  ]);
  expect(markdownSpans('[*`x`*](https://a.b)')).toEqual([
    {
      type: 'link',
      href: 'https://a.b',
      children: [{ type: 'em', children: [{ type: 'code', text: 'x' }] }],
    },
  ]);
});

test('only web and mail addresses become links, any other stays as written', () => {
  const hrefs = ['http://a.b', 'HTTPS://a.b', 'mailto:a@b.c'];
  for (const href of hrefs) {
    expect(markdownSpans(`[l](${href})`)).toEqual([
      { type: 'link', href, children: [{ type: 'text', text: 'l' }] },
    ]);
  }
  for (const href of [
    'javascript:alert(1',
    'JavaScript:x',
    'file:///etc/passwd',
    'data:,x',
    '/a',
  ]) {
    const source = `[l](${href})`;
    expect(markdownSpans(source)).toEqual([{ type: 'text', text: source }]);
  }
});

const plain = (value: string) => ({ type: 'text', text: value });
const linked = (href: string, label = href) => ({
  type: 'link',
  href,
  children: [plain(label)],
});

test('an address keeps the parentheses that match', () => {
  const href = 'https://en.wikipedia.org/wiki/Set_(abstract_data_type)';
  expect(markdownSpans(`[set](${href}).`)).toEqual([linked(href, 'set'), plain('.')]);
  expect(markdownSpans(`(see [set](${href}))`)).toEqual([
    plain('(see '),
    linked(href, 'set'),
    plain(')'),
  ]);
  expect(markdownSpans(`see ${href}.`)).toEqual([plain('see '), linked(href), plain('.')]);
});

test('a bare address is a link, without the punctuation after it', () => {
  for (const after of ['.', ',', ';', ':', '!', '?', '...', ')', ']', '"', '>', "'."]) {
    expect(markdownSpans(`at https://a.b/c?d=1${after}`)).toEqual([
      plain('at '),
      linked('https://a.b/c?d=1'),
      plain(after),
    ]);
  }
  expect(markdownSpans('<HTTPS://a.b/x_y*z> mailto:a@b.c')).toEqual([
    plain('<'),
    linked('HTTPS://a.b/x_y*z'),
    plain('> '),
    linked('mailto:a@b.c'),
  ]);
  expect(markdownSpans('**https://a.b**')).toEqual([
    { type: 'strong', children: [linked('https://a.b')] },
  ]);
  expect(markdownSpans('[https://a.b](https://c.d)')).toEqual([
    linked('https://c.d', 'https://a.b'),
  ]);
});

test('a bare address ends where stars close an emphasis', () => {
  expect(markdownSpans('**see https://a.b**—then')).toEqual([
    { type: 'strong', children: [plain('see '), linked('https://a.b')] },
    plain('—then'),
  ]);
  expect(markdownSpans('*https://a.b/c*(x)')).toEqual([
    { type: 'em', children: [linked('https://a.b/c')] },
    plain('(x)'),
  ]);
  expect(markdownSpans('https://a.b/c*d')).toEqual([linked('https://a.b/c*d')]);
});

test('what is no address stays as written', () => {
  for (const source of ['https://', 'mailto: links', 'xhttps://a.b', '`https://a.b`']) {
    expect(markdownSpans(source).some((span) => span.type === 'link')).toBe(false);
  }
});

test('a very long line of addresses and parentheses is read in linear time', () => {
  const size = 200_000;
  const sources = [
    '[a](https://x('.repeat(size / 10),
    `https://a.b/${'('.repeat(size)}`,
    `https://a.b/${'.'.repeat(size)}x`,
    `https://a.b/${')'.repeat(size)}`,
    'https://a.b) '.repeat(size / 10),
    `**https://a.b/${'*'.repeat(size)}`,
    `*https://a.b/${'**x'.repeat(size / 10)}`,
  ];
  const start = performance.now();
  for (const source of sources) markdownSpans(source);
  expect(performance.now() - start).toBeLessThan(2000);
});

test('lists nest by indentation and keep their wrapped lines', () => {
  const item = (...parts: unknown[]) => parts;
  const list = (ordered: boolean, ...items: unknown[]) => ({ ordered, items });
  const source = [
    '- one',
    '  wrapped',
    '  1. sub',
    '     wrapped too',
    '     - deeper',
    '  2. next',
    '  back to one',
    '- two',
    'after',
  ].join('\n');
  expect(markdownBlocks(source)).toEqual([
    {
      type: 'list',
      ...list(
        false,
        item(
          'one wrapped',
          list(true, item('sub wrapped too', list(false, item('deeper'))), item('next')),
          'back to one',
        ),
        item('two'),
      ),
    },
    { type: 'text', text: 'after' },
  ]);
});

test('an unclosed marker followed by many spans is read at once', () => {
  const spans = '`a` *b* **c** [d](https://e.f) '.repeat(3000);
  const markers = ['**', '*', '***', '[', '`', '](https:', '**[*`', '[]', '*a [] '];
  const sources = markers.flatMap((marker) => [
    `${marker} ${spans}`,
    `${marker}x ${'`a`, '.repeat(5000)}`,
    `${marker}x `.repeat(3000),
  ]);
  sources.push(`${'[*'.repeat(50_000)}${spans}`, `${'*a '.repeat(30_000)}${' a*'.repeat(30_000)}`);
  const blanks = ' '.repeat(50_000);
  const started = performance.now();
  for (const source of sources) markdownSpans(source);
  for (const start of ['```', '# ', '- ', 'a', '1. a']) {
    markdownBlocks(`${start}${blanks}\u2028!`);
    markdownBlocks(`${start}${'\n'.repeat(5000)}x`);
  }
  expect(performance.now() - started).toBeLessThan(2000);
});

test('stars that are not emphasis stay, three are bold and italic', () => {
  const word = (value: string) => ({ type: 'text', text: value });
  for (const source of ['*.ts and *.vue', '2 * 3 * 4', 'a ** b ** c', '****', '**open `x`']) {
    const read = markdownSpans(source)
      .map((span) => (span.type === 'text' ? span.text : span.type === 'code' ? '`x`' : '?'))
      .join('');
    expect(read).toBe(source);
  }
  const em = (value: string) => ({ type: 'em', children: [word(value)] });
  const strong = (...children: unknown[]) => ({ type: 'strong', children });
  expect(markdownSpans('***both*** and *it*')).toEqual([
    strong(em('both')),
    word(' and '),
    em('it'),
  ]);
  expect(markdownSpans('***a** b*')).toEqual([
    { type: 'em', children: [strong(word('a')), word(' b')] },
  ]);
  expect(markdownSpans('**a *b***')).toEqual([strong(word('a '), em('b'))]);
});

test('a numbered list keeps its numbers, over blank lines and after a code block', () => {
  const items = (...texts: string[]) => texts.map((text) => [text]);
  expect(markdownBlocks('1. a\n\n2. b\n\n\n3. c\n\nafter')).toEqual([
    { type: 'list', ordered: true, items: items('a', 'b', 'c') },
    { type: 'text', text: 'after' },
  ]);
  expect(markdownBlocks('10. a\n```\nx\n```\n11. b')).toEqual([
    { type: 'list', ordered: true, start: 10, items: items('a') },
    { type: 'code', lang: '', text: 'x', indent: 0 },
    { type: 'list', ordered: true, start: 11, items: items('b') },
  ]);
});

const spanText = (span: Span): string =>
  span.type === 'text' || span.type === 'code' ? span.text : span.children.map(spanText).join('');
const read = (value: string): string => markdownSpans(value).map(spanText).join('');
const listText = (list: List): string[] =>
  list.items.flatMap((item) =>
    item.flatMap((part) => (typeof part === 'string' ? [read(part)] : listText(part))),
  );
const blockText = (block: Block): string[] => {
  if (block.type === 'list') return listText(block);
  if (block.type === 'table') return [...block.header, ...block.rows.flat()].map(read);
  return [block.type === 'text' ? read(block.text) : block.text];
};

test('every word comes out, in the order it came in', () => {
  const documents = [
    '1. w1:\n   - w2\n   - w3\n   w4\n2. w5',
    '- w1\n  - w2\n    - w3\n  w4\n    w5\n  - w6\nw7\n- w8',
    '- w1\n    - w2\n  1. w3\n  w4\n- w5\n\n  w6\n\n- w7',
    '    - w1\n- w2\n  w3\n      - w4\n1. w5\n   ```\n   w6\n   ```\n   w7\n   - w8\n# w9\nw10',
    '- **w1\n  w2** [w3] w4\n  - `w5`\n  *w6*\n\nw7 [w8](https://a.b) w9',
    'w1\n| w2 | **w3** |\n|---|---|\n| w4 |\n| w5 | w6 | w7 |\nw8',
  ];
  for (const source of documents) {
    const out = markdownBlocks(source).flatMap(blockText).join(' ');
    expect(out.match(/w\d+/g)).toEqual(source.match(/w\d+/g));
  }
});

test('a bracket that makes no link opens nothing', () => {
  const pairs = 'a[0] '.repeat(40);
  expect(markdownSpans(`${pairs}**bold** [l](https://x.y)`)).toEqual([
    { type: 'text', text: pairs },
    { type: 'strong', children: [{ type: 'text', text: 'bold' }] },
    { type: 'text', text: ' ' },
    { type: 'link', href: 'https://x.y', children: [{ type: 'text', text: 'l' }] },
  ]);
});

const table = (header: string[], align: unknown[], ...rows: string[][]) => ({
  type: 'table',
  align,
  header,
  rows,
});

test('a table is read with its alignment, between the text before and after', () => {
  const source = [
    'before',
    '| a | b | c | d |',
    '|:--|:-:|--:|---|',
    '| 1 | 2 | 3 | 4 |',
    'after',
  ].join('\n');
  expect(markdownBlocks(source)).toEqual([
    { type: 'text', text: 'before' },
    table(['a', 'b', 'c', 'd'], ['left', 'center', 'right', null], ['1', '2', '3', '4']),
    { type: 'text', text: 'after' },
  ]);
  expect(markdownBlocks('a | b\n---|---\n1 | 2')).toEqual([
    table(['a', 'b'], [null, null], ['1', '2']),
  ]);
});

test('a short row stays short, and what is past the last column stays in it', () => {
  expect(markdownBlocks('|a|b|\n|-|-|\n|1|\n|1|2|3|4|\n||2|')).toEqual([
    table(['a', 'b'], [null, null], ['1'], ['1', '2 | 3 | 4'], ['', '2']),
  ]);
});

test('the columns a row lacks are drawn as one empty cell', async () => {
  const text = '|a|b|c|\n|-|-|-|\n|1|\n|1|2|3|';
  const html = await renderToString(createSSRApp(Markdown, { text }));
  expect(html.match(/<td/g)).toHaveLength(5);
  expect(html.match(/colspan="2"/g)).toHaveLength(1);
});

test('code opened by several backticks closes on as many', () => {
  expect(markdownBlocks('a|b\n-|-\n| ``x`` | `c` |\n| ``p ` | q`` | r |\n| `` | s |')).toEqual([
    table(['a', 'b'], [null, null], ['``x``', '`c`'], ['``p ` | q``', 'r'], ['``', 's']),
  ]);
});

test('a pipe that is escaped or inside code does not split a cell', () => {
  expect(markdownBlocks('| a \\| b | `x|y` |\n|---|---|\n| `p \\| q` | **r** \\|')).toEqual([
    table(['a | b', '`x|y`'], [null, null], ['`p | q`', '**r** |']),
  ]);
});

test('a table ends at a blank line, a heading, a list, a fence or a line with no pipe', () => {
  const head = 'a|b\n-|-';
  for (const [next, type] of [
    ['\nc|d', 'text'],
    ['# c|d', 'heading'],
    ['- c|d', 'list'],
    ['```c\nx|y', 'code'],
    ['run `c|d` now', 'text'],
  ]) {
    expect(markdownBlocks(`${head}\n${next}`).map((block) => block.type)).toEqual(['table', type]);
  }
  expect(markdownBlocks(`- item\n  ${head}\n- next`).map((block) => block.type)).toEqual([
    'list',
    'table',
    'list',
  ]);
});

test('lines with pipes that make no table stay text', () => {
  for (const source of [
    'a | b',
    'run a|b\nthen c',
    'a | b\n---',
    'a | b\n|---|',
    'a\n|---|---|',
    'a | b\n--- | - -',
    'a `|` b\n---|---',
  ]) {
    expect(markdownBlocks(source)).toEqual([{ type: 'text', text: source }]);
  }
});

test('a table cut at any character is read, and stays text until its second line', () => {
  const source = '| `a|a` | b \\| c |\n| :--- | ---: |\n| **1** | [2](https://a.b) |\n\nend';
  const header = source.indexOf('\n');
  for (let length = 0; length <= source.length; length++) {
    const blocks = markdownBlocks(source.slice(0, length));
    if (length <= header + 1) expect(blocks.map((block) => block.type)).not.toContain('table');
  }
  expect(markdownBlocks(source)[0]).toMatchObject({ type: 'table' });
});

test('very long rows of pipes are read at once', () => {
  const pipes = '|'.repeat(200_000);
  const header = `${'a|'.repeat(5000)}\n${'-|'.repeat(5000)}`;
  const runs = Array.from({ length: 600 }, (_, at) => '`'.repeat(at + 1)).join('|');
  const started = performance.now();
  for (const source of [
    pipes,
    `${pipes}\n${pipes}`,
    `a|b\n-|-\n${pipes}`,
    `${'a|'.repeat(50_000)}\n${'-|'.repeat(50_000)}`,
    `${header}\n${'x|\n'.repeat(5000)}`,
    `${'`a|'.repeat(50_000)}\n-|-`,
    `${'\\|'.repeat(50_000)}\n-|-`,
    'a|b\n'.repeat(20_000),
    `${runs}\n-|-`,
    `${'``a|`'.repeat(40_000)}\n-|-`,
  ]) {
    markdownBlocks(source);
  }
  expect(performance.now() - started).toBeLessThan(2000);
});
