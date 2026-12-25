import { kindDirectories } from '@rucher/config';
import { rucherPaths } from '@rucher/system';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import { beforeEach, expect, test } from 'vite-plus/test';
import { type Carnet, forkStartContext } from '../src/index.ts';
import { builtInKind } from '@rucher/config';
import { createCarnetServer } from '../../mcp/src/index.ts';
import { makeCarnet, SESSION } from './helpers.ts';

let carnet: Carnet;
let root: string;
let client: Client;

const KINDS: Record<string, string> = {
  'security-review': 'extends: review\nabbr: sr\n---\nLook for injections.',
  'plain-review': 'extends: review\nabbr: pr\n---\n',
  refactor: 'extends: implement\nabbr: rf\n---\nRefactor without changing behaviour.',
};

async function call(name: string, args: Record<string, unknown> = {}) {
  const result = await client.callTool({ name, arguments: args });
  const text = (result.content as { type: string; text?: string }[])
    .map((content) => content.text ?? '')
    .join('\n');
  return { text, isError: result.isError === true };
}

beforeEach(async () => {
  const made = makeCarnet();
  carnet = made.carnet;
  root = made.root;
  const directory = kindDirectories(rucherPaths(carnet.env).config, carnet.workspace).at(-1)!.path;
  mkdirSync(directory, { recursive: true });
  for (const [name, text] of Object.entries(KINDS)) {
    writeFileSync(join(directory, `${name}.md`), `---\n${text}\n`);
  }
  const server = createCarnetServer({
    carnet,
    env: { CLAUDE_CODE_SESSION_ID: SESSION },
    cwd: root,
    ppid: 1,
  });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  client = new Client({ name: 'test', version: '0.0.0' });
  await client.connect(clientTransport);
});

const launchLine = (text: string) => text.split('\n').find((line) => line.startsWith('Launch: '));

async function finishedImplement(name: string): Promise<void> {
  await call('agent_start', { name, task: 't', kind: 'implement', isolated: `/wt/${name}` });
  const path = join(root, `${name}-scratch.md`);
  writeFileSync(path, '## Done\n\nx');
  await call('agent_done', { name, report_path: path });
}

test('agent_start gives the exact launch: a fork with what it starts from, or the cold agent of its root', async () => {
  const fork = await call('agent_start', {
    name: 'tidy',
    task: 't',
    kind: 'refactor',
    isolated: '/wt/tidy',
    base_commit: 'abc123',
  });
  expect(launchLine(fork.text)).toBe(
    'Launch: Agent, subagent_type fork, description tidy, prompt starting "You are agent `tidy`.", then the task, "Your contract and brief: `agent_brief` with your name.", the base commit abc123, the worktree /wt/tidy, the report path <scratchpad>/tidy.md',
  );
  const cold = await call('agent_start', {
    name: 'docs',
    task: 't',
    kind: 'research',
    cold: true,
    mission: 'm',
  });
  expect(launchLine(cold.text)).toBe(
    'Launch: Agent, subagent_type rucher:research, description docs, prompt starting "You are agent `docs`.", then the report path <scratchpad>/docs.md; it reads the rest with agent_brief',
  );
  const free = await call('agent_start', {
    name: 'spike',
    task: 't',
    kind: 'free',
    cold: true,
    mission: 'm',
  });
  expect(launchLine(free.text)).toMatch(
    /^Launch: Agent, subagent_type rucher:free, description spike/,
  );
});

test('a custom fork kind gets its own contract at start and in its brief', async () => {
  await call('agent_start', { name: 'tidy', task: 't', kind: 'refactor', isolated: '/wt/tidy' });
  const agent = carnet.agents.require(SESSION, 'tidy');
  expect(forkStartContext(agent)).toContain('Refactor without changing behaviour.');
  expect(carnet.brief(SESSION, 'tidy').contract).toBe('Refactor without changing behaviour.');
});

test('acceptance 3: a cold security-review runs as rucher:review with its own contract, then findings, triage and routes', async () => {
  await finishedImplement('login');
  const started = await call('agent_start', {
    name: 'login-check',
    task: 'review login',
    kind: 'security-review',
    target: 'login',
    mission: 'Check the auth change',
  });
  expect(launchLine(started.text)).toMatch(
    /^Launch: Agent, subagent_type rucher:review, description login-check,/,
  );
  const brief = (await call('agent_brief', { name: 'login-check' })).text;
  expect(brief).toContain(
    '## Contract\n\nIt replaces the one in your agent definition.\n\nLook for injections.',
  );
  const path = join(root, 'login-check-scratch.md');
  writeFileSync(path, '## Verdict\n\nNeeds rework');
  expect(
    (
      await call('agent_done', {
        name: 'login-check',
        report_path: path,
        findings: [{ severity: 'blocking', text: 'SQL built by hand', route: 'send back' }],
      })
    ).text,
  ).toBe('👀 login-check ready for review');
  expect((await call('agent_report', { name: 'login-check' })).text).toContain('review_findings');
  expect((await call('review_findings', { name: 'login-check' })).text).toContain(
    '1/1 [blocking] — SQL built by hand · route: send back',
  );
});

test('a cold kind that keeps its root contract gets none in its brief, like a built-in', async () => {
  await finishedImplement('login');
  await call('agent_start', {
    name: 'login-check',
    task: 't',
    kind: 'plain-review',
    target: 'login',
    mission: 'm',
  });
  expect(carnet.brief(SESSION, 'login-check').contract).toBeUndefined();
  expect(builtInKind('review')?.contract).toBeTruthy();
});
