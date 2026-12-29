import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'vite-plus/test';
import { createWorkspace, openWorkspaceCarnet, prepareServerNew } from '../src/index.ts';
import { nextSteps } from '../src/next-steps.ts';
import { pendingItems } from '../src/pending.ts';
import { tempDirectory } from './helpers.ts';

const HOST = { forkUnavailable: null, permissions: [], models: [], efforts: () => [] };

const entry = (path: string, description: string) =>
  `  - path: ${path}\n    description: '${description}'\n    type: feature\n`;
const index = (...entries: string[]) => `version: 1\nentries:\n${entries.join('')}`;
const report = (yaml: string) => `## Index\n\n\`\`\`yaml\n${yaml}\`\`\`\n\n## Notes\n\nnone\n`;

const CART = entry('cart.md', 'Cart');
const ORDER = entry('order.md', 'Order');

function setup(existing?: string, kind: 'server' | 'terminal' = 'server') {
  const root = tempDirectory('spec-job-');
  const env: NodeJS.ProcessEnv = {
    RUCHER_HOME: join(root, 'rucher'),
    CLAUDE_CONFIG_DIR: join(root, 'claude'),
  };
  const folder = join(root, 'shop-specs');
  mkdirSync(folder);
  writeFileSync(join(folder, 'cart.md'), '# Cart\n');
  writeFileSync(join(folder, 'order.md'), '# Order\n');
  const file = join(folder, 'rucher-index.yaml');
  if (existing !== undefined) writeFileSync(file, existing);
  const workspace = createWorkspace('shop', { env, repos: [] });
  const carnet = openWorkspaceCarnet(workspace, { env });
  let session = 'terminal';
  if (kind === 'terminal') {
    carnet.sessions.create({ id: session, kind: 'active', name: 'cart', cwd: root });
  } else {
    session = prepareServerNew(carnet, {
      kind: 'active',
      name: 'cart',
      harness: 'claude-code',
      env,
    }).session.id;
    // A held session is where a job's owner would judge what its agents hand in.
    carnet.sessions.attach(session, { kind });
  }
  const launch = (spec: { attach?: string; entries?: string[] } = {}) =>
    carnet.agents.create(session, {
      name: 'idx',
      task: 'Index the specs',
      spec: { folder, ...spec },
    });
  const reportPath = join(root, 'idx.md');
  const handIn = (yaml: string) => {
    writeFileSync(reportPath, report(yaml));
    carnet.agents.finishWith(session, 'idx', { reportPath });
  };
  const item = () => pendingItems(carnet, session, [], HOST).find(({ agent }) => agent === 'idx');
  const reply = (answer: { option?: string; text?: string }) =>
    carnet.supervisor.reply(session, { item: item()!.id, ...answer }, HOST);
  const agent = () => carnet.agents.require(session, 'idx');
  const written = () => (existsSync(file) ? readFileSync(file, 'utf8') : null);
  return { carnet, session, workspace, folder, file, launch, handIn, item, reply, agent, written };
}

describe('the index of a spec folder', () => {
  test('is asked of a cold read-only agent briefed by the server', () => {
    const { launch, folder } = setup();
    const { agent, cold, run } = launch();
    expect(cold).toBe(true);
    expect(run).toMatchObject({ model: 'sonnet', effort: 'medium' });
    expect(agent.mission).toContain(
      `Write the index rucher-index.yaml of the spec folder ${folder}`,
    );
  });

  test('is refused at hand-in when invalid, and nothing is written', () => {
    const { launch, handIn, agent, written } = setup();
    launch();
    expect(() => handIn('version: 1\nentries:\n  - path: cart.md\n')).toThrow('refused');
    expect(() => handIn(index(entry('gone.md', 'Gone')))).toThrow('entry 1 (gone.md)');
    expect(agent().status).toBe('running');
    expect(written()).toBeNull();
  });

  test('waits, then is written and its folder attached once accepted', () => {
    const { carnet, session, folder, launch, handIn, item, reply, agent, written } = setup();
    launch({ attach: 'session' });
    handIn(index(CART, ORDER));
    expect(written()).toBeNull();
    expect(item()).toMatchObject({
      text: expect.stringContaining('2 entries'),
      // Never the session's to judge first.
      expected: { who: 'human' },
      options: expect.arrayContaining([
        expect.objectContaining({ id: 'spec:accept', recommended: true }),
      ]),
    });
    reply({ option: 'spec:accept' });
    expect(written()).toBe(index(CART, ORDER));
    expect(agent().status).toBe('closed');
    expect(carnet.specs.folders(session)).toMatchObject([{ path: folder }]);
  });

  test('is closed with nothing written', () => {
    const { launch, handIn, item, reply, agent, written } = setup();
    launch({ attach: 'session' });
    handIn(index(CART));
    reply({ option: item()!.options.find(({ role }) => role === 'close')!.id });
    expect(agent().status).toBe('closed');
    expect(written()).toBeNull();
  });

  test('never changes an entry outside the request', () => {
    const before = index(CART, ORDER);
    const { launch, handIn, written } = setup(before);
    launch({ entries: ['cart'] });
    expect(() => handIn(index(CART, entry('order.md', 'Other')))).toThrow(
      'order: changed, and not asked for',
    );
    expect(() => handIn(index(CART))).toThrow('order: removed');
    expect(() => handIn(index(ORDER, CART))).not.toThrow();
    expect(written()).toBe(before);
  });

  test('redoes only the entry asked for', () => {
    const { launch, handIn, reply, written } = setup(index(CART, ORDER));
    launch({ entries: ['cart'] });
    const after = index(entry('cart.md', 'The cart'), ORDER);
    handIn(after);
    reply({ option: 'spec:accept' });
    expect(written()).toBe(after);
  });

  test('is not written over one changed meanwhile, until sent back', () => {
    const { file, launch, handIn, item, reply, agent, written } = setup(index(CART, ORDER));
    launch({ entries: ['cart'] });
    handIn(index(entry('cart.md', 'The cart'), ORDER));
    const theirs = index(CART, entry('order.md', 'Theirs'));
    writeFileSync(file, theirs);
    expect(item()!.note).toContain('changed since this agent started');
    expect(item()!.options[0]).toMatchObject({ id: 'spec:accept', unavailable: true });
    expect(() => reply({ option: 'spec:accept' })).toThrow();
    expect(written()).toBe(theirs);

    reply({ text: 'Keep their order entry.' });
    expect(agent().status).toBe('running');
    const merged = index(entry('cart.md', 'The cart'), entry('order.md', 'Theirs'));
    handIn(merged);
    reply({ option: 'spec:accept' });
    expect(written()).toBe(merged);
  });

  test('is not written over one created meanwhile', () => {
    const { carnet, session, file, launch, handIn, written } = setup();
    launch();
    handIn(index(CART));
    writeFileSync(file, index(ORDER));
    expect(() => carnet.specs.accept(session, 'idx')).toThrow(
      expect.objectContaining({ code: 'SPEC_CHANGED' }),
    );
    expect(written()).toBe(index(ORDER));
  });

  test('is attached by a second accept when the first stopped after writing', () => {
    const { workspace, folder, launch, handIn, item, reply, agent, written } = setup();
    launch({ attach: 'workspace' });
    handIn(index(CART));
    chmodSync(workspace.definition, 0o500);
    try {
      expect(() => reply({ option: 'spec:accept' })).toThrow();
    } finally {
      chmodSync(workspace.definition, 0o700);
    }
    expect(written()).toBe(index(CART));
    expect(agent().status).toBe('review');
    expect(item()!.options[0]).not.toHaveProperty('unavailable');
    reply({ option: 'spec:accept' });
    expect(agent().status).toBe('closed');
    const saved = readFileSync(join(workspace.definition, 'workspace.json'), 'utf8');
    expect(JSON.parse(saved).specs).toEqual([folder]);
  });

  test('can be redone after an accept that stopped after writing', () => {
    const { workspace, launch, handIn, reply, written } = setup();
    launch({ attach: 'workspace' });
    handIn(index(CART));
    chmodSync(workspace.definition, 0o500);
    try {
      expect(() => reply({ option: 'spec:accept' })).toThrow();
    } finally {
      chmodSync(workspace.definition, 0o700);
    }
    reply({ text: 'A better description.' });
    const better = index(entry('cart.md', 'Better'));
    handIn(better);
    reply({ option: 'spec:accept' });
    expect(written()).toBe(better);
  });

  test('is named after its folder, and not asked twice while its agent is open', () => {
    const { carnet, session, folder } = setup();
    const first = carnet.agents.create(session, { spec: { folder } });
    expect(first.agent.name).toBe('shop-specs-index');
    expect(() => carnet.agents.create(session, { spec: { folder } })).toThrow(
      'shop-specs-index is already at work on',
    );
  });

  test('keeps an index written by hand while its creation waited', () => {
    const { file, launch, handIn, item, reply, agent, written } = setup();
    launch();
    handIn(index(CART, ORDER));
    const theirs = `${index(entry('cart.md', 'Theirs'))}ignore:\n  - order.md\n`;
    writeFileSync(file, theirs);
    expect(item()!.options[0]).toMatchObject({ unavailable: true });
    reply({ text: 'Start from it.' });
    expect(agent().status).toBe('running');
    expect(() => handIn(index(CART, ORDER))).toThrow(
      /cart\.md: altered, and changed by hand[\s\S]*ignore order\.md: lost/,
    );
    expect(() => handIn(`${index(ORDER)}ignore:\n  - order.md\n`)).toThrow('cart.md: lost');
    handIn(theirs);
    reply({ option: 'spec:accept' });
    expect(written()).toBe(theirs);
  });

  test('keeps a hand edit of the entry it was asked to redo, and a hand removal', () => {
    const { file, launch, handIn, reply, written } = setup(index(CART, ORDER));
    launch({ entries: ['cart'] });
    handIn(index(entry('cart.md', 'The cart'), ORDER));
    writeFileSync(file, index(entry('cart.md', 'Theirs')));
    reply({ text: 'Again.' });
    expect(() => handIn(index(entry('cart.md', 'The cart')))).toThrow('cart.md: altered');
    expect(() => handIn(index(entry('cart.md', 'Theirs'), ORDER))).toThrow('order.md: added back');
    handIn(index(entry('cart.md', 'Theirs')));
    reply({ option: 'spec:accept' });
    expect(written()).toBe(index(entry('cart.md', 'Theirs')));
  });

  test('lets an entry written by hand be completed', () => {
    const { file, launch, handIn, reply } = setup();
    launch();
    handIn(index(CART));
    writeFileSync(file, "version: 1\nentries:\n  - path: cart.md\n    description: 'Theirs'\n");
    reply({ text: 'Again.' });
    expect(() => handIn(index(CART))).toThrow('cart.md: altered');
    expect(() => handIn(index(entry('cart.md', 'Theirs')))).not.toThrow();
  });

  test('stays refused while the changed index cannot be read', () => {
    const { carnet, session, file, launch, handIn, item, reply, written } = setup(index(CART));
    launch({ entries: ['cart'] });
    handIn(index(entry('cart.md', 'The cart')));
    const broken = "version: 1\nentries:\n  - path: cart.md\n    description: 'open\n";
    writeFileSync(file, broken);
    expect(item()!.note).toContain('cannot be read');
    reply({ text: 'Again.' });
    handIn(index(entry('cart.md', 'The cart')));
    expect(() => carnet.specs.accept(session, 'idx')).toThrow('cannot be read');
    expect(written()).toBe(broken);
  });

  test('keeps the revision, and names the comments it loses', () => {
    const before = `# Owned by the shop team\nrevision: '7'\n${index(CART, ORDER)}`;
    const { launch, handIn, item } = setup(before);
    launch({ entries: ['cart'] });
    expect(() => handIn(index(CART, ORDER))).toThrow('revision: dropped');
    handIn(`revision: '8'\n${index(CART, ORDER)}`);
    expect(item()!.note).toContain('Comments lost:\n# Owned by the shop team');
    expect(item()!.options[0]).not.toHaveProperty('unavailable');
  });

  test('has a terminal session say what accepting loses before it asks', () => {
    const before = `# Owned by the shop team, $$ and $&\n${index(CART, ORDER)}`;
    const { carnet, session, launch, handIn, agent } = setup(before, 'terminal');
    launch({ entries: ['cart'] });
    handIn(index(CART, ORDER));
    const steps = nextSteps(carnet, session, agent())!;
    expect(steps).toContain('Comments lost:\n# Owned by the shop team, $$ and $&');
    expect(steps.indexOf('Comments lost')).toBeLessThan(steps.indexOf('AskUserQuestion'));
  });

  test('names what an index that did not parse no longer has', () => {
    const before = index(CART, entry('order.md', 'Order'), entry('gone.md', 'Gone')).replace(
      "'Gone'",
      'Gone',
    );
    const { launch, handIn, item } = setup(before);
    launch();
    handIn(index(CART));
    expect(item()!.note).toContain('No longer has: order.md, gone.md.');
  });

  test('redoes an outdated entry of a folder the launching session does not hold', () => {
    const { carnet, folder } = setup(index(CART));
    const other = prepareServerNew(carnet, {
      kind: 'active',
      name: 'other',
      harness: 'claude-code',
      env: carnet.env,
    }).session.id;
    carnet.specs.add(other, { path: folder });
    carnet.specs.panel([other]);
    writeFileSync(join(folder, 'cart.md'), '# Cart\n\nNew rules.\n');
    const launcher = prepareServerNew(carnet, {
      kind: 'active',
      name: 'third',
      harness: 'claude-code',
      env: carnet.env,
    }).session.id;
    const { agent } = carnet.agents.create(launcher, { spec: { folder } });
    expect(agent.mission).toContain('rewrite their descriptions and sections: cart.');
    expect(agent.mission).toContain('order.md: not in the index');
  });

  test('is not asked twice for one folder reached through a link', () => {
    const { carnet, session, folder } = setup();
    const linked = join(folder, '..', 'linked');
    symlinkSync(folder, linked);
    carnet.agents.create(session, { spec: { folder } });
    expect(() => carnet.agents.create(session, { spec: { folder: linked } })).toThrow(
      'is already at work on',
    );
  });

  test('is written where a linked index points, which stays a link', () => {
    const { file, folder, launch, handIn, reply } = setup();
    const target = join(folder, 'kept.yaml');
    writeFileSync(target, index(CART));
    symlinkSync(target, file);
    launch({ entries: ['cart'] });
    handIn(index(entry('cart.md', 'The cart')));
    reply({ option: 'spec:accept' });
    expect(lstatSync(file).isSymbolicLink()).toBe(true);
    expect(readFileSync(target, 'utf8')).toBe(index(entry('cart.md', 'The cart')));
  });

  test('is never written through a link to nothing or to a spec file', () => {
    const { carnet, session, file, folder, launch, handIn } = setup();
    launch();
    handIn(index(CART));
    const elsewhere = join(folder, '..', 'elsewhere.yaml');
    symlinkSync(elsewhere, file);
    expect(() => carnet.specs.accept(session, 'idx')).toThrow('a link to no file');
    expect(existsSync(elsewhere)).toBe(false);
    unlinkSync(file);
    symlinkSync(join(folder, 'cart.md'), file);
    expect(() => carnet.specs.accept(session, 'idx')).toThrow('which is no YAML file');
    expect(readFileSync(join(folder, 'cart.md'), 'utf8')).toBe('# Cart\n');
  });

  test('needs a folder, and an index with something to redo', () => {
    const { carnet, session, launch } = setup(index(CART, ORDER));
    expect(() =>
      carnet.agents.create(session, { name: 'bare', task: 't', kind: 'spec-index' }),
    ).toThrow('needs spec');
    expect(() => launch()).toThrow('Nothing to redo');
  });
});
