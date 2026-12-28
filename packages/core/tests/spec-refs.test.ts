import { chmodSync, mkdirSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { addJobSteps, listSpecReads, updateJobStep } from '@rucher/carnet';
import { expect, test } from 'vite-plus/test';
import { PASTE_FILE_BYTES } from '../src/brief.ts';
import { renderBrief } from '../src/mcp/brief.ts';
import { checkPlan } from '../src/plan-check.ts';
import { SESSION, tempDirectory, withSession } from './helpers.ts';

const MISSION = 'Change the cart.';

const index = (entries: string[], revision = 3) =>
  `version: 1\nrevision: ${revision}\nentries:\n${entries.join('')}`;
const entry = (id: string, description = id) =>
  `  - path: ${id}.md\n    description: "${description}"\n    type: feature\n`;

function setup() {
  const made = withSession();
  const folder = tempDirectory('spec-');
  const write = (name: string, text: string) => writeFileSync(join(folder, name), text);
  write('cart.md', '# Cart\n\n## 1 Rules\nRules of the cart.\n\n## 2 Totals\nTotals.\n');
  write('pay.md', `# Pay\n\n${'x'.repeat(PASTE_FILE_BYTES)}\n`);
  write('rucher-index.yaml', index([entry('cart'), entry('pay')]));
  made.carnet.specs.add(SESSION, { path: folder });
  const launch = (name: string, ...refs: string[]) =>
    made.carnet.agents.create(SESSION, {
      name,
      kind: 'research',
      mission: MISSION,
      attachments: refs.map((path) => ({ type: 'doc' as const, path })),
    }).agent;
  const reads = (agent: number) =>
    listSpecReads(made.carnet['ctx'], SESSION, agent).map((read) => [read.entry, read.section]);
  return { ...made, folder, write, launch, reads };
}

test('a section named at a launch is pasted with its revision and noted as read', () => {
  const { carnet, folder, launch, reads } = setup();
  const agent = launch('cart', 'cart#1');
  expect(reads(agent.id)).toEqual([]);

  const text = renderBrief(carnet.brief(SESSION, 'cart'));
  expect(text).toContain(
    '- Spec cart#1 · revision 3 · 30 B · section "1 Rules", pasted here\n```\n## 1 Rules\n',
  );
  expect(text).not.toContain('Totals.');
  expect(text).not.toContain(join(folder, 'cart.md'));
  expect(reads(agent.id)).toEqual([['cart', '1']]);
});

test('a piece too big to paste is left to spec_read, and not noted', () => {
  const { carnet, launch, reads } = setup();
  const agent = launch('pay', 'pay');
  expect(renderBrief(carnet.brief(SESSION, 'pay'))).toContain(
    'read it with `spec_read` (ref `pay`, agent `pay`)',
  );
  expect(reads(agent.id)).toEqual([]);
});

test('a launch or a proposal naming what is not there is refused with what there is', () => {
  const { carnet, launch } = setup();
  expect(() => launch('a', 'basket')).toThrow(
    /No spec entry basket, nor a file of that path in api\n.*: cart, pay/,
  );
  expect(() => launch('b', 'cart#3')).toThrow(/which has:\n- Cart\n- 1 Rules\n- 2 Totals/);
  expect(carnet.agents.list(SESSION)).toEqual([]);
  expect(() =>
    carnet.launchProposals.propose(SESSION, {
      name: 'c',
      task: 'Cart',
      kind: 'research',
      mission: MISSION,
      attachments: [{ type: 'doc', path: 'basket' }],
    }),
  ).toThrow('No spec entry basket');
});

test('an entry removed since the launch is said in the brief', () => {
  const { carnet, write, launch } = setup();
  launch('cart', 'cart#1');
  write('rucher-index.yaml', index([entry('pay')], 4));
  const brief = carnet.brief(SESSION, 'cart');
  expect(renderBrief(brief)).toContain('- Spec cart#1 (missing): No spec entry cart');
});

test('the context keeps the revision the agent was given', () => {
  const { carnet, write, launch } = setup();
  launch('cart', 'cart#1');
  carnet.brief(SESSION, 'cart');
  write('rucher-index.yaml', index([entry('cart'), entry('pay')], 4));
  expect(carnet.loaded(SESSION, 'cart').parts).toMatchObject([
    { title: 'Spec cart#1 · revision 3' },
  ]);
});

test('a plan check names the line of an unknown ref, and lets paths and links be', () => {
  const { carnet, folder } = setup();
  const plan = [
    '## Plan',
    '',
    '```yaml',
    'steps:',
    '  - id: s1',
    '    title: Cart',
    '    kind: research',
    '    brief:',
    '      goal: g',
    '      why: w',
    '      done: d',
    '      refs:',
    `        - ${join(folder, 'cart.md')}`,
    '        - https://example.com/a#b',
    "        - 'cart#2'",
    '        - basket',
    '```',
  ].join('\n');
  const { problems } = checkPlan(carnet, SESSION, plan);
  expect(problems).toMatchObject([{ step: 's1', field: 'brief.refs.3', line: 16 }]);
});

test('a step and its launch both name what the brief gives, under one budget', () => {
  const { carnet, launch } = setup();
  const agent = launch('cart', 'cart#2');
  addJobSteps(carnet['ctx'], SESSION, agent.job!, [
    {
      id: 's1',
      title: 'Cart',
      kind: 'research',
      brief: { goal: 'g', why: 'w', done: 'd', refs: ['cart#1'] },
    },
  ]);
  updateJobStep(carnet['ctx'], SESSION, agent.job!, 's1', { status: 'running', agentId: agent.id });
  expect(carnet.brief(SESSION, 'cart').parts.map((part) => part.specRef)).toEqual([
    'cart#1',
    'cart#2',
  ]);
});

test('a relative ref is an entry first, then a file of a repo, else refused', () => {
  const { carnet, root } = setup();
  mkdirSync(join(root, 'api', 'docs'), { recursive: true });
  writeFileSync(join(root, 'api', 'docs', 'x.md'), '# X\n');
  // A file of the same name as the entry `cart`.
  writeFileSync(join(root, 'api', 'cart'), 'not the spec\n');

  expect(carnet.specs.open(SESSION).isRef('docs/x.md')).toBe(false);
  expect(carnet.specs.open(SESSION).isRef('docs/x.md:1-2')).toBe(false);
  expect(carnet.specs.open(SESSION).problem('docs/x.md')).toBeUndefined();
  expect(carnet.specs.open(SESSION).isRef('pay')).toBe(true);
  expect(carnet.specs.open(SESSION).problem('pay')).toBeUndefined();
  expect(carnet.specs.open(SESSION).isRef('cart')).toBe(true);
  expect(carnet.specs.open(SESSION).problem('docs/y.md')).toMatch(
    /^No spec entry docs\/y\.md, nor a file of that path in api\n/,
  );
});

test('a launch resolves the same four cases', () => {
  const { carnet, root, launch } = setup();
  mkdirSync(join(root, 'api', 'docs'), { recursive: true });
  writeFileSync(join(root, 'api', 'docs', 'x.md'), '# X\n');
  writeFileSync(join(root, 'api', 'cart'), 'not the spec\n');

  launch('mixed', 'docs/x.md', 'pay', 'cart');
  const { parts } = carnet.brief(SESSION, 'mixed');
  expect(parts.map((part) => part.specRef ?? part.path)).toEqual([
    realpathSync(join(root, 'api', 'docs', 'x.md')),
    'pay',
    'cart',
  ]);
  expect(() => launch('none', 'docs/y.md')).toThrow('nor a file of that path in api');
});

test('a reader is left out once its job is closed, or closed with no job', () => {
  const { carnet, write, launch } = setup();
  const [kept, over, alone] = ['kept', 'over', 'alone'].map((name) => {
    const agent = launch(name, 'cart#1');
    carnet.brief(SESSION, name);
    return agent;
  });
  write('cart.md', '# Cart\n\n## 1 Rules\nNew rules.\n');
  const run = (sql: string, ...values: (string | number)[]) =>
    carnet['ctx'].db.prepare(sql).run(...values);
  run("UPDATE agents SET status = 'closed' WHERE id IN (?, ?, ?)", kept!.id, over!.id, alone!.id);
  run("UPDATE jobs SET state = 'open' WHERE id = ?", kept!.job!);
  run("UPDATE jobs SET state = 'closed' WHERE id = ?", over!.job!);
  run('UPDATE agents SET job = NULL WHERE id = ?', alone!.id);

  const [panel] = carnet.specs.panel([SESSION]);
  expect(panel!.changed[0]!.readers.map((reader) => reader.agent)).toEqual(['kept']);
});

test('the panel lists what changed since it was read, what is outdated and unlisted', () => {
  const { carnet, folder, write, launch } = setup();
  launch('cart', 'cart#1');
  carnet.brief(SESSION, 'cart');
  write('cart.md', '# Cart\n\n## 1 Rules\nNew rules.\n');
  write('notes.md', '# Notes\n');

  const [panel] = carnet.specs.panel([SESSION]);
  expect(panel).toMatchObject({
    path: folder,
    revision: '3',
    changed: [{ ref: 'cart#1', change: 'modified', readers: [{ agent: 'cart', revision: '3' }] }],
    outdated: ['cart'],
    unlisted: ['notes.md'],
  });
  expect(panel!.request).toContain('rewrite their descriptions and sections: cart.');
  expect(panel!.request).toContain('notes.md: not in the index');

  const asked = { folder, index: 'rucher-index.yaml', entry: 'cart' };
  expect(carnet.specs.show([SESSION], asked).text).toContain('New rules.');
  expect(() => carnet.specs.show([SESSION], { ...asked, folder: tempDirectory() })).toThrow(
    'is attached',
  );
});

test('a brief that has not gone to its agent notes nothing as read', () => {
  const { carnet, launch, reads } = setup();
  const agent = launch('cart', 'cart#1');
  const { delivered } = carnet.briefToSend(SESSION, 'cart');
  expect(reads(agent.id)).toEqual([]);
  delivered();
  expect(reads(agent.id)).toEqual([['cart', '1']]);
});

test('a subfolder that cannot be read is named, and the rest is still shown', () => {
  const { carnet, folder, write } = setup();
  const locked = join(folder, 'locked');
  mkdirSync(locked);
  write('notes.md', '# Notes\n');
  chmodSync(locked, 0o000);
  try {
    const [panel] = carnet.specs.panel([SESSION]);
    expect(panel!.entries.map((one) => one.id)).toEqual(['cart', 'pay']);
    expect(panel!.unlisted).toEqual(['notes.md']);
    expect(panel!.problems).toEqual([expect.stringMatching(/^locked: cannot be read: EACCES/)]);
    expect(panel!.request).not.toContain('locked');
  } finally {
    chmodSync(locked, 0o700);
  }
});

test('a later current read of the entry or the section takes over an older one', () => {
  const { carnet, write } = setup();
  const changed = () => carnet.specs.panel([SESSION])[0]!.changed.map((change) => change.ref);
  const stale = () => carnet.specs.stale(SESSION).map((read) => read.ref);
  carnet.specs.piece(SESSION, 'cart#1');
  carnet.specs.piece(SESSION, 'cart#2');
  write('cart.md', '# Cart\n\n## 1 Rules\nNew rules.\n\n## 2 Totals\nNew totals.\n');
  expect(changed()).toEqual(['cart#1', 'cart#2']);

  carnet.specs.piece(SESSION, 'cart#1 Rules');
  expect(changed()).toEqual(['cart#2']);
  expect(stale()).toEqual(['cart#2']);

  carnet.specs.piece(SESSION, 'cart');
  expect(changed()).toEqual([]);
  expect(stale()).toEqual([]);
});

test('a brief says that a broken index, not a removal, keeps a piece from it', () => {
  const { carnet, folder, launch } = setup();
  launch('cart', 'cart#1');
  unlinkSync(join(folder, 'rucher-index.yaml'));
  const text = renderBrief(carnet.brief(SESSION, 'cart'));
  const line = text.split('\n').find((one) => one.startsWith('- Spec cart#1'))!;
  expect(line).toContain(`${folder} cannot be read (`);
  expect(line).toContain('No index');
});

test('an id two folders hold is refused to a ref, and a written brief points to spec_read', () => {
  const { carnet, folder, launch } = setup();
  launch('early', 'cart');
  const other = tempDirectory('spec-');
  writeFileSync(join(other, 'cart.md'), '# Other\n');
  writeFileSync(join(other, 'rucher-index.yaml'), index([entry('cart')]));
  carnet.specs.add(SESSION, { path: other });

  expect(() => launch('late', 'cart')).toThrow(
    "a ref cannot name one: give the file's absolute path, or rename the entry",
  );
  expect(renderBrief(carnet.brief(SESSION, 'early'))).toContain(
    `- Spec cart: several spec folders hold cart: read it with \`spec_read\` (ref \`cart\`), its \`folder\` one of ${folder}, ${other}`,
  );
});

test('the context keeps the revision of a piece gone since, entry or folder', () => {
  const { carnet, folder, write, launch } = setup();
  launch('cart', 'cart#1');
  carnet.brief(SESSION, 'cart');
  const gone = [{ title: 'Spec cart#1 · revision 3 (gone since)', missing: true }];
  write('rucher-index.yaml', index([entry('pay')], 4));
  expect(carnet.loaded(SESSION, 'cart').parts).toMatchObject(gone);
  carnet.specs.remove(SESSION, { path: folder });
  expect(carnet.loaded(SESSION, 'cart').parts).toMatchObject(gone);
});

test('the context says why a piece given earlier cannot be read now, and not that it is gone', () => {
  const { carnet, folder, write, launch } = setup();
  launch('cart', 'cart#1');
  carnet.brief(SESSION, 'cart');
  const part = () => carnet.loaded(SESSION, 'cart').parts.find((one) => one.specRef === 'cart#1');
  const title = 'Spec cart#1 · revision 3';

  unlinkSync(join(folder, 'rucher-index.yaml'));
  expect(part()).toMatchObject({ title, missing: true });
  expect(part()?.problem).toContain(`${folder} cannot be read`);

  write('rucher-index.yaml', index([entry('cart')]));
  const other = tempDirectory('spec-');
  writeFileSync(join(other, 'cart.md'), '# Other\n');
  writeFileSync(join(other, 'rucher-index.yaml'), index([entry('cart')]));
  carnet.specs.add(SESSION, { path: other });
  expect(part()).toMatchObject({ title });
  expect(part()?.missing).toBeUndefined();
  expect(part()?.problem).toContain('several spec folders hold cart');

  carnet.specs.remove(SESSION, { path: other });
  write('cart.md', '# Cart\n');
  expect(part()).toMatchObject({ title: `${title} (gone since)`, missing: true });
});

test('a title ending on a word wins over one going on, and the brief shows the heading', () => {
  const { carnet, write, launch } = setup();
  write('cart.md', '## 10 Ten\nTen.\n\n## 1.5 Later\nLater.\n\n## 1. Rules\nRules.\n');
  launch('cart', 'cart#1');
  const text = renderBrief(carnet.brief(SESSION, 'cart'));
  expect(text).toContain('section "1. Rules", pasted here\n```\n## 1. Rules\nRules.');
  expect(carnet.specs.piece(SESSION, 'cart#1').heading).toBe('1. Rules');
  expect(carnet.specs.piece(SESSION, 'cart#1.').heading).toBe('1. Rules');
  expect(carnet.specs.piece(SESSION, 'cart#1.5').heading).toBe('1.5 Later');
});
