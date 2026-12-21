import { expect, test, vi } from 'vite-plus/test';
import { createClient, handshake, memoryTransportPair } from '@rucher/protocol';
import kindsList from '@rucher/protocol/fixtures/kinds.list.json' with { type: 'json' };
import launchSuggest from '@rucher/protocol/fixtures/launch.suggest.json' with { type: 'json' };
import {
  agentAttachments,
  createParams,
  emptyForm,
  freshName,
  type KindRow,
  formFromProposal,
  kindWords,
  launchOptions,
  launchProblem,
  moveActive,
  nameFromTask,
  plansKinds,
  readyProposals,
  requestedProposals,
  requestedLine,
  requestParams,
  type Suggestion,
  modelChoices,
  suggestParams,
  summaryLine,
  taskLabel,
  type WorkflowRow,
} from '../src/launch/launch.ts';
import { createLauncher } from '../src/launch/store.ts';
import { serveMock } from '../src/mock/server.ts';

const SESSION = '0f8c1a2e-5b7d-4c3a-9e21-6d4f8a0b2c11';
const suggestion = launchSuggest.response.result as Suggestion;

test('a name comes from the task, accents and punctuation dropped', () => {
  expect(nameFromTask('Ajoute un cache Redis aux lectures')).toBe('ajoute-un-cache');
  expect(nameFromTask('  Fix: écrire 2 tests!')).toBe('fix-ecrire-2');
  expect(nameFromTask('')).toBe('');
});

test('a name leaves out the words Carnet reads as a kind', () => {
  const words = kindWords(kindsList.response.result.kinds as KindRow[]);
  expect(nameFromTask('Plan the impl of an rs cache', words)).toBe('the-of-cache');
});

test('a name no open agent holds', () => {
  const taken = new Set(['cache', 'cache-2']);
  expect(freshName('cache', taken)).toBe('cache-3');
  expect(freshName('ttl', taken)).toBe('ttl');
  expect(freshName('', taken)).toBe('');
});

test('the proposal asks launch.suggest only once a kind or a workflow is picked', () => {
  const form = { ...emptyForm(), task: ' Cache ' };
  expect(suggestParams(SESSION, form)).toBeNull();
  expect(suggestParams(SESSION, { ...form, pick: 'feature', effort: 'high' })).toEqual({
    session: SESSION,
    kind: 'feature',
    effort: 'high',
    task: 'Cache',
  });
});

test('agent.create takes the suggested mode, and the mission only when cold', () => {
  const form = {
    ...emptyForm(),
    task: 'Add a cache',
    name: 'cache',
    pick: 'implement',
    mission: 'The mission',
    repo: 'shop-api',
  };
  expect(createParams(SESSION, form, suggestion)).toEqual({
    session: SESSION,
    name: 'cache',
    task: 'Add a cache',
    kind: 'implement',
    mode: 'cold',
    repo: 'shop-api',
    mission: 'The mission',
  });
  expect(createParams(SESSION, form, { ...suggestion, mode: 'fork' })).not.toHaveProperty(
    'mission',
  );
});

test('the proposal says what stops a launch', () => {
  const form = { ...emptyForm(), task: 'Add a cache', name: 'cache', pick: 'implement' };
  expect(launchProblem({ ...form, task: '' }, suggestion)).toBe('Write the task');
  expect(launchProblem(form, null)).toBe('Pick a kind or a workflow');
  expect(launchProblem(form, suggestion)).toBe('A cold agent needs a mission');
  expect(launchProblem({ ...form, mission: 'm' }, suggestion)).toBe('Pick a repo');
  expect(launchProblem({ ...form, mission: 'm', repo: 'shop-api' }, suggestion)).toBeNull();
});

test('the summary reads as the interactive proposal', () => {
  const form = { ...emptyForm(), name: 'cache' };
  expect(summaryLine(form, suggestion)).toBe(
    'cache · implement · cold · claude-code/opus · high · ctx main 212k',
  );
  expect(summaryLine(form, { ...suggestion, workflow: 'feature', mainContext: null })).toBe(
    'cache · feature › implement · cold · claude-code/opus · high',
  );
});

test('a plan is offered from the agents whose kind extends plan', () => {
  const kinds = [
    ...(kindsList.response.result.kinds as KindRow[]),
    { ...(kindsList.response.result.kinds[1] as KindRow), name: 'arch', extends: 'plan' },
  ];
  expect([...plansKinds(kinds)].sort()).toEqual(['arch', 'plan']);
  const options = agentAttachments(
    [
      { name: 'design', kind: 'arch', reportPath: '/r/design.md' },
      { name: 'busy', kind: 'plan', reportPath: null },
      { name: 'probe', kind: 'research', reportPath: '/r/probe.md' },
    ],
    plansKinds(kinds),
  );
  expect(options.map((option) => option.key)).toEqual([
    'plan:design',
    'report:design',
    'for_main:design',
    'report:probe',
    'for_main:probe',
  ]);
});

async function launcherOnMock() {
  const [client, server] = memoryTransportPair();
  serveMock(server, undefined, 1);
  const rpc = createClient(client);
  await handshake(rpc, { name: 'test' });
  const launcher = createLauncher();
  launcher.attach(rpc);
  return { launcher, rpc };
}

test('a cold launch is pre-filled, keeps the human edits and creates the agent', async () => {
  const { launcher, rpc } = await launcherOnMock();
  await launcher.open(SESSION, 'shop', { task: 'Review the cache' });
  const { state } = launcher;
  expect(state.kinds.map((row) => row.name)).not.toContain('audit');
  expect(state.workflows.map((row) => row.name)).toContain('feature');
  expect(state.form.name).toBe('the-cache');
  expect(state.suggestion).toBeNull();
  expect(await launcher.launch()).toBeNull();
  expect(state.error).toBe('Pick a kind or a workflow');

  await launcher.open(SESSION, 'shop', { task: 'Review the cache', pick: 'review' });
  expect(state.step).toBe('request');
  await launcher.direct();
  expect(state.step).toBe('proposal');
  expect(state.form.label).toBe('Review the cache');
  expect(state.form.name).toBe('review-the-cache');
  expect(state.suggestion?.mode).toBe('cold');
  expect(state.form.mission).toBe('Review the cache.');
  launcher.setMission('Check the TTLs only.');
  launcher.setTask('Review the cache keys');
  launcher.setName('ttl-review');

  const result = await launcher.launch();
  expect(state.form.mission).toBe('Check the TTLs only.');
  expect(result?.agent.name).toBe('ttl-review');
  expect(state.session).toBeNull();
  const snapshot = await rpc.request('state.snapshot', {});
  expect(snapshot.workspaces[0]!.sessions[0]!.agents.map((agent) => agent.name)).toEqual([
    'redis-client',
    'redis-plan',
    'redis-review',
    'redis-impl',
    'redis-survey',
    'redis-bench',
    'ttl-review',
  ]);
});

test('ask the main stores a launch request and closes the proposal', async () => {
  const { launcher } = await launcherOnMock();
  await launcher.open(SESSION, 'shop', { task: 'Audit the TTLs', pick: 'research' });
  const proposal = await launcher.ask();
  expect(proposal).toBeGreaterThan(0);
  expect(launcher.state.session).toBeNull();
});

test('a spawn from a finished agent names a fresh agent, not the one it works on', async () => {
  const { launcher } = await launcherOnMock();
  await launcher.open(
    SESSION,
    'shop',
    { pick: 'review', workflowRun: 4, target: 'redis-client', spawn: true },
    ['redis-client'],
  );
  expect(launcher.state.step).toBe('proposal');
  expect(launcher.state.form.pick).toBe('review');
  launcher.setTask('Review redis-client');
  expect(launcher.state.form.name).toBe('redis-client-2');
  launcher.setTask('Review the redis-client keys');
  expect(launcher.state.form.name).toBe('the-redis-client');
});

test('the mock main prepares the requested proposal, and a dismissed proposal goes', async () => {
  const { rpc } = await launcherOnMock();
  const { proposal } = await rpc.request('launch.request', {
    session: SESSION,
    instruction: 'Audit the TTLs. Then report.',
    kind: 'research',
  });
  const proposalsNow = async () => {
    const snapshot = await rpc.request('state.snapshot', {});
    return snapshot.workspaces[0]!.sessions.find((view) => view.id === SESSION)!.proposals;
  };
  expect(await proposalsNow()).toMatchObject([{ id: proposal, status: 'requested', fields: null }]);
  await vi.waitFor(async () => {
    expect(await proposalsNow()).toMatchObject([
      { id: proposal, status: 'ready', fields: { task: 'Audit the TTLs.', kind: 'research' } },
    ]);
  });
  await rpc.request('launch.dismiss', { session: SESSION, proposal });
  expect(await proposalsNow()).toEqual([]);
});

test('the task label is the first sentence, cut to a line', () => {
  expect(taskLabel('Audit the TTLs. Then report on the keys.')).toBe('Audit the TTLs.');
  expect(taskLabel('  Fix\nthe   cache ')).toBe('Fix the cache');
  const long = taskLabel(`${'word '.repeat(40)}end`);
  expect(long.length).toBe(80);
  expect(long.endsWith('…')).toBe(true);
});

test('the selector groups agents and workflows and filters by name', () => {
  const kinds = kindsList.response.result.kinds as KindRow[];
  const workflows = [
    { name: 'feature', layer: 'built-in', steps: ['plan', 'implement'] },
  ] as unknown as WorkflowRow[];
  const all = launchOptions(kinds, workflows, '');
  expect(all.map((group) => group.group)).toEqual(['Agents', 'Workflows']);
  expect(all[1]!.options[0]).toMatchObject({ name: 'feature', hint: 'plan › implement' });
  expect(launchOptions(kinds, workflows, ' FEAT ').map((group) => group.group)).toEqual([
    'Workflows',
  ]);
  expect(launchOptions(kinds, workflows, 'zzz')).toEqual([]);
});

test('the arrows stop at the ends of the list', () => {
  expect(moveActive(0, -1, 3)).toBe(0);
  expect(moveActive(0, 1, 3)).toBe(1);
  expect(moveActive(2, 1, 3)).toBe(2);
  expect(moveActive(0, 1, 0)).toBe(-1);
});

test('the request carries the instruction, the pick and the attachments', () => {
  const form = { ...emptyForm(), task: ' Audit the TTLs ' };
  expect(requestParams(SESSION, form)).toEqual({ session: SESSION, instruction: 'Audit the TTLs' });
  expect(
    requestParams(SESSION, {
      ...form,
      pick: 'research',
      attachments: [{ type: 'doc', path: '/s.md' }],
    }),
  ).toEqual({
    session: SESSION,
    instruction: 'Audit the TTLs',
    kind: 'research',
    attachments: [{ type: 'doc', path: '/s.md' }],
  });
  expect(requestParams(SESSION, emptyForm())).toBeNull();
});

test('a ready proposal fills the form, and the launch carries the proposal', () => {
  const proposal = {
    id: 7,
    status: 'ready' as const,
    request: { instruction: 'Audit the TTLs. Then report.' },
    fields: {
      name: 'ttl-audit',
      task: 'Audit the TTLs',
      kind: 'research',
      mode: 'cold' as const,
      model: 'opus',
      mission: 'Read the cache code.',
    },
    createdAt: '2026-01-01T00:00:00Z',
  };
  const form = formFromProposal(proposal);
  expect(form).toMatchObject({
    task: 'Audit the TTLs. Then report.',
    label: 'Audit the TTLs',
    name: 'ttl-audit',
    pick: 'research',
    mode: 'cold',
    model: 'opus',
    mission: 'Read the cache code.',
  });
  expect(createParams(SESSION, form, suggestion, 7)).toMatchObject({
    name: 'ttl-audit',
    task: 'Audit the TTLs',
    kind: 'research',
    model: 'opus',
    mission: 'Read the cache code.',
    proposal: 7,
  });
  expect(createParams(SESSION, form, suggestion)).not.toHaveProperty('proposal');
  expect(
    readyProposals({
      proposals: [proposal, { ...proposal, id: 8, status: 'requested', fields: null }],
    }),
  ).toHaveLength(1);
  expect(
    requestedProposals({ proposals: [{ ...proposal, status: 'requested', fields: null }] }),
  ).toHaveLength(1);
  expect(requestedLine({ ...proposal, status: 'requested', fields: null })).toBe(
    'main preparing · Audit the TTLs.',
  );
});

test('the model is chosen from the list, keeping one the list lacks', () => {
  expect(modelChoices(suggestion, '').map((model) => model.id)).toEqual([
    'opus',
    'sonnet',
    'haiku',
  ]);
  expect(modelChoices(suggestion, 'custom-x')[0]).toEqual({ id: 'custom-x', label: 'custom-x' });
  expect(modelChoices(null, '')).toEqual([]);
});
