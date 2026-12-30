import { mkdirSync, writeFileSync } from 'node:fs';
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
    expect(parts.at(-1)).toContain('left out to keep this map short');
  }
  const others = sessionContext(carnet, session, 'compact').slice(0, -1).join('\n\n').length;
  const nearlyFull = 9_800 - others;
  expect(sessionContext(carnet, session, 'compact', nearlyFull).at(-1)).toContain(
    'does not fit here',
  );
  const full = sessionContext(carnet, session, 'compact', nearlyFull + 150).join('\n\n');
  expect(full).not.toContain('Attached specs');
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
  expect(reminder(true)).toContain('reread your brief with `agent_brief` and your notes in');
});
