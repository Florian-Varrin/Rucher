import { globalConfigPath } from '@rucher/config';
import { RESOURCES_RULE } from '@rucher/render';
import { rucherPaths } from '@rucher/system';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import { expect, test } from 'vite-plus/test';
import {
  agentResources,
  type AgentLiveResources,
  type AgentRuntime,
  Carnet,
  MEMORY_DB,
  openDatabase,
} from '../src/index.ts';
import { createCarnetServer } from '../../mcp/src/index.ts';
import { SESSION, tempDirectory, testHome, testWorkspace } from './helpers.ts';

const gauge = {
  tokens: 250_000,
  compactAt: 367_000,
  window: 400_000,
  autoCompact: true,
  compactSuggested: false,
};

function setup(config?: unknown) {
  const root = tempDirectory();
  mkdirSync(join(root, 'api'));
  let time = Date.parse('2026-10-31T15:00:00.000Z');
  const carnet = new Carnet(openDatabase(MEMORY_DB), testWorkspace(root), {
    now: () => new Date(time),
    env: testHome(),
  });
  if (config) {
    const path = globalConfigPath(rucherPaths(carnet.env).config);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, JSON.stringify(config));
  }
  carnet.sessions.upsertFromHook({ session_id: SESSION, cwd: root, source: 'startup' });
  carnet.agents.start(SESSION, { name: 'cart', task: 't', kind: 'implement' });
  const agent = carnet.agents.require(SESSION, 'cart');
  return { carnet, agent, wait: (minutes: number) => (time += minutes * 60_000) };
}

async function connect(carnet: Carnet, runtime?: AgentRuntime) {
  const server = createCarnetServer({
    carnet,
    env: { CLAUDE_CODE_SESSION_ID: SESSION },
    ppid: 1,
    runtime,
  });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const client = new Client({ name: 'test', version: '0.0.0' });
  await client.connect(clientTransport);
  return async (name: string, args: Record<string, unknown>) => {
    const result = await client.callTool({ name, arguments: args });
    return (result.content as { text?: string }[]).map((content) => content.text ?? '').join('');
  };
}

function runtimeWith(resources: ReturnType<NonNullable<AgentRuntime['resources']>>): AgentRuntime {
  const none = () => Promise.resolve();
  return {
    launch: none,
    wake: none,
    restart: none,
    close: none,
    interrupt: () => Promise.resolve(),
    compact: () => Promise.resolve(),
    passOn: () => Promise.resolve(),
    held: () => Promise.resolve(),
    blocked: () => Promise.resolve(),
    enqueueMain: () => undefined,
    resources: () => resources,
  };
}

test('an agent with no limit and no runner shows its time only past a minute', () => {
  const { carnet, agent, wait } = setup();
  expect(agentResources(carnet, agent)).toMatchObject({ elapsedMs: 0 });
  expect(agentResources(carnet, agent)).not.toHaveProperty('tokens.limit');
  wait(40);
  expect(agentResources(carnet, agent)).toEqual({
    elapsedMs: 40 * 60_000,
    rounds: undefined,
    timeout: undefined,
    tokens: undefined,
    context: undefined,
  });
});

test('configured budgets and the live runner fill the resources, unenforced', () => {
  const { carnet, agent, wait } = setup({ autonomy: { budget: { timeout: '4h', tokens: '2M' } } });
  wait(90);
  expect(agentResources(carnet, agent, { tokens: 600_000, context: gauge })).toMatchObject({
    elapsedMs: 90 * 60_000,
    timeout: 4 * 3600,
    tokens: { used: 600_000, limit: 2_000_000 },
    context: gauge,
  });
});

test("the brief and a fork's running update carry the Resources line", async () => {
  const { carnet, wait } = setup({ autonomy: { budget: { timeout: '4h' } } });
  const call = await connect(carnet, runtimeWith({ tokens: 600_000, context: gauge }));
  const brief = await call('agent_brief', { name: 'cart' });
  expect(brief).toContain(`${RESOURCES_RULE}\n\n## Resources\n\n0 min / 4 h · tokens 600k`);
  wait(40);
  expect(await call('agent_update', { name: 'cart', status: 'running', note: 'half' })).toBe(
    '⏳ [im] cart — half\nResources: 40 min / 4 h · tokens 600k · context 250k / 367k before compaction',
  );
  expect(await call('agent_update', { name: 'cart', status: 'review' })).not.toContain('Resources');
});

test('an interactive agent with nothing known gets no Resources section', async () => {
  const { carnet } = setup();
  const call = await connect(carnet);
  expect(await call('agent_brief', { name: 'cart' })).not.toContain('## Resources');
  expect(await call('agent_update', { name: 'cart', status: 'running' })).not.toContain(
    'Resources',
  );
});

test('the brief and a progress update read the live runner first', async () => {
  const { carnet } = setup();
  let live: AgentLiveResources = {};
  const refreshed: number[] = [];
  const runtime: AgentRuntime = {
    ...runtimeWith(undefined),
    resources: () => live,
    refreshResources: (agent) => {
      refreshed.push(agent);
      live = { tokens: 1_200, context: gauge };
      return Promise.resolve();
    },
  };
  const call = await connect(carnet, runtime);
  expect(await call('agent_brief', { name: 'cart' })).toContain(
    '## Resources\n\ntokens 1k · context 250k / 367k before compaction',
  );
  live = {};
  expect(await call('agent_update', { name: 'cart', status: 'running' })).toContain(
    'Resources: tokens 1k',
  );
  const { id } = carnet.agents.require(SESSION, 'cart');
  expect(refreshed).toEqual([id, id]);
});
