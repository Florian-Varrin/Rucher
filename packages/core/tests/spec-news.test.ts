import fs, { mkdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';
import { expect, test, vi } from 'vite-plus/test';
import { sessionContext, specNews, takeMainContext } from '../src/index.ts';
import { makeCarnet, SESSION, tempDirectory } from './helpers.ts';

// The files of a folder read while `check` runs.
function readsOf(folder: string, check: () => void): number {
  const read = vi.spyOn(fs, 'readFileSync');
  // Named imports of the module see the spy, then the real function again.
  syncBuiltinESMExports();
  try {
    check();
    return read.mock.calls.filter(([path]) => String(path).startsWith(folder)).length;
  } finally {
    read.mockRestore();
    syncBuiltinESMExports();
  }
}

let clock = 1_700_000_000;

// A later date on each write, so none hides behind the granularity of the disk.
function write(folder: string, file: string, text: string): void {
  writeFileSync(join(folder, file), text);
  clock += 10;
  utimesSync(join(folder, file), clock, clock);
}

const doc = (rules: string, errors = 'Errors.') =>
  `# Cart\n\n## 1 Rules\n${rules}\n\n## 2 Errors\n${errors}\n`;

const index = (description: string, revision = 1) =>
  `version: 1\nrevision: ${revision}\nentries:\n  - path: cart.md\n    description: "${description}"\n    type: feature\n`;

function setup() {
  const made = makeCarnet();
  const { carnet, root } = made;
  mkdirSync(join(root, 'definition'));
  carnet.sessions.upsertFromHook({ session_id: SESSION, cwd: root, source: 'startup' });
  const folder = tempDirectory('spec-');
  write(folder, 'cart.md', doc('Rules.'));
  write(folder, 'rucher-index.yaml', index('Cart'));
  const start = () => sessionContext(carnet, carnet.sessions.require(SESSION), 'startup');
  const main = () => takeMainContext(carnet, SESSION, 'tool')?.text;
  return { ...made, folder, start, main };
}

const agent = (made: ReturnType<typeof setup>, name: string, ref?: string) => {
  made.carnet.agents.start(SESSION, { name, task: 't', kind: 'implement' });
  if (ref) made.carnet.specs.piece(SESSION, ref, { agent: name });
  return () => {
    const news = specNews(made.carnet, SESSION, name);
    news?.told();
    return news?.text;
  };
};

test('a folder attached later gives the session its map once', () => {
  const { carnet, folder, start, main } = setup();
  start();
  expect(main()).toBeUndefined();

  carnet.specs.add(SESSION, { path: folder });
  expect(main()).toContain('- cart (feature): Cart · cart.md');
  expect(main()).toBeUndefined();
});

test('a session never given a map gets it whole, once', () => {
  const { carnet, folder, main } = setup();
  carnet.specs.add(SESSION, { path: folder });
  expect(main()).toContain('- cart (feature): Cart · cart.md');
  expect(main()).toBeUndefined();
});

test('a folder declared by hand in the workspace counts', () => {
  const { carnet, folder, start, main } = setup();
  start();
  carnet.workspace!.specs = [folder];
  expect(main()).toContain('- cart (feature): Cart');
});

test('a changed index gives the entries that changed, once', () => {
  const { carnet, folder, start, main } = setup();
  carnet.specs.add(SESSION, { path: folder });
  start();
  expect(main()).toBeUndefined();

  write(folder, 'pay.md', '# Pay\n');
  write(
    folder,
    'rucher-index.yaml',
    `${index('Cart', 2)}  - path: pay.md\n    description: "Payment"\n    type: feature\n`,
  );
  const added = main();
  expect(added).toContain(`Spec index changed: ${folder} (rucher-index.yaml, revision 2)`);
  expect(added).toContain('- pay (feature): Payment');
  expect(added).not.toContain('- cart');
  expect(main()).toBeUndefined();

  write(folder, 'rucher-index.yaml', index('Basket', 3));
  const changed = main();
  expect(changed).toContain('- cart (feature): Basket');
  expect(changed).toContain('removed: pay');
  expect(main()).toBeUndefined();
});

test('readers of what changed are told once, the others nothing', () => {
  const made = setup();
  const { carnet, folder } = made;
  carnet.specs.add(SESSION, { path: folder });
  const section = agent(made, 'section', 'cart#1');
  const whole = agent(made, 'whole', 'cart');
  const other = agent(made, 'other', 'cart#2');
  const none = agent(made, 'none');
  expect(section()).toBeUndefined();

  write(folder, 'cart.md', doc('New rules.'));
  expect(section()).toContain('since you read it: cart#1 (revision 1)');
  expect(whole()).toContain('since you read it: cart (revision 1)');
  expect(other()).toBeUndefined();
  expect(none()).toBeUndefined();
  expect(section()).toBeUndefined();
  expect(whole()).toBeUndefined();

  write(folder, 'cart.md', doc('Newer rules.'));
  expect(section()).toContain('cart#1');

  rmSync(join(folder, 'cart.md'));
  expect(section()).toContain('cart#1 (removed)');
  expect(section()).toBeUndefined();
});

test('a change taken back and made again is told again', () => {
  const made = setup();
  made.carnet.specs.add(SESSION, { path: made.folder });
  const reader = agent(made, 'reader', 'cart#1');

  write(made.folder, 'cart.md', doc('New rules.'));
  expect(reader()).toContain('cart#1');
  write(made.folder, 'cart.md', doc('Rules.'));
  expect(reader()).toBeUndefined();
  write(made.folder, 'cart.md', doc('New rules.'));
  expect(reader()).toContain('cart#1');
});

test('a session is told what it read itself, and not its agents reads', () => {
  const made = setup();
  const { carnet, folder, start, main } = made;
  carnet.specs.add(SESSION, { path: folder });
  start();
  agent(made, 'reader', 'cart');
  write(folder, 'cart.md', doc('New rules.'));
  expect(main()).toBeUndefined();

  carnet.specs.piece(SESSION, 'cart');
  write(folder, 'cart.md', doc('Newer rules.'));
  expect(main()).toContain('since you read it: cart');
  expect(main()).toBeUndefined();
});

test('a check of 200 entries reads no file when none changed', { timeout: 30_000 }, () => {
  const made = setup();
  const { carnet, folder, start, main } = made;
  const entries = Array.from({ length: 200 }, (_, at) => {
    write(folder, `e${at}.md`, `# E${at}\n\n## 1 Rules\n${'Text. '.repeat(500)}\n`);
    return `  - path: e${at}.md\n    description: "Entry ${at}"\n    type: feature\n    sections:\n      - { title: "1", description: "Rules" }\n`;
  });
  write(folder, 'rucher-index.yaml', `version: 1\nentries:\n${entries.join('')}`);
  carnet.specs.add(SESSION, { path: folder });
  start();
  const reader = agent(made, 'reader');
  for (let at = 0; at < 200; at++) carnet.specs.piece(SESSION, `e${at}#1`, { agent: 'reader' });
  main();
  reader();

  const check = () => {
    main();
    reader();
  };
  expect(readsOf(folder, check)).toBe(0);
  write(folder, 'e7.md', '# E7\n\n## 1 Rules\nOther.\n');
  expect(readsOf(folder, check)).toBeGreaterThan(0);
  expect(readsOf(folder, check)).toBe(0);
});

test('a piece told as removed is said to be back, once', () => {
  const made = setup();
  made.carnet.specs.add(SESSION, { path: made.folder });
  const reader = agent(made, 'reader', 'cart#1');

  rmSync(join(made.folder, 'cart.md'));
  expect(reader()).toContain('cart#1 (removed)');
  write(made.folder, 'cart.md', doc('Rules.'));
  expect(reader()).toBe('Back in the spec, as you read it: cart#1.');
  expect(reader()).toBeUndefined();
});

test('news untold is told again', () => {
  const made = setup();
  made.carnet.specs.add(SESSION, { path: made.folder });
  agent(made, 'reader', 'cart');
  write(made.folder, 'cart.md', doc('New rules.'));

  const news = specNews(made.carnet, SESSION, 'reader')!;
  news.told();
  expect(specNews(made.carnet, SESSION, 'reader')).toBeUndefined();
  news.untold();
  expect(specNews(made.carnet, SESSION, 'reader')?.text).toContain('cart');
});

test('a tool result takes a map that fits beside the lines already waiting', () => {
  const { carnet, folder, start, main } = setup();
  start();
  const entries = Array.from({ length: 100 }, (_, at) => {
    write(folder, `e${at}.md`, '# E\n');
    return `  - path: e${at}.md\n    description: "${'long '.repeat(30)}${at}"\n    type: feature\n`;
  });
  write(folder, 'rucher-index.yaml', `version: 1\nentries:\n${entries.join('')}`);
  carnet.specs.add(SESSION, { path: folder });
  carnet.mainContext.enqueue(SESSION, {
    kind: 'gesture.answered',
    data: { text: 'x'.repeat(5000) },
  });

  const text = main()!;
  expect(text).toContain('Attached specs.');
  expect(text.length).toBeLessThanOrEqual(10_000);
});

test('an index that stays invalid is not read at each check', () => {
  const made = setup();
  const { carnet, folder, start, main } = made;
  const entries = Array.from({ length: 200 }, (_, at) => {
    write(folder, `e${at}.md`, `# E${at}\n`);
    return `  - path: e${at}.md\n    description: "Entry ${at}"\n    type: feature\n`;
  }).join('');
  write(folder, 'rucher-index.yaml', `version: 1\nentries:\n${entries}`);
  carnet.specs.add(SESSION, { path: folder });
  start();
  carnet.specs.piece(SESSION, 'e0');
  write(folder, 'rucher-index.yaml', `version: 2\nentries:\n${entries}`);
  expect(readsOf(folder, main)).toBeGreaterThan(0);
  expect(readsOf(folder, main)).toBe(0);
});
