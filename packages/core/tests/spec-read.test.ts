import { mkdirSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import { expect, test } from 'vite-plus/test';
import { createCarnetServer } from '../../mcp/src/index.ts';
import { type Carnet, compactionReminder, hasSpecs, sessionContext } from '../src/index.ts';
import { prepareAgentStart } from '../src/agent-runtime.ts';
import { makeCarnet, SESSION, tempDirectory } from './helpers.ts';

function spec(id: string, title: string): string {
  const folder = tempDirectory('spec-');
  writeFileSync(join(folder, `${id}.md`), `# ${title}\n\n## 1 Rules\n${title} rules.\n`);
  writeFileSync(
    join(folder, 'rucher-index.yaml'),
    `version: 1\nrevision: 3\nentries:\n  - path: ${id}.md\n    description: "${title}"\n    type: feature\n    status: obsolete\n    sections:\n      - { title: "1", description: "Rules" }\n`,
  );
  return folder;
}

function setup() {
  const made = makeCarnet();
  mkdirSync(join(made.root, 'definition'));
  made.carnet.sessions.upsertFromHook({
    session_id: SESSION,
    cwd: made.root,
    source: 'startup',
  });
  const shop = spec('cart', 'Cart');
  const own = spec('pay', 'Payment');
  const agent = made.carnet.agents.start(SESSION, { name: 'pay', task: 't', kind: 'implement' });
  made.carnet.specs.add(SESSION, { path: shop });
  made.carnet.specs.add(SESSION, { path: own, agent: 'pay' });
  return { ...made, shop, own, agent };
}

async function connect(carnet: Carnet, cwd: string, agent?: number) {
  const server = createCarnetServer({
    carnet,
    env: { CLAUDE_CODE_SESSION_ID: SESSION },
    cwd,
    ppid: 1,
    ...(agent === undefined
      ? {}
      : { mode: 'server' as const, identity: { session: SESSION, agent } }),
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

const context = (carnet: Carnet) =>
  sessionContext(carnet, carnet.sessions.require(SESSION), 'compact').join('\n');

test('the session is given its own map, an agent its session map and its own', () => {
  const { carnet, shop, own } = setup();

  expect(context(carnet)).toContain(
    '- cart (feature, obsolete): Cart · cart.md\n  - cart#1: Rules',
  );
  expect(context(carnet)).not.toContain(own);
  const { specs } = carnet.brief(SESSION, 'pay');
  expect(specs).toContain(`${shop} (rucher-index.yaml, revision 3)`);
  expect(specs).toContain('- pay (feature, obsolete): Payment');
  expect(specs).toContain('agent `pay`');

  carnet.specs.remove(SESSION, { path: shop });
  expect(context(carnet)).not.toContain('Attached specs');
  expect(carnet.brief(SESSION, 'pay').specs).not.toContain(shop);
});

test('a cold agent of a server session starts with the map', () => {
  const { carnet } = setup();
  const { agent } = carnet.agents.create(SESSION, {
    name: 'audit',
    task: 't',
    kind: 'research',
    cold: true,
    mission: 'Audit the cart',
  });

  const start = prepareAgentStart(carnet, agent, carnet.sessions.require(SESSION));
  expect(start.firstMessage()).toContain('## Specs\n\nAttached specs.');
  expect(start.firstMessage()).toContain('- cart (feature, obsolete)');
});

test('spec_read gives one entry or section, and a bound agent reads its own folders', async () => {
  const { carnet, root, agent } = setup();
  const main = await connect(carnet, root);
  const bound = await connect(carnet, root, agent.id);

  const section = await main({ ref: 'cart#1' });
  expect(section.text).toMatch(/^cart#1 · revision 3 · obsolete · .*cart\.md lines 3-4\n\n/);
  expect(section.text).toContain('## 1 Rules\nCart rules.\n');
  expect((await main({ ref: 'cart' })).text).toContain('# Cart\n');

  expect((await main({ ref: 'pay' })).text).toMatch(/^SPEC_NOT_FOUND: No spec entry pay/);
  expect((await main({ ref: 'pay', agent: 'pay' })).isError).toBe(false);
  expect((await bound({ ref: 'pay#1' })).text).toContain('Payment rules.');

  const unknown = await main({ ref: 'cart#9' });
  expect(unknown.isError).toBe(true);
  expect(unknown.text).toContain('- 1 Rules');
  expect(unknown.text).not.toContain('Cart rules.');
});

test('an id two folders hold is refused with the folders to name', async () => {
  const { carnet, root, shop } = setup();
  const other = spec('cart', 'Basket');
  carnet.specs.add(SESSION, { path: other });
  const main = await connect(carnet, root);

  const refused = await main({ ref: 'cart' });
  expect(refused.text).toContain(`name one: ${shop}, ${other}`);
  expect((await main({ ref: 'cart', folder: other })).text).toContain('# Basket');
});

test('the map takes what the other parts leave of a hook context', () => {
  const { carnet, root } = setup();
  const deep = join(root, ...Array.from({ length: 4 }, () => 'a-long-folder-name'.repeat(3)));
  mkdirSync(deep, { recursive: true });
  for (let n = 0; n < 10; n += 1) {
    const path = join(deep, `reference-${n}.md`);
    writeFileSync(path, '# Ref\n');
    carnet.references.add(SESSION, path);
  }
  const large = tempDirectory('spec-');
  const entries = Array.from(
    { length: 200 },
    (_, n) =>
      `  - path: f${n}.md\n    description: "Feature ${n} of the shop, as a customer meets it"\n    type: feature\n`,
  );
  writeFileSync(join(large, 'rucher-index.yaml'), `version: 1\nentries:\n${entries.join('')}`);
  carnet.specs.add(SESSION, { path: large });
  const session = carnet.sessions.require(SESSION);

  for (const reserved of [0, 2000]) {
    const parts = sessionContext(carnet, session, 'compact', reserved);
    expect(parts.join('\n\n').length + reserved).toBeLessThan(10_000);
    expect(parts.at(-1)).toContain('left out;');
  }
  const others = sessionContext(carnet, session, 'compact').slice(0, -1).join('\n\n').length;
  const nearlyFull = 9_800 - others;
  expect(sessionContext(carnet, session, 'compact', nearlyFull).at(-1)).toContain(
    'does not fit here',
  );
  const full = sessionContext(carnet, session, 'compact', nearlyFull + 150).join('\n\n');
  expect(full).not.toContain('Attached specs');
});

test('spec_read search finds a word, ignores case and accents, and notes no read', async () => {
  const { carnet, root, shop, agent } = setup();
  writeFileSync(join(shop, 'cart.md'), '# Cart\n\n## 1 Rules\nLe Café tient le panier.\n');
  const bound = await connect(carnet, root, agent.id);

  const found = await bound({ search: 'cafe' });
  expect(found.isError).toBe(false);
  expect(found.text).toContain('1 match for cafe');
  expect(found.text).toContain('cart#1 · cart.md line 4: Le Café tient le panier.');

  writeFileSync(join(shop, 'cart.md'), '# Cart\n\n## 1 Rules\nChanged.\n');
  expect(carnet.specs.stale(SESSION, { agent: 'pay' })).toEqual([]);

  expect((await bound({ ref: 'cart#1' })).text).toContain('Changed.');
  writeFileSync(join(shop, 'cart.md'), '# Cart\n\n## 1 Rules\nAgain.\n');
  expect(carnet.specs.stale(SESSION, { agent: 'pay' }).map((read) => read.ref)).toEqual(['cart#1']);
});

test('spec_read search says what it could not read, and a last valid index', async () => {
  const { carnet, root, shop, agent } = setup();
  const bound = await connect(carnet, root, agent.id);
  expect((await bound({ ref: 'cart' })).isError).toBe(false);

  unlinkSync(join(shop, 'cart.md'));
  const missing = await bound({ search: 'panier' });
  expect(missing.text).toContain('No match for panier');
  expect(missing.text).toContain('Not searched:');
  expect(missing.text).toContain('cart.md');

  writeFileSync(join(shop, 'cart.md'), '# Cart\n\n## 1 Rules\nCart rules.\n');
  writeFileSync(join(shop, 'rucher-index.yaml'), 'version: 1\nentries: [\n');
  const stale = await bound({ search: 'Cart' });
  expect(stale.text).toContain('last valid one');
  expect(stale.text).toContain('cart.md');
});

test('spec_read search excerpts around the match, wraps a phrase, and folds apostrophes', async () => {
  const { carnet, root, shop, agent } = setup();
  const bound = await connect(carnet, root, agent.id);
  writeFileSync(
    join(shop, 'cart.md'),
    `# Cart\n\n## 1 Rules\n${'a'.repeat(300)} needle here.\nfree\nshipping today.\nl’adresse du panier.\n`,
  );

  const far = await bound({ search: 'needle' });
  expect(far.text).toContain('needle here.');
  expect(far.text).toMatch(/…/);

  expect((await bound({ search: 'free shipping' })).text).toContain('cart#1 · cart.md line 5:');
  expect((await bound({ search: "l'adresse" })).text).toContain('l’adresse du panier.');
});

test('spec_read search names the folder when two hold the id, and a ref that opens the match', async () => {
  const { carnet, root, shop, agent } = setup();
  const other = spec('cart', 'Basket');
  carnet.specs.add(SESSION, { path: other });
  writeFileSync(
    join(shop, 'cart.md'),
    '# Cart\n\n## Card\n\n### Errors\nCard errors.\n\n## Cash\n\n### Errors\nCash till down.\n',
  );
  writeFileSync(
    join(shop, 'rucher-index.yaml'),
    'version: 1\nentries:\n  - path: cart.md\n    description: Cart\n    type: feature\n    sections:\n      - { title: "Card", description: "Card" }\n      - { title: "Cash", description: "Cash" }\n      - { title: "Errors", description: "Errors" }\n',
  );
  const bound = await connect(carnet, root, agent.id);

  const both = await bound({ search: 'Basket' });
  expect(both.text).toContain(other);

  const cash = await bound({ search: 'till' });
  expect(cash.text).toContain('cart#Cash');
  expect(cash.text).not.toContain('cart#Errors');
  expect((await bound({ ref: 'cart#Cash', folder: shop })).text).toContain('Cash till down.');
});

test('spec_read search refuses a section that does not exist, and keeps a long answer short', async () => {
  const { carnet, root, shop, agent } = setup();
  const names = Array.from({ length: 40 }, (_, at) => `f${at}`);
  for (const name of names) writeFileSync(join(shop, `${name}.md`), `# ${name}\n\nneedle\n`);
  writeFileSync(
    join(shop, 'f0.md'),
    `# f0\n\n${'🐝'.repeat(60)}\nsecond\nneedle ${'🐝'.repeat(200)}\n`,
  );
  writeFileSync(
    join(shop, 'rucher-index.yaml'),
    `version: 1\nentries:\n${names.map((name) => `  - path: ${name}.md\n    description: "${name}"\n    type: feature\n`).join('')}`,
  );
  const bound = await connect(carnet, root, agent.id);

  const wrong = await bound({ search: 'needle', ref: 'f0#nope' });
  expect(wrong.text).toContain('No section starting with "nope" in f0');

  const all = await bound({ search: 'needle' });
  expect(all.text).toContain('40 matches for needle, showing 20');
  expect(all.text).toContain('+10 more');
  expect(all.text).toContain('f0.md line 5');
  expect(all.text).not.toMatch(/\p{Surrogate}/u);

  for (const name of names.slice(1)) rmSync(join(shop, `${name}.md`));
  expect((await bound({ search: 'needle' })).text).toMatch(/Not searched: .*\+29 more/);
});

test('a read-only agent with notes is told to read its brief again for the map', () => {
  const { carnet } = setup();
  const { agent } = carnet.agents.create(SESSION, {
    name: 'audit',
    task: 't',
    kind: 'research',
    cold: true,
    mission: 'Audit the cart',
  });
  const notes = join(carnet.workspace!.runDirectory, 'notes', `audit-${agent.id}.md`);
  mkdirSync(join(carnet.workspace!.runDirectory, 'notes'), { recursive: true });
  writeFileSync(notes, 'found\n');
  const reminder = (specs: boolean) => compactionReminder(carnet.workspace, agent, specs);

  expect(hasSpecs(carnet, SESSION, 'audit')).toBe(true);
  expect(reminder(false)).not.toContain('agent_brief');
  expect(reminder(true)).toContain(
    'reread your brief with `agent_brief` (name `audit`) and your notes in',
  );
});
