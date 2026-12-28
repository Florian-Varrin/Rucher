import { chmodSync, mkdirSync, renameSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import { expect, test } from 'vite-plus/test';
import { createCarnetServer } from '../../mcp/src/index.ts';
import { type Carnet, checkSpecFolder, sessionContext } from '../src/index.ts';
import { renderBrief } from '../src/mcp/brief.ts';
import { textParts } from '../src/spec-parts.ts';
import { leadBriefText } from '../src/orchestrator.ts';
import { makeCarnet, SESSION, tempDirectory, testHome } from './helpers.ts';

const index = (description: string, extra = '') =>
  `version: 1\nrevision: 3\n${extra}entries:\n  - path: cart.md\n    description: "${description}"\n    type: feature\n`;

function write(folder: string, files: Record<string, string>): string {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(folder, path)), { recursive: true });
    writeFileSync(join(folder, path), text);
  }
  return folder;
}

const shopSpec = (files: Record<string, string> = {}) =>
  write(tempDirectory('spec-'), {
    'rucher-index.yaml': index('Cart'),
    'cart.md': '# Cart\n',
    ...files,
  });

function setup() {
  const made = makeCarnet();
  made.carnet.sessions.upsertFromHook({ session_id: SESSION, cwd: made.root, source: 'startup' });
  return made;
}

async function connect(carnet: Carnet, cwd: string) {
  const server = createCarnetServer({
    carnet,
    env: { CLAUDE_CODE_SESSION_ID: SESSION },
    cwd,
    ppid: 1,
  });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const client = new Client({ name: 'test', version: '0.0.0' });
  await client.connect(clientTransport);
  return async (args: Record<string, unknown>) => {
    const result = await client.callTool({ name: 'spec_read', arguments: args });
    const text = (result.content as { text?: string }[]).map((part) => part.text ?? '').join('');
    return { text, isError: result.isError === true };
  };
}

const unlisted = (folder: string) =>
  checkSpecFolder({ path: folder }, testHome()).problems.flatMap((p) => p.unlisted ?? []);

test('files left out are reported whatever their type, ignored ones apart', () => {
  const files = {
    'mock.html': '',
    'data/prices.csv': '',
    'assets/logo.png': '',
    'drafts/old.md': '',
    'drafts/new.md': '',
    '.env': '',
    '.cache/x': '',
    'node_modules/pkg/readme.md': '',
  };
  const folder = shopSpec(files);
  symlinkSync(join(folder, 'data'), join(folder, 'data-link'));
  expect(unlisted(folder)).toEqual([
    'assets/logo.png',
    'data/prices.csv',
    'drafts/new.md',
    'drafts/old.md',
    'mock.html',
  ]);

  write(folder, { 'rucher-index.yaml': index('Cart', 'ignore: [assets/, drafts/old.md]\n') });
  expect(unlisted(folder)).toEqual(['data/prices.csv', 'drafts/new.md', 'mock.html']);
});

test('a pattern of an ignore list matches within a name, or across folders', () => {
  const folder = shopSpec({
    'images/a.png': '',
    'images/deep/b.svg': '',
    'images.txt': '',
    'root.png': '',
    'docs/c.png': '',
    'docs/deep/d.png': '',
    'docs/deep/d.png.txt': '',
  });
  const left = (...patterns: string[]) => {
    const ignore = `ignore: ${JSON.stringify(patterns)}\n`;
    write(folder, { 'rucher-index.yaml': index('Cart', ignore) });
    return unlisted(folder);
  };
  const all = left();
  const without = (...paths: string[]) => all.filter((path) => !paths.includes(path));

  expect(left('images/**')).toEqual(without('images/a.png', 'images/deep/b.svg'));
  expect(left('*.png')).toEqual(without('root.png'));
  expect(left('**/*.png')).toEqual(
    without('root.png', 'images/a.png', 'docs/c.png', 'docs/deep/d.png'),
  );
  expect(left('docs/*.png')).toEqual(without('docs/c.png'));
  expect(left('images.txt/**')).toEqual(all);
});

test('a folder whose whole content is ignored is not walked', () => {
  const folder = shopSpec({
    'rucher-index.yaml': index('Cart', 'ignore: [images/**]\n'),
    'images/a.png': '',
  });
  chmodSync(join(folder, 'images'), 0o000);
  try {
    expect(checkSpecFolder({ path: folder }, testHome()).problems).toEqual([]);
  } finally {
    chmodSync(join(folder, 'images'), 0o755);
  }
});

test('an ignore list is held to the rules of the index', () => {
  const refused = (ignore: string) => () =>
    checkSpecFolder({ path: shopSpec({ 'rucher-index.yaml': index('Cart', ignore) }) }, testHome());
  expect(refused('ignore: [a, a/]\n')).toThrow('ignore item 2: a is listed twice');
  expect(refused('ignore: [../a]\n')).toThrow('ignore item 1: must be a file path relative');
  expect(refused('ignore:\n  - a # b\n')).toThrow('ignore item 1: is followed by a #');
  expect(refused('ignore: assets\n')).toThrow('ignore: ');
  expect(refused('ignore:\n  - *.png\n')).toThrow('aliases are not allowed');
});

test('an index that becomes invalid leaves readers on the last valid one', async () => {
  const { carnet, root } = setup();
  const folder = shopSpec();
  carnet.specs.add(SESSION, { path: folder });
  const read = await connect(carnet, root);
  const context = () =>
    sessionContext(carnet, carnet.sessions.require(SESSION), 'compact').join('\n');
  expect(context()).not.toContain('invalid');

  write(folder, { 'rucher-index.yaml': 'version: 1\nentries: [\n', 'cart.md': '# Basket\n' });
  const line = 'rucher-index.yaml is invalid, this is the last valid one (line ';
  expect(context()).toContain('- cart (feature): Cart · cart.md');
  expect(context()).toContain(line);
  const piece = await read({ ref: 'cart' });
  expect(piece.text).toContain(line);
  expect(piece.text).toContain('# Basket');
  const [panel] = carnet.specs.panel([SESSION]);
  expect(panel!.entries.map((entry) => entry.id)).toEqual(['cart']);
  expect(panel!.problems[0]).toContain(line);
  expect(panel!.problems[1]).toContain('invalid spec index');
  expect(panel!.request).not.toContain('last valid');
  expect(panel!.request).toContain('invalid spec index');
  expect(() => carnet.specs.add(SESSION, { path: folder })).toThrow('invalid spec index');

  write(folder, { 'rucher-index.yaml': index('Basket') });
  expect(context()).toContain('Basket');
  expect(context()).not.toContain('invalid');

  unlinkSync(join(folder, 'rucher-index.yaml'));
  expect(context()).toContain('cannot be read: No index');
});

test('what the last valid index lacks is not told to be gone', () => {
  const { carnet } = setup();
  const folder = shopSpec();
  carnet.specs.add(SESSION, { path: folder });
  write(folder, { 'rucher-index.yaml': 'version: 1\nentries: [\n' });
  const line = 'rucher-index.yaml is invalid, this is the last valid one';

  for (const ref of ['pay', 'cart#Totals']) {
    const lookup = carnet.specs.open(SESSION).lookUp(ref);
    expect(lookup.problem?.split('\n')[0]).toContain(line);
    expect(lookup).toMatchObject({ absent: false });
  }
  renameSync(join(folder, 'cart.md'), join(folder, 'basket.md'));
  expect(() => carnet.specs.piece(SESSION, 'cart')).toThrow(line);
});

test('an index never read while valid is not replaced', () => {
  const { carnet } = setup();
  const folder = shopSpec({ 'rucher-index.yaml': 'version: 2\n' });
  expect(() => carnet.specs.add(SESSION, { path: folder })).toThrow('unknown index version');
});

test('a one-line 70 kB file is read in numbered parts', async () => {
  const { carnet, root } = setup();
  const html = `<html>${'<p>é cart</p>'.repeat(5000)}</html>`;
  expect(Buffer.byteLength(html)).toBeGreaterThan(70_000);
  const folder = shopSpec({
    'rucher-index.yaml':
      'version: 1\nentries:\n  - path: mock.html\n    id: mock\n    description: "Mock"\n    type: design\n',
    'mock.html': html,
  });
  carnet.specs.add(SESSION, { path: folder });
  const read = await connect(carnet, root);

  const first = await read({ ref: 'mock' });
  const [head] = first.text.split('\n');
  const total = Number(/part 1 of (\d+), then call again with `part: 2`/.exec(head!)?.[1]);
  expect(total).toBe(4);
  let whole = '';
  for (let part = 1; part <= total; part++) {
    const { text } = await read({ ref: 'mock', part });
    const body = text.slice(text.indexOf('\n\n') + 2);
    expect(Buffer.byteLength(body)).toBeLessThanOrEqual(20 * 1024);
    whole += body;
  }
  expect(whole).toBe(html);
  expect((await read({ ref: 'mock', part: 5 })).text).toContain('has 4 part(s), not 5');
});

test('only the first part is noted, and a change before the next one is told', async () => {
  const { carnet, root } = setup();
  const lines = (word: string) => `${word}\n`.repeat(8000);
  const folder = shopSpec({ 'cart.md': lines('cart') });
  carnet.specs.add(SESSION, { path: folder });
  const read = await connect(carnet, root);

  await read({ ref: 'cart', part: 9 });
  write(folder, { 'cart.md': lines('tray') });
  expect(carnet.specs.stale(SESSION)).toEqual([]);

  expect((await read({ ref: 'cart' })).text).not.toContain('changed since');
  expect((await read({ ref: 'cart', part: 2 })).text).not.toContain('changed since');
  write(folder, { 'cart.md': lines('cart') });
  expect((await read({ ref: 'cart', part: 2 })).text).toContain('changed since part 1');
  expect(carnet.specs.stale(SESSION)).toMatchObject([{ ref: 'cart', change: 'modified' }]);
});

test('a request to update an index says what to do with files left out', () => {
  const { carnet } = setup();
  const folder = shopSpec();
  carnet.specs.add(SESSION, { path: folder });
  const request = () => carnet.specs.panel([SESSION])[0]!.request;
  write(folder, { 'logo.png': '' });
  expect(request()).toContain('name the others in `ignore`');
  unlinkSync(join(folder, 'logo.png'));
  unlinkSync(join(folder, 'cart.md'));
  expect(request()).not.toContain('`ignore`');
});

test('parts are cut after a line where one is near, and never inside a character', () => {
  expect(textParts('short', 20)).toEqual(['short']);
  expect(textParts('aaaaaaaaaaaa\nbbbbbbbbbbbb', 20)).toEqual(['aaaaaaaaaaaa\n', 'bbbbbbbbbbbb']);
  expect(textParts('é'.repeat(8), 5)).toEqual(['éé', 'éé', 'éé', 'éé']);
});

test('the orchestrator of a job has the map in its brief', () => {
  const { carnet } = setup();
  const { id: job } = carnet.jobs.open(SESSION, 'Cart');
  const lead = carnet.jobs.startOrchestrator(SESSION, { name: 'conductor', job, task: 'lead' });
  carnet.jobs.handToOrchestrator(SESSION, job, { words: 'go', source: 'message' });
  expect(leadBriefText(carnet, lead)).not.toContain('Attached specs');

  carnet.specs.add(SESSION, { path: shopSpec() });
  expect(leadBriefText(carnet, lead)).toContain('- cart (feature): Cart · cart.md');
  expect(leadBriefText(carnet, lead)).toContain('agent `conductor`');
});

test('a plan is told to read the spec and name entries, only when one is attached', () => {
  const { carnet } = setup();
  carnet.agents.start(SESSION, { name: 'design', task: 't', kind: 'plan' });
  carnet.agents.start(SESSION, { name: 'build', task: 't', kind: 'implement' });
  const rule = "put the useful ones in each step's `refs`";
  const brief = (name: string) => renderBrief(carnet.brief(SESSION, name));
  expect(brief('design')).not.toContain(rule);

  carnet.specs.add(SESSION, { path: shopSpec() });
  expect(brief('design')).toContain(rule);
  expect(brief('build')).not.toContain(rule);
});
