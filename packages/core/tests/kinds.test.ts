import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import { beforeEach, expect, test } from 'vite-plus/test';
import {
  type Carnet,
  forkStartContext,
  pastSoftCompact,
  reportDocument,
  scratchRoots,
  softCompactThreshold,
} from '../src/index.ts';
import { createCarnetServer } from '../../mcp/src/index.ts';
import { builtInKind } from '@rucher/config';
import { NEXT_ACTIONS } from '@rucher/config';
import {
  ENVIRONMENT_RULE,
  notesRule,
  renderAgentLine,
  RESOURCES_RULE,
  writeRule,
} from '@rucher/render';
import { dataSuffix } from '../src/data-home.ts';
import { extractSection } from '../src/report.ts';
import { makeCarnet, SESSION } from './helpers.ts';

let carnet: Carnet;
let root: string;
let client: Client;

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

// Next steps come from the kind documents; the summary tests check what comes before them.
const withoutNext = (text: string) => text.split('\n\nNext:\n')[0] ?? text;

function report(name: string, body: string): string {
  const path = join(root, `${name}-scratch.md`);
  writeFileSync(path, body);
  return path;
}

const destination = (name: string) =>
  join(root, 'reports', `${name}-${carnet.agents.require(SESSION, name).id}.md`);
const kept = (name: string, kind: 'plan' | 'research') =>
  destination(name).replace(/\.md$/, `.${kind}.md`);

const QUESTIONS = [
  { text: 'Where is the key?', recommendation: 'Redis', alternatives: ['memory', 'DB'] },
  { text: 'TTL?', context: 'traffic peaks at noon', recommendation: '5 min' },
  { text: 'Metrics?', recommendation: 'yes' },
];

test('extractSection finds a heading by name, accents and case aside, up to the next one', () => {
  const markdown = '# R\n\n## Pour le Main\n\nline 1\nline 2\n\n## Trouvailles\n\nmore';
  expect(extractSection(markdown, ['pour le main'])).toBe('line 1\nline 2');
  expect(extractSection('## Implementation plan\n\nsteps', ['plan'])).toBe('steps');
  expect(extractSection('## Résumé\n\nok', ['resume'])).toBe('ok');
  expect(extractSection('## Other\n\nx', ['plan'])).toBeUndefined();
});

test('plan: questions go to Carnet and the report, then answers move it to plan validation', async () => {
  await call('agent_start', { name: 'cache', task: 't', kind: 'plan' });
  const source = report('cache', '# cache\n\n## Plan\n\n1. add redis\n');
  expect(
    (await call('agent_done', { name: 'cache', report_path: source, questions: QUESTIONS })).text,
  ).toBe('❓ cache needs answers');
  const copied = readFileSync(destination('cache'), 'utf8');
  expect(copied).toContain('## Questions\n\n1. Where is the key?\n   Recommendation: Redis');
  expect(copied).toContain('   Alternatives: memory · DB');
  expect((await call('agent_questions', { name: 'cache' })).text).toBe(
    [
      'cache: 3 of 3 open',
      '1/3 Where is the key?',
      '  recommended: Redis',
      '  alternatives: memory | DB',
      '2/3 TTL?',
      '  context: traffic peaks at noon',
      '  recommended: 5 min',
      '3/3 Metrics?',
      '  recommended: yes',
    ].join('\n'),
  );
  expect(
    (await call('agent_answer', { name: 'cache', answers: [{ n: 1, answer: 'Redis' }] })).text,
  ).toBe('answered 1 · 2 of 3 open');
  expect((await call('agent_questions', { name: 'cache' })).text.split('\n')[1]).toBe('2/3 TTL?');
  expect(
    (
      await call('agent_answer', {
        name: 'cache',
        answers: [
          { n: 3, answer: 'no' },
          { n: 2, answer: '10 min' },
        ],
      })
    ).text,
  ).toBe('all 3 answered · 👀 cache review');
  expect(carnet.agents.get(SESSION, 'cache')).toMatchObject({
    status: 'review',
    note: null,
  });
  expect(readFileSync(destination('cache'), 'utf8')).toMatch(
    /## Answers \(\d{4}-\d{2}-\d{2}\)\n\n2\. 10 min \(answered by the user, through the session\)\n3\. no \(answered by the user, through the session\)\n$/,
  );
  expect((await call('agent_questions', { name: 'cache' })).text).toBe('cache: no open questions');
  expect(carnet.events.read(SESSION).filter((event) => event.type === 'answered')).toHaveLength(1);
});

test('questions refuse more than 3 alternatives and unknown numbers', async () => {
  await call('agent_start', { name: 'q', task: 't', kind: 'plan' });
  const many = [{ text: 'x', recommendation: 'a', alternatives: ['b', 'c', 'd', 'e'] }];
  expect(
    (await call('agent_done', { name: 'q', report_path: report('q', '# q'), questions: many }))
      .isError,
  ).toBe(true);
  await call('agent_done', { name: 'q', report_path: report('q', '# q'), questions: QUESTIONS });
  expect(
    (await call('agent_answer', { name: 'q', answers: [{ n: 9, answer: 'x' }] })).text,
  ).toContain('QUESTION_NOT_FOUND');
});

test('a revised plan replaces open questions and keeps numbering after the answered ones', async () => {
  await call('agent_start', { name: 'rev', task: 't', kind: 'plan' });
  await call('agent_done', {
    name: 'rev',
    report_path: report('rev', '# r'),
    questions: QUESTIONS,
  });
  await call('agent_answer', { name: 'rev', answers: [{ n: 1, answer: 'ok' }] });
  await call('agent_done', {
    name: 'rev',
    report_path: report('rev', '# r2'),
    questions: [{ text: 'New?', recommendation: 'yes' }],
  });
  expect((await call('agent_questions', { name: 'rev' })).text).toBe(
    'rev: 1 of 2 open\n2/2 New?\n  recommended: yes',
  );
});

test('an implement agent without questions waits on apply; answered moves it to apply', async () => {
  await call('agent_start', { name: 'coder', task: 't', kind: 'implement', isolated: false });
  expect(
    (await call('agent_done', { name: 'coder', report_path: report('coder', '# i') })).text,
  ).toBe('📥 coder ready to apply');
  await call('agent_start', { name: 'impl2', task: 't', kind: 'implement', isolated: false });
  await call('agent_done', {
    name: 'impl2',
    report_path: report('impl2', '# i'),
    questions: [{ text: 'x?', recommendation: 'y' }],
  });
  expect(
    (await call('agent_answer', { name: 'impl2', answers: [{ n: 1, answer: 'y' }] })).text,
  ).toBe('all 1 answered · 📥 impl2 apply');
});

const OTHER = '7b1e0c3a-0000-4000-8000-000000000009';

test('agent_inject of another session returns the section and leaves the research open', async () => {
  carnet.sessions.upsertFromHook({ session_id: OTHER, cwd: root, source: 'startup' });
  carnet.sessions.name(OTHER, 'shop-other');
  const sandbox = carnet.agents.start(OTHER, {
    name: 'auth',
    task: 't',
    kind: 'research',
    sandbox: 'sandboxes/auth',
  }).sandbox;
  carnet.agents.finish(OTHER, 'auth', {
    reportPath: report('auth', '## For the main\n\nTokens live 1 h.\n'),
    hasQuestions: false,
  });
  expect((await call('agent_inject', { name: 'auth', session: 'shop-other' })).text).toBe(
    'auth injected (1 lines)\nTokens live 1 h.',
  );
  expect(carnet.agents.get(OTHER, 'auth')?.status).not.toBe('closed');
  expect(carnet.agents.get(OTHER, 'auth')?.sandbox).toBe(sandbox);
  await call('agent_start', { name: 'auth2', task: 't', kind: 'research' });
  await call('agent_done', {
    name: 'auth2',
    report_path: report('auth2', '## For the main\n\nKept.\n'),
  });
  expect((await call('agent_inject', { name: 'auth2', session: SESSION })).text).toContain('Kept.');
  expect(carnet.agents.get(SESSION, 'auth2')?.status).toBe('review');
  expect(sandbox && existsSync(sandbox)).toBe(true);
});

test('inject returns the section for the main, never closes the agent, and works once closed', async () => {
  await call('agent_start', { name: 'auth', task: 't', kind: 'research' });
  const body =
    '# auth\n\n## For the main\n\nTokens live 1 h.\nRefresh is lazy.\n\n## Findings\n\nlong';
  await call('agent_done', { name: 'auth', report_path: report('auth', body) });
  expect((await call('agent_inject', { name: 'auth' })).text).toBe(
    'auth injected (2 lines)\nTokens live 1 h.\nRefresh is lazy.',
  );
  expect(carnet.agents.get(SESSION, 'auth')?.status).toBe('review');
  await call('agent_step', { name: 'auth', step: 'dropped', note: 'injected' });
  const injected = carnet.events.read(SESSION).filter((event) => event.type === 'injected');
  expect(injected.map((event) => event.note)).toEqual(['for the main, 2 lines']);
  expect((await call('agent_inject', { name: 'auth', full: true })).text).toContain('## Findings');
  expect((await call('agent_inject', { name: 'auth', section: 'nothing' })).text).toContain(
    'SECTION_NOT_FOUND',
  );
});

test('inject gives the plan of a plan agent and leaves it open', async () => {
  await call('agent_start', { name: 'design', task: 't', kind: 'plan' });
  await call('agent_done', {
    name: 'design',
    report_path: report('design', '## Understanding\n\nx\n\n## Implementation plan\n\n1. a\n2. b'),
  });
  expect((await call('agent_inject', { name: 'design' })).text).toBe(
    'design injected (2 lines)\n1. a\n2. b',
  );
  expect(carnet.agents.get(SESSION, 'design')?.status).toBe('review');
});

test('a plan inject is an outline of steps and files; full gives the whole plan', async () => {
  await call('agent_start', { name: 'ring', task: 't', kind: 'plan' });
  const plan = [
    '## Plan',
    '',
    '### 1. Hash ring',
    '',
    'Edit `packages/carnet/src/ring.ts` and its test `tests/ring.test.ts`.',
    '',
    '### 2. Docs',
    '',
    'Update `docs/ring.md`, then `packages/carnet/src/ring.ts` again.',
  ].join('\n');
  await call('agent_done', { name: 'ring', report_path: report('ring', plan) });
  expect((await call('agent_inject', { name: 'ring' })).text).toBe(
    [
      'ring injected (3 lines)',
      '1. Hash ring',
      '2. Docs',
      'Files: packages/carnet/src/ring.ts, tests/ring.test.ts, docs/ring.md',
    ].join('\n'),
  );
  expect((await call('agent_inject', { name: 'ring', full: true })).text).toContain(
    'Edit `packages/carnet/src/ring.ts`',
  );
  const notes = carnet.events
    .read(SESSION)
    .filter((event) => event.type === 'injected')
    .map((event) => event.note);
  expect(notes[0]).toBe('plan outline, 3 lines');
});

test('promote turns a plan into implement, keeps its plan, and refuses other kinds', async () => {
  await call('agent_start', { name: 'sso', task: 't', kind: 'plan', base_commit: 'abc' });
  await call('agent_done', { name: 'sso', report_path: report('sso', '## Plan\n\nsteps') });
  const worktree = join(root, 'wt');
  expect(
    (await call('agent_promote', { name: 'sso', kind: 'implement', isolated: worktree })).text,
  ).toBe(
    [
      '⏳ sso promoted to implement',
      `plan kept: ${kept('sso', 'plan')}`,
      `worktree: ${worktree}`,
      'base: abc',
      'Run: claude-code',
      "From harness: the agent's",
      'message: You are now an implement agent: read your contract with agent_brief.',
    ].join('\n'),
  );
  expect(carnet.agents.get(SESSION, 'sso')).toMatchObject({
    kind: 'implement',
    promotedFrom: 'plan',
    status: 'running',
    isolatedSpace: worktree,
  });
  expect(existsSync(kept('sso', 'plan'))).toBe(true);
  expect(carnet.events.read(SESSION).some((event) => event.type === 'promoted')).toBe(true);
  expect((await call('agent_promote', { name: 'sso', kind: 'implement' })).text).toContain(
    'INVALID_KIND',
  );
});

test('promote requires a kind and refuses moves outside the chain', async () => {
  await call('agent_start', { name: 'look', task: 't', kind: 'research' });
  expect((await call('agent_promote', { name: 'look' })).text).toContain('kind is required');
  expect(
    (await call('agent_promote', { name: 'look', kind: 'plan', isolated: '/wt' })).text,
  ).toContain('INVALID_KIND');
  await call('agent_start', {
    name: 'audit',
    task: 't',
    kind: 'review',
    mission: 'Check it',
    target: 'main',
  });
  expect((await call('agent_promote', { name: 'audit', kind: 'plan' })).text).toContain(
    'INVALID_KIND',
  );
  expect((await call('agent_promote', { name: 'audit', kind: 'implement' })).text).toContain(
    'ISOLATION_REQUIRED',
  );
});

test('a review promoted to implement takes the worktree of the agent it reviewed', async () => {
  await implementWithReview();
  await call('agent_done', {
    name: 'hook-check',
    report_path: report('hook-check', '## Verdict\n\nNeeds rework'),
    findings: [{ severity: 'blocking', text: 'leak' }],
  });
  await call('review_decide', { name: 'hook-check', decisions: [{ n: 1, decision: 'fix' }] });
  await call('review_decide', { name: 'hook-check', decisions: [{ n: 1, decision: 'promoted' }] });
  const promoted = (await call('agent_promote', { name: 'hook-check', kind: 'implement' })).text;
  expect(promoted).toContain('hook-check-2 started as implement, from review hook-check (closed)');
  expect(promoted).toContain('worktree: /wt/hook');
  expect(promoted).toContain('hook dropped: its worktree goes on here');
  expect(carnet.agents.require(SESSION, 'hook-check-2')).toMatchObject({
    kind: 'implement',
    promotedFrom: null,
    context: 'cold',
    isolatedSpace: '/wt/hook',
    providerData: { baseCommit: 'b1' },
  });
  expect(carnet.agents.require(SESSION, 'hook-check-2').attachments).toContainEqual({
    type: 'findings',
    review: carnet.agents.require(SESSION, 'hook-check').id,
    n: [1],
  });
  expect(carnet.agents.get(SESSION, 'hook-check')?.status).toBe('closed');
  expect(carnet.agents.get(SESSION, 'hook')?.status).toBe('closed');
});

test('a reviewer is promoted into the worktree only once the reviewed agent stops working', async () => {
  await implementWithReview();
  await call('agent_step', { name: 'hook', step: 'answered', next: 'running' });
  expect((await call('agent_promote', { name: 'hook-check', kind: 'implement' })).text).toContain(
    'hook still works in the isolated space',
  );
});

test('promote turns a research into plan, keeps its report, then into implement', async () => {
  await call('agent_start', { name: 'cache', task: 't', kind: 'research' });
  await call('agent_done', {
    name: 'cache',
    report_path: report('cache', '## For the main\n\nfound it'),
  });
  expect((await call('agent_promote', { name: 'cache', kind: 'plan' })).text).toBe(
    [
      '⏳ cache promoted to plan',
      `research kept: ${kept('cache', 'research')}`,
      'Run: claude-code',
      "From harness: the agent's",
      'message: You are now a plan agent: read your contract with agent_brief.',
    ].join('\n'),
  );
  expect(carnet.agents.get(SESSION, 'cache')).toMatchObject({
    kind: 'plan',
    promotedFrom: 'research',
    status: 'running',
  });
  await call('agent_done', { name: 'cache', report_path: report('cache', '## Plan\n\n1. a') });
  expect((await call('agent_inject', { name: 'cache' })).text).toBe(
    'cache injected (1 lines)\n1. a',
  );
  await call('agent_promote', { name: 'cache', kind: 'implement', isolated: '/wt/cache' });
  expect(carnet.agents.get(SESSION, 'cache')).toMatchObject({
    kind: 'implement',
    promotedFrom: 'plan',
  });
  expect(existsSync(kept('cache', 'plan'))).toBe(true);
  expect(
    carnet.events
      .read(SESSION)
      .filter((event) => event.type === 'promoted')
      .map((event) => event.note),
  ).toEqual(['research to plan', 'plan to implement']);
});

test('promote turns a research straight into implement', async () => {
  await call('agent_start', { name: 'fix', task: 't', kind: 'research' });
  expect(
    (await call('agent_promote', { name: 'fix', kind: 'implement', isolated: '/wt/fix' })).text,
  ).toBe(
    [
      '⏳ fix promoted to implement',
      'worktree: /wt/fix',
      'Run: claude-code',
      "From harness: the agent's",
      'message: You are now an implement agent: read your contract with agent_brief.',
    ].join('\n'),
  );
  expect(carnet.agents.get(SESSION, 'fix')).toMatchObject({
    kind: 'implement',
    promotedFrom: 'research',
  });
});

test('an interactive promotion going cold starts a new agent, and the old one closes', async () => {
  await call('agent_start', { name: 'sso', task: 'Add SSO', kind: 'plan', base_commit: 'abc' });
  await call('agent_done', { name: 'sso', report_path: report('sso', '## Plan\n\nsteps') });
  carnet.agents.pairSubagent(SESSION, 'host-1', ['sso'], 'fork');
  expect(
    (await call('agent_promote', { name: 'sso', kind: 'implement', cold: true })).text,
  ).toContain('MISSION_REQUIRED');
  expect(
    (
      await call('agent_promote', {
        name: 'sso',
        kind: 'implement',
        isolated: '/wt/sso',
        cold: true,
        mission: 'm',
        new_name: 'sso-plan',
      })
    ).text,
  ).toContain('INVALID_NAME');
  expect(carnet.agents.get(SESSION, 'sso')?.status).not.toBe('closed');
  const text = (
    await call('agent_promote', {
      name: 'sso',
      kind: 'implement',
      isolated: '/wt/sso',
      cold: true,
      mission: 'Implement the validated plan',
    })
  ).text;
  expect(text.split('\n')[0]).toBe('⏳ sso-2 started as implement, from plan sso (closed)');
  expect(text.split('\n').at(-1)).toContain(
    'Launch: Agent, subagent_type rucher:implement, description sso-2',
  );
  expect(carnet.agents.get(SESSION, 'sso')).toMatchObject({ kind: 'plan', status: 'closed' });
  expect(carnet.agents.get(SESSION, 'sso-2')).toMatchObject({
    kind: 'implement',
    status: 'running',
    context: 'cold',
    promotedFrom: null,
    harnessAgentId: null,
    mission: 'Implement the validated plan',
    task: 'Add SSO',
  });
  expect(carnet.agents.get(SESSION, 'sso-2')?.attachments).toContainEqual({
    type: 'deliverable',
    agent: carnet.agents.require(SESSION, 'sso').id,
    section: 'plan',
  });
  expect(carnet.status.agent(carnet.agents.require(SESSION, 'sso-2')).origin).toBe('plan sso');
  expect(
    carnet.events
      .read(SESSION)
      .filter((event) => event.agent === 'sso' && event.type === 'promoted')
      .map((event) => event.note),
  ).toEqual(['plan to implement, as sso-2']);
  expect(carnet.events.read(SESSION).find((event) => event.agent === 'sso-2')?.payload).toEqual({
    origin: { kind: 'plan', agent: 'sso' },
    sources: { harness: 'run.default (default)', model: null, effort: null },
  });
  expect(existsSync(report('sso', '## Plan\n\nsteps'))).toBe(true);
  const brief = (await call('agent_brief', { name: 'sso-2' })).text;
  expect(brief).toContain('Plan of sso');
  expect(brief).toContain('worktree: /wt/sso');
  expect(brief).toContain('base: abc');
});

test('in an interactive session a cold agent is promoted as a new agent', async () => {
  await call('agent_start', { name: 'fix', task: 't', kind: 'research', cold: true, mission: 'm' });
  await call('agent_done', { name: 'fix', report_path: report('fix', 'found') });
  const text = (await call('agent_promote', { name: 'fix', kind: 'plan' })).text;
  expect(text.split('\n')[0]).toBe('⏳ fix-2 started as plan, from research fix (closed)');
});

test('a new name only goes with a new agent', async () => {
  await call('agent_start', { name: 'fix', task: 't', kind: 'research' });
  expect(
    (await call('agent_promote', { name: 'fix', kind: 'plan', new_name: 'other' })).text,
  ).toContain('INVALID_NAME');
});

test('a new agent is numbered past the taken names, and keeps a given one', async () => {
  await call('agent_start', { name: 'sso', task: 't', kind: 'research', cold: true, mission: 'm' });
  await call('agent_done', { name: 'sso', report_path: report('sso', '## For the main\n\nx') });
  await call('agent_start', { name: 'sso-2', task: 't', kind: 'research' });
  await call('agent_promote', { name: 'sso', kind: 'plan' });
  expect(carnet.agents.get(SESSION, 'sso-3')).toMatchObject({ kind: 'plan', status: 'running' });
  await call('agent_done', { name: 'sso-3', report_path: report('sso-3', '## Plan\n\nsteps') });
  await call('agent_promote', {
    name: 'sso-3',
    kind: 'implement',
    isolated: '/wt/sso',
    new_name: 'login',
  });
  expect(carnet.agents.get(SESSION, 'login')).toMatchObject({ kind: 'implement' });
});

test('a cold agent never continues as a fork', async () => {
  await call('agent_start', {
    name: 'why',
    task: 't',
    kind: 'research',
    cold: true,
    mission: 'Find out why',
  });
  await call('agent_done', { name: 'why', report_path: report('why', '## For the main\n\nx') });
  expect((await call('agent_promote', { name: 'why', kind: 'plan', fork: true })).text).toContain(
    'INVALID_KIND',
  );
  expect((await call('agent_promote', { name: 'why', kind: 'plan' })).text).toContain(
    'Launch: Agent, subagent_type rucher:plan, description why-2',
  );
});

test('agent_step refuses applying on a non-implement agent', async () => {
  await call('agent_start', { name: 'look', task: 't', kind: 'research' });
  expect((await call('agent_step', { name: 'look', step: 'applying' })).text).toContain(
    'INVALID_KIND',
  );
});

async function implementWithReview(): Promise<void> {
  await call('agent_start', {
    name: 'hook',
    task: 'Add webhook',
    kind: 'plan',
    base_commit: 'b1',
  });
  await call('agent_done', {
    name: 'hook',
    report_path: report('hook', '## Plan\n\n1. route'),
    questions: [{ text: 'Retry?', recommendation: '3 times' }],
  });
  await call('agent_answer', { name: 'hook', answers: [{ n: 1, answer: '5 times' }] });
  await call('agent_promote', { name: 'hook', kind: 'implement', isolated: '/wt/hook' });
  await call('agent_done', { name: 'hook', report_path: report('hook', '## Done\n\nroute.ts') });
  await call('agent_start', {
    name: 'hook-check',
    task: 'review',
    kind: 'review',
    mission: 'Check it',
    target: 'hook',
  });
}

test('the brief of a cold reviewer gives its mission and its target', async () => {
  await implementWithReview();
  const { id } = carnet.agents.require(SESSION, 'hook-check');
  const notes = join(root, 'notes', `hook-check-${id}.md`);
  const temporary = join(scratchRoots(carnet.env)[0]!, `hook-check-${id}${dataSuffix(carnet.env)}`);
  expect((await call('agent_brief', { name: 'hook-check' })).text).toBe(
    [
      '# Brief of hook-check (review)',
      '',
      '## Goal',
      '',
      'Check it',
      '',
      '## Environment',
      '',
      ENVIRONMENT_RULE,
      '',
      RESOURCES_RULE,
      '',
      '## Where you may write',
      '',
      writeRule({ notes, temporary }),
      '',
      '## Notes',
      '',
      notesRule(notes),
      '',
      '## Target hook',
      '',
      'target hook (implement, promoted from plan, apply)',
      'task: Add webhook',
      `report: ${destination('hook')}`,
      'worktree: /wt/hook',
      'base: b1',
      'answers:',
      '  1. Retry? → 5 times (answered by the user, through the session)',
      '',
      '## Plan of hook',
      '',
      '# hook [im]: the plan as answered',
      '',
      '## Plan',
      '',
      '1. route',
      '',
      '## Decisions',
      '',
      '1. Retry?',
      '   Recommended: 3 times',
      '   Answered: 5 times (answered by the user, through the session)',
    ].join('\n'),
  );
  await call('agent_start', {
    name: 'range-check',
    task: 't',
    kind: 'review',
    mission: 'Check it',
    target: 'main:HEAD~2..',
  });
  expect((await call('agent_brief', { name: 'range-check' })).text).toContain(
    'target main, commits HEAD~2..',
  );
  expect(
    (await call('agent_start', { name: 'bare', task: 't', kind: 'review', target: 'main' })).text,
  ).toMatch(/MISSION_REQUIRED.*pass a mission/);
});

test('a review target must be a finished implement agent or main', async () => {
  await call('agent_start', { name: 'busy', task: 't', kind: 'implement', isolated: false });
  expect(
    (
      await call('agent_start', {
        name: 'r',
        task: 't',
        kind: 'review',
        mission: 'Check it',
        target: 'busy',
      })
    ).text,
  ).toContain('still running');
  expect(
    (
      await call('agent_start', {
        name: 'r',
        task: 't',
        kind: 'review',
        mission: 'Check it',
        target: 'nobody',
      })
    ).text,
  ).toContain('INVALID_TARGET');
  expect(
    (
      await call('agent_start', {
        name: 'r',
        task: 't',
        kind: 'review',
        mission: 'Check it',
        target: 'main:a..b',
      })
    ).isError,
  ).toBe(false);
});

test('review findings: blocking first, triage closes the review and lists what to send', async () => {
  await implementWithReview();
  const findings = [
    { severity: 'suggestion', text: 'rename x' },
    { severity: 'blocking', location: 'route.ts:12', text: 'no auth', fix: 'check token' },
    { severity: 'to_fix', location: 'route.ts:30', text: 'leak' },
  ];
  expect(
    (
      await call('agent_done', {
        name: 'hook-check',
        report_path: report('hook-check', '## Verdict\n\nTo redo'),
        findings,
      })
    ).text,
  ).toBe('👀 hook-check ready for review');
  expect(readFileSync(destination('hook-check'), 'utf8')).toContain(
    '## Findings\n\n1. **blocking** `route.ts:12`: no auth\n   Fix: check token\n2. **to_fix**',
  );
  expect((await call('agent_list', { kind: 'review' })).text).toContain(
    'hook-check review on hook [review] → triage',
  );
  expect((await call('agent_step', { name: 'hook', step: 'applying' })).text).toBe(
    '⚙️ hook applying\nwarning: review hook-check not triaged yet',
  );
  expect((await call('review_findings', { name: 'hook-check' })).text).toBe(
    [
      'hook-check: 3 to decide, 0 to route of 3 · target hook',
      'To decide:',
      '1/3 [blocking] route.ts:12 — no auth (fix: check token) · route: send back',
      '2/3 [to_fix] route.ts:30 — leak · route: send back',
      '3/3 [suggestion] — rename x · route: send back',
      'next: decide',
    ].join('\n'),
  );
  expect(
    (
      await call('review_decide', {
        name: 'hook-check',
        decisions: [{ n: 3, decision: 'ignored' }],
      })
    ).text,
  ).toContain('REASON_REQUIRED');
  expect(
    (
      await call('review_decide', {
        name: 'hook-check',
        decisions: [
          { n: 1, decision: 'fix' },
          { n: 3, decision: 'ignored', reason: 'naming is fine' },
        ],
      })
    ).text,
  ).toBe('decided 2 · 1 to decide, 1 to route of 3');
  expect((await call('review_findings', { name: 'hook-check' })).text).toBe(
    [
      'hook-check: 1 to decide, 1 to route of 3 · target hook',
      'To decide:',
      '2/3 [to_fix] route.ts:30 — leak · route: send back',
      'To route:',
      '1/3 [blocking] route.ts:12 — no auth (fix: check token) · route: send back',
      'next: decide',
    ].join('\n'),
  );
  expect(
    (await call('review_decide', { name: 'hook-check', decisions: [{ n: 2, decision: 'fix' }] }))
      .text,
  ).toBe('decided 1 · 0 to decide, 2 to route of 3');
  expect((await call('review_findings', { name: 'hook-check' })).text).toMatch(/next: route$/);
  expect((await call('agent_report', { name: 'hook-check' })).text).toContain(
    'Findings: 1 blocking, 1 to fix · 2 to route',
  );
  expect(
    (
      await call('review_decide', {
        name: 'hook-check',
        decisions: [
          { n: 1, decision: 'sent' },
          { n: 2, decision: 'sent' },
        ],
      })
    ).text,
  ).toBe(
    [
      'hook-check triaged: 2 sent, 0 fixed, 1 ignored, closed',
      'send to hook:',
      '1/3 [blocking] route.ts:12 — no auth (fix: check token)',
      '2/3 [to_fix] route.ts:30 — leak',
    ].join('\n'),
  );
  expect(carnet.agents.get(SESSION, 'hook-check')?.status).toBe('closed');
  const triaged = carnet.events.read(SESSION).find((event) => event.type === 'triaged');
  expect(triaged?.note).toBe('2 sent, 0 fixed, 1 ignored');
});

test('findings belong to review agents, and a review of main cannot send findings', async () => {
  await call('agent_start', { name: 'coder', task: 't', kind: 'implement', isolated: false });
  expect(
    (
      await call('agent_done', {
        name: 'coder',
        report_path: report('coder', '# i'),
        findings: [{ severity: 'blocking', text: 'x' }],
      })
    ).text,
  ).toContain('INVALID_DELIVERABLE');
  await call('agent_start', {
    name: 'mrv',
    task: 't',
    kind: 'review',
    mission: 'Check it',
    target: 'main',
  });
  await call('agent_done', {
    name: 'mrv',
    report_path: report('mrv', '# m'),
    findings: [{ severity: 'to_fix', text: 'x' }],
  });
  expect(
    (await call('review_decide', { name: 'mrv', decisions: [{ n: 1, decision: 'sent' }] })).text,
  ).toContain('INVALID_TARGET');
  expect(
    (await call('review_decide', { name: 'mrv', decisions: [{ n: 1, decision: 'fixed' }] })).text,
  ).toBe('mrv triaged: 0 sent, 1 fixed, 0 ignored, closed');
});

test('a finding chosen for a fix can still be ignored when routed, with its reason', async () => {
  await call('agent_start', {
    name: 'mrv',
    task: 't',
    kind: 'review',
    mission: 'Check it',
    target: 'main',
  });
  await call('agent_done', {
    name: 'mrv',
    report_path: report('mrv', '# m'),
    findings: [{ severity: 'to_fix', text: 'x' }],
  });
  await call('review_decide', { name: 'mrv', decisions: [{ n: 1, decision: 'fix' }] });
  expect(carnet.agents.get(SESSION, 'mrv')?.status).toBe('review');
  expect(
    (await call('review_decide', { name: 'mrv', decisions: [{ n: 1, decision: 'ignored' }] })).text,
  ).toContain('REASON_REQUIRED');
  expect(
    (
      await call('review_decide', {
        name: 'mrv',
        decisions: [{ n: 1, decision: 'ignored', reason: 'not worth it' }],
      })
    ).text,
  ).toBe('mrv triaged: 0 sent, 0 fixed, 1 ignored, closed');
});

test('agent_list filters by kind and shows the next action once the agent waits', async () => {
  await call('agent_start', { name: 'auth', task: 't', kind: 'research' });
  await call('agent_start', { name: 'design', task: 't', kind: 'plan' });
  await call('agent_done', { name: 'auth', report_path: report('auth', '# a') });
  const listed = (await call('agent_list', { kind: 'research' })).text;
  expect(listed).toBe(
    `👀 auth research [review] → inject (report: ${destination('auth')}) (job 1)`,
  );
  expect((await call('agent_list', { kind: 'plan' })).text).toBe(
    '⏳ design plan [running] (job 2)',
  );
});

test('agent_report summarises a research and inject echo false only confirms', async () => {
  await call('agent_start', { name: 'auth', task: 't', kind: 'research' });
  const body =
    '# auth\n\n## For the main\n\nTokens live 1 h.\n\n## Findings\n\nlong\n\n## Gaps\n\nNo load test.';
  await call('agent_done', { name: 'auth', report_path: report('auth', body) });
  expect(withoutNext((await call('agent_report', { name: 'auth' })).text)).toBe(
    [
      'auth [rs] cc 👀 → inject',
      'For the main:',
      'Tokens live 1 h.',
      'Gaps:',
      'No load test.',
      `report: ${destination('auth')}`,
    ].join('\n'),
  );
  expect(carnet.agents.get(SESSION, 'auth')?.status).toBe('review');
  expect(carnet.events.read(SESSION).some((event) => event.type === 'injected')).toBe(false);
  expect((await call('agent_inject', { name: 'auth', echo: false })).text).toBe(
    'auth injected (1 lines)',
  );
  expect(carnet.agents.get(SESSION, 'auth')?.status).toBe('review');
});

test('agent_report says how often the agent was compacted, under its header', async () => {
  await call('agent_start', { name: 'auth', task: 't', kind: 'research' });
  await call('agent_done', { name: 'auth', report_path: report('auth', '# auth\n') });
  const lines = async () => (await call('agent_report', { name: 'auth' })).text.split('\n');
  expect((await lines()).some((line) => line.startsWith('compacted'))).toBe(false);
  const agent = carnet.agents.require(SESSION, 'auth');
  carnet.events.compacted(agent, [{ uuid: 'a' }]);
  expect((await lines())[1]).toBe('compacted once');
  carnet.events.compacted(agent, [{ uuid: 'b' }, { uuid: 'c' }]);
  expect((await lines())[1]).toBe('compacted 3 times');
});

test('extractSection skips a heading inside a code fence', () => {
  const markdown =
    '## Plan\n\n### 1. Doc\n\n```\n## Understanding\n```\n\n### 2. Tool\n\n## Learnings\n\nnone';
  expect(extractSection(markdown, ['plan'])).toBe(
    '### 1. Doc\n\n```\n## Understanding\n```\n\n### 2. Tool',
  );
});

test('extractSection matches whole words and prefers an exact heading', () => {
  expect(extractSection('## Explanation\n\nx\n\n## Plan\n\nsteps', ['plan'])).toBe('steps');
  expect(extractSection('## Planned follow-up\n\nx', ['plan'])).toBeUndefined();
  expect(extractSection('## Abandoned\n\nx\n\n## Done\n\nok', ['done'])).toBe('ok');
  expect(extractSection('## Verification done\n\nx\n\n## Done\n\nok', ['done'])).toBe('ok');
  expect(extractSection('## Implementation plan\n\nsteps', ['plan'])).toBe('steps');
  expect(extractSection('## 1. Verdict: no-go\n\nwhy', ['verdict'])).toBe('why');
  expect(extractSection('## Answers (2026-11-30)\n\na', ['answers'])).toBe('a');
  expect(extractSection('## Commit messages\n\nm', ['commit message'])).toBe('m');
  expect(extractSection('## **Plan**\n\ns', ['plan'])).toBe('s');
});

test('agent_report gives a plan its understanding, plan steps and open questions', async () => {
  await call('agent_start', { name: 'design', task: 't', kind: 'plan' });
  await call('agent_done', {
    name: 'design',
    report_path: report(
      'plan',
      '## Understanding\n\nCache the list.\n\nScope: api only.\n\n## Plan\n\n### 1. Schema\n\nx\n\n### 2. Tool\n\ny\n\n## Learnings\n\nnone',
    ),
    questions: QUESTIONS,
  });
  expect(withoutNext((await call('agent_report', { name: 'design' })).text)).toBe(
    [
      'design [pl] cc ❓ → validate',
      'Understanding:',
      'Cache the list.',
      'Plan, 2 steps:',
      '1. Schema',
      '2. Tool',
      'Questions: 3 open',
      `report: ${destination('design')}`,
    ].join('\n'),
  );
});

test('agent_report shows a plan without a plan its whole understanding', async () => {
  await call('agent_start', { name: 'how', task: 't', kind: 'plan' });
  await call('agent_done', {
    name: 'how',
    report_path: report(
      'how',
      '## Understanding\n\nNo change asked.\n\nThe cache expires after 60 s.\n\n## Plan\n\nnone: no change asked\n\n## Learnings\n\nnone',
    ),
  });
  expect(withoutNext((await call('agent_report', { name: 'how' })).text)).toBe(
    [
      'how [pl] cc 👀 → validate',
      'Understanding:',
      'No change asked.',
      'The cache expires after 60 s.',
      'Plan: none: no change asked',
      `report: ${destination('how')}`,
    ].join('\n'),
  );
});

test('agent_report keeps an implement short and counts a review by severity', async () => {
  await call('agent_start', { name: 'hook', task: 't', kind: 'implement', isolated: false });
  const done = Array.from({ length: 10 }, (_, i) => `- file${i}.ts: change\n  - detail`).join('\n');
  await call('agent_done', {
    name: 'hook',
    report_path: report(
      'hook',
      `## Done\n\n${done}\n\n## Deviations\n\nNone.\n\n## Risks\n\nLow.\n\n## Commit message\n\n\`\`\`\nAdd the hook\n\`\`\`\n`,
    ),
  });
  const summary = withoutNext((await call('agent_report', { name: 'hook' })).text).split('\n');
  expect(summary[0]).toBe('hook [im] cc 📥 → apply');
  expect(summary.filter((line) => line.startsWith('- file'))).toHaveLength(8);
  expect(summary).not.toContain('  - detail');
  expect(summary).toContain('…');
  expect(summary.slice(-3)).toEqual([
    'Commit message:',
    'Add the hook',
    `report: ${destination('hook')}`,
  ]);
  expect(summary).not.toContain('Questions: 0 open');

  await call('agent_start', {
    name: 'hook-check',
    task: 't',
    kind: 'review',
    mission: 'Check it',
    target: 'hook',
  });
  await call('agent_done', {
    name: 'hook-check',
    report_path: report('hook-check', '## Verdict\n\nNeeds rework\n\n## Not verified\n\nCI.'),
    findings: [
      { severity: 'blocking', text: 'a' },
      { severity: 'suggestion', text: 'b' },
      { severity: 'suggestion', text: 'c' },
    ],
  });
  expect(withoutNext((await call('agent_report', { name: 'hook-check' })).text)).toBe(
    [
      'hook-check [rv] cc 👀 → triage',
      'Verdict:',
      'Needs rework',
      'Findings: 1 blocking, 2 suggestion',
      'Not verified:',
      'CI.',
      `report: ${destination('hook-check')}`,
    ].join('\n'),
  );
});

test('agent_report without a name takes the first of Waiting on the user, a pin first', async () => {
  expect((await call('agent_report')).text).toBe('Nothing waiting on the user.');
  await call('agent_start', { name: 'auth', task: 't', kind: 'research' });
  await call('agent_done', { name: 'auth', report_path: report('auth', '# a') });
  await call('agent_start', { name: 'cache', task: 't', kind: 'plan' });
  await call('agent_done', {
    name: 'cache',
    report_path: report('cache', '# c\n\n## Plan\n\n1. x'),
    questions: QUESTIONS,
  });
  await call('agent_start', { name: 'hook', task: 't', kind: 'implement', isolated: false });
  await call('agent_done', { name: 'hook', report_path: report('hook', '# h') });
  carnet.agents.update(SESSION, 'hook', { status: 'test' });
  expect((await call('agent_report')).text).toMatch(/^hook \[im\] cc 🧪/);
  await call('queue_reorder', { names: ['auth'] });
  expect((await call('agent_report')).text).toMatch(/^auth \[rs\] cc 👀/);
});

test('agent_report takes a unique name start and lists an ambiguous one', async () => {
  for (const name of ['cache', 'cart']) {
    await call('agent_start', { name, task: 't', kind: 'research' });
    await call('agent_done', { name, report_path: report(name, '# r') });
  }
  expect((await call('agent_report', { name: 'cac' })).text).toMatch(/^cache \[rs\]/);
  const ambiguous = await call('agent_report', { name: 'ca' });
  expect(ambiguous.isError).toBe(true);
  expect(ambiguous.text).toContain('AGENT_AMBIGUOUS');
  expect(ambiguous.text).toContain('cache, cart');
  expect((await call('agent_report', { name: 'zz' })).text).toContain('AGENT_NOT_FOUND');
});

test('agent_report falls back to the top of a report without contract sections', async () => {
  await call('agent_start', { name: 'odd', task: 't', kind: 'research' });
  expect((await call('agent_report', { name: 'odd' })).text).toContain('REPORT_MISSING');
  await call('agent_done', { name: 'odd', report_path: report('odd', '# odd\n\nfree text\n') });
  expect(withoutNext((await call('agent_report', { name: 'odd' })).text)).toBe(
    ['odd [rs] cc 👀 → inject', 'Report:', 'free text', `report: ${destination('odd')}`].join('\n'),
  );
});

test('reportDocument gives a plan whole, each question beside its answer, without Learnings', async () => {
  await call('agent_start', { name: 'cache', task: 't', kind: 'plan' });
  await call('agent_done', {
    name: 'cache',
    report_path: report(
      'cache',
      '# cache\n\n## Understanding\n\nCache the list.\n\n## Plan\n\n### 1. Schema\n\nx\n\n## Learnings\n\n- learning y',
    ),
    questions: QUESTIONS,
  });
  await call('agent_answer', { name: 'cache', answers: [{ n: 1, answer: 'memory' }] });
  const document = reportDocument(carnet, SESSION, 'cache');
  expect(document.path).toBe(destination('cache'));
  expect(document.text).toBe(
    [
      '# cache [pl]: the plan as answered',
      '',
      '## Understanding',
      '',
      'Cache the list.',
      '',
      '## Plan',
      '',
      '### 1. Schema',
      '',
      'x',
      '',
      '## Decisions',
      '',
      '1. Where is the key?',
      '   Recommended: Redis',
      '   Answered: memory (answered by the user, through the session)',
      '2. TTL?',
      '   Recommended: 5 min',
      '   Answered: open',
      '3. Metrics?',
      '   Recommended: yes',
      '   Answered: open',
    ].join('\n'),
  );
});

test('reportDocument gives any other kind its whole report', async () => {
  await call('agent_start', { name: 'auth', task: 't', kind: 'research' });
  await call('agent_done', {
    name: 'auth',
    report_path: report('auth', '# auth\n\n## For the main\n\nx\n'),
  });
  expect(reportDocument(carnet, SESSION, 'auth').text).toBe('# auth\n\n## For the main\n\nx');
  await call('agent_start', { name: 'late', task: 't', kind: 'plan' });
  expect(() => reportDocument(carnet, SESSION, 'late')).toThrow('late has no report yet');
});

test('without a route of its own, a finding takes the first route that applies', async () => {
  await call('agent_start', {
    name: 'mrv',
    task: 't',
    kind: 'review',
    mission: 'Check it',
    target: 'main:a..b',
  });
  await call('agent_done', {
    name: 'mrv',
    report_path: report('mrv', '# m'),
    findings: [
      { severity: 'suggestion', location: 'a.ts:1', text: 'rename' },
      { severity: 'blocking', location: 'guard.ts:21', text: 'text match', fix: 'parse' },
      { severity: 'to_fix', location: 'guard.ts:68', text: 'one dir', route: 'plan' },
    ],
  });
  expect((await call('review_findings', { name: 'mrv' })).text).toBe(
    [
      'mrv: 3 to decide, 0 to route of 3 · target main:a..b',
      'To decide:',
      '1/3 [blocking] guard.ts:21 — text match (fix: parse) · route: in main',
      '2/3 [to_fix] guard.ts:68 — one dir · route: plan',
      '3/3 [suggestion] a.ts:1 — rename · route: in main',
      'next: decide',
    ].join('\n'),
  );
  await call('review_decide', {
    name: 'mrv',
    decisions: [{ n: 1, decision: 'fixed', reason: 'implement agent guard-fix' }],
  });
  expect((await call('review_findings', { name: 'mrv', all: true })).text).toContain(
    '1/3 [blocking] guard.ts:21 — text match (fix: parse) → fixed (implement agent guard-fix)',
  );
  expect(carnet.events.read(SESSION).some((event) => event.type === 'triaged')).toBe(false);
});

test('an applied target no longer takes findings back', async () => {
  await implementWithReview();
  await call('agent_done', {
    name: 'hook-check',
    report_path: report('hook-check', '## Verdict\n\nok'),
    findings: [{ severity: 'to_fix', text: 'leak' }],
  });
  await call('agent_step', { name: 'hook', step: 'applying' });
  await call('agent_step', { name: 'hook', step: 'applied' });
  expect((await call('review_findings', { name: 'hook-check' })).text).toContain(
    '1/1 [to_fix] — leak · route: in main',
  );
  expect((await call('agent_brief', { name: 'hook-check' })).text).toContain(
    'target hook (implement, promoted from plan, test)',
  );
});

test('a deferred finding keeps the review open; sent ones go out once per round', async () => {
  await implementWithReview();
  await call('agent_done', {
    name: 'hook-check',
    report_path: report('hook-check', '## Verdict\n\nTo redo'),
    findings: [
      { severity: 'blocking', text: 'no auth' },
      { severity: 'to_fix', text: 'leak' },
      { severity: 'suggestion', text: 'rename' },
    ],
  });
  await call('review_decide', {
    name: 'hook-check',
    decisions: [
      { n: 1, decision: 'fix' },
      { n: 2, decision: 'deferred' },
      { n: 3, decision: 'deferred' },
    ],
  });
  expect((await call('agent_report', { name: 'hook-check' })).text).toContain(
    'Findings: 1 blocking, 1 to fix, 1 suggestion · 1 to route · 2 deferred',
  );
  expect(
    (await call('review_decide', { name: 'hook-check', decisions: [{ n: 1, decision: 'sent' }] }))
      .text,
  ).toBe(
    ['hook-check: 2 deferred, stays open', 'send to hook:', '1/3 [blocking] — no auth'].join('\n'),
  );
  expect(carnet.agents.get(SESSION, 'hook-check')?.status).toBe('review');
  expect(carnet.events.read(SESSION).some((event) => event.type === 'triaged')).toBe(false);
  expect((await call('review_findings', { name: 'hook-check' })).text).toBe(
    [
      'hook-check: 2 to decide (2 deferred), 0 to route of 3 · target hook',
      'To decide:',
      '2/3 [to_fix] — leak · deferred · route: send back',
      '3/3 [suggestion] — rename · deferred · route: send back',
      'next: decide',
    ].join('\n'),
  );
  await call('review_decide', {
    name: 'hook-check',
    decisions: [
      { n: 2, decision: 'fix' },
      { n: 3, decision: 'ignored', reason: 'fine' },
    ],
  });
  expect(
    (await call('review_decide', { name: 'hook-check', decisions: [{ n: 2, decision: 'sent' }] }))
      .text,
  ).toBe(
    [
      'hook-check triaged: 2 sent, 0 fixed, 1 ignored, closed',
      'send to hook:',
      '2/3 [to_fix] — leak',
    ].join('\n'),
  );
  expect(carnet.events.read(SESSION).filter((event) => event.type === 'triaged')).toHaveLength(1);
});

test('a decided finding is refused unless overridden', async () => {
  await call('agent_start', {
    name: 'mrv',
    task: 't',
    kind: 'review',
    mission: 'Check it',
    target: 'main',
  });
  await call('agent_done', {
    name: 'mrv',
    report_path: report('mrv', '# m'),
    findings: [
      { severity: 'to_fix', text: 'x' },
      { severity: 'to_fix', text: 'y' },
    ],
  });
  await call('review_decide', {
    name: 'mrv',
    decisions: [{ n: 1, decision: 'ignored', reason: 'no' }],
  });
  expect(
    (await call('review_decide', { name: 'mrv', decisions: [{ n: 1, decision: 'fix' }] })).text,
  ).toContain('FINDING_DECIDED');
  expect(
    (
      await call('review_decide', {
        name: 'mrv',
        decisions: [{ n: 1, decision: 'fix' }],
        override: true,
      })
    ).text,
  ).toBe('decided 1 · 1 to decide, 1 to route of 2');
});

test('an override that opens a finding puts a triaged review back on Waiting on the user', async () => {
  for (const decision of ['deferred', 'fix'] as const) {
    const name = `again-${decision}`;
    await call('agent_start', {
      name,
      task: 't',
      kind: 'review',
      mission: 'Check it',
      target: 'main',
    });
    await call('agent_done', {
      name,
      report_path: report(name, '# r'),
      findings: [{ severity: 'to_fix', text: 'leak' }],
    });
    await call('review_decide', { name, decisions: [{ n: 1, decision: 'fixed' }] });
    expect(carnet.agents.require(SESSION, name).status).toBe('closed');
    const text = (
      await call('review_decide', {
        name,
        override: true,
        decisions: [{ n: 1, decision }],
      })
    ).text;
    if (decision === 'deferred') expect(text).toBe(`${name}: 1 deferred, stays open`);
    else expect(text).toBe('decided 1 · 0 to decide, 1 to route of 1');
    const reopened = carnet.agents.require(SESSION, name);
    expect(reopened.status).toBe('review');
    expect(reopened.note).toBeNull();
    expect(
      carnet.events
        .read(SESSION)
        .some((event) => event.type === 'reopened' && event.agent === name && event.note === null),
    ).toBe(true);
    expect(
      carnet.status.session(carnet.sessions.require(SESSION)).waiting.map((line) => line.name),
    ).toContain(name);
  }
});

test('a spawned finding records its planned agent and links to it at start', async () => {
  await call('agent_start', {
    name: 'mrv',
    task: 't',
    kind: 'review',
    mission: 'Check it',
    target: 'main:a..b',
  });
  await call('agent_done', {
    name: 'mrv',
    report_path: report('mrv', '# m'),
    findings: [
      { severity: 'blocking', location: 'guard.ts:21', text: 'text match' },
      { severity: 'to_fix', location: 'guard.ts:68', text: 'one dir' },
    ],
  });
  await call('review_decide', {
    name: 'mrv',
    decisions: [
      { n: 1, decision: 'fix' },
      { n: 2, decision: 'fix' },
    ],
  });
  expect(
    (await call('review_decide', { name: 'mrv', decisions: [{ n: 1, decision: 'spawned' }] })).text,
  ).toContain('INVALID_DECISION');
  expect(
    (
      await call('review_decide', {
        name: 'mrv',
        decisions: [{ n: 1, decision: 'fixed', agent: 'guard-git', kind: 'implement' }],
      })
    ).text,
  ).toContain('INVALID_DECISION');
  expect(
    (
      await call('review_decide', {
        name: 'mrv',
        decisions: [
          { n: 1, decision: 'spawned', agent: 'guard-git', kind: 'implement' },
          { n: 2, decision: 'fixed' },
        ],
      })
    ).text,
  ).toBe('mrv triaged: 0 sent, 1 fixed, 1 spawned, 0 ignored, closed');
  expect((await call('review_findings', { name: 'mrv', all: true })).text).toContain(
    '1/2 [blocking] guard.ts:21 — text match → spawned implement agent guard-git',
  );
  expect(
    (
      await call('agent_start', {
        name: 'guard-dir',
        task: 'fix',
        kind: 'implement',
        isolated: false,
        attachments: [{ type: 'findings', review: 'mrv', n: [1] }],
      })
    ).text,
  ).toContain('INVALID_ATTACHMENT');
  expect(carnet.agents.get(SESSION, 'guard-dir')).toBeUndefined();
  await call('agent_start', {
    name: 'guard-git',
    task: 'fix',
    kind: 'implement',
    isolated: false,
    attachments: [{ type: 'findings', review: 'mrv', n: [1] }],
  });
  const agent = carnet.agents.require(SESSION, 'guard-git');
  const review = carnet.agents.require(SESSION, 'mrv');
  expect(agent.attachments).toEqual([{ type: 'findings', review: review.id, n: [1] }]);
  expect(carnet.findings.list(SESSION, 'mrv')[0]?.spawnedAgent).toBe(agent.id);
  expect(
    (
      await call('review_decide', {
        name: 'mrv',
        override: true,
        decisions: [
          { n: 1, decision: 'spawned', agent: 'guard-git', kind: 'implement', reason: 'same' },
        ],
      })
    ).text,
  ).toContain('corrected, already closed');
  expect(carnet.findings.list(SESSION, 'mrv')[0]?.spawnedAgent).toBe(agent.id);
  expect((await call('agent_brief', { name: 'guard-git' })).text).toBe(
    [
      '# Brief of guard-git (implement)',
      '',
      '## Goal',
      '',
      'fix',
      '',
      '## Contract',
      '',
      builtInKind('implement')?.contract,
      '',
      '## Environment',
      '',
      ENVIRONMENT_RULE,
      '',
      RESOURCES_RULE,
      '',
      '## Findings 1 of mrv',
      `file: ${destination('mrv')}`,
      '',
      'From review mrv of main:a..b.',
      'target main, commits a..b',
      'Findings:',
      '1. [blocking] guard.ts:21 — text match',
    ].join('\n'),
  );
  expect(
    (
      await call('agent_start', {
        name: 'other',
        task: 'fix',
        kind: 'implement',
        isolated: false,
        attachments: [{ type: 'findings', review: 'guard-git', n: [1] }],
      })
    ).text,
  ).toContain('INVALID_ATTACHMENT');
  carnet.agents.close(SESSION, 'guard-git', { type: 'committed' });
  await call('agent_start', {
    name: 'guard-git',
    task: 'again',
    kind: 'implement',
    isolated: false,
    attachments: [{ type: 'findings', review: 'mrv', n: [1] }],
  });
  expect(carnet.findings.list(SESSION, 'mrv')[0]?.spawnedAgent).toBe(agent.id);
  expect(carnet.agents.require(SESSION, 'guard-git').id).not.toBe(agent.id);
});

test('a spawn name with a kind word is refused, and a different kind does not link', async () => {
  await call('agent_start', {
    name: 'mrv',
    task: 't',
    kind: 'review',
    mission: 'Check it',
    target: 'main',
  });
  await call('agent_done', {
    name: 'mrv',
    report_path: report('mrv', '# m'),
    findings: [
      { severity: 'to_fix', text: 'one' },
      { severity: 'to_fix', text: 'two' },
    ],
  });
  expect(
    (
      await call('review_decide', {
        name: 'mrv',
        decisions: [{ n: 1, decision: 'spawned', agent: 'plan-cache', kind: 'plan' }],
      })
    ).text,
  ).toContain('INVALID_NAME');
  expect(carnet.agents.require(SESSION, 'mrv').status).toBe('review');
  expect(carnet.findings.list(SESSION, 'mrv')[0]?.decision).toBeNull();
  await call('review_decide', {
    name: 'mrv',
    decisions: [
      { n: 1, decision: 'spawned', agent: 'guard-git', kind: 'plan' },
      { n: 2, decision: 'fixed' },
    ],
  });
  expect(
    (
      await call('agent_start', {
        name: 'guard-git',
        task: 'fix',
        kind: 'implement',
        isolated: false,
        attachments: [{ type: 'findings', review: 'mrv', n: [1] }],
      })
    ).text,
  ).toContain('INVALID_ATTACHMENT');
  expect(carnet.agents.get(SESSION, 'guard-git')).toBeUndefined();
  expect(carnet.findings.list(SESSION, 'mrv')[0]?.spawnedAgent).toBeNull();
});

test("the reviewer's route wins, send back only while the target takes it", async () => {
  await implementWithReview();
  await call('agent_done', {
    name: 'hook-check',
    report_path: report('hook-check', '## Verdict\n\nok'),
    findings: [
      { severity: 'to_fix', text: 'leak', route: 'plan' },
      { severity: 'suggestion', text: 'rename', route: 'send back' },
    ],
  });
  expect((await call('review_findings', { name: 'hook-check' })).text).toContain(
    '1/2 [to_fix] — leak · route: plan\n2/2 [suggestion] — rename · route: send back',
  );
  await call('agent_step', { name: 'hook', step: 'applying' });
  await call('agent_step', { name: 'hook', step: 'applied' });
  expect((await call('review_findings', { name: 'hook-check' })).text).toContain(
    '2/2 [suggestion] — rename · route: in main',
  );
  expect(
    (
      await call('agent_done', {
        name: 'hook-check',
        report_path: report('hook-check', '## Verdict\n\nok'),
        findings: [{ severity: 'to_fix', text: 'x', route: 'teleport' }],
      })
    ).isError,
  ).toBe(true);
});

const nextOf = async (name: string) =>
  (await call('agent_report', { name })).text.split('\n\nNext:\n')[1];
const action = (name: string, part: string) => NEXT_ACTIONS[name]?.[part] ?? `missing ${name}`;
const recommended = (option: string) => option.replace(':**', ' (Recommended):**');
const closeLater = [action('close', 'option'), action('later', 'option')];
const modify = action('modify', 'option');

test('agent_report ends with the gesture of the agent state, then its then options', async () => {
  await call('agent_start', { name: 'auth', task: 't', kind: 'research' });
  await call('agent_done', { name: 'auth', report_path: report('auth', '## For the main\n\nx') });
  const promote = action('promote', 'option');
  const [inject, summarize] = recommended(action('inject', 'option')).split('\n');
  expect(await nextOf('auth')).toBe(
    [
      action('read', 'ask'),
      [inject, ...closeLater, action('more', 'option')].join('\n'),
      [
        action('more', 'page'),
        summarize,
        promote.replace('{{Kind}}', 'Plan').replace('{{kind}}', 'plan'),
        promote.replace('{{Kind}}', 'Implement').replace('{{kind}}', 'implement'),
      ].join('\n'),
      modify,
      action('inject', 'steps'),
    ].join('\n\n'),
  );

  await call('agent_start', { name: 'design', task: 't', kind: 'plan' });
  await call('agent_done', {
    name: 'design',
    report_path: report('design', '## Plan\n\n1. a\n2. b'),
    questions: QUESTIONS,
  });
  const implementNext = promote
    .replace('{{Kind}} next', 'Implement the whole plan with one agent')
    .replace('{{kind}}', 'implement');
  expect(await nextOf('design')).toBe(
    [
      action('question', 'questions'),
      action('plan', 'ask'),
      [implementNext, ...closeLater].join('\n'),
      modify,
    ].join('\n\n'),
  );

  await call('agent_start', { name: 'hook', task: 't', kind: 'implement', isolated: '/wt/hook' });
  await call('agent_done', { name: 'hook', report_path: report('hook', '## Done\n\n- x') });
  const spawn = action('spawn', 'option').replaceAll('{{kind}}', 'review');
  expect(await nextOf('hook')).toBe(
    [
      action('apply', 'ask'),
      [recommended(action('apply', 'option')), ...closeLater, spawn].join('\n'),
      modify,
      action('apply', 'steps'),
    ].join('\n\n'),
  );
  await call('agent_step', { name: 'hook', step: 'applied' });
  expect(await nextOf('hook')).toBe(action('apply', 'commit'));
  await call('agent_step', { name: 'hook', step: 'committed', commit: 'abc' });
  expect(await nextOf('hook')).toBeUndefined();
});

function spawnRoute(kind: string): string {
  return action('spawn', 'route')
    .replaceAll('{{kind}}', kind)
    .replace('{{Kind}}', kind.charAt(0).toUpperCase() + kind.slice(1));
}

test('the routes of a review come from its then, send back only while the target takes it', async () => {
  await implementWithReview();
  await call('agent_done', {
    name: 'hook-check',
    report_path: report('hook-check', '## Verdict\n\nok'),
    findings: [{ severity: 'to_fix', text: 'leak' }],
  });
  const next = (await nextOf('hook-check')) ?? '';
  expect(next).toContain(action('triage', 'decide'));
  expect(next).toContain(
    [
      action('resume-source', 'route').replaceAll('{{target}}', 'hook'),
      action('inject', 'route'),
      spawnRoute('implement'),
      action('promote', 'route')
        .replaceAll('{{kind}}', 'implement')
        .replaceAll('{{target}}', 'hook'),
      spawnRoute('plan'),
      spawnRoute('research'),
    ].join('\n'),
  );
  await call('agent_step', { name: 'hook', step: 'applied' });
  expect(await nextOf('hook-check')).not.toContain('Send back');
  expect(
    (
      await call('review_decide', {
        name: 'hook-check',
        decisions: [{ n: 1, decision: 'spawned', agent: 'leak-fix', kind: 'review' }],
      })
    ).text,
  ).toContain('implement, plan, research');
});

test('a plan never shows waves on Claude Code, whatever its steps', async () => {
  await call('agent_start', { name: 'design', task: 't', kind: 'plan' });
  await call('agent_done', {
    name: 'design',
    report_path: report('design', '## Plan\n\n### One\n\n### Two\n\n### Three'),
  });
  const next = (await nextOf('design')) ?? '';
  expect(next).not.toContain('Waves');
  expect(next).toContain('**Implement the whole plan with one agent:**');
});

test('a recommended next step shows as Recommended; one that does not apply is ignored', async () => {
  await call('agent_start', { name: 'auth', task: 't', kind: 'research' });
  const done = await call('agent_done', {
    name: 'auth',
    report_path: report('auth', '## For the main\n\nx'),
    recommended_then: { then: 'promote plan', reason: 'choices to make' },
  });
  expect(done.text).toBe('👀 auth ready for review');
  const text = (await call('agent_report', { name: 'auth' })).text;
  expect(text).toContain('Recommended next: promote plan (choices to make)');
  const next = text.split('\n\nNext:\n')[1] ?? '';
  const options = next.split('\n\n')[1]?.split('\n') ?? [];
  expect(options[0]).toMatch(/^- \*\*Plan next \(Recommended\):\*\*/);
  expect(options.at(-1)).toBe(action('more', 'option'));
  expect(next.split('\n\n')[2]?.split('\n')[1]).toBe(action('inject', 'option').split('\n')[0]);

  await call('agent_start', { name: 'look', task: 't', kind: 'research' });
  const ignored = await call('agent_done', {
    name: 'look',
    report_path: report('look', '## For the main\n\nx'),
    recommended_then: { then: 'spawn review', reason: 'why not' },
  });
  expect(ignored.text).toBe(
    '👀 look ready for review\nrecommended spawn review ignored: not a next step of look (inject, promote plan, promote implement)',
  );
  expect(carnet.agents.get(SESSION, 'look')?.recommendedThen).toBeNull();
  expect(await nextOf('look')).toContain('**Inject (Recommended):**');
});

test('a free agent declares its deliverable, which sets its gesture and its next steps', async () => {
  await call('agent_start', { name: 'cache', task: 't', kind: 'free' });
  const refused = await call('agent_done', {
    name: 'cache',
    report_path: report('cache', '## Plan\n\n1. a'),
    produced: ['changes'],
  });
  expect(refused.isError).toBe(true);
  expect(refused.text).toContain('INVALID_DELIVERABLE');
  expect(carnet.agents.get(SESSION, 'cache')?.status).toBe('running');

  await call('agent_done', {
    name: 'cache',
    report_path: report('cache', '## Understanding\n\nx\n\n## Plan\n\n1. a\n2. b'),
    produced: ['plan'],
  });
  const agent = carnet.agents.get(SESSION, 'cache');
  expect(agent?.status).toBe('review');
  expect(agent?.produced).toEqual(['plan']);
  const text = (await call('agent_report', { name: 'cache' })).text;
  expect(text.split('\n')[0]).toBe('cache [fr] cc 👀 → validate');
  expect(text).toContain('Plan, 2 steps:');
  const next = text.split('\n\nNext:\n')[1] ?? '';
  expect(next.startsWith(action('plan', 'ask'))).toBe(true);
  expect(next).toContain('**Implement the whole plan with one agent:**');
  expect(next).not.toContain('**Plan next');
  expect(next).not.toContain('**Review next');
  expect((await call('agent_list', { kind: 'free' })).text).toContain(
    'cache free [review] → validate',
  );
  expect(
    (await call('agent_promote', { name: 'cache', kind: 'implement', isolated: '/wt/cache' })).text,
  ).toContain('promoted to implement');
  expect(carnet.agents.get(SESSION, 'cache')?.kind).toBe('implement');
});

test('a questions list outside produces is refused; has_questions is not', async () => {
  await call('agent_start', { name: 'look', task: 't', kind: 'research' });
  const refused = await call('agent_done', {
    name: 'look',
    report_path: report('look', '## For the main\n\nx'),
    questions: [{ text: 'Which?', recommendation: 'the first' }],
  });
  expect(refused.isError).toBe(true);
  expect(refused.text).toContain('hands in report, not questions');
  expect(carnet.agents.get(SESSION, 'look')?.status).toBe('running');
  expect(carnet.questions.list(SESSION, 'look')).toEqual([]);

  const flagged = await call('agent_done', {
    name: 'look',
    report_path: report('look', '## For the main\n\nx'),
    has_questions: true,
  });
  expect(flagged.isError).toBeFalsy();
  expect(carnet.agents.get(SESSION, 'look')?.status).toBe('answer');
});

test('a free agent with a worktree hands it in to apply; findings need a kind that hands them in', async () => {
  await call('agent_start', { name: 'tidy', task: 't', kind: 'free', isolated: '/wt/tidy' });
  await call('agent_done', {
    name: 'tidy',
    report_path: report('tidy', '## Done\n\n- x'),
    produced: ['changes'],
  });
  expect(carnet.agents.get(SESSION, 'tidy')?.status).toBe('apply');
  const next = (await nextOf('tidy')) ?? '';
  expect(next).toContain('**Apply (Recommended):**');
  expect(next).toContain('**Spawn review:**');

  await call('agent_start', { name: 'audit', task: 't', kind: 'free' });
  await call('agent_done', {
    name: 'audit',
    report_path: report('audit', '## Verdict\n\nok'),
    findings: [{ severity: 'to_fix', text: 'leak', route: 'plan' }],
  });
  expect(carnet.agents.get(SESSION, 'audit')?.produced).toEqual(['findings']);
  expect((await call('agent_list', { kind: 'free' })).text).toContain(
    'audit free [review] → triage',
  );
  expect(await nextOf('audit')).toContain(action('inject', 'route'));
  expect((await call('review_findings', { name: 'audit' })).text).toContain(
    '1/1 [to_fix] — leak · route: plan',
  );
  expect(
    (
      await call('review_decide', {
        name: 'audit',
        decisions: [{ n: 1, decision: 'spawned', agent: 'leak-fix', kind: 'implement' }],
      })
    ).text,
  ).toContain('audit triaged');
});

test('a question answered later stays open, and the agent waits on it', async () => {
  await call('agent_start', { name: 'design', task: 't', kind: 'plan' });
  await call('agent_done', {
    name: 'design',
    report_path: report('design', '## Plan\n\n1. a'),
    questions: QUESTIONS,
  });
  expect(
    (
      await call('agent_answer', {
        name: 'design',
        answers: [
          { n: 1, answer: 'Redis' },
          { n: 2, answer: 'Later' },
        ],
      })
    ).text,
  ).toBe('answered 1 · 1 later · 2 of 3 open');
  expect(carnet.questions.list(SESSION, 'design', true).map((question) => question.n)).toEqual([
    2, 3,
  ]);
  expect(readFileSync(destination('design'), 'utf8')).not.toContain('2. Later');
  expect(
    (await call('agent_answer', { name: 'design', answers: [{ n: 9, answer: 'later' }] })).text,
  ).toContain('QUESTION_NOT_FOUND');
});

test('a fork reads its contract in its brief and at start; a cold agent has it in its definition', async () => {
  await call('agent_start', { name: 'fix', task: 't', kind: 'implement', isolated: false });
  await call('agent_start', {
    name: 'look',
    task: 't',
    kind: 'research',
    cold: true,
    mission: 'm',
  });
  expect(carnet.brief(SESSION, 'fix').contract).toBe(builtInKind('implement')?.contract);
  expect(carnet.brief(SESSION, 'look').contract).toBeUndefined();
  const start = forkStartContext(carnet.agents.require(SESSION, 'fix')) ?? '';
  expect(start).toMatch(/^You are agent `fix`, an implement agent\. Your contract:/);
  expect(start).toContain(builtInKind('implement')?.contract ?? 'missing');
});

const BLOCKED = {
  on: 'environment',
  cause: 'Postgres refuses connections on 5432',
  tried: 'pg_isready, a restart of the test container',
};

test('an agent stopped by its environment waits blocked with its cause, then resumes', async () => {
  await call('agent_start', { name: 'db', task: 't', kind: 'research' });
  const source = report('db', '# db\n\nStarted on the schema.\n');
  expect(
    (await call('agent_done', { name: 'db', report_path: source, blocked: BLOCKED })).text,
  ).toBe('🚧 db blocked by its environment');
  const copied = readFileSync(destination('db'), 'utf8');
  expect(copied).toContain(
    '## Blocked: environment\n\nCause: Postgres refuses connections on 5432\n\nTried: pg_isready, a restart of the test container',
  );
  const agent = carnet.agents.require(SESSION, 'db');
  expect(agent.status).toBe('blocked');
  expect(agent.blockedCause).toBe(BLOCKED.cause);
  const [view] = carnet.status.view({ session: SESSION }).sessions;
  expect(view?.waiting.map((item) => [item.name, item.action, item.blockedCause])).toEqual([
    ['db', 'unblock', BLOCKED.cause],
  ]);
  expect(renderAgentLine(view!.waiting[0]!)).toBe(
    '🚧 [rs] db  unblock · environment: Postgres refuses connections on 5432',
  );
  expect((await call('agent_list')).text).toContain(
    '[blocked] blocked by environment: Postgres refuses connections on 5432',
  );
  const summary = (await call('agent_report', { name: 'db' })).text;
  expect(summary).toContain('Blocked:\nCause: Postgres refuses connections on 5432');
  expect(summary).toContain(
    '**Blocked by its environment: Postgres refuses connections on 5432.**',
  );
  expect(summary).not.toContain('For the main');

  await call('agent_step', { name: 'db', step: 'answered' });
  const resumed = carnet.agents.require(SESSION, 'db');
  expect(resumed.status).toBe('running');
  expect(resumed.blockedCause).toBeNull();
});

test('a blocked end comes alone, with a one-line cause, and writes a report when there is none', async () => {
  await call('agent_start', { name: 'db', task: 't', kind: 'plan' });
  const source = report('db', '# db\n');
  const mixed = await call('agent_done', {
    name: 'db',
    report_path: source,
    blocked: BLOCKED,
    questions: QUESTIONS,
  });
  expect(mixed.isError).toBe(true);
  expect(mixed.text).toContain(
    'db ends blocked by its environment: it hands in no questions with it',
  );
  const multiline = await call('agent_done', {
    name: 'db',
    report_path: source,
    blocked: { ...BLOCKED, cause: 'down\nsince noon' },
  });
  expect(multiline.isError).toBe(true);
  expect(multiline.text).toContain('the cause of a blocked end is one line');

  const missing = join(root, 'never-written.md');
  await call('agent_done', { name: 'db', report_path: missing, blocked: BLOCKED });
  expect(readFileSync(destination('db'), 'utf8')).toContain('# db\n\n## Blocked: environment');
});

test('every agent is told once to stop on a broken environment', async () => {
  await call('agent_start', { name: 'fix', task: 't', kind: 'implement', isolated: false });
  expect(forkStartContext(carnet.agents.require(SESSION, 'fix'))).toContain(ENVIRONMENT_RULE);
});

test('the soft threshold is the lower of compactAbove and 80 % of the harness limit', () => {
  expect(softCompactThreshold(undefined, { compactAt: 367_000, window: 400_000 })).toBe(200_000);
  expect(softCompactThreshold(200_000, { compactAt: 100_000 })).toBe(80_000);
  expect(softCompactThreshold(200_000, { window: 128_000 })).toBe(102_400);
  expect(softCompactThreshold(200_000, {})).toBe(200_000);
  expect(softCompactThreshold(150_000, { compactAt: 367_000 })).toBe(150_000);
  expect(pastSoftCompact(200_000, 200_000, { compactAt: 367_000 })).toBe(false);
  expect(pastSoftCompact(200_001, undefined, { compactAt: 367_000 })).toBe(true);
  expect(pastSoftCompact(102_400, undefined, { window: 128_000 })).toBe(false);
  expect(pastSoftCompact(102_401, undefined, { window: 128_000 })).toBe(true);
  expect(pastSoftCompact(200_001, undefined, {})).toBe(true);
});
